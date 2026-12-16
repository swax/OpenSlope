// tier: fast
import assert from 'node:assert/strict';
import { practiceStart } from '../src/app/export/open-tricky-start';
import { straightCourse, blankMountain } from '../src/core/doc/mountain';
import type { V3 } from '../src/core/doc/types';
import { toRaw } from '../src/core/export/level';

const course = straightCourse(100, 75, 25);
const doc = { ...blankMountain(), course };
const unchanged = structuredClone(doc);
const marker: V3 = [-43, -33, -52];
const file = practiceStart(doc, marker);
assert.equal(file.path, 'PracticeStart.json');
assert.deepEqual(doc, unchanged);
const paths = JSON.parse(new TextDecoder().decode(file.bytes)) as { PathPos: V3; PathPoints: V3[] }[];
assert.equal(paths.length, 6);
for (const [axis, coordinate] of toRaw(marker).entries()) {
  assert.ok(Math.abs(paths.reduce((s, p) => s + p.PathPos[axis], 0) / 6 - coordinate) < 0.01);
}
for (const path of paths) {
  const [x, y, z] = path.PathPoints[0];
  assert.ok(x > 0 && y > 0 && z < 0);
  assert.ok(Math.abs(x - y) < 0.001, 'Off-centre starts should face downhill');
  assert.ok(path.PathPoints.every(p => p.every(Number.isFinite)));
}
assert.throws(() => practiceStart(doc, [1, Number.NaN, 4]), /valid start/);
assert.throws(() => practiceStart(doc, course.knots.at(-1)!.pos), /five metres/);
// The same start on two crossing slopes must use the bank at the clicked
// elevation. A roof above both must not get snapped down to the trail.
const floor = (x: number, y: number, z: number) => [
  x - 10,
  y - 4,
  z - 10,
  x - 10,
  y - 4,
  z + 10,
  x + 10,
  y + 4,
  z - 10,
  x + 10,
  y + 4,
  z + 10,
];
const hill = {
  ...doc,
  vertices: [...floor(...marker), ...floor(marker[0], marker[1] + 14, marker[2])],
  quads: [
    [0, 1, 2, 3],
    [4, 5, 6, 7],
  ],
};
const positions = (pos: V3) =>
  (JSON.parse(new TextDecoder().decode(practiceStart(hill, pos).bytes)) as typeof paths).map(p => p.PathPos);
for (const rise of [0, 14]) {
  for (const [rawX, , rawZ] of positions([marker[0], marker[1] + rise, marker[2]])) {
    const expected = marker[1] + rise + 0.4 * (-rawX / 100 - marker[0]);
    assert.ok(Math.abs(rawZ / 100 - expected) < 0.001, 'A banked starting line must sit on the selected deck');
  }
}
const roof: V3 = [marker[0], marker[1] + 20, marker[2]];
for (const seat of positions(roof)) assert.equal(seat[2], roof[1] * 100);
const finish = { pos: marker };
assert.throws(() => practiceStart({ ...doc, course: { ...course, finish } }, marker), /five metres/);
assert.deepEqual(doc, unchanged);
console.log('OpenTricky practice grid, banks, decks, heading and course preservation OK');
