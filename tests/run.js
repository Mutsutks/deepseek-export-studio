#!/usr/bin/env node
/** Run every tests/test-*.js in a child process; fail fast summary at the end. */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const dir = __dirname;
const files = fs.readdirSync(dir).filter((f) => /^test-.*\.js$/.test(f)).sort();

const results = [];
for (const f of files) {
  process.stdout.write(`\n▶ ${f}\n`);
  const r = spawnSync(process.execPath, [path.join(dir, f)], { stdio: 'inherit' });
  results.push({ file: f, ok: r.status === 0 });
}

const failed = results.filter((r) => !r.ok);
console.log('\n' + '─'.repeat(52));
for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.file}`);
console.log(`\n${results.length - failed.length}/${results.length} test files passed`);
process.exit(failed.length ? 1 : 0);
