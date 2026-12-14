/* merge.js — set-union of DeepSeek exports + verifier, in the browser.
 * Mirrors dscx.merge / dscx.verify.
 */
'use strict';

const M_RKK = (typeof globalThis !== 'undefined' && globalThis.rkk)
  ? globalThis.rkk
  : (typeof require !== 'undefined' ? require('./rkkconv.js') : null);

const tsOK = (v) => M_RKK.tsValid(v);

const VOLATILE = /\s+/g;

function mSafeName(name) {
  const s = String(name || 'file').replace(/[\\/:*?"<>|\u0000]/g, '_').trim();
  return s && s !== '.' && s !== '..' ? s : 'file';
}

function textOf(session) {
  let s = '';
  for (const m of session.messages || []) {
    for (const f of m.fragments || []) {
      if (f.type === 'REQUEST' || f.type === 'RESPONSE' || f.type === 'TEMPLATE_RESPONSE' || f.type === 'THINK') {
        s += (f.content || '').replace(VOLATILE, '');
      }
    }
  }
  return s;
}

function roleSig(session) {
  return (session.messages || []).map((m) => m.role).join(',');
}

async function sha256Hex(str) {
  const data = new TextEncoder().encode(str);
  if (globalThis.crypto && crypto.subtle) {
    const d = await crypto.subtle.digest('SHA-256', data);
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // fallback FNV-1a 64 (browser without crypto.subtle)
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < data.length; i++) { h1 ^= data[i]; h1 = Math.imul(h1, 0x01000193) >>> 0; h2 = (h2 + data[i]) >>> 0; }
  return ('00000000' + h1.toString(16)).slice(-8) + ('00000000' + h2.toString(16)).slice(-8);
}

function sessionMeta(session, source, name, order) {
  return {
    source, name, order,
    id: session.id,
    sig: '',               // filled asynchronously
    updated_at: session.updated_at || '',
    msg_count: (session.messages || []).length,
    text_len: textOf(session).length,
  };
}

function rankOf(m, prefer) {
  if (prefer === 'newest') return [m.updated_at, m.msg_count, m.text_len];
  if (prefer === 'first') return [-m.order];
  return [m.msg_count, m.text_len, m.updated_at];
}

function better(a, b, prefer) {
  const ra = rankOf(a, prefer), rb = rankOf(b, prefer);
  for (let i = 0; i < ra.length; i++) {
    if (ra[i] > rb[i]) return a;
    if (ra[i] < rb[i]) return b;
  }
  return a;
}

/** scan inputs: [{name, reader}] -> metas (metadata only, keeps session objects in memory) */
async function scanInputs(inputs, onProgress) {
  const metas = [];
  let n = 0;
  for (const inp of inputs) {
    const names = inp.reader.names().filter((x) => /^chat_sessions\/[^/]+\.json$/.test(x));
    for (const name of names) {
      let session;
      try { session = JSON.parse(new TextDecoder().decode(await inp.reader.read(name))); } catch (_) { continue; }
      const m = sessionMeta(session, inp.name, name, n++);
      m.sig = await sha256Hex(roleSig(session) + '\u001f' + textOf(session));
      metas.push(m);
      onProgress && onProgress(metas.length);
    }
  }
  return metas;
}

function selectUnique(metas, key, prefer) {
  let droppedId = 0, droppedContent = 0;
  const byId = new Map();
  for (const m of metas) {
    const cur = byId.get(m.id);
    if (!cur) byId.set(m.id, m);
    else { droppedId++; byId.set(m.id, better(cur, m, prefer)); }
  }
  let winners = [...byId.values()];
  if (key === 'content' || key === 'id+content') {
    const bySig = new Map();
    for (const m of winners) {
      const cur = bySig.get(m.sig);
      if (!cur) bySig.set(m.sig, m);
      else { droppedContent++; bySig.set(m.sig, better(cur, m, prefer)); }
    }
    winners = [...bySig.values()];
  }
  winners.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
  return { winners, droppedId, droppedContent };
}

/** write a union archive; attachments are copied without recompression */
async function writeUnion(winners, readersByName, { withAttachments = true, onProgress } = {}) {
  const Z = (typeof globalThis !== 'undefined' && globalThis.zipio) ? globalThis.zipio : require('./zipio.js');
  const zw = new Z.ZipWriter();
  const enc = new TextEncoder();
  const index = [];
  let attachments = 0, missing = 0;

  await zw.add('manifest.json', enc.encode(JSON.stringify({ export_format_version: 3 })));

  for (const w of winners) {
    const reader = readersByName.get(w.source);
    const sess = JSON.parse(new TextDecoder().decode(await reader.read(w.name)));
    for (const msg of sess.messages || []) {
      for (const frag of msg.fragments || []) {
        if (frag.type !== 'FILE') continue;
        for (const rec of frag.files || []) {
          if (!rec.export_path) continue;
          const target = `chat_sessions/${sess.id}_files/${rec.id}_${mSafeName(rec.file_name)}`;
          if (withAttachments && reader.has(rec.export_path)) {
            rec._src = rec.export_path;
            rec.export_path = target;
          } else {
            rec.export_path = null;      // no dangling reference: importer checks image paths
          }
        }
      }
    }
    await zw.add(`chat_sessions/${sess.id}.json`, enc.encode(JSON.stringify(sess)));
    index.push({
      id: sess.id, title: sess.title, pinned: !!sess.pinned,
      message_count: (sess.messages || []).length,
      inserted_at: sess.inserted_at, updated_at: sess.updated_at,
    });
    onProgress && onProgress(index.length, winners.length);
  }

  index.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
  await zw.add('chat_session_index.json', enc.encode(JSON.stringify(index)));

  if (withAttachments) {
    const written = new Set();
    for (const w of winners) {
      const reader = readersByName.get(w.source);
      const sess = JSON.parse(new TextDecoder().decode(await reader.read(w.name)));
      for (const msg of sess.messages || []) {
        for (const frag of msg.fragments || []) {
          if (frag.type !== 'FILE') continue;
          for (const rec of frag.files || []) {
            const target = `chat_sessions/${sess.id}_files/${rec.id}_${mSafeName(rec.file_name)}`;
            if (rec.export_path && reader.has(rec.export_path)) {
              if (written.has(target)) continue;
              zw.addRaw(target, reader, rec.export_path);
              written.add(target);
              attachments += 1;
            } else if (rec.export_path) {
              missing += 1;
            }
          }
        }
      }
    }
  }
  return { bytes: zw.finish(), index, attachments, missing };
}

/* ───────────────────────── verifier (importer mirror) ───────────────────────── */

const NAMES = { manifest: 'manifest.json', index: 'chat_session_index.json' };

async function verifyExport(reader) {
  const errs = [];
  const ents = reader.entries;
  if (!ents.length) return ['archive is empty'];
  if (ents[0].name !== NAMES.manifest) {
    return [`first entry must be manifest.json (got ${ents[0].name})`];
  }
  for (const e of ents) {
    if (e.name.startsWith('/') || /^[A-Za-z]:/.test(e.name)) errs.push(`absolute name: ${e.name}`);
    if (e.name.split('/').some((s) => s === '' || s === '.' || s === '..')) errs.push(`bad path segment: ${e.name}`);
    if (e.name.includes('\\') || e.name.includes('\0')) errs.push(`illegal char: ${e.name}`);
    if ([...e.name].some((ch) => ch.charCodeAt(0) > 127) && !(e.flags & 0x800)) errs.push(`non-ascii name without UTF-8 flag: ${e.name}`);
    if (e.method !== 0 && e.method !== 8) errs.push(`compression method ${e.method}: ${e.name}`);
    if (e.method === 0 && e.csize !== e.usize) errs.push(`stored size mismatch: ${e.name}`);
  }

  let manifestOk = false, index = null, imported = new Set(), cur = null;
  for (const e of ents) {
    const name = e.name;
    if (!manifestOk) {
      const man = JSON.parse(new TextDecoder().decode(await reader.read(name)));
      if (man.export_format_version !== 3) errs.push('manifest export_format_version != 3');
      manifestOk = true;
      continue;
    }
    const sm = /^chat_sessions\/([^/]+)\.json$/.exec(name);
    if (!sm || index) {
      if (name !== NAMES.index || index) {
        const fm = /^chat_sessions\/([^/]+)_files\//.exec(name);
        const ok = index
          ? fm && imported.has(fm[1])
          : fm && cur && name.startsWith(`chat_sessions/${cur}_files/`);
        if (!ok) errs.push(`out of order entry: ${name.slice(0, 70)}`);
      } else {
        index = JSON.parse(new TextDecoder().decode(await reader.read(name)));
        if (!Array.isArray(index)) { errs.push('index is not an array'); index = []; }
        for (const row of index) {
          if (!row || typeof row.id !== 'string' || !row.id || /[/\\]/.test(row.id)) errs.push('bad index id');
          if (row.title != null && typeof row.title !== 'string') errs.push(`bad index title: ${row.id}`);
          if (!Number.isSafeInteger(row.message_count) || row.message_count < 0) errs.push(`bad message_count: ${row.id}`);
          if (!tsOK(row.inserted_at)) errs.push(`bad index inserted_at: ${row.id}`);
          if (!tsOK(row.updated_at)) errs.push(`bad index updated_at: ${row.id}`);
        }
      }
    } else {
      const sid = sm[1];
      let sess;
      try { sess = JSON.parse(new TextDecoder().decode(await reader.read(name))); } catch (ex) { errs.push(`unreadable session ${name}`); imported.add(sid); cur = sid; continue; }
      checkSession(sess, sid, errs, new Set(reader.names()));
      imported.add(sid);
      cur = sid;
    }
  }
  if (!manifestOk) errs.push('manifest.json missing');
  if (!index) errs.push('chat_session_index.json missing or out of order');
  else {
    const ids = new Set(index.map((r) => r && r.id));
    if (ids.size !== imported.size) errs.push(`index/session count mismatch: index=${ids.size} sessions=${imported.size}`);
    for (const id of imported) if (!ids.has(id)) errs.push(`session missing from index: ${id.slice(0, 8)}`);
  }
  return errs;
}

function checkSession(sess, sid, errs, names) {
  const tag = `[${sid.slice(0, 8)}] `;
  if (sess.id !== sid) errs.push(tag + 'session.id != filename');
  if (!Number.isSafeInteger(sess.current_message_id)) errs.push(tag + 'bad current_message_id');
  if (!tsOK(sess.inserted_at) || !tsOK(sess.updated_at)) errs.push(tag + 'bad session timestamps');
  const msgs = sess.messages;
  if (!Array.isArray(msgs)) { errs.push(tag + 'messages not an array'); return; }
  const byId = new Map();
  for (const m of msgs) {
    const ok = Number.isSafeInteger(m.id) && (m.parent_id === null || Number.isSafeInteger(m.parent_id)) &&
      (m.role === 'USER' || m.role === 'ASSISTANT') && typeof m.status === 'string' &&
      typeof m.thinking_enabled === 'boolean' && typeof m.search_enabled === 'boolean' &&
      Number.isSafeInteger(m.accumulated_token_usage) && tsOK(m.inserted_at) && Array.isArray(m.fragments);
    if (!ok) errs.push(tag + `message ${m.id} has invalid fields`);
    for (const f of m.fragments || []) checkFragment(tag, f, errs);
    byId.set(m.id, m);
  }
  for (const m of byId.values()) {
    if (m.parent_id === null) {
      if (m.role !== 'USER') errs.push(tag + `root message ${m.id} is not USER (backupInvalidBranches)`);
    } else {
      const p = byId.get(m.parent_id);
      if (!p) errs.push(tag + `message ${m.id} parent missing`);
      else if (p.role === m.role) errs.push(tag + `message ${m.id} has same role as parent (backupInvalidBranches)`);
    }
  }
  if (!byId.has(sess.current_message_id)) errs.push(tag + 'current_message_id not found');
  for (const m of byId.values()) {
    for (const f of m.fragments || []) {
      if (f.type !== 'FILE') continue;
      for (const r of f.files || []) {
        if (!r.export_path || !r.is_image) continue;
        if (!r.export_path.startsWith(`chat_sessions/${sid}_files/`)) errs.push(tag + 'image export_path outside session dir');
        else if (!names.has(r.export_path)) errs.push(tag + 'image file missing from archive');
      }
    }
  }
}

function checkFragment(tag, f, errs) {
  const t = f && f.type;
  if (t === 'REQUEST' || t === 'RESPONSE' || t === 'TEMPLATE_RESPONSE') {
    if (typeof f.content !== 'string') errs.push(tag + `${t}.content missing`);
  } else if (t === 'THINK') {
    if (typeof f.content !== 'string') errs.push(tag + 'THINK.content missing');
    if (!(f.elapsed_secs === null || typeof f.elapsed_secs === 'number')) errs.push(tag + 'THINK.elapsed_secs invalid');
  } else if (t === 'TOOL_SEARCH') {
    if (!Array.isArray(f.queries) || f.queries.some((q) => typeof q !== 'string')) errs.push(tag + 'TOOL_SEARCH.queries invalid');
    if (!Array.isArray(f.results)) errs.push(tag + 'TOOL_SEARCH.results missing');
  } else if (t === 'TOOL_OPEN') {
    if (!['WIP', 'FINISHED', 'FAILED'].includes(f.status)) errs.push(tag + 'TOOL_OPEN.status invalid');
  } else if (t === 'TOOL_FIND') {
    if (!['WIP', 'FINISHED', 'NO_RESULT', 'FAILED'].includes(f.status)) errs.push(tag + 'TOOL_FIND.status invalid');
  } else if (t === 'FILE') {
    if (!Array.isArray(f.files)) { errs.push(tag + 'FILE.files missing'); return; }
    for (const r of f.files) {
      if (!r || typeof r.id !== 'string' || typeof r.file_name !== 'string' ||
          !Number.isSafeInteger(r.file_size) || !tsOK(r.inserted_at) ||
          typeof r.is_image !== 'boolean') {
        errs.push(tag + 'FILE record invalid');
      }
    }
  } else {
    errs.push(tag + `unknown fragment type ${t}`);
  }
}

if (typeof module !== 'undefined') {
  module.exports = { scanInputs, selectUnique, writeUnion, verifyExport };
}
if (typeof globalThis !== 'undefined') {
  globalThis.dsmerge = { scanInputs, selectUnique, writeUnion, verifyExport };
}
