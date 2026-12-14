/* gemini.js — Gemini 对话导出（.md / .docx）→ DeepSeek 导出会话
 *
 * .md 结构（Gemini Chat Exporter 一类工具导出）：
 *     # **标题**
 *     [https\://gemini.google.com/app/<id>](...)
 *     *用户提示词： <prompt>
 *     回答： <answer> <FollowUp label="..." query="..."/>
 *     ---
 *
 * .docx 结构：word/document.xml 里按段落排布，
 *     prompt / 用户提示词 ...        ← 用户
 *     回答 / gemini ...              ← 模型
 */
'use strict';

const G_RKK = (typeof globalThis !== 'undefined' && globalThis.rkk)
  ? globalThis.rkk
  : (typeof require !== 'undefined' ? require('./rkkconv.js') : null);

/* ───────────── 通用工具 ───────────── */

/* Gemini 导出里的 UI 组件（建议追问等）。导出时被转义成 \<Tag ...\>，
   这里把转义与非转义两种写法一起清掉，属性里的文案也一并丢弃。 */
const UI_TAG_NAMES = [
  'ElicitationsGroup', 'Elicitation', 'FollowUp', 'FollowUps',
  'Sources', 'Source', 'Images?', 'Cards?', 'Grounding', 'Citation', 'Citations',
  'Thought', 'Thoughts', 'Suggestions?', 'SuggestionChip', 'Chips?',
];
const UI_TAG_RE = new RegExp(
  String.raw`\\?<\s*/?\s*(?:${UI_TAG_NAMES.join('|')})\b[^>]*>`,
  'gi',
);

function stripUiTags(s) {
  return String(s || '')
    .replace(UI_TAG_RE, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 还原被导出的 markdown 转义：\* \# \. \: \[ \] \( \) \\ 等 */
function unescapeMd(s) {
  const stripped = stripUiTags(s);
  return stripped
    .replace(/\\([\\`*_{}[\]()#+\-.!<>~:|])/g, '$1')
    .replace(/[ \t]+$/gm, '')
    .trim();
}

/** 去掉包裹整行的斜体标记 *文本*（导出器把整句包成斜体） */
function stripItalic(s) {
  return String(s || '')
    .replace(/^\s*\*(?!\*)\s*/, '')
    .replace(/\s*(?<!\*)\*\s*$/, '')
    .trim();
}

/** 还原排版：导出把换行压平成了空格，这里在标题/列表/引用/分隔线前重新断行。
 *  只插入换行，不改动任何文字内容。 */
function restoreLayout(s) {
  let t = String(s || '').replace(/\r\n?/g, '\n');

  // 先把代码围栏整段保护起来，避免在代码里插换行
  const fences = [];
  t = t.replace(/```[\s\S]*?```/g, (m) => {
    fences.push(m);
    return `\u0000FENCE${fences.length - 1}\u0000`;
  });

  const WS = '[ \\t\\u00a0\\u3000]+';   // 半角/全角空格
  const wsRe = (re) => new RegExp(WS + re, 'g');

  // 行内分隔线（导出器把 --- 塞在句子里当分节符）
  t = t.replace(wsRe('(-{3,}|_{3,}|\\*{3,})' + WS), '\n\n$1\n\n');
  // 标题：### 一、…
  t = t.replace(wsRe('(#{1,6}[ \\t]+)'), '\n\n$1');
  // 引用块：> **…**（只在后面跟粗体时判断，避免误伤 A > B 这类比较）
  t = t.replace(wsRe('(>)[ \\t]+(?=\\*\\*)'), '\n$1 ');
  // 列表项：* 、- 、• （导出器把 * 转义过，这里已还原）
  t = t.replace(wsRe('([-*•])[ \\t]+(?=\\S)'), '\n$1 ');
  // 有序列表：1. 2)（后面紧跟数字的标题别拆，如 “### 1. 理论演进”）
  t = t.replace(wsRe('(?<!#[ \\t])(\\d{1,2}[.)])[ \\t]+'), '\n$1 ');

  // 收尾：去掉行尾空格、压缩连续空行
  t = t.replace(/[ \t\u3000]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');

  // 还原代码围栏
  t = t.replace(/\u0000FENCE(\d+)\u0000/g, (_, i) => fences[Number(i)]);
  return t.trim();
}

function stableId(seed) {
  // 32 hex -> uuid v4 形状，保证同一段对话重复导入时 id 稳定
  let h1 = 0x811c9dc5, h2 = 0x01000193, h3 = 0x9e3779b9, h4 = 0x85ebca6b;
  const s = String(seed || 'gemini');
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (c + i), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 + (c * (i + 7)), 0x27d4eb2f) >>> 0;
  }
  const hex = [h1, h2, h3, h4].map((x) => x.toString(16).padStart(8, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function isoAt(baseMs, offsetSec) {
  const d = new Date(baseMs + offsetSec * 1000);
  return d.toISOString().replace(/\.(\d{3})\d*Z$/, '.$1Z');
}

/* ───────────── Markdown ───────────── */

const USER_MARK = /^[\s*]*(用户提示词|用户提问|用户|prompt|you)[\s*]*[:：][\s*]*/i;
const BOT_MARK = /^[\s*]*(回答|答复|模型回答|gemini|answer|assistant)[\s*]*[:：][\s*]*/i;

function parseMarkdown(text, opts = {}) {
  const baseMs = opts.mtimeMs || Date.now();
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');

  let title = opts.title || '';
  let urlId = '';
  const body = [];

  for (const line of lines) {
    if (!title) {
      const t = /^#\s+(.*)$/.exec(line);
      if (t) { title = t[1].replace(/^\*+|\*+$/g, '').trim(); continue; }
    }
    const u = /gemini\.google\.com\/app\/([0-9a-zA-Z_-]+)/.exec(line.replace(/\\/g, ''));
    if (u && !urlId) { urlId = u[1]; continue; }
    body.push(line);
  }

  // 以 --- 分块（导出器可能写成 \---）；代码块里的 --- 不算分隔
  const blocks = [];
  let cur = [];
  let fence = null;
  for (const line of body) {
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (line.trim().startsWith(fence)) fence = null;
      cur.push(line);
      continue;
    }
    if (!fence && /^\s*\\?\s*-{3,}\s*$/.test(line)) { blocks.push(cur.join('\n')); cur = []; }
    else cur.push(line);
  }
  if (cur.join('').trim()) blocks.push(cur.join('\n'));

  const sb = new G_RKK.SessionBuilder(
    stableId(opts.name + '|' + (urlId || title)),
    title || opts.name || 'Gemini 对话',
    false,
    new Date(baseMs).toISOString(),
    new Date(baseMs).toISOString(),
  );

  let t = 0;
  let turns = 0;
  let sawMarker = false;
  const collected = [];      // [{user, bot}] — 先把块归并成轮，再交给 SessionBuilder

  const appendTo = (turn, which, text) => {
    if (!text) return;
    turn[which] = turn[which] ? `${turn[which]}\n\n${text}` : text;
  };

  for (const raw of blocks) {
    const block = raw.trim();
    if (!block) continue;

    const idxUser = block.search(/(^|\n)[\s*]*(用户提示词|用户提问|用户|prompt|you)[\s*]*[:：]/i);
    const idxBot = block.search(/(^|\n)[\s*]*(回答|答复|模型回答|gemini|answer|assistant)[\s*]*[:：]/i);
    if (idxUser >= 0 || idxBot >= 0) sawMarker = true;

    let prompt = '', answer = '';
    if (idxUser >= 0 && idxBot > idxUser) {
      const head = block.slice(idxUser).replace(USER_MARK, '');
      const cut = head.search(/(^|\n)[\s*]*(回答|答复|模型回答|gemini|answer|assistant)[\s*]*[:：]/i);
      prompt = cut >= 0 ? head.slice(0, cut) : head;
      const tail = cut >= 0 ? head.slice(cut) : '';
      answer = tail.replace(BOT_MARK, '');
    } else if (idxBot >= 0) {
      answer = block.slice(idxBot).replace(BOT_MARK, '');
    } else if (idxUser >= 0) {
      prompt = block.slice(idxUser).replace(USER_MARK, '');
    } else {
      prompt = block;    // 无标记块：先归到上一轮，最后按情况处理
    }

    prompt = restoreLayout(unescapeMd(stripItalic(prompt)));
    answer = restoreLayout(unescapeMd(stripItalic(answer)));
    if (!prompt && !answer) continue;

    if (idxUser >= 0) {
      const turn = { user: prompt, bot: answer };
      collected.push(turn);
    } else if (idxBot >= 0) {
      const last = collected[collected.length - 1];
      if (last && !last.bot) last.bot = answer;           // 提示在上一块、回答在这一块
      else if (last) appendTo(last, 'bot', answer);       // 回答被 --- 切开的续块
      else collected.push({ user: '', bot: answer });
    } else {
      const last = collected[collected.length - 1];
      if (!last) collected.push({ user: prompt, bot: '' });       // 纯文档（无任何标记）
      else if (last.bot) appendTo(last, 'bot', prompt);           // 回答里的水平线被当成分隔
      else appendTo(last, 'user', prompt);
    }
  }

  if (!sawMarker) {
    throw new Error(`${opts.name || 'markdown'}：没有找到 Gemini 对话标记（“用户提示词：” / “回答：”），` +
      '这看起来是一篇普通文档而不是对话导出。');
  }

  for (const turn of collected) {
    if (!turn.user && !turn.bot) continue;
    sb.user(turn.user || '（无提示词）', null, isoAt(baseMs, t));
    t += 20;
    if (turn.bot) sb.assistant(turn.bot, '', null, null, isoAt(baseMs, t));
    t += 20;
    turns += 1;
  }

  const built = turns ? sb.build() : null;
  return { session: built, turns, title };
}

/* ───────────── DOCX ───────────── */

function xmlUnescape(s) {
  return String(s || '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&');
}

function docxParagraphs(xml) {
  const out = [];
  const paras = xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) || [];
  for (const p of paras) {
    let text = '';
    const runs = p.match(/<w:t[^>]*>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g) || [];
    for (const r of runs) {
      if (r.startsWith('<w:tab')) text += '\t';
      else if (r.startsWith('<w:br')) text += '\n';
      else text += xmlUnescape(r.replace(/^<w:t[^>]*>/, '').replace(/<\/w:t>$/, ''));
    }
    out.push(text);
  }
  return out;
}

function markerOf(p) {
  const withRest = /^(prompt|用户提示词|用户|you|回答|答复|模型回答|gemini|answer|assistant)\s*[:：]\s*([\s\S]*)$/i.exec(p);
  if (withRest) {
    const isUser = /^(prompt|用户提示词|用户|you)$/i.test(withRest[1]);
    return { role: isUser ? 'user' : 'assistant', rest: withRest[2] };
  }
  const bare = /^(prompt|用户提示词|用户|you|回答|答复|模型回答|gemini|answer|assistant)$/i.exec(p);
  if (bare) {
    const isUser = /^(prompt|用户提示词|用户|you)$/i.test(bare[1]);
    return { role: isUser ? 'user' : 'assistant', rest: '' };
  }
  return null;
}

function parseDocx(xml, opts = {}) {
  const baseMs = opts.mtimeMs || Date.now();
  const paras = docxParagraphs(xml);
  const sb = new G_RKK.SessionBuilder(
    stableId(opts.name + '|' + paras.slice(0, 3).join('')),
    opts.title || (opts.name || 'Gemini 对话').replace(/\.docx$/i, ''),
    false,
    new Date(baseMs).toISOString(),
    new Date(baseMs).toISOString(),
  );

  let role = null, buf = [], t = 0, turns = 0;
  const flush = () => {
    const text = unescapeMd(buf.join('\n'));
    if (text) {
      if (role === 'user') sb.user(text, null, isoAt(baseMs, t));
      else if (role === 'assistant') sb.assistant(text, '', null, null, isoAt(baseMs, t));
      t += 20;
      turns += 1;
    }
    buf = [];
  };

  for (const raw of paras) {
    const p = raw.trim();
    if (!p) continue;
    const mk = markerOf(p);
    if (mk) { flush(); role = mk.role; if (mk.rest) buf.push(mk.rest); continue; }
    if (!role) role = 'user';
    buf.push(p);
  }
  flush();

  const built = turns ? sb.build() : null;
  return { session: built, turns, title: sb.title };
}

/* ───────────── 入口 ───────────── */

/** 从 { name, bytes } 解析一个 Gemini 导出文件（.md 或 .docx） */
async function parseGeminiFile(file, opts = {}) {
  const name = file.name || 'gemini.md';
  const bytes = file.bytes;
  if (/\.docx$/i.test(name)) {
    const Z = (typeof globalThis !== 'undefined' && globalThis.zipio)
      ? globalThis.zipio
      : (typeof require !== 'undefined' ? require('./zipio.js') : null);
    const zr = new Z.ZipReader(bytes);
    const xml = new TextDecoder().decode(await zr.read('word/document.xml'));
    return parseDocx(xml, { name, mtimeMs: opts.mtimeMs });
  }
  const text = new TextDecoder().decode(bytes);
  return parseMarkdown(text, { name, mtimeMs: opts.mtimeMs });
}

if (typeof module !== 'undefined') {
  module.exports = { parseGeminiFile, parseMarkdown, parseDocx, unescapeMd, restoreLayout, stripUiTags, stableId };
}
if (typeof globalThis !== 'undefined') {
  globalThis.gemini = { parseGeminiFile, parseMarkdown, parseDocx, unescapeMd, restoreLayout, stripUiTags, stableId };
}
