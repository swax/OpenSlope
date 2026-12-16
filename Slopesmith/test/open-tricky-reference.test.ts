// tier: fast
import assert from 'node:assert/strict';
import type { V3 } from '../src/core/doc/types';
import { circuitDescent, downhillRoute, downhillSection, downhillSections } from '../src/app/export/open-tricky-route';
import type { PropsPayload } from '../src/core/reference/props';
import {
  discRaceDocument,
  discRaceLightmaps,
  discRaceMusic,
  splitDiscCutouts,
  referenceFiles,
} from '../src/app/export/open-tricky-reference';
import { bakeTerrainCutouts } from '../src/core/export/terrain-cutouts';
import { buildMaterialCombiner } from '../src/core/export/materials';
import { buildLevelFiles } from '../src/core/export/level';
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
assert.deepEqual(masked[0].subs[0].uvs.slice(0, 2), fence.UVPoints[0]);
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
const sprintDoc = await discRaceDocument({ ...tour, id: 'SLEDSTORM_TRACK01', circuit: loop }, signal, 0, sprint.points);
assert.equal(sprintDoc.doc.laps, 1);
assert.deepEqual(
  sprintDoc.doc.course.knots.map(k => k.pos),
  sprint.points,
);
assert.equal(loop[0][1], 10);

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
assert.equal(downhillSections(100), 1);
const tiles = Array.from({ length: 10000 }, (_, i) => (i < 5000 ? slope(0, 30, 0, 7.5) : slope(270, 300, -67.5, 7.5)));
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
console.log('OpenTricky reference models, collision, direct ISO courses and native lighting OK');
