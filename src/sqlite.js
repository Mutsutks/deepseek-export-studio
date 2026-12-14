/* sqlite.js — minimal read-only SQLite b-tree reader (table scans only).
 *
 * Enough for RikkaHub's backup: parse sqlite_master, walk table b-trees,
 * decode records (incl. overflow pages), return rows as plain objects.
 * No WAL support: a backup that still has unmerged -wal data looks older than it is.
 */
'use strict';

const textDecoder = new TextDecoder('utf-8');

function readVarint(bytes, pos) {
  // SQLite varints are big-endian: each byte contributes 7 bits, most significant first.
  let v = 0n;
  for (let i = 0; i < 9; i++) {
    const b = bytes[pos + i];
    if (i === 8) {
      v = (v << 8n) | BigInt(b & 0xff);
      return [Number(v), pos + 9];
    }
    v = (v << 7n) | BigInt(b & 0x7f);
    if (!(b & 0x80)) return [Number(v), pos + i + 1];
  }
  return [Number(v), pos + 9];
}

const SERIAL_SIZE = [0, 1, 2, 3, 4, 6, 8, 8, 0, 0];

class SQLiteReader {
  constructor(bytes) {
    this.buf = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = new TextDecoder('ascii').decode(bytes.subarray(0, 15));
    if (magic !== 'SQLite format 3') throw new Error('not a SQLite database');
    this.pageSize = this.view.getUint16(16);
    if (this.pageSize === 1) this.pageSize = 65536;
    this.usable = this.pageSize - bytes[20];
    this.textEncoding = this.view.getUint32(56) || 1;   // 1=utf8, 2=utf16le, 3=utf16be
    this._schema = null;
  }

  page(n) {
    const off = (n - 1) * this.pageSize;
    return this.buf.subarray(off, off + this.pageSize);
  }

  /* ── record decoding ── */

  _decodeRecord(payload) {
    let [hdrSize, pos] = readVarint(payload, 0);
    const headerEnd = hdrSize;
    const types = [];
    while (pos < headerEnd) {
      const [t, next] = readVarint(payload, pos);
      types.push(t);
      pos = next;
    }
    let body = headerEnd;
    const out = [];
    for (const t of types) {
      let size, value;
      if (t === 0) { out.push(null); continue; }
      if (t >= 1 && t <= 6) size = SERIAL_SIZE[t];
      else if (t === 7) size = 8;
      else if (t === 8) { out.push(0); continue; }
      else if (t === 9) { out.push(1); continue; }
      else if (t >= 12) size = t % 2 === 0 ? (t - 12) / 2 : (t - 13) / 2;
      else throw new Error('reserved serial type ' + t);

      const bytes = payload.subarray(body, body + size);
      if (t >= 1 && t <= 6) {
        let v = 0n;
        for (let i = 0; i < size; i++) v = (v << 8n) | BigInt(bytes[i]);
        const bits = BigInt(size * 8);
        if (v >= (1n << (bits - 1n))) v -= (1n << bits);
        value = Number(v);
      } else if (t === 7) {
        value = new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0, false);
      } else if (t >= 12 && t % 2 === 0) {
        value = bytes.slice();
      } else {
        value = this._decodeText(bytes);
      }
      out.push(value);
      body += size;
    }
    return out;
  }

  _decodeText(bytes) {
    if (this.textEncoding === 2) return new TextDecoder('utf-16le').decode(bytes);
    if (this.textEncoding === 3) return new TextDecoder('utf-16be').decode(bytes);
    return textDecoder.decode(bytes);
  }

  /* ── b-tree walking ── */

  _childPageNumbers(pageNum) {
    const p = this.page(pageNum);
    const base = pageNum === 1 ? 100 : 0;
    const type = p[base];
    const ncells = this.view.getUint16((pageNum - 1) * this.pageSize + base + 3);
    const kids = [];
    if (type === 0x05) {           // interior table
      const hdr = base + 12;
      for (let i = 0; i < ncells; i++) {
        const cellOff = this.view.getUint16((pageNum - 1) * this.pageSize + hdr + i * 2);
        const cellAbs = (pageNum - 1) * this.pageSize + cellOff;
        kids.push(this.view.getUint32(cellAbs, false));
      }
      kids.push(this.view.getUint32((pageNum - 1) * this.pageSize + base + 8, false));
    }
    return kids;
  }

  _leafCells(pageNum) {
    const p = this.page(pageNum);
    const base = pageNum === 1 ? 100 : 0;
    const type = p[base];
    const ncells = this.view.getUint16((pageNum - 1) * this.pageSize + base + 3);
    const cells = [];
    const hdr = base + 8;
    for (let i = 0; i < ncells; i++) {
      const cellOff = this.view.getUint16((pageNum - 1) * this.pageSize + hdr + i * 2);
      cells.push((pageNum - 1) * this.pageSize + cellOff);
    }
    return { type, cells };
  }

  _payloadAt(abs) {
    let [payloadLen, pos] = readVarint(this.buf, abs);
    let [, p2] = readVarint(this.buf, pos);   // rowid
    const U = this.usable;
    const maxLocal = U - 35;
    const minLocal = Math.floor(((U - 12) * 32) / 255) - 23;
    let local;
    if (payloadLen <= maxLocal) local = payloadLen;
    else {
      local = minLocal + ((payloadLen - minLocal) % (U - 4));
      if (local > maxLocal) local = minLocal;
    }
    const start = p2;
    const chunk = this.buf.subarray(start, start + local);
    if (local >= payloadLen) return chunk;
    const out = new Uint8Array(payloadLen);
    out.set(chunk, 0);
    let wrote = local;
    let next = this.view.getUint32(start + local, false);
    while (next && wrote < payloadLen) {
      const off = (next - 1) * this.pageSize;
      const nxt = this.view.getUint32(off, false);
      const take = Math.min(U - 4, payloadLen - wrote);
      out.set(this.buf.subarray(off + 4, off + 4 + take), wrote);
      wrote += take;
      next = nxt;
    }
    return out;
  }

  _walkTable(rootPage, cb) {
    const stack = [rootPage];
    // depth-first, preserving key order: interior children then right-most
    while (stack.length) {
      const pageNum = stack.pop();
      const p = this.page(pageNum);
      const base = pageNum === 1 ? 100 : 0;
      const type = p[base];
      if (type === 0x05) {
        const kids = this._childPageNumbers(pageNum);
        for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
      } else if (type === 0x0d) {
        const { cells } = this._leafCells(pageNum);
        for (const abs of cells) cb(this._decodeRecord(this._payloadAt(abs)));
      } else {
        throw new Error('unexpected b-tree page type 0x' + type.toString(16));
      }
    }
  }

  /* ── public ── */

  schema() {
    if (this._schema) return this._schema;
    const tables = {};
    this._walkTable(1, (row) => {
      const [type, name, tblName, rootPage, sql] = row;
      if (type === 'table') tables[name] = { name, rootPage, sql };
    });
    this._schema = tables;
    return tables;
  }

  /** column names in storage order, parsed from CREATE TABLE */
  columns(table) {
    const t = this.schema()[table];
    if (!t || !t.sql) throw new Error('no such table: ' + table);
    const open = t.sql.indexOf('(');
    const body = t.sql.slice(open + 1, t.sql.lastIndexOf(')'));
    const cols = [];
    let depth = 0, cur = '';
    for (const ch of body) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { cols.push(cur); cur = ''; }
      else cur += ch;
    }
    if (cur.trim()) cols.push(cur);
    return cols.map((c) => {
      const m = c.trim().match(/^["'`\[]?([\w$]+)["'`\]]?/);
      return m ? m[1] : c.trim();
    });
  }

  rows(table) {
    const t = this.schema()[table];
    if (!t) throw new Error('no such table: ' + table);
    const cols = this.columns(table);
    const out = [];
    this._walkTable(t.rootPage, (values) => {
      const row = {};
      cols.forEach((c, i) => { row[c] = values[i] === undefined ? null : values[i]; });
      out.push(row);
    });
    return out;
  }
}

if (typeof module !== 'undefined') module.exports = { SQLiteReader };
if (typeof globalThis !== 'undefined') globalThis.SQLiteReader = SQLiteReader;
