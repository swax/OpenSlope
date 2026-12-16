// tier: fast
import assert from 'node:assert/strict';
import { compress, decompress, detailKey } from '../tools/opentricky/web/fast.mjs';

// Same 64-bit words and byte tail as hdtex_key in the native renderer.
function reference(input: Uint8Array) {
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  let hash = 0xcbf29ce484222325n;
  let i = 0;
  while (i < view.byteLength) {
    const word = i + 8 <= view.byteLength;
    const value = word ? view.getBigUint64(i, true) : BigInt(input[i]);
    hash = BigInt.asUintN(64, (hash ^ value) * 0x100000001b3n);
    i += word ? 8 : 1;
  }
  return hash;
}

function check(input: Uint8Array) {
  assert.equal(detailKey(input), reference(input));
  assert.deepEqual(decompress(compress(input)), input);
}
const big = new Uint8Array(320000);
let seed = 0x1234abcd;
for (let i = 0; i < big.length; i++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  big[i] = seed >>> 24;
}
big.copyWithin(120000, 0, 64000);
for (const length of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 31, 63, 112, 113, 1023, 1024, 1029, 4096, 16500, big.length - 3])
  check(big.subarray(3, 3 + length));
check(big.fill(255));
check(big.map((_, i) => i % 3));
assert.deepEqual(decompress(Uint8Array.of(0x10, 0xfb, 0, 0, 5, 5, 0, 65, 0xfc)), new Uint8Array(5).fill(65));
assert.deepEqual(decompress(Uint8Array.of(0x90, 0xfb, 0, 0, 0, 1, 0xfd, 40)), Uint8Array.of(40));
for (const bytes of [
  [0],
  [0x90, 0xfb, 0, 0, 0],
  [0x90, 0xfb, 3, 0, 0, 0, 252],
  [16, 251, 0, 0, 4, 4, 0],
  [16, 251, 0, 0, 4, 253, 42],
])
  assert.throws(() => decompress(Uint8Array.from(bytes)), /RefPack|exceeds/);
console.log('RefPack streams and native HD mesh/texture identities OK');
