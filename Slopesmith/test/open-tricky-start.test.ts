// tier: fast
import assert from 'node:assert/strict';
import { exposedGrinds } from '../src/app/export/open-tricky-rails';
import { downhillGrid, practiceStart } from '../src/app/export/open-tricky-start';
import { straightCourse, blankMountain } from '../src/core/doc/mountain';
import type { V3 } from '../src/core/doc/types';
import { buildMountainLevel, toRaw } from '../src/core/export/level';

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
// A generated grid can straddle the edge of a bank even at a valid
// centre. Put both race modes' starts on the actual deck under each lane.
const banked = { ...hill, quadIds: ['bank', 'roof'], course: { ...course, start: { pos: marker } } };
const original = structuredClone(banked);
const files = buildMountainLevel(banked, [], { lighting: false, seatGates: true });
for (const name of ['AIP.json', 'SOP.json']) {
  const network = JSON.parse(files.text[name]);
  const starts = network.StartPosList.map((i: number) => network.AIPaths[i].PathPos) as V3[];
  assert.equal(starts.length, 6);
  for (const [x, , z] of starts) {
    const expected = marker[1] + 0.4 * (-x / 100 - marker[0]);
    assert.ok(Math.abs(z / 100 - expected) < 0.001, name + ' seats follow the bank');
  }
}
assert.deepEqual(banked, original);
const roof: V3 = [marker[0], marker[1] + 20, marker[2]];
for (const seat of positions(roof)) assert.equal(seat[2], roof[1] * 100);
const finish = { pos: marker };
assert.throws(() => practiceStart({ ...doc, course: { ...course, finish } }, marker), /five metres/);
assert.deepEqual(doc, unchanged);
// A Mad Trix grind strip can continue under the trail. Riding it there
// causes a permanent fall through otherwise continuous snow.
const flat = {
  ...doc,
  vertices: floor(0, 0, 0).map((n, i) => (i % 3 === 1 ? 0 : n)),
  quads: [[0, 1, 2, 3]],
};
// A single skier on the left of an eleven-metre trail fits, but a
// centred six-rider field there would put two boards onto the bank.
const startCourse = { ...straightCourse(), start: { pos: [-3.5, 0, 0] as V3 } };
startCourse.knots.forEach((k, i) => (k.pos = [0, -i, -10 * i]));
const narrow = {
  ...flat,
  course: startCourse,
  vertices: flat.vertices.map((n, i) => (i % 3 ? n : n * 0.55)),
};
const shifted = downhillGrid(narrow);
assert(Math.abs(shifted[0]) < 1.4 && Math.abs(shifted[2]) < 0.1, JSON.stringify(shifted));
assert.deepEqual(startCourse.start.pos, [-3.5, 0, 0]);
assert.deepEqual(downhillGrid({ ...flat, course: startCourse }), startCourse.start.pos);
// Keep a practice row on a steep deck, with no flatter alternative.
const steep = { ...narrow, vertices: narrow.vertices.map((v, i, a) => (i % 3 === 1 ? a[i - 1] * 0.8 : v)) };
const edge: V3 = [-3.5, -2.8, 0];
const practice = JSON.parse(new TextDecoder().decode(practiceStart(steep, edge).bytes)) as typeof paths;
for (const {
  PathPos: [x, , h],
} of practice) {
  assert(Math.abs(x) <= 550 && Math.abs(h + x * 0.8) < 0.001);
}
assert.deepEqual(edge, [-3.5, -2.8, 0]);
const grind = (nodes: V3[]) => ({ kind: 'grind' as const, height: 0, bare: true, id: 'pipe', name: 'Pipe', nodes });
const crossing = grind([
  [-8, 3, 0],
  [0, -2, 0],
  [8, 3, 0],
]);
const whole = grind([
  [-8, 3, 1],
  [8, 1, 1],
]);
const covered = grind([
  [-8, -2, 2],
  [8, -2, 2],
]);
const motion = { ...covered, kind: 'motion' as const };
const rails = [crossing, whole, covered, motion];
const savedRails = structuredClone(rails);
const [left, right, untouched, track, ...extra] = exposedGrinds({ ...flat, rails });
assert.equal(untouched, whole);
assert.equal(track, motion);
assert.equal(extra.length, 0);
assert.notEqual(left.id, right.id);
assert.deepEqual(left.nodes[0], crossing.nodes[0]);
assert.deepEqual(right.nodes.at(-1), crossing.nodes.at(-1));
assert.ok(left.nodes.at(-1)![0] < 0 && right.nodes[0][0] > 0);
assert.ok(left.nodes.at(-1)![1] >= 0.2 && right.nodes[0][1] >= 0.2);
assert.deepEqual(rails, savedRails);
console.log('OpenTricky practice grid, banks, decks, heading, exposed grinds and course preservation OK');
