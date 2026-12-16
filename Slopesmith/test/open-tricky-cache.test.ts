// tier: fast
import assert from 'node:assert/strict';
import { CourseCache, CourseInputs, fingerprint } from '../src/app/export/open-tricky-cache';

const bytes = Uint8Array.of(9, 1, 2, 3, 8);
assert.equal(await fingerprint(bytes.subarray(1, 4)), await fingerprint(Uint8Array.of(1, 2, 3)));
assert.notEqual(await fingerprint(bytes), await fingerprint([...bytes]));
const circular: unknown[] = [];
circular.push(circular);
assert.equal(await fingerprint(circular), undefined);

const doc = { name: 'Night', positions: [[1, 2, 3]] };
const version = 'converter-1';
const project = 'author-edits';
const stamp = JSON.stringify([version, 4, project]);
const simple = (scope = stamp, start?: number[]) => fingerprint([scope, start, doc]);
const key = await simple();
assert.ok(key);
assert.equal(key, await simple());
assert.notEqual(key, await simple(stamp, [3, 1, 2]));
assert.notEqual(key, await simple(JSON.stringify([version, 5, project])));
assert.notEqual(key, await simple(JSON.stringify([version, 4, 'copy'])));
assert.notEqual(key, await simple(JSON.stringify(['converter-2', 4, project])));
doc.positions[0][1] += 0.00001;
assert.notEqual(key, await simple(), 'unsaved sub-pixel changes affect the fingerprint');

const iso = () => new File(['fake'], 'test.iso', { lastModified: 1000 });
const disc = iso();
const signal = new AbortController().signal;
const course = { archive: new Blob(), detail: new Blob(), track: new Blob(), grids: new Blob() };
const sources = new CourseInputs();
const record = { key, disc, scope: stamp, course, sources };
const cache = new CourseCache();
let available = true;
let color = [0.63, 0.58];
await sources.observe(async () => bytes.subarray(1, 4));
await sources.observe(async () => {
  if (!available) throw new Error('missing');
  return { color };
});
try {
  cache.remember(record);
  assert.equal(await cache.lookup(disc, key, signal), record);
  assert.equal(cache.grids(disc, stamp), course.grids);
  assert.equal(cache.grids(disc, 'other'), undefined);
  assert.equal(cache.grids(iso(), stamp), undefined);
  bytes[0]++;
  assert.equal(await cache.lookup(disc, key, signal), record);
  bytes[1]++;
  assert.equal(await cache.lookup(disc, key, signal), undefined);
  assert.equal(cache.grids(disc, stamp), undefined);
  bytes[1]--;
  cache.remember(record);
  color = [0.63, 0.59];
  assert.equal(await cache.lookup(disc, key, signal), undefined);
  color = [0.63, 0.58];
  cache.remember(record);
  assert.equal(await cache.lookup(iso(), key, signal), undefined, 'file identity, not name and size');
  cache.remember(record);
  assert.equal(await cache.lookup(disc, undefined, signal), undefined);
  cache.remember(record);
  available = false;
  assert.equal(await cache.lookup(disc, key, signal), undefined);
  available = true;
  const bad = new CourseInputs();
  await assert.rejects(
    bad.observe(async () => {
      throw new Error('optional source missing');
    }),
  );
  assert.equal(await bad.current(signal), false);
  const incomplete = new CourseInputs();
  await incomplete.observe(async () => circular);
  assert.equal(await incomplete.current(signal), false);

  const transient = new CourseInputs();
  let onRead: () => void = () => undefined;
  await transient.observe(async () => {
    onRead();
    return 1;
  });
  cache.remember({ ...record, sources: transient });
  const cancel = new AbortController();
  onRead = () => cancel.abort();
  await assert.rejects(cache.lookup(disc, key, cancel.signal), { name: 'AbortError' });
  onRead = () => cache.clear();
  assert.equal(await cache.lookup(disc, key, signal), undefined, 'clear during verification');
  cache.remember({ ...record, sources: transient });
  const next = { ...record, key: 'next' };
  onRead = () => cache.remember(next);
  assert.equal(await cache.lookup(disc, key, signal), undefined, 'never republish an old course');
  assert.equal(await cache.lookup(disc, 'next', signal), next);
} finally {
  cache.clear();
}
console.log('OpenTricky course cache invalidation and cancellation OK');
