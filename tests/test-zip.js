'use strict';
/* ZIP reader/writer round-trip: deflate, store, UTF-8 names, big entries. */
const assert = require('assert');
const { ZipWriter, ZipReader, crc32 } = require('../src/zipio.js');

(async () => {
  const enc = new TextEncoder();

  // crc32 sanity: "123456789" -> 0xCBF43926
  assert.strictEqual(crc32(enc.encode('123456789')).toString(16), 'cbf43926');

  const zw = new ZipWriter();
  const big = new Uint8Array(300 * 1024).fill(7);          // > 2 MB threshold is fine;
  const text = enc.encode('# 标题\n\n中文内容，带 emoji 🙂 和换行。');
  await zw.add('manifest.json', enc.encode('{"export_format_version":3}'));
  await zw.add('chat_sessions/例子/会话.json', text);
  await zw.add('chat_sessions/x_files/图 片.png', big, { compress: false });
  const bytes = zw.finish();

  const zr = new ZipReader(bytes);
  assert.deepStrictEqual(zr.names(), [
    'manifest.json',
    'chat_sessions/例子/会话.json',
    'chat_sessions/x_files/图 片.png',
  ], 'entry order preserved');

  assert.strictEqual(new TextDecoder().decode(await zr.read('manifest.json')),
    '{"export_format_version":3}');
  assert.strictEqual(new TextDecoder().decode(await zr.read('chat_sessions/例子/会话.json')),
    '# 标题\n\n中文内容，带 emoji 🙂 和换行。');

  const stored = zr.get('chat_sessions/x_files/图 片.png');
  assert.strictEqual(stored.method, 0, 'stored entries stay uncompressed');
  const back = await zr.read('chat_sessions/x_files/图 片.png');
  assert.strictEqual(back.length, big.length);
  assert.ok((stored.flags & 0x800) !== 0, 'UTF-8 flag set for non-ASCII names');

  console.log('zip tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
