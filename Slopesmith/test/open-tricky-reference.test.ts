// tier: fast
import assert from 'node:assert/strict';
import type { V3 } from '../src/core/doc/types';
import { decodeWav, encodePcm16Wav } from '../src/core/export/wav';
import { discAccessError, discPlatform } from '../src/app/disc-platform';
import {
  circuitDescent,
  downhillPatchCount,
  downhillRoute,
  downhillSection,
  downhillSections,
  openLap,
  routeLength,
  snowGaps,
} from '../src/app/export/open-tricky-route';
import { isSceneryPatch } from '../src/core/export/terrain-scenery';
import type { RawPatch } from '../src/core/reference/terrain';
import { readLevelPatches } from '../src/shared/map-levels';
import type { PropsPayload } from '../src/core/reference/props';
import {
  discRaceDocument,
  discRaceLightmaps,
  discRaceMusic,
  splitDiscCutouts,
  trackSun,
  referenceFiles,
} from '../src/app/export/open-tricky-reference';
import { bakeTerrainCutouts } from '../src/core/export/terrain-cutouts';
import { buildMaterialCombiner } from '../src/core/export/materials';
import { buildLevelFiles, toRaw } from '../src/core/export/level';
import { decodeLightmapTexel } from '../src/core/lighting/bake';
import { decodeReferenceLightmap } from '../src/core/reference/lightmap';
import { pathSource } from './ai-path-data.fixture';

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
// A flat launch pad, a slight bend in the racing line and an inactive copy
// of the snow. This source has no native Tricky slot or staging anchors.
const patch = {
  Points: Array.from({ length: 16 }, (_, i) => [900 - (i % 4) * 600, Math.floor(i / 4) * 1500, 0]),
  SurfaceType: 1,
  TexturePath: '0000.png',
  LightmapID: 37,
  LightMapPoint: [0, 0, 0.5, 0.5],
  LightmapEncoding: 'rgb-multiply' as const,
};
const line = {
  PathPos: [0, 0, 0],
  PathPoints: [
    [0, 1500, 0],
    [100, 1000, 0],
    [-100, 1800, 0],
  ],
};
const local = {
  ...pathSource,
  root: '',
  async pathExists(path: string) {
    return path.endsWith('/Skybox/Models.json');
  },
  async readJsonOr<T>(path: string, fallback: T): Promise<T> {
    if (path.endsWith('/Patches.json')) return { Patches: [patch, { ...patch, Visable: false }] } as T;
    if (path.endsWith('/AIP.json')) return { RaceLines: [line] } as T;
    return fallback;
  },
};
const signal = new AbortController().signal;
const tour = { id: 'SSXOT_WR2_NIGHT', name: 'Compilation (Night)', source: local };
const { doc, patches } = await discRaceDocument(tour, signal);
assert.equal(doc.title, tour.name);
assert.equal(doc.referenceRevision?.level, 'local:SSXOT_WR2_NIGHT');
assert.equal(doc.referenceRevision?.slot, undefined);
assert.equal(doc.quads.length, 1);
assert.equal(doc.course.knots.length, 4, 'keep all route points in the converted race');
assert.equal(doc.course.knots[2].pos[0], -1);
assert.equal(doc.course.start?.pos[2], -7, 'do not balance the countdown grid on the rear edge');
assert.deepEqual(doc.skybox?.source, { kind: 'level', level: tour.id });
assert.equal(
  await discRaceLightmaps(
    patches,
    async path => {
      assert.equal(path, 'Lightmaps/0037.png');
      return null;
    },
    signal,
  ),
  undefined,
  'a missing source image falls back to normal lighting',
);
const rgb = new Uint8Array(128 * 128 * 4);
for (let i = 0; i < rgb.length; i += 4) rgb.set([25, 80, 160, 255], i);
const sourceLightmaps = new Map([[37, decodeReferenceLightmap(rgb, 'rgb-multiply')]]);
const rig = trackSun([patch], sourceLightmaps);
assert(rig && rig.ambient > 0 && rig.sun > 1 && rig.skyTint.endsWith('ff'), 'fit the light over the snow');
assert.equal(trackSun([{ ...patch, SurfaceType: 9 }], sourceLightmaps), undefined);
const exportFiles = buildLevelFiles(doc, [], { sourceLightmaps });
const baked = exportFiles.lightmaps['0000.png'];
const [red, green, blue] = decodeLightmapTexel(baked.data[0], baked.data[1], baked.data[2], baked.data[3]);
assert(
  Math.abs(red * 255 - 25) < 3 && Math.abs(green * 255 - 80) < 3 && Math.abs(blue * 255 - 160) < 3,
  `night light survives resampling (${red},${green},${blue})`,
);
assert.equal(JSON.parse(exportFiles.text['Patches.json']).Patches[0].LightmapID, 0);
assert.equal(patch.LightmapID, 37, 'source lightmap remains unchanged');
const tricky = await discRaceDocument({ ...tour, id: 'TRICKY_ELYSIUM' }, signal);
assert.equal(tricky.doc.referenceRevision?.slot, 'ELYSIUM');
assert.deepEqual(tricky.doc.course, tricky.doc.referenceRevision?.course, 'keep native Tricky race paths');
assert.equal(tricky.doc.quads.length, 2, 'native slot retains the original patch table');
await assert.rejects(
  discRaceDocument(
    {
      ...tour,
      source: {
        ...local,
        readJsonOr: async <T>(path: string, fallback: T) =>
          path.endsWith('/AIP.json') ? fallback : local.readJsonOr(path, fallback),
      },
    },
    signal,
  ),
  /no racing line/,
);
await assert.rejects(discRaceDocument(tour, AbortSignal.abort()), { name: 'AbortError' });
const hub = {
  ...tour,
  id: 'SSX3_TEST',
  source: {
    ...local,
    async readJsonOr<T>(path: string, fallback: T) {
      if (path.endsWith('/Instances.json'))
        return {
          Instances: [{ InstanceName: 'mdl_A_startgatedoorbig_1001', ModelID: 1, Location: [-10000, 0, 0] }],
        } as T;
      if (path.endsWith('/AIP.json'))
        return {
          RaceLines: [line],
          AIPaths: [
            { ...line, Respawnable: true },
            { PathPos: [-10000, 0, 0], PathPoints: [[0, 3000, -300]], Respawnable: true },
            { PathPos: [-10000, 3200, -300], PathPoints: [[0, 3000, -300]], Respawnable: true },
            { PathPos: [-10000, 11000, -600], PathPoints: [[0, 3000, -300]], Respawnable: true },
          ],
        } as T;
      return local.readJsonOr(path, fallback);
    },
  },
};
const gate = (await discRaceDocument(hub, signal)).doc.course;
assert.equal(gate.knots[0].pos[0], 100, 'start at the race gates instead of the hub');
assert.equal(gate.knots.at(-1)?.pos[2], -62, 'stop before the gap to the next section');
// Transparent terrain (including hidden bridges) must go through the
// prop pass, with native UVs, collision and the local texture source intact.
const fence = {
  ...patch,
  TexturePath: 'fence.png',
  UVPoints: [
    [0.125, 0.75],
    [0.375, 0.75],
    [0.125, 0.5],
    [0.375, 0.5],
  ],
};
const tilesRead: string[] = [];
const separated = await splitDiscCutouts(
  [patch, fence, fence],
  'local:MADTRIX_TEST',
  async name => {
    tilesRead.push(name);
    const alpha = name === 'fence.png' ? 0 : 255;
    return { w: 2, h: 1, data: new Uint8Array([255, 0, 255, alpha, 127, 127, 127, 255]) };
  },
  signal,
);
assert.deepEqual(tilesRead.sort(), ['0000.png', 'fence.png']);
assert.deepEqual(separated.terrain, [patch]);
const combo = buildMaterialCombiner(new Map());
const masked = bakeTerrainCutouts(separated.pages, combo);
assert.equal(masked.length, 1);
assert.match(masked[0].name, /^ImportSolid_/);
assert.equal(masked[0].subs[0].indices.length, 48);
assert.equal(masked[0].collision?.indices.length, 48, 'curved trail cutouts retain their contact surface');
// A vertically stacked sign atlas must still select its original row
// after geometry.py reads the bottom-origin model UVs back into Xbox V.
const uv = masked[0].subs[0].uvs;
for (const [i, corner] of [0, 2, 1, 3].entries()) {
  const offset = [0, 2, 6, 8][i] * 2;
  assert.deepEqual([uv[offset], 1 - uv[offset + 1]], fence.UVPoints[corner]);
}
assert.deepEqual(masked[0].subs[0].positions.slice(0, 3), fence.Points[0]);
assert.equal(combo.texCopies[0].level, 'local:MADTRIX_TEST');
assert.equal(combo.alphaOverrides[combo.texCopies[0].dest], 'cutout');

// A motorized circuit opens uphill. Its reverse descent stays on the
// existing centreline and ends before the next climb.
const loop: V3[] = [
  [0, 10, 0],
  [0, 20, -50],
  [0, 40, -100],
  [0, 55, -150],
  [0, 60, -200],
  [0, 35, -250],
];
const sprint = circuitDescent(loop)!;
assert.equal(sprint.reverse, true);
assert.deepEqual(sprint.points, loop.slice(0, 5).reverse());
assert.equal(
  circuitDescent([
    [0, 0, 0],
    [0, 0, 50],
    [0, 0, 100],
    [0, 0, 150],
  ]),
  undefined,
);
assert.equal(
  circuitDescent([
    [0, 20, 0],
    [0, 10, 50],
    [0, 0, 100],
    [0, -5, 500],
  ]),
  undefined,
);
// Speed from a descent carries riders over a short rise and along the flat.
// A climb long enough to stop them, or a gap in the track, ends the sprint.
const descent: V3[] = Array.from({ length: 7 }, (_, i) => [0, 100 - 10 * i, 50 * i]);
const rise: V3[] = [
  [0, 48, 350],
  [0, 40, 400],
  [0, 40, 450],
];
const carried = circuitDescent([...descent, ...rise])!;
assert.deepEqual(carried.points, [...descent, ...rise]);
assert.equal(carried.reverse, false);
assert.deepEqual(circuitDescent([...descent, ...rise, [0, 80, 500]])!.points, carried.points);
assert.deepEqual(circuitDescent([...descent, [0, 30, 500], [0, 20, 550]])!.points, descent);
// Snow under the line ends in a hole between the third and fourth points.
// A 4 m seam and a patch far below the line do not count.
const strip = (from: number, to: number, drop = 0): RawPatch =>
  ({
    SurfaceType: 1,
    Points: Array.from({ length: 16 }, (_, i) => {
      const z = from + ((to - from) * (i % 4)) / 3;
      return toRaw([(i >> 2) * 10 - 15, 100 - z / 5 - drop, z]);
    }),
  }) as RawPatch;
const holed = [strip(-5, 60), strip(64, 110), strip(130, 305), strip(105, 135, 40)];
const holes = snowGaps(descent, holed);
assert.deepEqual(holes, [false, false, false, true, false, false, false]);
assert.deepEqual(circuitDescent(descent, holes)!.points, descent.slice(3));
assert.deepEqual(circuitDescent([...descent].reverse(), [...holes.slice(1), false].reverse()), {
  points: descent.slice(3),
  reverse: true,
});
assert.equal(routeLength(descent), '300 m');
assert.equal(
  routeLength([
    [0, 0, 0],
    [0, 500, 3219],
  ]),
  '3.2 km',
);
const sprintDoc = await discRaceDocument({ ...tour, id: 'SLEDSTORM_TRACK01', circuit: loop }, signal, 0, sprint.points);
assert.equal(sprintDoc.doc.laps, 1);
assert.deepEqual(
  sprintDoc.doc.course.knots.map(k => k.pos),
  sprint.points,
);
assert.equal(loop[0][1], 10);

// The game compares an off-line rider with the whole race line and accepts the
// nearest point, however far along it is. A lap ends beside its own start, so
// neither the grid nor the snow behind it can be nearest to the finish.
const lap: V3[] = [
  [0, 0, 0],
  [0, 5, 150],
  [0, 0, 300],
  [150, -5, 300],
  [300, -10, 300],
  [300, -10, 0],
  [300, -10, -200],
  [150, -5, -200],
  [0, -2, -200],
  [0, -1, -40],
];
const metresLeft = (level: { text: Record<string, string> }, x: number, z: number) => {
  const [race] = JSON.parse(level.text['AIP.json']).RaceLines;
  const [qx, qy] = toRaw([x, 0, z]);
  let [px, py] = race.PathPos;
  let arc = 0,
    station = 0,
    best = Infinity;
  for (const [dx, dy] of race.PathPoints) {
    const length = Math.hypot(dx, dy);
    const along = length && ((qx - px) * dx + (qy - py) * dy) / length ** 2;
    const t = Math.max(0, Math.min(1, along));
    const distance = Math.hypot(qx - px - t * dx, qy - py - t * dy);
    if (distance < best) [best, station] = [distance, arc + t * length];
    [px, py, arc] = [px + dx, py + dy, arc + length];
  }
  return (race.DistanceToFinish - station) / 100;
};
const lapDoc = await discRaceDocument(
  {
    ...tour,
    id: 'SLEDSTORM_TRACK01',
    source: {
      ...local,
      async readJsonOr<T>(path: string, fallback: T) {
        const raw = lap.map(toRaw);
        const steps = raw.slice(1).map((q, i) => q.map((v, k) => v - raw[i][k]));
        if (path.endsWith('/AIP.json'))
          return { AIPaths: [{ PathPos: raw[0], PathPoints: steps, Respawnable: true }] } as T;
        return local.readJsonOr(path, fallback);
      },
    },
  },
  signal,
);
const lapEnd = lapDoc.doc.course.knots.at(-1)!.pos;
assert(Math.hypot(lapEnd[0], lapEnd[2]) >= 100, 'the finish is clear of the starting grid');
assert(Math.hypot(lapEnd[0], lapEnd[2]) < 110, 'the lap keeps the rest of its closing stretch');
const lapLevel = buildLevelFiles(lapDoc.doc, [], { lighting: false });
const lapLength = metresLeft(lapLevel, 0, 0);
assert(lapLength > 1200, 'the race still covers the whole lap');
for (const x of [-6, -3, 0, 3, 6])
  for (const z of [2, 0, -10, -20, -30])
    assert(metresLeft(lapLevel, x, z) > lapLength - 5, `a rider at ${x}, ${z} is still at the start of the lap`);
assert.equal(openLap(loop), loop, 'a route that ends elsewhere is unchanged');
// An authored loop keeps the finish where it was placed. Its line stops short of the grid.
const authored = {
  ...lapDoc.doc,
  course: { ...lapDoc.doc.course, knots: lap.map(pos => ({ ...lapDoc.doc.course.knots[0], pos })) },
};
const authoredLevel = buildLevelFiles(authored, [], { lighting: false });
assert(Math.abs(metresLeft(authoredLevel, 0, -40)) < 1, 'the finish stays at the end of the drawn line');
for (const x of [-4, 0, 4]) assert(metresLeft(authoredLevel, x, 0) > 1200, 'no rider starts beyond the finish');

// Sled Storm stores one time window per frame, with matrix-only placement.
const frames = [0, 1].map(i => ({
  ModelID: 3 + i,
  InstanceName: 'Lamp',
  TransformMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -800, 300, 400, 1],
  VisibilityCycle: [2, 1.25, i, i + 1],
}));
const sled = await discRaceDocument(
  {
    ...tour,
    id: 'SLEDSTORM_TRACK01',
    source: {
      ...local,
      async readJsonOr<T>(path: string, fallback: T) {
        if (path.endsWith('/Instances.json')) return { Instances: frames } as T;
        return local.readJsonOr(path, fallback);
      },
    },
  },
  signal,
);
assert.equal(sled.doc.props?.length, 1);
assert.equal(sled.doc.props?.[0].model, 4);
assert.deepEqual(sled.doc.props?.[0].pos, [8, 4, -3]);
assert(!('Location' in frames[0]), 'decoding leaves the source animation intact');

// Follow snow below an unrelated bridge. A lower disconnected slope, a
// hidden copy and scenery must not become shortcuts or finish locations.
const slope = (from: number, to: number, start: number, drop: number) => ({
  ...patch,
  Points: Array.from({ length: 16 }, (_, i) => {
    const u = Math.floor(i / 4) / 3;
    return [1800 - (i % 4) * 1200, 100 * (from + (to - from) * u), 100 * (start - drop * u)];
  }),
});
const snow = slope(0, 300, 0, 75);
const obstacles = [
  slope(80, 140, 25, 0),
  slope(340, 600, -85, 65),
  { ...slope(300, 600, -75, 75), Visable: false },
  { ...slope(300, 600, -75, 75), SurfaceType: 9 },
];
const start: V3[] = [
  [0, 0, 0],
  [0, -1, -4],
];
const lineOnSnow = downhillRoute([snow, ...obstacles], start)!;
assert.deepEqual(lineOnSnow[0], start[0]);
assert(lineOnSnow.at(-1)![2] < -250 && lineOnSnow.at(-1)![2] > -300);
assert(lineOnSnow.every(([, y, z]) => Math.abs(y - z / 4) < 0.01));
assert.equal(downhillRoute([slope(0, 300, 0, 0)], start), null);
assert.equal(downhillRoute([snow], []), null);
assert.equal(downhillRoute(obstacles, start), null);
// A low obstruction should move the route sideways. A high one leaves
// the same snow rideable underneath it.
const crossing = (height: number) => {
  const beam = slope(100, 124, height - 25, 6);
  return { ...beam, SurfaceType: 9, Points: beam.Points.map(([x, y, z]) => [x / 6, y, z]) };
};
const around = downhillRoute([snow, crossing(2)], start)!;
const nearBeam = around.filter(([, , z]) => z < -100 && z > -124);
assert(nearBeam.length && nearBeam.every(([x]) => Math.abs(x) > 3), 'pass beside the low beam');
assert.deepEqual(downhillRoute([snow, crossing(12)], start), downhillRoute([snow], start));
// No control point is within five metres of the trail. The span still
// runs straight through the snow, like the arch supports in Las Vegas.
const support = {
  ...crossing(2),
  Points: crossing(2).Points.map(([x], i) => [x, 11200, -3600 + Math.floor(i / 4) * 1600]),
};
const nearSupport = downhillRoute([snow, support], start)!.filter(([, , z]) => Math.abs(z + 112) < 8);
assert(nearSupport.length && nearSupport.every(([x]) => Math.abs(x) > 3), 'clear a tall support');
const auto = await discRaceDocument(
  {
    ...tour,
    id: 'MADTRIX_AN_ANTARTICA',
    downhill: { start, patchCount: 1 },
    source: {
      ...local,
      async readJsonOr<T>(path: string, fallback: T) {
        if (path.endsWith('/Patches.json')) return { Patches: [snow] } as T;
        if (path.endsWith('/AIP.json')) return fallback;
        return local.readJsonOr(path, fallback);
      },
    },
  },
  signal,
);
assert.deepEqual(
  auto.doc.course.knots.map(k => k.pos),
  lineOnSnow,
);
assert(
  auto.doc.course.knots.every(k => k.width === 9),
  'keep the AI within the generated downhill corridor',
);
assert.equal(downhillSections(100), 1);
const tiles = Array.from({ length: 10000 }, (_, i) => (i < 5000 ? slope(0, 30, 0, 7.5) : slope(270, 300, -67.5, 7.5)));
const paintedWall = {
  ...patch,
  Points: patch.Points.map(([x, y, z]) => [x, z, y]),
  LightColorPoints: patch.Points.map(() => [0.25, 0.5, 0.75]),
};
assert(isSceneryPatch(paintedWall), 'a snow-covered vertical building can use an HD mesh');
assert(!isSceneryPatch({ ...paintedWall, Points: patch.Points }));
assert(!isSceneryPatch({ ...paintedWall, SurfaceType: 9, TexturePath: 'lv_ski_path2.png' }));
const hotel = { ...paintedWall, SurfaceType: 9, TexturePath: 'hotel.png' };
const city = [patch, ...Array.from({ length: 20000 }, (_, i) => (i % 2 ? hotel : paintedWall))];
assert.equal(downhillPatchCount(city), 1);
const bankedTrail = [patch, paintedWall, ...Array<typeof hotel>(8000).fill(hotel)];
assert.equal(downhillPatchCount(bankedTrail), 2, 'retain snow banks when only buildings must move');
const kept = await splitDiscCutouts(bankedTrail, 'local:MADTRIX_TEST', async () => null, signal);
assert.deepEqual(kept.terrain, [patch, paintedWall]);
const distant = { ...paintedWall, Points: paintedWall.Points.map(([x, y, z]) => [x + 12000, y, z]) };
const mixed = [patch, paintedWall, ...Array<typeof distant>(8000).fill(distant)];
assert.equal(downhillPatchCount(mixed), 2, 'prefer the bank continuous with the trail over distant walls');
// A full Sled Storm circuit can exceed the Xbox terrain budget even for a
// short sprint. Keep the trail and its bank, with the cliffs in solid meshes.
const berg = {
  ...tour,
  id: 'SLEDSTORM_TRACK03',
  source: {
    ...local,
    async readJsonOr<T>(path: string, fallback: T) {
      if (path.endsWith('/Patches.json')) return { Patches: mixed } as T;
      return local.readJsonOr(path, fallback);
    },
  },
};
for (const route of [undefined, sprint.points]) {
  const race = await discRaceDocument(berg, signal, 0, route);
  assert.deepEqual(
    race.patches.map(p => p.Points),
    [patch.Points, paintedWall.Points],
  );
  assert.equal(race.doc.course.knots.length, route?.length ?? 4);
  const cliffs = [...race.cutouts!.values()].flat();
  assert.equal(cliffs.length + race.patches.length, mixed.length);
  assert(cliffs.every(p => p.Points === distant.Points && p.LightColorPoints === distant.LightColorPoints));
}
// Beast from the East has too few cliffs, so the snow farthest from the race
// moves as well.
const flatSnow = (x: number) => ({
  ...paintedWall,
  Points: patch.Points.map(([a, b, c]) => [a + x, b, c]),
});
const open = [patch, paintedWall, ...Array.from({ length: 8200 }, (_, i) => flatSnow(-(i % 41) * 1000))];
assert.equal(downhillPatchCount(open), open.length, 'without a route, no snow is known to be distant');
const openSled = {
  ...berg,
  id: 'SLEDSTORM_TRACK04',
  source: {
    ...berg.source,
    async readJsonOr<T>(path: string, fallback: T) {
      if (path.endsWith('/Patches.json')) return { Patches: open } as T;
      return local.readJsonOr(path, fallback);
    },
  },
};
const beast = await discRaceDocument(openSled, signal);
const away = [...beast.cutouts!.values()].flat();
assert.equal(away.length + beast.patches.length, open.length, 'every patch is still drawn');
assert(beast.patches.length <= 30 * 256 && beast.patches.length > 7000, 'move only as much snow as necessary');
const offset = (p: { Points: number[][] }) => Math.abs(p.Points[0][0] - patch.Points[0][0]);
const snowAway = away.filter(p => !isSceneryPatch(p));
assert(snowAway.length > 0 && snowAway.every(p => beast.scenery!.has(p)));
const farthestKept = Math.max(...beast.patches.map(offset));
assert(
  snowAway.every(p => offset(p) >= farthestKept),
  'nothing nearer to the race moves before the farthest snow',
);
// The raw X axis is mirrored, so the farthest snow is 400 m along editor X.
const last = open.at(-1)!;
const farMarker: V3 = [-last.Points[5][0] / 100, last.Points[5][2] / 100, -last.Points[5][1] / 100];
assert(!beast.patches.some(p => p.Points === last.Points));
const practiceRun = await discRaceDocument(openSled, signal, farMarker);
assert(
  practiceRun.patches.some(p => p.Points === last.Points),
  'keep the terrain under a practice marker',
);
const [flatHull] = bakeTerrainCutouts(new Map([['local:TEST/a.png', [snowAway[0]]]]), combo, beast.scenery);
assert.equal(flatHull.collision?.indices.length, 6);
assert.equal(flatHull.subs[0].indices.length, 24, 'the visible snow keeps its curve');
const trim = { ...paintedWall, TexturePath: 'stone_snow.png' };
const combined = [patch, paintedWall, trim, ...mixed.slice(2)];
assert.equal(downhillPatchCount(combined), 3, 'use spare slots for a bank across a material seam');
const scattered = [
  ...Array(7500).fill(patch),
  ...Array.from({ length: 500 }, (_, n) => ({ ...hotel, TexturePath: n + '.png' })),
];
assert.equal(downhillPatchCount(scattered), scattered.length, 'many small scenery draws also consume course memory');
const fixtures = {
  ...local,
  async readJsonOr<T>(path: string, fallback: T): Promise<T> {
    if (!path.endsWith('/Patches.json')) return fallback;
    return {
      Patches: [
        'dc_policecar.png',
        'lv_lattice.png',
        'sh_snowmaker.png',
        'mk_ice.png',
        'sh_jumps.png',
        'sh_turns_big.png',
      ].map(TexturePath => ({
        ...patch,
        TexturePath,
        SurfaceType: 5,
      })),
    } as T;
  },
};
assert.deepEqual(
  (await readLevelPatches(fixtures, 'MADTRIX_TEST')).patches.map(p => p.SurfaceType),
  [9, 9, 9, 5, 1, 1],
);
assert.deepEqual(
  (await readLevelPatches(fixtures, 'SSX3_TEST')).patches.map(p => p.SurfaceType),
  [5, 5, 5, 5, 5, 5],
);
assert.deepEqual(downhillSection(city, lineOnSnow, 0).points, lineOnSnow);
const buildings = await splitDiscCutouts(city, 'local:MADTRIX_TEST', async () => null, signal);
assert.deepEqual(buildings.terrain, [patch]);
const [building] = bakeTerrainCutouts(new Map([['local:MADTRIX_TEST/hotel.png', [hotel]]]), combo);
assert.equal(building.collision?.indices.length, 6);
assert.equal(building.subs[0].indices.length, 24);
assert.deepEqual(building.ambient?.map(Math.round), [64, 128, 192]);
assert.equal(building.subs[0].colors?.length, 9);
assert.equal(building.subs[0].colors![0] >>> 0, 0xff604020);
const firstRun = downhillSection(tiles, lineOnSnow, 0);
const lastRun = downhillSection(tiles, lineOnSnow, downhillSections(tiles.length) - 1);
assert(firstRun.patches.length < tiles.length);
assert(firstRun.patches.includes(tiles[0]));
assert(lastRun.patches.includes(tiles[tiles.length - 1]));
assert.equal(firstRun.points[0], lineOnSnow[0]);
assert.equal(lastRun.points.at(-1), lineOnSnow.at(-1));
const blockedGrid = lastRun.points[0];
const arch = {
  ...patch,
  SurfaceType: 9,
  Points: Array.from({ length: 16 }, (_, i) => [
    ((i % 4) - 1) * 400,
    -100 * blockedGrid[2],
    100 * (blockedGrid[1] + Math.floor(i / 4)),
  ]),
};
const shifted = downhillSection([...tiles, arch], lineOnSnow, 1);
assert(shifted.points[0][2] > blockedGrid[2] + 10, 'room for the grid in front of a building');
assert(firstRun.points.includes(shifted.points[0]), 'successive sections still overlap');
assert.deepEqual(downhillSection(tiles, lineOnSnow, lineOnSnow.at(-2)!).points, lastRun.points);
assert.throws(() => downhillSection(tiles, lineOnSnow, 100), /downhill section/);

const songRead = async (path: string) => {
  const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  switch (path) {
    case 'Audio/Music/playlist.json':
      return json(['../bad', 'mix', 'full']);
    case 'Audio/Music/mix/graph.json':
      return json({ Tracks: 2, Samples: [{ Wav: 'a.wav' }, { Wav: 'b.wav' }] });
    case 'Audio/Music/full/graph.json':
      return json({ Tracks: 1, Samples: [{ Wav: 'chunk.wav', Seconds: 186 }] });
    case 'Audio/Music/full/chunk.opus':
      return original;
    default:
      throw new Error('unexpected song read ' + path);
  }
};
assert.equal(await discRaceMusic(songRead, signal), original);
assert.equal(await discRaceMusic(async () => null, signal), undefined);
const chunks = [encodePcm16Wav([Float32Array.of(0.25, 0.5)], 22050), encodePcm16Wav([Float32Array.of(-0.5)], 22050)];
const stream = async (path: string) => {
  if (path.endsWith('.wav')) return chunks[path.endsWith('a.wav') ? 0 : 1];
  return new TextEncoder().encode(
    JSON.stringify(
      path.endsWith('playlist.json')
        ? ['stream']
        : {
            Tracks: 1,
            Events: 0,
            Nodes: [
              { Index: 0, Sample: 0, Links: [2] },
              { Index: 1, Sample: 1, Links: [2] },
              { Index: 2, Sample: 2, Links: [1] },
            ],
            Samples: ['a.wav', 'b.wav'].map(Wav => ({ Wav, Seconds: 1 })),
          },
    ),
  );
};
const complete = decodeWav((await discRaceMusic(stream, signal))!);
assert.equal(complete.sampleRate, 22050);
assert.deepEqual(
  Array.from(complete.channels[0]),
  [1, 0].flatMap(i => Array.from(decodeWav(chunks[i]).channels[0])),
  'join in graph order with no sample rounding',
);
assert.equal(
  await discRaceMusic(path => (path.endsWith('b.wav') ? Promise.resolve(null) : stream(path)), signal),
  undefined,
);

assert.match(discAccessError(new DOMException('', 'NotReadableError')), /Choose the disc again/);
assert.match(discAccessError(new DOMException('', 'QuotaExceededError')), /Unload unused maps/);
assert.equal(discAccessError(new Error('Wrong game')), 'Wrong game');
const image = new Uint8Array(33 * 2048);
const magic = new TextEncoder().encode('MICROSOFT*XBOX*MEDIA');
image.set(magic, 32 * 2048);
assert.equal(await discPlatform(new Blob([image])), undefined, 'a lone signature is insufficient');
image.set(magic, image.length - magic.length);
assert.equal(await discPlatform(new Blob([image])), 'Xbox');
image.fill(0);
image.set(new TextEncoder().encode('CD001\x01\x00PLAYSTATION'), 16 * 2048 + 1);
assert.equal(await discPlatform(new Blob([image])), 'PlayStation');
console.log('OpenTricky reference models, collision, direct ISO courses and native lighting OK');
