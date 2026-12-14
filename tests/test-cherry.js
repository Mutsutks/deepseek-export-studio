'use strict';
/* Cherry Studio backup (data.json) -> DeepSeek sessions. */
const assert = require('assert');
const { ZipWriter, ZipReader } = require('../src/zipio.js');
require('../src/rkkconv.js');
const { convertCherry } = require('../src/cherry.js');
const { verifyExport } = require('../src/merge.js');
const { writeExport } = require('../src/rkkconv.js');

const enc = new TextEncoder();

function cherryData() {
  return {
    version: 5,
    time: Date.now(),
    indexedDB: {
      topics: [
        {
          id: 'topic-1',
          messages: [
            { id: 'm1', role: 'user', blocks: ['b1', 'b2'], createdAt: '2026-05-01T10:00:00.000Z' },
            { id: 'm2', role: 'assistant', blocks: ['b3', 'b4', 'b5'], createdAt: '2026-05-01T10:00:05.000Z' },
          ],
        },
        {
          id: 'topic-2',
          messages: [
            { id: 'm3', role: 'user', blocks: ['b6'], createdAt: '2026-05-02T08:00:00.000Z' },
            { id: 'm4', role: 'assistant', blocks: ['b7'], createdAt: '2026-05-02T08:00:03.000Z' },
          ],
        },
      ],
      message_blocks: [
        { id: 'b1', messageId: 'm1', type: 'main_text', content: '帮我总结这份文档' },
        { id: 'b2', messageId: 'm1', type: 'image', file: { id: 'f1', origin_name: 'pic.png', name: 'f1.png', ext: '.png' } },
        { id: 'b3', messageId: 'm2', type: 'thinking', content: '先看文档结构' },
        {
          id: 'b4', messageId: 'm2', type: 'tool', toolName: 'builtin_web_search',
          content: { query: 'summarize doc', results: [{ title: 'T', url: 'https://example.com', content: 'S' }] },
        },
        { id: 'b5', messageId: 'm2', type: 'main_text', content: '这是总结。' },
        { id: 'b6', messageId: 'm3', type: 'main_text', content: '第二段对话' },
        { id: 'b7', messageId: 'm4', type: 'main_text', content: '第二段回答' },
      ],
      files: [],
    },
  };
}

(async () => {
  const zw = new ZipWriter();
  await zw.add('data.json', enc.encode(JSON.stringify(cherryData())));
  const bytes = zw.finish();

  const zr = new ZipReader(bytes);
  const { sessions, stats } = await convertCherry(await zr.read('data.json'), zr);

  assert.strictEqual(sessions.length, 2, 'two topics converted');
  assert.strictEqual(stats.messages, 4, 'four messages total');
  const first = sessions.find((s) => s.id === 'topic-1');
  assert(first, 'topic-1 present');
  assert.strictEqual(first.title, '帮我总结这份文档', 'title from first user text');
  const frags = first.messages.flatMap((m) => m.fragments);
  const kinds = frags.map((f) => f.type);
  assert(kinds.includes('THINK'), 'thinking block mapped');
  const search = frags.find((f) => f.type === 'TOOL_SEARCH');
  assert(search && search.results.length === 1 && search.results[0].url === 'https://example.com', 'search mapped');
  const fileFrag = frags.find((f) => f.type === 'FILE');
  assert(fileFrag && fileFrag.files[0].name === 'pic.png', 'attachment name kept');
  assert.strictEqual(fileFrag.files[0].bytes, null, 'no bytes (not in backup)');

  const out = await writeExport(sessions);
  const errs = await verifyExport(new ZipReader(out.bytes));
  assert.deepStrictEqual(errs, [], 'cherry conversion passes verification');

  console.log('cherry tests passed', { sessions: sessions.length, messages: stats.messages });
})().catch((e) => { console.error(e); process.exit(1); });
