// Tight byte loops run on typed arrays in the conversion worker. No uploads,
// temporary files or extra WebAssembly heap are required.
export function detailKey(bytes) {
  // 64-bit word FNV-1a. Multiply in two limbs so the upper word includes
  // the carry without allocating a BigInt for every 8 bytes of mip data.
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let a = 0x84222325,
    b = 0xcbf29ce4,
    i = 0;
  while (i < bytes.byteLength) {
    if (i + 8 <= bytes.byteLength) {
      a ^= v.getUint32(i, true);
      b ^= v.getUint32(i + 4, true);
      i += 8;
    } else a ^= bytes[i++];
    const product = (a >>> 0) * 435;
    b = (Math.imul(b, 435) + (a << 8) + Math.floor(product / 4294967296)) >>> 0;
    a = product >>> 0;
  }
  return (BigInt(b) << 32n) | BigInt(a);
}

export function decompress(s) {
  if (s.length < 5 || (s[0] & 0x7e) !== 0x10 || s[1] !== 0xfb) throw new Error('Invalid RefPack header');
  const extended = (s[0] & 128) !== 0;
  const start = (extended ? 6 : 5) + (s[0] & 1 ? 3 : 0);
  if (s.length <= start) throw new Error('Truncated RefPack header');
  const size = extended ? s[2] * 16777216 + s[3] * 65536 + s[4] * 256 + s[5] : s[2] * 65536 + s[3] * 256 + s[4];
  if (size > 32 * 1024 * 1024) throw new Error('Disc member exceeds the Xbox course limit');
  const result = new Uint8Array(size);
  let i = start,
    o = 0;
  while (i < s.length) {
    const op = s[i++];
    let lit,
      run = 0,
      dist = 0;
    if (op < 128) {
      lit = op & 3;
      run = ((op >> 2) & 7) + 3;
      dist = ((op & 96) << 3) + s[i++] + 1;
    } else if (op < 192) {
      lit = s[i] >> 6;
      run = (op & 63) + 4;
      dist = ((s[i++] & 63) << 8) + s[i++] + 1;
    } else if (op < 224) {
      lit = op & 3;
      dist = ((op & 16) << 12) + (s[i++] << 8) + s[i++] + 1;
      run = ((op & 12) << 6) + s[i++] + 5;
    } else lit = op < 252 ? ((op & 31) + 1) * 4 : op & 3;
    if (i + lit > s.length || o + lit + run > size || dist > o + lit) throw new Error('Corrupt RefPack member');
    for (let k = 0; k < lit; k++) result[o++] = s[i++];
    for (let k = 0; k < run; k++, o++) result[o] = result[o - dist];
    if (op >= 252) break;
  }
  if (o !== size) throw new Error('Truncated RefPack member');
  return result;
}

export function compress(s) {
  const n = s.length;
  if (n >= 1 << 24) throw new Error('A course section exceeds the 24-bit RefPack limit.');
  const out = new Uint8Array(n + Math.ceil(n / 4) + 10);
  out.set([16, 251, n >>> 16, n >>> 8, n]);
  const heads = new Int32Array(1 << 18).fill(-1);
  const chain = new Int32Array(1 << 17);
  let i = 0,
    pos = 5,
    literals = 0;
  const bucket = p => Math.imul(s[p] | (s[p + 1] << 8) | (s[p + 2] << 16), 0x9e3779b1) >>> 14;
  function runs(end) {
    while (end - literals >= 4) {
      const count = Math.min((end - literals) & ~3, 112);
      out[pos++] = 223 + (count >>> 2);
      for (let j = 0; j < count; j++) out[pos++] = s[literals++];
    }
  }
  while (i + 2 < n) {
    let best = 0,
      d = 0,
      tries = 24;
    const lim = Math.min(n - i, 1028);
    for (let p = heads[bucket(i)]; p >= 0 && i - p <= 131072 && tries-- > 0; p = chain[p & 131071]) {
      if (s[p + best] !== s[i + best]) continue;
      let len = 0;
      while (len < lim && s[p + len] === s[i + len]) len++;
      if (len > best && (len >= 5 || (len >= 4 && i - p <= 16384) || (len >= 3 && i - p <= 1024))) {
        best = len;
        d = i - p - 1;
        if (len === lim) break;
      }
    }
    if (best) {
      runs(i);
      const k = i - literals;
      if (best <= 10 && d < 1024) {
        out[pos++] = ((d >> 8) << 5) | ((best - 3) << 2) | k;
        out[pos++] = d;
      } else if (best <= 67 && d < 16384) {
        out[pos++] = 128 | (best - 4);
        out[pos++] = (k << 6) | (d >> 8);
        out[pos++] = d;
      } else {
        const len = best - 5;
        out[pos++] = 192 | ((d >> 16) << 4) | ((len >> 8) << 2) | k;
        out[pos++] = d >> 8;
        out[pos++] = d;
        out[pos++] = len;
      }
      while (literals < i) out[pos++] = s[literals++];
      literals += best;
    }
    const end = i + (best || 1);
    for (; i < end; i++) {
      const h = bucket(i);
      chain[i & 131071] = heads[h];
      heads[h] = i;
    }
  }
  runs(n);
  out[pos++] = 252 | (n - literals);
  while (literals < n) out[pos++] = s[literals++];
  return out.subarray(0, pos);
}
