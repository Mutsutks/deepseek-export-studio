'use strict';
/* Smoke test of the shipped single-file build: run dist/*.html's scripts in a
   browser-like VM and convert a fixture. Requires `node build.mjs` first. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { webcrypto } = require('crypto');
const { ZipReader } = require('../src/zipio.js');
const { verifyExport } = require('../src/merge.js');

const dist = path.join(__dirname, '..', 'dist', 'deepseek-export-studio.html');
if (!fs.existsSync(dist)) {
  console.error('dist build missing — run `node build.mjs` first');
  process.exit(1);
}

const html = fs.readFileSync(dist, 'utf8');
const scripts = [...html.matchAll(/<script>\n([\s\S]*?)\n<\/script>/g)].map((m) => m[1]);
assert(scripts.length >= 8, `expected inlined scripts, got ${scripts.length}`);
assert(!/src="http|href="http|@import/.test(html), 'build must not reference external resources');

const el = () => ({
  style: {}, classList: { add() {}, remove() {} }, hidden: false,
  appendChild() {}, querySelector: () => el(), addEventListener() {},
  set textContent(v) {}, get textContent() { return ''; }, set innerHTML(v) {},
  set onclick(v) {}, set disabled(v) {}, click() {}, append(...args) {},
});
const ctx = {
  console,
  TextEncoder, TextDecoder, Blob, Response,
  DecompressionStream, CompressionStream,
  crypto: webcrypto,
  URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
  setTimeout, clearTimeout,
  document: { getElementById: () => el(), createElement: () => el(), addEventListener: () => {}, querySelectorAll: () => [] },
  window: {}, navigator: { userAgent: 'node' },
};
ctx.globalThis = ctx;
vm.createContext(ctx);
for (const src of scripts) vm.runInContext(src, ctx, { filename: 'bundle.js' });

(async () => {
  const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'gemini-sample.md'));
  const res = await ctx.processFiles(
    [{ name: 'gemini-sample.md', bytes: new Uint8Array(fixture), mtimeMs: Date.UTC(2026, 11, 14) }],
    { mode: 'convert', output: 'zip' }, { log: () => {}, progress: () => {} });
  assert.strictEqual(res.report.sessions, 1, 'bundle converts one session');
  assert.strictEqual(res.report.verifyErrors.length, 0, 'bundle output verifies');
  const zr = new ZipReader(res.bytes);
  assert.deepStrictEqual(await verifyExport(zr), [], 'external verification agrees');
  console.log('bundle smoke test passed');
})().catch((e) => { console.error(e); process.exit(1); });
