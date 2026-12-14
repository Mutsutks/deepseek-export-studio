'use strict';
/* Gemini UI components (ElicitationsGroup / Elicitation / FollowUp) must be stripped,
   both in their escaped (\<Tag ...\>) and raw forms. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { parseMarkdown, unescapeMd } = require('../src/gemini.js');

const cases = [
  '正文。 \\<ElicitationsGroup message="继续吗？"\\> \\<Elicitation label="A" query="q1"/\\> \\</ElicitationsGroup\\>',
  '正文。 <ElicitationsGroup message="继续吗？"> <Elicitation label="A" query="q1"/> </ElicitationsGroup>',
  '正文。 \\<FollowUp label="看看" query="yyy"/\\>',
];
for (const c of cases) {
  const out = unescapeMd(c);
  assert(out.startsWith('正文。'), 'text kept: ' + JSON.stringify(out));
  for (const bad of ['Elicitation', 'ElicitationsGroup', 'FollowUp', 'query=', 'label=']) {
    assert(!out.includes(bad), `leftover ${bad}: ${JSON.stringify(out)}`);
  }
}

const fixture = path.join(__dirname, 'fixtures', 'gemini-sample.md');
const { session, turns } = parseMarkdown(fs.readFileSync(fixture, 'utf8'), { name: 'sample.md', mtimeMs: Date.now() });
assert.strictEqual(turns, 3, `turns=${turns}`);
assert.strictEqual(session.messages.length, 6);
const all = session.messages.map((m) => m.fragments.map((f) => f.content || '').join('\n')).join('\n');
assert(!/Elicitation|FollowUp/.test(all), 'no UI tags left in messages');
for (const m of session.messages) {
  const t = m.fragments.map((f) => f.content || '').join('').trim();
  assert(!t.endsWith('>'), 'message should not end with a tag');
}

console.log('UI tag tests passed');
