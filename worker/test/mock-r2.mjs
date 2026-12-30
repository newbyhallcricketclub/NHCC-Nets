// A small in-memory stand-in for Cloudflare R2, enough to run the Worker locally.
export class MockR2 {
  constructor() { this.m = new Map(); }
  async put(key, value, opts = {}) {
    let bytes;
    if (value == null) bytes = new Uint8Array();
    else if (typeof value === 'string') bytes = new TextEncoder().encode(value);
    else if (value instanceof ArrayBuffer) bytes = new Uint8Array(value);
    else if (ArrayBuffer.isView(value)) bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    else bytes = new Uint8Array(await new Response(value).arrayBuffer());
    this.m.set(key, { bytes: bytes.slice(), httpMetadata: opts.httpMetadata || {}, uploaded: new Date() });
  }
  async get(key, opts = {}) {
    const o = this.m.get(key);
    if (!o) return null;
    let b = o.bytes, range;
    if (opts.range) {
      const r = opts.range;
      let off = r.suffix != null ? Math.max(0, b.length - r.suffix) : r.offset || 0;
      let len = r.length != null ? r.length : b.length - off;
      len = Math.min(len, b.length - off);
      range = { offset: off, length: len };
      b = b.slice(off, off + len);
    }
    return { key, size: o.bytes.length, range, httpMetadata: o.httpMetadata,
      body: new Response(b).body, json: async () => JSON.parse(new TextDecoder().decode(b)),
      text: async () => new TextDecoder().decode(b), arrayBuffer: async () => b.buffer };
  }
  async delete(key) { for (const k of [].concat(key)) this.m.delete(k); }
  async list({ prefix = '', delimiter, cursor } = {}) {
    const keys = [...this.m.keys()].filter(k => k.startsWith(prefix)).sort();
    const objects = [], pre = new Set();
    for (const k of keys) {
      const rest = k.slice(prefix.length);
      if (delimiter && rest.includes(delimiter)) pre.add(prefix + rest.slice(0, rest.indexOf(delimiter) + 1));
      else objects.push({ key: k, size: this.m.get(k).bytes.length });
    }
    return { objects, delimitedPrefixes: [...pre], truncated: false };
  }
}
