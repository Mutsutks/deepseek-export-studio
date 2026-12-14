/* pipeline.js — the whole flow, independent of the DOM.
 * files: [{ name, bytes: Uint8Array }]
 * returns { bytes, report }
 */
'use strict';

const ZIP = (typeof globalThis !== 'undefined' && globalThis.zipio)
  ? globalThis.zipio
  : (typeof require !== 'undefined' ? require('./zipio.js') : null);
const RKK = (typeof globalThis !== 'undefined' && globalThis.rkk)
  ? globalThis.rkk
  : (typeof require !== 'undefined' ? require('./rkkconv.js') : null);
const MERGE = (typeof globalThis !== 'undefined' && globalThis.dsmerge)
  ? globalThis.dsmerge
  : (typeof require !== 'undefined' ? require('./merge.js') : null);
const GEMINI = (typeof globalThis !== 'undefined' && globalThis.gemini)
  ? globalThis.gemini
  : (typeof require !== 'undefined' ? require('./gemini.js') : null);
const CHERRY = (typeof globalThis !== 'undefined' && globalThis.cherry)
  ? globalThis.cherry
  : (typeof require !== 'undefined' ? require('./cherry.js') : null);
const MD = (typeof globalThis !== 'undefined' && globalThis.mdout)
  ? globalThis.mdout
  : (typeof require !== 'undefined' ? require('./mdout.js') : null);

function safeFileName(title, fallback) {
  const s = String(title || '').replace(/[\\/:*?"<>|\u0000]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60);
  return s || fallback;
}

/* Gemini 导出（.md / .docx）→ 内存里的 DeepSeek 导出 reader */
async function geminiReader(f, log) {
  const { session, turns } = await GEMINI.parseGeminiFile(f, { mtimeMs: f.mtimeMs || Date.now() });
  if (!session) throw new Error(`${f.name}: 没解析出对话内容（检查是否为 Gemini 导出格式）`);
  log(`识别为 Gemini 导出：${f.name}（${session.messages.length} 条消息）`);
  const built = await RKK.writeExport([session]);
  return { name: `${f.name} → 转换结果`, reader: new ZIP.ZipReader(built.bytes), kind: 'converted' };
}

/* 仅转换：把 RikkaHub 备份 / Gemini md 变成 DeepSeek 导出（或可读 Markdown），不做去重 */
async function convertOnly(files, opts, hooks) {
  const log = hooks.log || (() => {});
  const progress = hooks.progress || (() => {});
  const output = opts.output === 'md' ? 'md' : 'zip';
  const report = { inputs: [], converted: 0, sessions: 0, messages: 0, attachments: 0,
                   verifyErrors: [], output };
  const sessions = [];
  const sources = [];

  for (const f of files) {
    const lower = String(f.name || '').toLowerCase();
    if (/\.(md|markdown|txt|docx)$/.test(lower)) {
      const { session } = await GEMINI.parseGeminiFile(f, { mtimeMs: f.mtimeMs || Date.now() });
      if (!session) throw new Error(`${f.name}: 没解析出对话内容（检查是否为 Gemini 导出格式）`);
      log(`Gemini 导出：${f.name}（${session.messages.length} 条消息）`);
      sessions.push(session);
      sources.push(f.name);
      report.inputs.push({ name: f.name, kind: 'Gemini 导出', sessions: 1 });
      report.converted += 1;
      continue;
    }
    let reader;
    try { reader = new ZIP.ZipReader(f.bytes); } catch (e) {
      throw new Error(`${f.name}: 无法识别（既不是 ZIP，也不是 Gemini 的 .md/.docx）`);
    }
    if (reader.has('rikka_hub.db')) {
      const { sessions: s, stats, warnings } = await RKK.convertRikka(await reader.read('rikka_hub.db'), reader);
      warnings.slice(0, 5).forEach((w) => log('  ⚠ ' + w, 'warn'));
      log(`RikkaHub 备份：${f.name}（${stats.conversations} 会话 / ${stats.messages} 消息 / ${stats.attachments} 附件）`);
      sessions.push(...s);
      s.forEach(() => sources.push(f.name));
      report.inputs.push({ name: f.name, kind: 'RikkaHub 备份', sessions: stats.conversations });
      report.converted += 1;
      continue;
    }
    if (reader.has('data.json')) {
      const { sessions: s, stats, warnings } = await CHERRY.convertCherry(await reader.read('data.json'), reader);
      warnings.slice(0, 5).forEach((w) => log('  ⚠ ' + w, 'warn'));
      log(`Cherry Studio 备份：${f.name}（${stats.conversations} 会话 / ${stats.messages} 消息 / 附件 ${stats.attachments}` +
          `${stats.missing ? ` / 缺 ${stats.missing}` : ''}）`);
      sessions.push(...s);
      s.forEach(() => sources.push(f.name));
      report.inputs.push({ name: f.name, kind: 'Cherry Studio 备份', sessions: stats.conversations });
      report.converted += 1;
      continue;
    }
    if (reader.has('manifest.json')) {
      log(`跳过 ${f.name}：已经是 DeepSeek 导出，无需转换（请用「合并去重」）`, 'warn');
      report.inputs.push({ name: f.name, kind: '已跳过（已是导出格式）', sessions: 0 });
      continue;
    }
    throw new Error(`${f.name}: 无法识别`);
  }

  if (!sessions.length) throw new Error('没有可转换的内容');
  report.sessions = sessions.length;
  report.messages = sessions.reduce((a, s) => a + s.messages.length, 0);
  report.attachments = sessions.reduce((a, s) => a + s.messages.reduce((b, m) => b
    + (m.fragments || []).filter((x) => x.type === 'FILE')
      .reduce((c, x) => c + (x.files || []).filter((y) => y.bytes).length, 0), 0), 0);

  // ── 输出模式二：可读 Markdown
  if (output === 'md') {
    log(`生成 Markdown：${sessions.length} 个会话…`);
    let header = '';
    if (sessions.length > 1) {
      const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
      header = [
        '# 导出合集', '',
        `> ${sessions.length} 个会话 · ${now}`, '',
        '**目录**', '',
        ...sessions.map((s, i) => `- ${i + 1}. ${(s.title || '未命名会话').trim()}`),
      ].join('\n');
    }
    const md = MD.sessionsToMarkdown(sessions, { sources, header });
    const bytes = new TextEncoder().encode(md);
    report.lines = md.split('\n').length;
    report.verifyErrors = [];
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
    const name = sessions.length === 1
      ? `${safeFileName(sessions[0].title, 'conversation')}.md`
      : `deepseek_export_${stamp}.md`;
    log(`已生成 ${name}（${report.lines} 行 / ${(bytes.length / 1024).toFixed(0)} KB）`);
    return { bytes, report, mime: 'text/markdown;charset=utf-8', ext: 'md', suggestedName: name };
  }

  log(`打包 DeepSeek 导出：${sessions.length} 个会话…`);
  const built = await RKK.writeExport(sessions, { onProgress: (i, t) => progress(i, t) });
  const bytes = built.bytes;

  const outReader = new ZIP.ZipReader(bytes);
  report.verifyErrors = await MERGE.verifyExport(outReader);
  log(report.verifyErrors.length
    ? `校验：发现 ${report.verifyErrors.length} 个问题`
    : '校验：通过（导入器的结构检查全部满足）');
  return { bytes, report };
}

async function processFiles(files, opts = {}, hooks = {}) {
  const mode = opts.mode || (opts.merge === false ? 'convert' : 'merge');
  if (mode === 'convert') return convertOnly(files, opts, hooks);

  const log = hooks.log || (() => {});
  const progress = hooks.progress || (() => {});
  const key = opts.key || 'content';
  const prefer = opts.prefer || 'longest';
  const withAttachments = opts.withAttachments !== false;
  const wantMerge = opts.merge !== false;

  const report = { inputs: [], converted: 0, sessions: 0, messages: 0, attachments: 0,
                   droppedId: 0, droppedContent: 0, verifyErrors: [] };
  const readers = [];

  for (const f of files) {
    const lower = String(f.name || '').toLowerCase();
    if (/\.(md|markdown|txt)$/.test(lower) || /\.docx$/.test(lower)) {
      const built = await geminiReader(f, log);
      readers.push(built);
      report.converted += 1;
      report.inputs.push({ name: f.name, kind: 'Gemini 导出', sessions: 1 });
      continue;
    }

    let reader;
    try { reader = new ZIP.ZipReader(f.bytes); } catch (e) {
      throw new Error(`${f.name}: 不是有效的 ZIP（${e.message}）`);
    }
    if (reader.has('rikka_hub.db')) {
      log(`识别为 RikkaHub 备份：${f.name}`);
      const dbBytes = await reader.read('rikka_hub.db');
      const { sessions, stats, warnings } = await RKK.convertRikka(dbBytes, reader);
      log(`  转换中：${stats.conversations} 个会话、${stats.messages} 条消息、${stats.attachments} 个附件` +
          (warnings.length ? `（${warnings.length} 条提示）` : ''));
      warnings.slice(0, 5).forEach((w) => log('  ⚠ ' + w));
      const built = await RKK.writeExport(sessions);
      readers.push({ name: `${f.name} → 转换结果`, reader: new ZIP.ZipReader(built.bytes), kind: 'converted' });
      report.converted += 1;
      report.inputs.push({ name: f.name, kind: 'RikkaHub 备份', sessions: stats.conversations });
    } else if (reader.has('data.json')) {
      log(`识别为 Cherry Studio 备份：${f.name}`);
      const { sessions, stats, warnings } = await CHERRY.convertCherry(await reader.read('data.json'), reader);
      log(`  转换中：${stats.conversations} 个会话、${stats.messages} 条消息、附件 ${stats.attachments}` +
          (stats.missing ? `（${stats.missing} 个附件不在备份里）` : ''));
      warnings.slice(0, 5).forEach((w) => log('  ⚠ ' + w, 'warn'));
      const built = await RKK.writeExport(sessions);
      readers.push({ name: `${f.name} → 转换结果`, reader: new ZIP.ZipReader(built.bytes), kind: 'converted' });
      report.converted += 1;
      report.inputs.push({ name: f.name, kind: 'Cherry Studio 备份', sessions: stats.conversations });
    } else if (reader.has('manifest.json')) {
      let n = 0;
      try { n = JSON.parse(new TextDecoder().decode(await reader.read('chat_session_index.json'))).length; }
      catch (_) { n = reader.names().filter((x) => /^chat_sessions\/[^/]+\.json$/.test(x)).length; }
      log(`识别为 DeepSeek 导出：${f.name}（${n} 个会话）`);
      readers.push({ name: f.name, reader, kind: 'export' });
      report.inputs.push({ name: f.name, kind: 'DeepSeek 导出', sessions: n });
    } else {
      throw new Error(`${f.name}: 无法识别（既不是 ZIP，也不是 Gemini 的 .md/.docx 导出）`);
    }
  }

  if (!readers.length) throw new Error('没有可处理的输入');

  let bytes;
  if (!wantMerge && readers.length === 1 && readers[0].kind === 'export' && report.converted === 0) {
    log('单个导出、未要求合并：原样输出');
    bytes = files[0].bytes;
  } else {
    log(`合并 ${readers.length} 份数据（去重方式：${key === 'content' ? '按内容' : key === 'id' ? '按会话 ID' : 'ID + 内容'}）…`);
    const metas = await MERGE.scanInputs(readers, (n) => progress(n, null));
    log(`  扫描到 ${metas.length} 个会话`);
    const { winners, droppedId, droppedContent } = MERGE.selectUnique(metas, key, prefer);
    report.droppedId = droppedId;
    report.droppedContent = droppedContent;
    log(`  去重后 ${winners.length} 个（按 ID 剔除 ${droppedId}，按内容剔除 ${droppedContent}）`);
    const res = await MERGE.writeUnion(winners, new Map(readers.map((r) => [r.name, r.reader])),
      { withAttachments, onProgress: (i, t) => progress(i, t) });
    bytes = res.bytes;
    report.attachments = res.attachments;
    report.missingAttachments = res.missing;
    log(`  写出 ${res.index.length} 个会话、${res.attachments} 个附件`);
  }

  const outReader = new ZIP.ZipReader(bytes);
  report.sessions = outReader.names().filter((x) => /^chat_sessions\/[^/]+\.json$/.test(x)).length;
  report.attachments = report.attachments || outReader.names().filter((x) => x.includes('_files/')).length;
  let messages = 0;
  for (const n of outReader.names()) {
    if (!/^chat_sessions\/[^/]+\.json$/.test(n)) continue;
    try { messages += JSON.parse(new TextDecoder().decode(await outReader.read(n))).messages.length; } catch (_) {}
  }
  report.messages = messages;
  report.verifyErrors = await MERGE.verifyExport(outReader);
  log(report.verifyErrors.length
    ? `校验：发现 ${report.verifyErrors.length} 个问题`
    : '校验：通过（导入器的结构检查全部满足）');
  return { bytes, report };
}

if (typeof module !== 'undefined') module.exports = { processFiles };
if (typeof globalThis !== 'undefined') globalThis.dspipe = { processFiles };
