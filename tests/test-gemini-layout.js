'use strict';
/* Layout restoration: insert line breaks before headings/lists/quotes/rules,
   never change the text itself, never touch code fences. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { parseMarkdown, restoreLayout } = require('../src/gemini.js');

const squeeze = (s) => s.replace(/\s+/g, '');

const flat = '这是一段结论。 　--- 　### 方案 A：规则怪谈  > **核心卖点：主体性守恒**  ' +
  '* **力量体系：** 没有传统魔力。 * **核心机制：** 小死与大死。 1. 第一步 2. 第二步';
const out = restoreLayout(flat);
assert(out.includes('\n---\n'), 'rule became its own line');
assert(/^### 方案 A/m.test(out), 'heading at line start');
assert(/^> \*\*核心卖点/m.test(out), 'blockquote at line start');
assert(/^\* \*\*力量体系/m.test(out), 'bullet at line start');
assert(/^1\. 第一步/m.test(out), 'ordered list at line start');
assert.strictEqual(squeeze(out), squeeze(flat), 'no text lost or added');

const code = '说明：```js\nconst a = 1; // --- 不是分隔\nconst b = 2;\n``` 结束';
assert.strictEqual(restoreLayout(code), code, 'code fence untouched');

const fixture = path.join(__dirname, 'fixtures', 'gemini-sample.md');
const { session } = parseMarkdown(fs.readFileSync(fixture, 'utf8'), { name: 'layout.md', mtimeMs: Date.now() });
const answers = session.messages.filter((m) => m.role === 'ASSISTANT')
  .map((m) => m.fragments.map((f) => f.content || '').join(''));
const lines = answers.reduce((a, t) => a + t.split('\n').length, 0);
const headings = answers.reduce((a, t) => a + (t.match(/^#{2,4} /gm) || []).length, 0);
const bullets = answers.reduce((a, t) => a + (t.match(/^[-*•] /gm) || []).length, 0);
assert(lines >= 12, `answers should span several lines, got ${lines}`);
assert(headings >= 2, `headings at line starts: ${headings}`);
assert(bullets >= 2, `bullets at line starts: ${bullets}`);

console.log('layout tests passed', { lines, headings, bullets });
