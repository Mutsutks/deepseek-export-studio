/* rkkconv.js — RikkaHub backup -> DeepSeek export v3, in the browser.
 * Port of dscx.model / dscx.adapters.rikkahub, plus the exporter's container rules.
 */
'use strict';

const TS_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?Z$/;

function pad(n, w) { return String(n).padStart(w, '0'); }

/** normalise any timestamp to 'YYYY-MM-DDTHH:MM:SS.mmmZ' (or null) */
function normalizeTs(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) {
    return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1, 2)}-${pad(v.getUTCDate(), 2)}` +
      `T${pad(v.getUTCHours(), 2)}:${pad(v.getUTCMinutes(), 2)}:${pad(v.getUTCSeconds(), 2)}.` +
      `${pad(v.getUTCMilliseconds(), 3)}Z`;
  }
  if (typeof v === 'number') {
    const ms = v > 1e11 ? v : v * 1000;
    return normalizeTs(new Date(ms));
  }
  let s = String(v).trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return normalizeTs(Number(s));
  let frac = '';
  let body = s;
  if (body.endsWith('Z')) body = body.slice(0, -1);
  if (body.includes('.')) {
    const i = body.indexOf('.');
    frac = body.slice(i + 1);
    body = body.slice(0, i);
  }
  const m = body.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/);
  if (!m) {
    const d = new Date(s);
    return isNaN(d) ? null : normalizeTs(d);
  }
  const frac3 = (frac + '000').slice(0, 3);
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${frac3}Z`;
}

function tsValid(v) {
  if (typeof v !== 'string') return false;
  const m = TS_RE.exec(v);
  if (!m) return false;
  const d = new Date(`${m[1]}.${((m[2] || '').padEnd(3, '0').slice(0, 3))}Z`);
  return !isNaN(d) && normalizeTs(d) === `${m[1]}.${((m[2] || '').padEnd(3, '0').slice(0, 3))}Z`;
}

/* ───────────────────────── fragments ───────────────────────── */

const F = {
  request: (content) => ({ type: 'REQUEST', content }),
  response: (content) => ({ type: 'RESPONSE', content }),
  think: (content, elapsed) => ({ type: 'THINK', content, elapsed_secs: elapsed }),
  toolSearch: (queries, results = [], status = 'FINISHED') => ({ type: 'TOOL_SEARCH', queries, results, status }),
  files: (files) => ({ type: 'FILE', files }),
};

function expand(frags) {
  const files = [], req = [], thinks = [], searches = [], resp = [];
  for (const f of frags) {
    if (f.type === 'FILE') files.push(...f.files);
    else if (f.type === 'REQUEST') { if ((f.content || '').trim()) req.push(f.content); }
    else if (f.type === 'RESPONSE') { if ((f.content || '').trim()) resp.push(f.content); }
    else if (f.type === 'THINK') thinks.push(f);
    else if (f.type === 'TOOL_SEARCH') searches.push(f);
  }
  return { files, req, thinks, searches, resp };
}

function rebuild(role, parts) {
  const { files, req, thinks, searches, resp } = parts;
  const out = [];
  if (files.length) out.push(F.files(files));
  if (role === 'USER') {
    if (req.length) out.push(F.request(req.join('\n\n')));
    else if (files.length) out.push(F.request(''));
    return out;
  }
  if (thinks.length) {
    const elapsed = thinks.reduce((a, t) => a + (t.elapsed_secs || 0), 0);
    out.push(F.think(thinks.map((t) => t.content).join('\n'), Math.round(elapsed * 1e6) / 1e6));
  }
  out.push(...searches);
  if (resp.length) out.push(F.response(resp.join('\n\n')));
  return out;
}

/* ───────────────────────── session builder ───────────────────────── */

class SessionBuilder {
  constructor(id, title, pinned, insertedAt, updatedAt) {
    this.id = id;
    this.title = title || '';
    this.pinned = !!pinned;
    this.insertedAt = insertedAt;
    this.updatedAt = updatedAt;
    this.turns = [];
    this.merged = 0;
  }

  _push(role, frags, at) {
    if (!frags || !frags.length) return;
    const last = this.turns[this.turns.length - 1];
    if (last && last.role === role) {
      const a = expand(last.fragments), b = expand(frags);
      last.fragments = rebuild(role, {
        files: [...a.files, ...b.files], req: [...a.req, ...b.req],
        thinks: [...a.thinks, ...b.thinks], searches: [...a.searches, ...b.searches],
        resp: [...a.resp, ...b.resp],
      });
      this.merged += 1;
      return;
    }
    this.turns.push({ role, fragments: frags, at });
  }

  user(text, files, at) {
    const out = [];
    if (files && files.length) out.push(F.files(files));
    if ((text || '').trim()) out.push(F.request(text));
    else if (files && files.length) out.push(F.request(''));
    this._push('USER', out, at);
  }

  assistant(text, thinking, elapsed, searches, at) {
    const out = [];
    if ((thinking || '').trim()) out.push(F.think(thinking, elapsed));
    if (searches && searches.length) out.push(...searches);
    if ((text || '').trim()) out.push(F.response(text));
    this._push('ASSISTANT', out, at);
  }

  build(warn) {
    if (!this.turns.length) return null;
    if (this.turns[0].role !== 'USER') { warn && warn(this.id, 'first message is not USER — skipped'); return null; }
    for (let i = 1; i < this.turns.length; i++) {
      if (this.turns[i].role === this.turns[i - 1].role) {
        warn && warn(this.id, 'adjacent same-role messages — skipped');
        return null;
      }
    }
    const ins = normalizeTs(this.turns[0].at) || normalizeTs(this.insertedAt);
    if (!ins) { warn && warn(this.id, 'no usable timestamp — skipped'); return null; }
    const msgs = this.turns.map((t, i) => ({
      id: i + 1,
      parent_id: i === 0 ? null : i,
      role: t.role,
      status: 'FINISHED',
      thinking_enabled: true,
      search_enabled: true,
      accumulated_token_usage: 0,
      inserted_at: normalizeTs(t.at) || ins,
      fragments: t.fragments,
    }));
    const upd = normalizeTs(this.updatedAt) || msgs[msgs.length - 1].inserted_at;
    return {
      id: this.id,
      title: (this.title || '').trim() || fallbackTitle(this.turns),
      pinned: this.pinned,
      current_message_id: msgs[msgs.length - 1].id,
      inserted_at: ins,
      updated_at: upd,
      messages: msgs,
    };
  }
}

function fallbackTitle(turns) {
  for (const t of turns) {
    for (const f of t.fragments) {
      if ((f.type === 'REQUEST' || f.type === 'RESPONSE') && (f.content || '').trim()) {
        return f.content.trim().replace(/\s+/g, ' ').slice(0, 30);
      }
    }
  }
  return '未命名会话';
}

/* ───────────────────────── RikkaHub adapter ───────────────────────── */

const UPLOAD_PREFIX = 'upload/';

async function convertRikka(dbBytes, zipReader, opts = {}) {
  const db = new SQLiteReader(dbBytes);
  const convs = db.rows('ConversationEntity');
  const nodes = db.rows('message_node');
  const byConv = new Map();
  for (const n of nodes) {
    if (!byConv.has(n.conversation_id)) byConv.set(n.conversation_id, []);
    byConv.get(n.conversation_id).push(n);
  }
  const zipNames = new Set(zipReader.names());
  const uploadCache = new Map();
  const stats = { conversations: 0, messages: 0, attachments: 0, missing: 0, skipped: 0, merged: 0 };
  const warnings = [];

  async function loadUpload(name) {
    if (uploadCache.has(name)) return uploadCache.get(name);
    const key = UPLOAD_PREFIX + name;
    const bytes = zipNames.has(key) ? await zipReader.read(key) : null;
    uploadCache.set(name, bytes);
    return bytes;
  }

  const sessions = [];
  for (const c of convs) {
    const list = (byConv.get(c.id) || []).sort((a, b) => a.node_index - b.node_index);
    const sb = new SessionBuilder(c.id, c.title, c.is_pinned, c.create_at, c.update_at);
    for (const n of list) {
      let arr;
      try { arr = JSON.parse(n.messages); } catch (_) { continue; }
      if (!Array.isArray(arr) || !arr.length) continue;
      const idx = Number.isInteger(n.select_index) && n.select_index >= 0 && n.select_index < arr.length
        ? n.select_index : arr.length - 1;
      const m = arr[idx];
      const parts = m.parts || [];
      const at = m.createdAt;
      const files = [];
      for (const p of parts) {
        if (p.type !== 'image' && p.type !== 'document') continue;
        const src = (p.url || '').split('/').pop();
        const bytes = src ? await loadUpload(src) : null;
        if (bytes) stats.attachments += 1; else stats.missing += 1;
        files.push({
          id: cryptoId(),
          name: p.fileName || src || 'file',
          bytes,
          isImage: p.type === 'image' || String(p.mime || '').startsWith('image/'),
          insertedAt: at,
        });
      }
      if ((m.role || 'user').toLowerCase() === 'user') {
        const text = parts.filter((p) => p.type === 'text').map((p) => p.text || '').join('');
        sb.user(text, files, at);
      } else {
        const thinking = parts.filter((p) => p.type === 'reasoning').map((p) => p.reasoning || '').join('');
        let elapsed = 0, timed = false;
        for (const p of parts) {
          if (p.type !== 'reasoning') continue;
          const a = Date.parse(p.createdAt), b = Date.parse(p.finishedAt);
          if (!isNaN(a) && !isNaN(b)) { elapsed += Math.max(0, b - a) / 1000; timed = true; }
        }
        if (!timed) {
          const a = Date.parse(m.createdAt), b = Date.parse(m.finishedAt);
          if (!isNaN(a) && !isNaN(b)) elapsed = Math.max(0, b - a) / 1000;
        }
        const searches = [];
        for (const p of parts) {
          if (p.type !== 'tool') continue;
          if (String(p.toolName || '').toLowerCase().includes('search')) {
            let q = [];
            try {
              const inp = JSON.parse(p.input || '{}');
              q = inp.queries || (inp.query ? [inp.query] : []);
            } catch (_) { /* ignore */ }
            searches.push(F.toolSearch(q));
          }
        }
        const text = parts.filter((p) => p.type === 'text').map((p) => p.text || '').join('');
        sb.assistant(text, thinking, Math.round(elapsed * 1e6) / 1e6, searches, at);
      }
    }
    const built = sb.build((id, msg) => warnings.push(`${id.slice(0, 8)}: ${msg}`));
    if (!built) { stats.skipped += 1; continue; }
    stats.merged += sb.merged;
    sessions.push(built);
    stats.conversations += 1;
    stats.messages += built.messages.length;
  }
  sessions.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
  return { sessions, stats, warnings };
}

/* ───────────────────────── exporter ───────────────────────── */

function cryptoId() {
  if (globalThis.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function safeName(name) {
  const s = String(name || 'file').replace(/[\\/:*?"<>|\0]/g, '_').trim();
  return s && s !== '.' && s !== '..' ? s : 'file';
}

/** Write a DeepSeek export zip. Attachments are stored uncompressed. */
async function writeExport(sessions, { onProgress } = {}) {
  const Z = (typeof globalThis !== 'undefined' && globalThis.zipio) ? globalThis.zipio : require('./zipio.js');
  const zw = new Z.ZipWriter();
  const index = [];
  const enc2 = new TextEncoder();
  let done = 0;
  const total = sessions.length;

  await zw.add('manifest.json', enc2.encode(JSON.stringify({ export_format_version: 3 })), {});

  for (const s of sessions) {
    const out = { ...s };
    out.messages = s.messages.map((m) => {
      const msgsFrags = [];
      for (const f of m.fragments) {
        if (f.type !== 'FILE') { msgsFrags.push(f); continue; }
        const recs = f.files.map((file) => {
          const inserted = tsValid(file.insertedAt) ? file.insertedAt : m.inserted_at;
          return {
            id: file.id,
            file_name: file.name,
            file_size: file.bytes ? file.bytes.length : 0,
            token_usage: null,
            inserted_at: inserted,
            export_path: file.bytes ? `chat_sessions/${s.id}_files/${file.id}_${safeName(file.name)}` : null,
            is_image: !!file.isImage,
            width: null,
            height: null,
          };
        });
        msgsFrags.push({ type: 'FILE', files: recs });
      }
      return { ...m, fragments: msgsFrags };
    });

    await zw.add(`chat_sessions/${s.id}.json`, enc2.encode(JSON.stringify(out)), {});
    index.push({
      id: s.id, title: out.title, pinned: out.pinned, message_count: out.messages.length,
      inserted_at: out.inserted_at, updated_at: out.updated_at,
    });
    done += 1;
    onProgress && onProgress(done, total);
  }

  index.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
  await zw.add('chat_session_index.json', enc2.encode(JSON.stringify(index)), {});

  // attachments last, in index order
  for (const s of sessions) {
    for (const m of s.messages) {
      for (const f of m.fragments) {
        if (f.type !== 'FILE') continue;
        for (const file of f.files) {
          if (!file.bytes) continue;
          await zw.add(`chat_sessions/${s.id}_files/${file.id}_${safeName(file.name)}`, file.bytes, { compress: false });
        }
      }
    }
  }
  return { bytes: zw.finish(), index };
}

if (typeof module !== 'undefined') {
  module.exports = { normalizeTs, tsValid, SessionBuilder, convertRikka, writeExport, cryptoId, safeName, F };
}
if (typeof globalThis !== 'undefined') {
  globalThis.rkk = { normalizeTs, tsValid, SessionBuilder, convertRikka, writeExport, cryptoId, safeName, F };
}
