/* cherry.js — Cherry Studio 备份（data.json）→ DeepSeek 导出会话
 *
 * 备份结构（version 5）：
 *   data.json = { time, version, localStorage, indexedDB: {
 *       topics:        [{ id, messages: [{ id, role, blocks: [blockId], createdAt, status, ... }] }],
 *       message_blocks:[{ id, messageId, type, content, createdAt, status, toolName, file?, error? }],
 *       files:         [{ id, origin_name, name, path, ext, size, type }],
 *   }}
 * block.type: main_text | thinking | tool | citation | file | image | error
 * 附件字节在备份 zip 的 Data/Files/<name>（本工具会尝试读取，读不到就只留文件名）
 */
'use strict';

const C_RKK = (typeof globalThis !== 'undefined' && globalThis.rkk)
  ? globalThis.rkk
  : (typeof require !== 'undefined' ? require('./rkkconv.js') : null);

function decode(bytes) {
  if (typeof bytes === 'string') return bytes;
  return new TextDecoder().decode(bytes);
}

/** Cherry 的 tool block content 是对象（或 JSON 串），取出查询词 */
function searchBlock(block) {
  let c = block.content;
  if (typeof c === 'string') {
    try { c = JSON.parse(c); } catch (_) { return null; }
  }
  if (!c || typeof c !== 'object') return null;
  const query = c.query || (Array.isArray(c.queries) ? c.queries[0] : '') || '';
  const raw = Array.isArray(c.results) ? c.results : (c.results && c.results.results) || [];
  const results = raw.slice(0, 8).map((r) => ({
    url: String(r.url || ''),
    title: String(r.title || ''),
    snippet: String(r.content || r.snippet || '').slice(0, 300),
    published_at: null,
    site_name: null,
  })).filter((r) => r.url);
  return { queries: query ? [String(query)] : [], results };
}

async function readFileBytes(zipReader, name) {
  if (!zipReader || !name) return null;
  for (const candidate of [`Data/Files/${name}`, `Data/${name}`, name]) {
    if (zipReader.has(candidate)) {
      try { return await zipReader.read(candidate); } catch (_) { /* ignore */ }
    }
  }
  return null;
}

async function convertCherry(dataBytes, zipReader) {
  const data = JSON.parse(decode(dataBytes));
  const idx = (data && data.indexedDB) || {};
  const topics = idx.topics || [];
  const blockMap = new Map();
  for (const b of idx.message_blocks || []) blockMap.set(b.id, b);

  const stats = { conversations: 0, messages: 0, attachments: 0, missing: 0, skipped: 0, merged: 0,
                  toolDropped: 0, citations: 0, errors: 0 };
  const sessions = [];
  const warnings = [];

  for (const topic of topics) {
    const msgs = (topic.messages || []).slice()
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    if (!msgs.length) { stats.skipped += 1; continue; }

    const firstUser = msgs.find((m) => m.role === 'user');
    const titleText = firstUser
      ? (firstUser.blocks || []).map((id) => blockMap.get(id))
        .filter((b) => b && b.type === 'main_text')
        .map((b) => String(b.content || '').trim()).join(' ')
      : '';
    const title = (titleText || '').replace(/\s+/g, ' ').slice(0, 30) || 'Cherry Studio 对话';

    const sb = new C_RKK.SessionBuilder(topic.id, title, false,
      msgs[0].createdAt || Date.now(), msgs[msgs.length - 1].createdAt || msgs[0].createdAt);

    for (const msg of msgs) {
      const at = msg.createdAt;
      const blist = (msg.blocks || []).map((id) => blockMap.get(id)).filter(Boolean);

      if (msg.role === 'user') {
        const text = blist.filter((b) => b.type === 'main_text')
          .map((b) => String(b.content || '')).join('\n\n');
        const attachments = [];
        for (const b of blist) {
          if (b.type !== 'file' && b.type !== 'image') continue;
          const f = b.file || {};
          const bytes = await readFileBytes(zipReader, f.name);
          if (bytes) stats.attachments += 1; else stats.missing += 1;
          attachments.push({
            id: f.id || b.id,
            name: f.origin_name || f.name || '附件',
            bytes,
            isImage: b.type === 'image' || String(f.ext || '').toLowerCase() === '.png',
            insertedAt: at,
          });
        }
        if (text.trim() || attachments.length) sb.user(text, attachments.length ? attachments : null, at);
      } else {
        const thinking = blist.filter((b) => b.type === 'thinking')
          .map((b) => String(b.content || '')).join('\n\n');
        const searches = [];
        for (const b of blist) {
          if (b.type !== 'tool') continue;
          if (String(b.toolName || '').toLowerCase().includes('search')) {
            const s = searchBlock(b);
            if (s) searches.push(C_RKK.F.toolSearch(s.queries, s.results));
            else stats.toolDropped += 1;
          } else {
            stats.toolDropped += 1;
          }
        }
        stats.citations += blist.filter((b) => b.type === 'citation').length;
        stats.errors += blist.filter((b) => b.type === 'error').length;
        const text = blist.filter((b) => b.type === 'main_text')
          .map((b) => String(b.content || '')).join('\n\n');
        sb.assistant(text, thinking, null, searches, at);
      }
    }

    const built = sb.build((id, why) => warnings.push(`${id.slice(0, 8)}: ${why}`));
    if (!built) { stats.skipped += 1; continue; }
    stats.merged += sb.merged;
    stats.conversations += 1;
    stats.messages += built.messages.length;
    sessions.push(built);
  }

  sessions.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
  return { sessions, stats, warnings, version: data && data.version, exportedAt: data && data.time };
}

function isCherryBackup(dataObj) {
  return !!(dataObj && typeof dataObj === 'object' && dataObj.indexedDB
    && Array.isArray(dataObj.indexedDB.topics));
}

if (typeof module !== 'undefined') module.exports = { convertCherry, isCherryBackup };
if (typeof globalThis !== 'undefined') globalThis.cherry = { convertCherry, isCherryBackup };
