/* ui.js — DOM glue only. Two independent panels: 转换 (convert) / 合并 (merge). */
'use strict';

const PANELS = {
  convert: { mode: 'convert', prefix: 'c', files: [], busy: false, result: null },
  merge: { mode: 'merge', prefix: 'm', files: [], busy: false, result: null },
};

const $id = (id) => document.getElementById(id);
const fmt = (n) => (n || 0).toLocaleString('zh-CN');

function P(panel, name) { return $id(`${panel.prefix}-${name}`); }

function log(panel, line, cls) {
  const box = P(panel, 'log');
  const el = document.createElement('div');
  el.className = 'log-line' + (cls ? ' ' + cls : '');
  el.textContent = line;
  box.appendChild(el);
  box.scrollTop = box.scrollHeight;
}

function progress(panel, done, total) {
  const fill = P(panel, 'fill');
  if (!total) { fill.style.width = '30%'; return; }
  fill.style.width = Math.min(100, Math.round((done / total) * 100)) + '%';
}

function renderFiles(panel) {
  const box = P(panel, 'files');
  box.innerHTML = '';
  panel.files.forEach((f, i) => {
    const row = document.createElement('div');
    row.className = 'file-row';
    const name = document.createElement('span');
    name.className = 'fname';
    name.textContent = f.name;
    const size = document.createElement('span');
    size.className = 'fsize';
    size.textContent = (f.bytes.length / 1e6).toFixed(1) + ' MB';
    const del = document.createElement('button');
    del.className = 'ghost small';
    del.textContent = '移除';
    del.onclick = () => { panel.files.splice(i, 1); renderFiles(panel); };
    row.append(name, size, del);
    box.appendChild(row);
  });
  P(panel, 'start').disabled = panel.busy || panel.files.length === 0;
  P(panel, 'clear').disabled = panel.busy || panel.files.length === 0;
}

async function addFiles(panel, fileList) {
  for (const f of fileList) {
    if (!/\.(zip|md|markdown|txt|docx)$/i.test(f.name)) {
      log(panel, `跳过不支持的文件：${f.name}（支持 .zip / .md / .docx）`, 'warn');
      continue;
    }
    const bytes = new Uint8Array(await f.arrayBuffer());
    panel.files.push({ name: f.name, bytes, mtimeMs: f.lastModified || Date.now() });
    log(panel, `已加入：${f.name}（${(bytes.length / 1e6).toFixed(1)} MB）`);
  }
  renderFiles(panel);
}

function optionsFor(panel) {
  if (panel.mode === 'convert') return { mode: 'convert', output: $id('c-output').value };
  return {
    mode: 'merge',
    key: $id('m-key').value,
    prefer: $id('m-prefer').value,
    withAttachments: $id('m-attachments').checked,
  };
}

function showResult(panel, res) {
  const r = res.report;
  const isMd = res.ext === 'md';
  const card = P(panel, 'result');
  card.hidden = false;
  P(panel, 'sessions').textContent = fmt(r.sessions);
  P(panel, 'messages').textContent = fmt(r.messages);
  P(panel, 'attachments').textContent = fmt(r.attachments);
  P(panel, 'size').textContent = isMd
    ? (res.bytes.length / 1024).toFixed(0) + ' KB'
    : (res.bytes.length / 1e6).toFixed(1) + ' MB';
  if (panel.mode === 'merge') {
    P(panel, 'dropped').textContent = fmt(r.droppedId + r.droppedContent);
  }

  const badge = P(panel, 'verify');
  if (isMd) {
    badge.className = 'badge ok';
    badge.textContent = `Markdown · ${fmt(r.lines || 0)} 行`;
  } else if (r.verifyErrors.length) {
    badge.className = 'badge bad';
    badge.textContent = `校验未通过（${r.verifyErrors.length}）`;
    r.verifyErrors.slice(0, 10).forEach((e) => log(panel, '✗ ' + e, 'bad'));
  } else {
    badge.className = 'badge ok';
    badge.textContent = '结构校验通过';
  }

  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
  const prefix = panel.mode === 'convert' ? 'deepseek_export' : 'deepseek_union';
  const link = P(panel, 'download');
  link.href = URL.createObjectURL(new Blob([res.bytes], { type: res.mime || 'application/zip' }));
  link.download = res.suggestedName || `${prefix}_${stamp}.${res.ext || 'zip'}`;
  link.textContent = isMd ? '下载 Markdown' : '下载 ZIP';

  if (panel.mode === 'convert') {
    P(panel, 'hint').textContent = isMd
      ? '用任意 Markdown 编辑器（Obsidian / Typora / VS Code）打开即可阅读。'
      : '到 chat-demo 的「导入历史对话」选择这个 zip。';
  }
}

async function run(panel) {
  if (panel.busy || !panel.files.length) return;
  panel.busy = true;
  P(panel, 'start').disabled = true;
  P(panel, 'clear').disabled = true;
  P(panel, 'result').hidden = true;
  P(panel, 'log').innerHTML = '';
  P(panel, 'log').classList.add('on');
  P(panel, 'bar').classList.add('on');
  progress(panel, 0, 0);

  try {
    const res = await processFiles(panel.files, optionsFor(panel), {
      log: (line, cls) => log(panel, line, cls),
      progress: (d, t) => progress(panel, d, t),
    });
    progress(panel, 1, 1);
    showResult(panel, res);
    log(panel, panel.mode === 'convert' ? '转换完成，可以下载了' : '合并完成，可以下载了', 'ok');
  } catch (e) {
    console.error(e);
    log(panel, '处理失败：' + (e && e.message ? e.message : e), 'bad');
    P(panel, 'result').hidden = true;
  } finally {
    panel.busy = false;
    renderFiles(panel);
  }
}

function wireDrop(panel) {
  const drop = P(panel, 'drop');
  const input = P(panel, 'input');
  drop.addEventListener('click', () => input.click());
  input.addEventListener('change', () => { addFiles(panel, input.files); input.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => {
    e.preventDefault(); drop.classList.add('over');
  }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => {
    e.preventDefault(); drop.classList.remove('over');
  }));
  drop.addEventListener('drop', (e) => {
    if (e.dataTransfer && e.dataTransfer.files) addFiles(panel, e.dataTransfer.files);
  });
  P(panel, 'start').onclick = () => run(panel);
  P(panel, 'clear').onclick = () => {
    panel.files = [];
    renderFiles(panel);
    P(panel, 'log').innerHTML = '';
    P(panel, 'result').hidden = true;
  };
  renderFiles(panel);
}

function switchTab(name) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  $id('panel-convert').classList.toggle('hidden', name !== 'convert');
  $id('panel-merge').classList.toggle('hidden', name !== 'merge');
}

function init() {
  document.querySelectorAll('.tab').forEach((t) => {
    t.addEventListener('click', () => switchTab(t.dataset.tab));
  });
  wireDrop(PANELS.convert);
  wireDrop(PANELS.merge);
  switchTab('convert');
}

document.addEventListener('DOMContentLoaded', init);
