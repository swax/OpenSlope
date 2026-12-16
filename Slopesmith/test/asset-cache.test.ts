// tier: fast
import assert from 'node:assert/strict';
import { browserAssetCache } from '../src/app/net/asset-cache';

const buckets = new Map<string, Map<string, Response>>();
let matches = 0;
Object.assign(globalThis, {
  caches: {
    async open(name: string) {
      let entries = buckets.get(name);
      if (!entries) buckets.set(name, (entries = new Map()));
      return {
        async keys() {
          return [...entries.keys()].map(url => new Request(url));
        },
        async match(input: string | Request) {
          matches++;
          return entries.get(typeof input === 'string' ? input : input.url)?.clone();
        },
        async put(key: string, response: Response) {
          entries.set(key, response.clone());
        },
        async delete(input: string | Request) {
          return entries.delete(typeof input === 'string' ? input : input.url);
        },
      };
    },
  },
});

const key = (index: number) => `http://localhost/api/texture?entry=${index}`;
let scope = 'member:one';
const cache = browserAssetCache(async () => scope);
await Promise.all(Array.from({ length: 320 }, (_, i) => cache.put(key(i), new Response(`tile ${i}`), 8)));
assert(matches < 640, `writing a mountain must not reread every cached body for every tile (${matches} matches)`);
const reopened = browserAssetCache(async () => scope);
for (let i = 0; i < 320; i++)
  assert.equal(
    await (await reopened.get(key(i)))?.text(),
    `tile ${i}`,
    'a mountain larger than 256 assets stays cached',
  );
scope = 'member:two';
assert.equal(await reopened.get(key(0)), undefined, 'account scopes remain isolated');
await reopened.put(key(1000), new Response('large'), 100 * 1024 * 1024);
await reopened.put(key(1001), new Response('large'), 100 * 1024 * 1024);
assert.equal(await reopened.get(key(1000)), undefined, 'the byte budget still evicts older entries');
assert.equal(await (await reopened.get(key(1001)))?.text(), 'large');
console.log('Reference cache: linear bookkeeping, large mountains, reopen, account isolation and byte limit PASS');

// Background work must retain the account that queued it, even if a slow disk
// delays the actual write until a different account opens the editor.
let release!: () => void;
let began!: () => void;
let finish!: () => void;
const writing = new Promise<void>(resolve => {
  began = resolve;
});
const wait = new Promise<void>(resolve => {
  release = resolve;
});
const done = new Promise<void>(resolve => {
  finish = resolve;
});
scope = 'member:slow';
const original = caches.open.bind(caches);
const written: string[] = [];
caches.open = async name => {
  const bucket = await original(name);
  const put = bucket.put.bind(bucket);
  bucket.put = async (url, response) => {
    written.push(name);
    if (written.length === 1) {
      began();
      await wait;
    }
    await put(url, response);
    if (written.length === 2) finish();
  };
  return bucket;
};
const queued = browserAssetCache(async () => scope, { backgroundWrites: true });
const first = queued.put(key(0), new Response('A'), 1);
await writing;
await first;
await queued.put(key(1), new Response('B'), 1);
await queued.put(key(2), new Response('too big'), 128 * 1024 * 1024);
scope = 'guest';
release();
await done;
assert.deepEqual(written, [
  'slopesmith.reference-assets.v1.member%3Aslow',
  'slopesmith.reference-assets.v1.member%3Aslow',
]);
assert.equal(await queued.get(key(1)), undefined);
scope = 'member:slow';
assert.equal(await (await queued.get(key(1)))?.text(), 'B');
assert.equal(await queued.get(key(2)), undefined);
console.log('Reference cache: bounded, non-blocking and scoped background writes PASS');
