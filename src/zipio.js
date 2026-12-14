/* zipio.js — minimal ZIP reader/writer (no dependencies, no CDN).
 *
 * Reader: central-directory driven, inflate via DecompressionStream('deflate-raw'),
 *         keeps entries' compressed bytes so they can be copied without re-encoding.
 * Writer: byte-exact requirements of the DeepSeek importer:
 *           - no zip64, no data descriptors, no extra fields
 *           - UTF-8 flag (0x800) for non-ASCII names
 *           - method 0 (store) or 8 (deflate-raw)
 *           - central directory immediately followed by EOCD, no comment
 */
'use strict';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function needsUtf8Flag(name) {
  for (let i = 0; i < name.length; i++) if (name.charCodeAt(i) > 127) return true;
  return false;
}

const dec = new TextDecoder('utf-8');
const enc = new TextEncoder();

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'function') {
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  throw new Error('this browser lacks DecompressionStream (need Chrome 80+/Edge/Firefox 113+)');
}

async function deflateRaw(bytes) {
  if (typeof CompressionStream === 'function') {
    const cs = new CompressionStream('deflate-raw');
    const stream = new Blob([bytes]).stream().pipeThrough(cs);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  return null;   // caller falls back to store
}

/* ────────────────────────────── reader ────────────────────────────── */

class ZipReader {
  constructor(bytes) {
    this.buf = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.entries = [];
    this._readCentralDirectory();
  }

  _u16(o) { return this.view.getUint16(o, true); }
  _u32(o) { return this.view.getUint32(o, true); }

  _readCentralDirectory() {
    const b = this.buf, v = this.view;
    const minEocd = 22;
    if (b.length < minEocd) throw new Error('not a zip (too small)');
    let eocd = -1;
    const stop = Math.max(0, b.length - minEocd - 65535);
    for (let i = b.length - minEocd; i >= stop; i--) {
      if (this._u32(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('not a zip (no end-of-central-directory record)');
    const count = this._u16(eocd + 10);
    const cdSize = this._u32(eocd + 12);
    const cdOff = this._u32(eocd + 16);
    if (cdOff === 0xFFFFFFFF || cdSize === 0xFFFFFFFF) {
      throw new Error('zip64 archives are not supported');
    }
    let p = cdOff;
    for (let i = 0; i < count; i++) {
      if (this._u32(p) !== 0x02014b50) throw new Error('bad central directory entry');
      const flags = this._u16(p + 8);
      const method = this._u16(p + 10);
      const crc = this._u32(p + 16);
      const csize = this._u32(p + 20);
      const usize = this._u32(p + 24);
      const nameLen = this._u16(p + 28);
      const extraLen = this._u16(p + 30);
      const commentLen = this._u16(p + 32);
      const localOff = this._u32(p + 42);
      const nameBytes = b.subarray(p + 46, p + 46 + nameLen);
      const name = (flags & 0x800) ? dec.decode(nameBytes) : decodeCp437ish(nameBytes);
      this.entries.push({ name, flags, method, crc, csize, usize, localOff, index: i });
      p += 46 + nameLen + extraLen + commentLen;
    }
    this.byName = new Map(this.entries.map((e) => [e.name, e]));
  }

  has(name) { return this.byName.has(name); }
  names() { return this.entries.map((e) => e.name); }
  get(name) { return this.byName.get(name) || null; }

  /** offsets of the entry's payload inside the archive */
  _dataRange(entry) {
    const p = entry.localOff;
    if (this._u32(p) !== 0x04034b50) throw new Error('bad local header for ' + entry.name);
    const nameLen = this._u16(p + 26);
    const extraLen = this._u16(p + 28);
    const start = p + 30 + nameLen + extraLen;
    return [start, start + entry.csize];
  }

  /** decompressed bytes of one entry */
  async read(name) {
    const e = this.get(name);
    if (!e) throw new Error('entry not found: ' + name);
    const [a, b] = this._dataRange(e);
    const raw = this.buf.subarray(a, b);
    if (e.method === 0) return raw;
    if (e.method === 8) {
      if (e.csize === 0) return new Uint8Array(0);
      return inflateRaw(raw);
    }
    throw new Error(`unsupported compression method ${e.method} for ${name}`);
  }

  /** raw compressed bytes, for copying an entry into another archive untouched */
  rawBytes(name) {
    const e = this.get(name);
    if (!e) throw new Error('entry not found: ' + name);
    const [a, b] = this._dataRange(e);
    return this.buf.subarray(a, b);
  }
}

/* filenames written by old tools may be cp437; best effort */
function decodeCp437ish(bytes) {
  try { return new TextDecoder('ibm437').decode(bytes); } catch (_) { return dec.decode(bytes); }
}

/* ────────────────────────────── writer ────────────────────────────── */

class ZipWriter {
  constructor() { this.parts = []; this.entries = []; this.offset = 0; }

  _push(u8) { this.parts.push(u8); this.offset += u8.length; }

  /** data: Uint8Array (uncompressed). Set compress=false to store (media). */
  async add(name, data, { compress = true } = {}) {
    const nameBytes = enc.encode(name);
    let method = 0, payload = data, csize = data.length, usize = data.length;
    if (compress && data.length > 64) {
      const def = await deflateRaw(data);
      if (def && def.length < data.length) { method = 8; payload = def; csize = def.length; }
    }
    const crc = crc32(data);
    const flags = needsUtf8Flag(name) ? 0x0800 : 0x0000;
    const e = { name, nameBytes, method, crc, csize, usize, flags, offset: this.offset };
    this.entries.push(e);
    this._local(e, payload);
  }

  /** copy an entry from a source archive without recompressing */
  addRaw(name, srcReader, srcName) {
    const src = srcReader.get(srcName);
    if (!src) throw new Error('entry not found: ' + srcName);
    const payload = srcReader.rawBytes(srcName);
    const nameBytes = enc.encode(name);
    const flags = needsUtf8Flag(name) ? 0x0800 : 0x0000;
    const e = { name, nameBytes, method: src.method, crc: src.crc, csize: src.csize,
                usize: src.usize, flags, offset: this.offset };
    this.entries.push(e);
    this._local(e, payload);
  }

  _local(e, payload) {
    const h = new Uint8Array(30 + e.nameBytes.length);
    const dv = new DataView(h.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);                 // version needed
    dv.setUint16(6, e.flags, true);
    dv.setUint16(8, e.method, true);
    dv.setUint16(10, 0, true);                 // time
    dv.setUint16(12, 0x21, true);              // date (1980-01-01)
    dv.setUint32(14, e.crc, true);
    dv.setUint32(18, e.csize, true);
    dv.setUint32(22, e.usize, true);
    dv.setUint16(26, e.nameBytes.length, true);
    dv.setUint16(28, 0, true);                 // no extra field
    h.set(e.nameBytes, 30);
    this._push(h);
    this._push(payload);
  }

  finish() {
    const cdStart = this.offset;
    for (const e of this.entries) {
      const h = new Uint8Array(46 + e.nameBytes.length);
      const dv = new DataView(h.buffer);
      dv.setUint32(0, 0x02014b50, true);
      dv.setUint16(4, 20, true);               // version made by
      dv.setUint16(6, 20, true);               // version needed
      dv.setUint16(8, e.flags, true);
      dv.setUint16(10, e.method, true);
      dv.setUint16(12, 0, true);               // time
      dv.setUint16(14, 0x21, true);            // date
      dv.setUint32(16, e.crc, true);
      dv.setUint32(20, e.csize, true);
      dv.setUint32(24, e.usize, true);
      dv.setUint16(28, e.nameBytes.length, true);
      dv.setUint16(30, 0, true);               // extra
      dv.setUint16(32, 0, true);               // comment
      dv.setUint16(34, 0, true);               // disk
      dv.setUint16(36, 0, true);               // internal attrs
      dv.setUint32(38, 0, true);               // external attrs
      dv.setUint32(42, e.offset, true);
      h.set(e.nameBytes, 46);
      this._push(h);
    }
    const cdSize = this.offset - cdStart;
    const eocd = new Uint8Array(22);
    const dv = new DataView(eocd.buffer);
    dv.setUint32(0, 0x06054b50, true);
    dv.setUint16(8, this.entries.length, true);
    dv.setUint16(10, this.entries.length, true);
    dv.setUint32(12, cdSize, true);
    dv.setUint32(16, cdStart, true);
    this._push(eocd);

    let total = 0;
    for (const p of this.parts) total += p.length;
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of this.parts) { out.set(p, o); o += p.length; }
    return out;
  }
}

const zipio = { ZipReader, ZipWriter, crc32, inflateRaw, deflateRaw };
if (typeof module !== 'undefined') module.exports = zipio;
if (typeof globalThis !== 'undefined') globalThis.zipio = zipio;
