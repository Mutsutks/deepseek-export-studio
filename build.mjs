#!/usr/bin/env node
/**
 * build.mjs — inline src/*.js into a single self-contained HTML.
 *
 * Output: dist/deepseek-export-studio.html  (the file users double-click)
 * Also:   .tmp/bundle-check.js              (concatenation, for a global-scope syntax check)
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

let html = read('index.html');
const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
if (!scripts.length) throw new Error('no <script src> tags found in index.html');

let combined = '';
for (const src of scripts) {
  const code = read(src);
  if (/<\/script>/i.test(code)) throw new Error(`${src} contains </script> and cannot be inlined`);
  combined += `\n/* ==== ${src} ==== */\n${code}\n`;
  html = html.replace(`<script src="${src}"></script>`, () => `<script>\n${code}\n</script>`);
}

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.mkdirSync(path.join(root, '.tmp'), { recursive: true });

const out = path.join(root, 'dist', 'deepseek-export-studio.html');
fs.writeFileSync(out, html, 'utf8');

const checkFile = path.join(root, '.tmp', 'bundle-check.js');
fs.writeFileSync(checkFile, combined, 'utf8');
execFileSync(process.execPath, ['--check', checkFile], { stdio: 'inherit' });

const kb = (fs.statSync(out).size / 1024).toFixed(1);
console.log(`built dist/deepseek-export-studio.html (${kb} KB, ${scripts.length} scripts inlined)`);
