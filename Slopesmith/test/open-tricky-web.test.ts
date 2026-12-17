// tier: fast
import assert from 'node:assert/strict';
import { xboxPad } from '../src/app/export/open-tricky-input';
import { bakePlacedProps } from '../src/core/export/props';
import { buildCanonicalProps } from '../src/core/export/canonical-props';
import { buildMaterialCombiner } from '../src/core/export/materials';
import { preparePropShadowMasks } from '../src/core/export/shadow-masks';
import type { PlacedProp } from '../src/core/doc/types';

// The game thread reads five little-endian words, independently of DOM events.
assert.deepEqual(xboxPad(new Set()), [0, 0, 0, 0, 0]);
const [buttons, face, grabs, stick] = xboxPad(
  new Set(['Enter', 'Space', 'ShiftRight', 'KeyA', 'KeyW', 'KeyQ', 'KeyZ']),
);
assert.equal(buttons, 0x10);
assert.equal(face, 0xff00ff);
assert.equal(xboxPad(new Set(['KeyC']))[1], 0xff00);
assert.equal(xboxPad(new Set(['ArrowDown', 'ArrowRight']))[0], 10);
assert.equal(grabs, 0xffff00);
assert.equal(stick, 0x7fff8001);
const pad = {
  axes: [0.1, 0.6, 1, -1],
  buttons: Array.from({ length: 16 }, (_, i) => ({
    touched: i === 7 || i === 13,
    pressed: i === 13,
    value: i === 7 ? 0.5 : i === 13 ? 1 : 0,
  })),
};
const analog = xboxPad(new Set(), pad);
assert.equal(analog[0], 2);
assert.equal(analog[2] >>> 24, 128);
assert.equal(analog[3] & 65535, 0);
assert.equal(analog[3] >> 16, -19660);
assert.equal(analog[4], 0x7fff7fff);

const prop: PlacedProp = { id: 'sign', level: 'GARI', name: 'Sign', model: 2, pos: [4, 8, 2], yaw: 0.3, scale: 1 };
const geometry = () => ({
  subs: [
    {
      mat: -1,
      positions: [0, 0, 0, 100, 0, 0, 100, 0, 100, 0, 0, 100],
      uvs: [0, 0, 1, 0, 1, 1, 0, 1],
      indices: [0, 1, 2, 0, 2, 3],
    },
  ],
});
const bake = bakePlacedProps([prop], geometry, buildMaterialCombiner(new Map()), 0, 0, undefined, false);
const meta = {
  bakedGroups: bake.bakedGroups,
  propClips: bake.propClips,
  propPoses: {},
  collisionSounds: {},
  collisionSoundClips: {},
  ambientSounds: {},
  propBounce: {},
  propSurfaces: {},
  propModePresence: {},
  nativeCollisions: {},
  propLighting: {},
};
const obj = buildCanonicalProps(bake.groups, meta);
const meshes = new Map<string, Uint8Array>();
const live = buildCanonicalProps(bake.groups, meta, (path, bytes) => meshes.set(path, bytes));
assert.equal(meshes.size, 1);
assert.ok(obj.text['Props.obj']);
assert.ok(!live.text['Props.obj']);
assert.equal(live.text['Instances.json'], obj.text['Instances.json']);
assert.equal(live.text['Models.json'].replaceAll('.otm', '.obj'), obj.text['Models.json']);
for (const [name, data] of meshes) {
  const lines = obj.text[name.replace(/\.otm$/, '.obj')].trim().split('\n');
  const read = (tag: string) => lines.filter(l => l.startsWith(tag + ' ')).map(l => l.split(' ').slice(1).map(Number));
  const [pos, normal, uv] = ['v', 'vn', 'vt'].map(read);
  assert.deepEqual(Array.from(new Uint32Array(data.buffer, 0, 3)), [0x314d544f, 4, 6]);
  const floats = new Float32Array(data.buffer, 12, 32);
  assert.deepEqual(
    Array.from(floats),
    pos.flatMap((p, i) => [...p, ...normal[i], ...uv[i]].map(Math.fround)),
  );
  const indices = lines
    .filter(l => l.startsWith('f '))
    .flatMap(l =>
      l
        .split(' ')
        .slice(1)
        .map(v => Number(v.split('/')[0]) - 1),
    );
  assert.deepEqual(Array.from(new Uint32Array(data.buffer, 12 + 4 * 32)), indices);
}

// The same source model can have distinct vertex lights on every placement.
// Use both a non-identity light index and a reordered triangle with an unused vertex.
const litGeometry = () => ({
  subs: [{ ...geometry().subs[0], light: [3, 1, 0, 2], indices: [2, 0, 3] }],
});
const lit = bakePlacedProps([prop], litGeometry, buildMaterialCombiner(new Map()), 0, 0, undefined, false, {
  sign: { vertex: btoa(String.fromCharCode(31, 0, 224, 131, 0, 252, 16, 194)) },
});
const colored: Uint8Array[] = [];
buildCanonicalProps(lit.groups, meta, (_, data) => colored.push(data));
assert.equal(colored.length, 1);
const binary = colored[0];
assert.deepEqual(Array.from(new Uint32Array(binary.buffer, 0, 3)), [0x324d544f, 3, 3]);
assert.deepEqual(Array.from(binary.slice(-12)), [248, 0, 0, 0, 128, 128, 128, 255, 0, 0, 248, 255]);
const short = bakePlacedProps([prop], litGeometry, buildMaterialCombiner(new Map()), 0, 0, undefined, false, {
  sign: { vertex: 'AAA=' },
});
assert.equal(short.groups[0].subs[0].colors, undefined);

const refs: string[] = [];
await preparePropShadowMasks(
  [{ ...prop, level: '@import' }],
  geometry,
  () => ({ tex: 'Custom/first.png', frames: ['first.png', 'second.png'], alphaMode: 'cutout' }),
  async ref => {
    refs.push(ref);
    return undefined;
  },
);
assert.deepEqual(refs, ['Custom/first.png']);
console.log('OpenTricky controller words, packed geometry parity, imported cutout frames OK');
