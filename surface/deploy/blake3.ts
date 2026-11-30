// BLAKE3 (the default 32-byte hash, no key, no derive mode), in plain TypeScript: Pages' Direct Upload
// names each asset by the first 32 hex digits of BLAKE3 over the file's base64 and its extension, the
// way wrangler names them (surface/README.md, Deploy). The trusted deploy job installs nothing, so the
// hash is here, checked in deploy.test.ts against BLAKE3's published vectors.

const IV = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
const PERM = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8];
const CHUNK_START = 1;
const CHUNK_END = 2;
const PARENT = 4;
const ROOT = 8;
const CHUNK_LEN = 1024;
const BLOCK_LEN = 64;

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

function g(s: Uint32Array, a: number, b: number, c: number, d: number, x: number, y: number) {
  s[a] = (s[a] + s[b] + x) | 0;
  s[d] = rotr(s[d] ^ s[a], 16);
  s[c] = (s[c] + s[d]) | 0;
  s[b] = rotr(s[b] ^ s[c], 12);
  s[a] = (s[a] + s[b] + y) | 0;
  s[d] = rotr(s[d] ^ s[a], 8);
  s[c] = (s[c] + s[d]) | 0;
  s[b] = rotr(s[b] ^ s[c], 7);
}

// The compression function: the first 8 words of its output are the new chaining value.
function compress(cv: Uint32Array, block: Uint32Array, counter: number, len: number, flags: number): Uint32Array {
  const s = new Uint32Array(16);
  s.set(cv, 0);
  s.set(IV.subarray(0, 4), 8);
  s[12] = counter >>> 0;
  s[13] = Math.floor(counter / 0x100000000) >>> 0;
  s[14] = len;
  s[15] = flags;
  let m = block;
  for (let r = 0; r < 7; r++) {
    g(s, 0, 4, 8, 12, m[0], m[1]);
    g(s, 1, 5, 9, 13, m[2], m[3]);
    g(s, 2, 6, 10, 14, m[4], m[5]);
    g(s, 3, 7, 11, 15, m[6], m[7]);
    g(s, 0, 5, 10, 15, m[8], m[9]);
    g(s, 1, 6, 11, 12, m[10], m[11]);
    g(s, 2, 7, 8, 13, m[12], m[13]);
    g(s, 3, 4, 9, 14, m[14], m[15]);
    if (r < 6) {
      const p = new Uint32Array(16);
      for (let i = 0; i < 16; i++) p[i] = m[PERM[i]];
      m = p;
    }
  }
  for (let i = 0; i < 8; i++) {
    s[i] ^= s[i + 8];
    s[i + 8] ^= cv[i];
  }
  return s;
}

function words(bytes: Uint8Array, at: number, len: number): Uint32Array {
  const w = new Uint32Array(16);
  for (let i = 0; i < len; i++) w[i >> 2] |= bytes[at + i] << (8 * (i & 3));
  return w;
}

// One chunk's output: its chaining value inputs for the last block (so the root can be taken from it).
function chunkOutput(bytes: Uint8Array, at: number, len: number, counter: number) {
  let cv = IV.slice();
  const blocks = Math.max(1, Math.ceil(len / BLOCK_LEN));
  for (let b = 0; b < blocks - 1; b++) {
    cv = compress(cv, words(bytes, at + b * BLOCK_LEN, BLOCK_LEN), counter, BLOCK_LEN, b === 0 ? CHUNK_START : 0).slice(0, 8);
  }
  const last = (blocks - 1) * BLOCK_LEN;
  const lastLen = len - last;
  return { cv, block: words(bytes, at + last, lastLen), counter, len: lastLen, flags: (blocks === 1 ? CHUNK_START : 0) | CHUNK_END };
}

type Output = ReturnType<typeof chunkOutput>;
const chainOf = (o: Output) => compress(o.cv, o.block, o.counter, o.len, o.flags).slice(0, 8);
function parent(left: Uint32Array, right: Uint32Array): Output {
  const block = new Uint32Array(16);
  block.set(left, 0);
  block.set(right, 8);
  return { cv: IV.slice(), block, counter: 0, len: BLOCK_LEN, flags: PARENT };
}

// The 32-byte BLAKE3 hash of bytes.
export function blake3(input: Uint8Array | string): Uint8Array {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const chunks = Math.max(1, Math.ceil(bytes.length / CHUNK_LEN));
  // The chaining-value stack, merged as in the reference implementation.
  const stack: Uint32Array[] = [];
  let out: Output | null = null;
  for (let c = 0; c < chunks; c++) {
    const at = c * CHUNK_LEN;
    const o = chunkOutput(bytes, at, Math.min(CHUNK_LEN, bytes.length - at), c);
    if (c === chunks - 1) {
      out = o;
      break;
    }
    let cv = chainOf(o);
    let total = c + 1;
    while ((total & 1) === 0) {
      cv = chainOf(parent(stack.pop()!, cv));
      total >>= 1;
    }
    stack.push(cv);
  }
  let o = out!;
  while (stack.length) o = parent(stack.pop()!, chainOf(o));
  const s = compress(o.cv, o.block, o.counter, o.len, o.flags | ROOT);
  const res = new Uint8Array(32);
  for (let i = 0; i < 8; i++) for (let j = 0; j < 4; j++) res[i * 4 + j] = (s[i] >>> (8 * j)) & 0xff;
  return res;
}

export const blake3Hex = (input: Uint8Array | string) => Buffer.from(blake3(input)).toString("hex");
