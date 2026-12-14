/* mdout.js — 把会话渲染成便于阅读的 Markdown。
 * 用于「格式转换」的第二种输出模式：不打包 zip，直接给一份能读的 .md。
 */
'use strict';

function fragText(f) {
  if (!f) return '';
  if (f.type === 'REQUEST' || f.type === 'RESPONSE' || f.type === 'TEMPLATE_RESPONSE') {
    return (f.content || '').trim();
  }
  return '';
}

function typeLabel(role) {
  return role === 'USER' ? '用户' : '助手';
}

function fileNameOf(rec) {
  return rec.file_name || rec.name || '附件';
}

function sessionToMarkdown(sess, opts = {}) {
  const out = [];
  out.push(`# ${(sess.title || '未命名会话').trim()}`);
  out.push('');

  const when = (sess.inserted_at || '').slice(0, 16).replace('T', ' ');
  const bits = [`${(sess.messages || []).length} 条消息`];
  if (when) bits.push(when);
  if (opts.source) bits.push(opts.source);
  out.push(`> ${bits.join(' · ')}`);
  out.push('');

  for (const m of sess.messages || []) {
    out.push(`## ${typeLabel(m.role)}`);
    out.push('');
    let body = '';
    for (const f of m.fragments || []) {
      if (f.type === 'FILE') {
        for (const r of f.files || []) out.push(`📎 ${fileNameOf(r)}`);
        if ((f.files || []).length) out.push('');
        continue;
      }
      const text = fragText(f);
      if (text) { body += (body ? '\n\n' : '') + text; continue; }

      if (f.type === 'THINK' && (f.content || '').trim()) {
        out.push('<details><summary>思考过程</summary>');
        out.push('');
        out.push(f.content.trim());
        out.push('');
        out.push('</details>');
        out.push('');
      } else if (f.type === 'TOOL_SEARCH') {
        const q = (f.queries || []).filter(Boolean).join('、');
        if (q) { out.push(`> 🔍 搜索：${q}`); out.push(''); }
      }
    }
    if (body) { out.push(body); out.push(''); }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

function sessionsToMarkdown(sessions, opts = {}) {
  const parts = sessions.map((s, i) => sessionToMarkdown(s, {
    source: opts.sources && opts.sources[i],
  }));
  const head = opts.header ? opts.header.trim() + '\n\n' : '';
  return head + parts.join('\n---\n\n');
}

if (typeof module !== 'undefined') module.exports = { sessionToMarkdown, sessionsToMarkdown };
if (typeof globalThis !== 'undefined') globalThis.mdout = { sessionToMarkdown, sessionsToMarkdown };
