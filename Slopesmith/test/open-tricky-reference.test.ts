// tier: fast
import assert from 'node:assert/strict';
import type { PropsPayload } from '../src/core/reference/props';
import { referenceFiles } from '../src/app/export/open-tricky-reference';

const original = new Uint8Array([1, 2, 3]);
const loaded: string[] = [];
const load = async (file: string) => {
  loaded.push(file);
  return original;
};
const mesh = { mat: 2, pos: 'xyz', nor: 'n', uv: 'uv', idx: 'i' };
const model = { id: 3, name: 'static', subs: [mesh] };
const props: PropsPayload = {
  level: 'TEST',
  instances: [
    { i: 9, m: 3, n: 'test', p: [], q: [], s: [], la: [10, 20, 30], cp: ['box'] },
    { i: 1, m: 0, n: 'old', p: [], q: [], s: [], cp: ['old'] },
  ],
  models: [
    model,
    { ...model, id: 0, subs: [{ ...mesh, mat: 1 }] },
    { ...model, id: 2, rotation: { clipFrames: 2 } },
    { ...model, id: 4, subs: [{ ...mesh, mat: 3 }] },
  ],
  collisionMeshes: [
    { id: 'box', pos: 'coords', idx: 'indices' },
    { id: 'old', pos: 'wrong', idx: 'unused' },
  ],
  materials: [
    { id: 1, tex: '0001.png' },
    { id: 2, tex: 'custom_page.png', alphaMode: 'cutout' },
    { id: 3, tex: '../invalid.png' },
  ],
};
const files = await referenceFiles(props, load);
const read = (path: string) => JSON.parse(new TextDecoder().decode(files.find(f => f.path === path)!.bytes));
assert.deepEqual(loaded, ['custom_page.png']);
const result = read('ReferenceModels.json');
assert.deepEqual(result.models, [model]);
assert.deepEqual(result.collision, [props.collisionMeshes![0]]);
assert.deepEqual(result.placements, [{ i: 9, m: 3, n: 'test', cp: ['box'] }]);
assert.deepEqual(result.materials, [{ id: 2, path: 'reference/2.png', mode: 'cutout' }]);
assert.deepEqual(read('ReferenceLighting.json')[0], { i: 9, m: 3, n: 'test', la: [10, 20, 30] });
const page = files.find(f => f.path === 'Textures/reference/2.png')!;
assert.deepEqual(page.bytes, original);
assert.notEqual(page.bytes.buffer, original.buffer);
assert.equal((await referenceFiles({ ...props, models: [] }, load)).length, 1);
assert.equal(loaded.length, 1);
console.log('OpenTricky static reference models, lighting and collision filtering OK');
