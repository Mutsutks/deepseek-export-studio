'use strict';
/* Union/dedupe: same id, same content under a different id, and a unique session. */
const assert = require('assert');
const { SessionBuilder, writeExport } = require('../src/rkkconv.js');
const { ZipReader } = require('../src/zipio.js');
const { scanInputs, selectUnique, writeUnion, verifyExport } = require('../src/merge.js');

const enc = new TextEncoder();

function build(id, title, turns, attach) {
  const b = new SessionBuilder(id, title, false, '2026-06-01T09:00:00.000Z', '2026-06-02T09:00:00.000Z');
  turns.forEach((t, i) => {
    const at = `2026-06-0${i + 1}T09:00:00.000Z`;
    const files = attach
      ? [{ id: `f${i}`, name: 'a.txt', bytes: enc.encode('payload'), isImage: false, insertedAt: at }]
      : null;
    b.user(`${t} [q]`, files, at);
    b.assistant(`${t} [a]`, '', null, [], `2026-06-0${i + 1}T09:00:10.000Z`);
  });
  return b.build();
}

(async () => {
  const X = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
  const Y = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
  const Z = 'cccccccc-3333-4333-8333-cccccccccccc';

  const a = await writeExport([build(X, 'X', ['alpha'], true)]);
  const b = await writeExport([build(X, 'X', ['alpha']), build(Y, 'Y', ['alpha']), build(Z, 'Z', ['beta'])]);

  const readers = {
    'a.zip': new ZipReader(a.bytes),
    'b.zip': new ZipReader(b.bytes),
  };
  const list = [{ name: 'a.zip', reader: readers['a.zip'] }, { name: 'b.zip', reader: readers['b.zip'] }];
  const metas = await scanInputs(list);
  assert.strictEqual(metas.length, 4, 'four sessions scanned');

  const selByContent = selectUnique(metas, 'content', 'longest');
  assert.strictEqual(selByContent.winners.length, 2, 'content key merges X+X and X/Y');
  assert.deepStrictEqual([selByContent.droppedId, selByContent.droppedContent], [1, 1]);

  const selById = selectUnique(metas, 'id', 'longest');
  assert.strictEqual(selById.winners.length, 3, 'id key keeps X, Y, Z');

  const union = await writeUnion(selByContent.winners, new Map(Object.entries(readers)),
    { withAttachments: true });
  const zr = new ZipReader(union.bytes);
  const errs = await verifyExport(zr);
  assert.deepStrictEqual(errs, [], 'union archive passes verification');
  assert.strictEqual(union.index.length, 2);
  assert.strictEqual(union.attachments, 1, 'attachment copied once');
  const att = zr.names().filter((n) => n.includes('_files/'));
  assert.strictEqual(att.length, 1);
  assert.strictEqual(new TextDecoder().decode(await zr.read(att[0])), 'payload');

  // idempotency: union of the union is the same
  const again = await writeUnion(
    selectUnique(await scanInputs([{ name: 'u.zip', reader: zr }]), 'content', 'longest').winners,
    new Map([['u.zip', zr]]), { withAttachments: true });
  assert.strictEqual(again.index.length, 2, 'idempotent');

  console.log('merge tests passed', { sessions: union.index.length, attachments: union.attachments });
})().catch((e) => { console.error(e); process.exit(1); });
