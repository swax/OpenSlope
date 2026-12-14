// tier: fast
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createTerrainDraw } from '../src/app/viewport/mesh/terrain-draw';
import { createPropDrawCull } from '../src/app/viewport/scene/range-cull';
import { updateVisibleWorldMatrices } from '../src/app/viewport/scene/visible-matrices';

const source = new THREE.BufferGeometry();
source.setIndex([0, 1, 2, 3, 4, 5, 6, 7, 8]);
source.addGroup(0, 3, 1);
source.addGroup(3, 3, 0);
source.addGroup(6, 3, 1);
const boxes = new Float32Array([0, 0, 0, 1, 1, 1, 900, 0, 0, 901, 1, 1, 95, 0, 0, 350, 1, 1]);
const terrain = createTerrainDraw(source, 3, boxes);
const eye = new THREE.Vector3();
const draw = terrain.geometry(eye, null);
assert.deepEqual([...draw.index!.array], [3, 4, 5, 0, 1, 2, 6, 7, 8]);
assert.deepEqual(
  draw.groups.map(g => [g.materialIndex, g.count]),
  [
    [0, 3],
    [1, 6],
  ],
);
assert.deepEqual([...source.index!.array], [0, 1, 2, 3, 4, 5, 6, 7, 8], 'pick order unchanged');
source.setAttribute('color', new THREE.BufferAttribute(new Float32Array(27), 3));
assert.equal(draw.getAttribute('color'), source.getAttribute('color'), 'relighting shares updated attributes');
const visible = (x: number, range: number | null) => {
  const g = terrain.geometry(eye.set(x, 0, 0), range);
  return [...g.index!.array.slice(0, g.drawRange.count)];
};
assert.deepEqual(visible(0, 100), [0, 1, 2, 6, 7, 8], 'the near edge of a long patch stays visible');
const version = draw.index!.version;
visible(10, 100);
assert.equal(draw.index!.version, version, 'short moves reuse the index');
assert.deepEqual(visible(900, 100), [3, 4, 5]);
assert.deepEqual(visible(900, 1200), [3, 4, 5, 0, 1, 2, 6, 7, 8]);
assert.deepEqual(visible(1500, 100), []);
source.setIndex([0, 0, 0, 3, 4, 5, 6, 7, 8]);
assert.deepEqual(visible(0, null), [3, 4, 5, 0, 0, 0, 6, 7, 8], 'hidden faces remain collapsed');
source.setIndex([0, 1, 2, 3, 4, 5, 6, 7, 8]);
assert.deepEqual(visible(0, null), [3, 4, 5, 0, 1, 2, 6, 7, 8], 'a replaced pick index is observed');
boxes[6] = 0;
terrain.invalidate();
assert.equal(visible(0, 100).length, 9);
boxes[6] = 900;
terrain.invalidate();
assert.equal(visible(0, 100).length, 6, 'sculpted bounds update without moving the viewer');
terrain.dispose();

const props = new THREE.Group();
props.scale.z = -1;
const cull = createPropDrawCull();
function placement(z: number) {
  const root = new THREE.Group();
  root.matrixAutoUpdate = false;
  root.matrix.makeTranslation(0, 0, z);
  const member = new THREE.Group();
  member.matrixAutoUpdate = false;
  member.matrix.makeTranslation(0, 0, 200);
  member.add(new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10)));
  root.add(member);
  props.add(root);
  cull.add(root);
  return root;
}
const close = placement(500),
  far = placement(-900),
  disabled = placement(1000);
disabled.visible = false;
eye.set(0, 0, -700);
cull.apply(props, eye, 100);
updateVisibleWorldMatrices(props);
assert(close.visible && !far.visible, 'reflected parent and member offsets enter the distance test');
cull.restore();
assert(far.visible && !disabled.visible, 'effects and hidden props keep their own visibility');
far.matrix.makeTranslation(0, 0, 500);
cull.apply(props, eye, 100);
updateVisibleWorldMatrices(props);
assert(far.visible);
assert.equal(far.matrixWorld.elements[14], -500, 'a moved placement reappears at its live pose');
cull.restore();
cull.clear();
cull.apply(props, eye.set(0, 0, 0), 100);
assert(close.visible, 'previous placements are released on a rebuild');
console.log('Authored terrain draws and prop visibility PASS');
