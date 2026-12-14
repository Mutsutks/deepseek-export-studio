'use strict';
/* End-to-end through pipeline.processFiles: gemini md + cherry backup -> zip / md / union. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
require('../src/zipio.js');
require('../src/sqlite.js');
require('../src/rkkconv.js');
require('../src/merge.js');
require('../src/gemini.js');
require('../src/cherry.js');
require('../src/mdout.js');
const { processFiles } = require('../src/pipeline.js');
const { ZipWriter, ZipReader } = require('../src/zipio.js');
const { verifyExport } = require('../src/merge.js');

const enc = new TextEncoder();
const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'gemini-sample.md'));

async function cherryZip() {
  const data = {
    version: 5, time: Date.now(),
    indexedDB: {
      topics: [{
        id: 'topic-e2e',
        messages: [
          { id: 'm1', role: 'user', blocks: ['b1'], createdAt: '2026-05-03T10:00:00.000Z' },
          { id: 'm2', role: 'assistant', blocks: ['b2'], createdAt: '2026-05-03T10:00:04.000Z' },
        ],
      }],
      message_blocks: [
        { id: 'b1', messageId: 'm1', type: 'main_text', content: 'Cherry 的问题' },
        { id: 'b2', messageId: 'm2', type: 'main_text', content: 'Cherry 的回答' },
      ],
      files: [],
    },
  };
  const zw = new ZipWriter();
  await zw.add('data.json', enc.encode(JSON.stringify(data)));
  return zw.finish();
}

(async () => {
  const files = [
    { name: 'gemini-sample.md', bytes: new Uint8Array(fixture), mtimeMs: Date.UTC(2026, 11, 14) },
    { name: 'cherry.zip', bytes: await cherryZip(), mtimeMs: Date.UTC(2026, 11, 14) },
  ];

  // 1) convert -> zip
  const zipOut = await processFiles(files, { mode: 'convert', output: 'zip' }, {});
  assert.strictEqual(zipOut.report.sessions, 2, `sessions=${zipOut.report.sessions}`);
  assert.strictEqual(zipOut.report.messages, 8, `messages=${zipOut.report.messages}`);
  const zr = new ZipReader(zipOut.bytes);
  assert.deepStrictEqual(await verifyExport(zr), [], 'converted zip verifies');
  assert.strictEqual(zr.names()[0], 'manifest.json', 'manifest first');

  // 2) convert -> markdown
  const mdOut = await processFiles(files, { mode: 'convert', output: 'md' }, {});
  const md = new TextDecoder().decode(mdOut.bytes);
  assert.strictEqual(mdOut.ext, 'md');
  assert(md.startsWith('# 导出合集'), 'multi-session md starts with a header');
  assert(md.includes('## 用户') && md.includes('## 助手'), 'role headings present');
  assert(/^\s*\* \*\*约束一/m.test(md), 'layout restored in md output');
  assert(!md.includes('Elicitation'), 'UI tags stripped');
  assert(md.includes('Cherry 的回答'), 'cherry content present');

  // 3) merge the same zip twice -> dedupe by id
  const mergeOut = await processFiles(
    [{ name: 'converted.zip', bytes: zipOut.bytes }, { name: 'converted-copy.zip', bytes: zipOut.bytes }],
    { mode: 'merge', key: 'content', prefer: 'longest' }, {});
  assert.strictEqual(mergeOut.report.sessions, 2, 'dedupe keeps 2 sessions');
  assert.strictEqual(mergeOut.report.droppedId, 2, `dropped=${mergeOut.report.droppedId}`);

  console.log('pipeline e2e tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
