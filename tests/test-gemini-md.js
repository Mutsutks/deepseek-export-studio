'use strict';
/* Gemini markdown parsing: bold markers, multi-line prompts, code fences, escaped separators. */
const assert = require('assert');
const { parseMarkdown } = require('../src/gemini.js');

const md = [
  '# **测试会话**',
  '',
  '[https\\://gemini.google.com/app/abc123](https://gemini.google.com/app/abc123)',
  '',
  '**用户提示词：** 第一问',
  '多行提示词的续行',
  '',
  '回答： 第一答，内含代码块：',
  '',
  '```js',
  'const a = 1;',
  '---',
  'const b = 2;',
  '```',
  '',
  '\\---',
  '',
  '用户提示词： 第二问',
  '',
  '回答： 第二答 **加粗** 和 \\*字面星号\\* <FollowUp label="x" query="y"/>',
  '',
  '---',
  '',
  '用户提示词： 第三问',
  '回答： 第三答',
].join('\n');

const { session, turns, title } = parseMarkdown(md, { name: 'variant.md', mtimeMs: Date.UTC(2026, 11, 14) });
assert(session, 'session built');
assert.strictEqual(turns, 3, `turns=${turns}`);
assert.strictEqual(session.messages.length, 6, `messages=${session.messages.length}`);
assert.strictEqual(title, '测试会话');
assert.strictEqual(session.messages[0].role, 'USER');
assert.strictEqual(session.messages[1].role, 'ASSISTANT');

const text = (i) => session.messages[i].fragments.map((f) => f.content || '').join('');
assert(text(0).includes('第一问') && text(0).includes('多行提示词的续行'), 'multi-line prompt');
assert(text(1).includes('---'), 'code fence keeps ---');
assert(text(1).includes('const b = 2;'), 'code fence content kept');
assert(text(3).includes('字面星号'), 'escaped asterisk unescaped');
assert(!text(3).includes('FollowUp'), 'FollowUp stripped');
assert(text(3).includes('**加粗**'), 'bold markdown preserved');
assert(text(5).includes('第三答'), 'third answer');

// 没有对话标记的文档应明确拒绝
assert.throws(() => parseMarkdown('# 只是文章\n\n正文。', { name: 'doc.md' }), /没有找到 Gemini 对话标记/);

console.log('gemini md tests passed', { turns, messages: session.messages.length });
