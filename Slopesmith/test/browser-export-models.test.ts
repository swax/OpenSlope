// tier: fast
import assert from 'node:assert/strict';
import { browserExportProvider } from '../src/app/export/provider';
import { blankMountain } from '../src/core/doc/mountain';
import { buildExportFolder } from '../src/core/export/folder';
import { safeDataName } from '../src/core/export/names';
import { addSpecialZone } from '../src/core/props/special';
import type { PropsPayload } from '../src/core/reference/props';

const packed = (values: Float32Array | Uint32Array) => Buffer.from(values.buffer).toString('base64');
const payload: PropsPayload = {
  level: 'GARI',
  materials: [],
  instances: [
    {
      i: 5,
      m: 2,
      n: 'Source tree',
      p: [1, 2, 3],
      q: [0, 0, 0, 1],
      s: [1, 1, 1],
      la: [11, 12, 13],
      lk: [31, 32, 33, 24, 25, 26, 17, 18, 19],
    },
  ],
  models: [
    {
      id: 2,
      name: 'Source tree',
      modelFlags: 6,
      subs: [
        {
          mat: -1,
          pos: packed(new Float32Array([0, 0, 0, 100, 0, 0, 0, 0, 200])),
          uv: packed(new Float32Array([0, 0, 1, 0, 0, 1])),
          idx: packed(new Uint32Array([0, 1, 2])),
        },
      ],
    },
  ],
};
const requests: string[] = [];
const provider = browserExportProvider({
  folderName: 'FOLDER_MAP',
  existingFile: async () => false,
  request: async path => {
    requests.push(path);
    const level = new URL(path, 'http://localhost').searchParams.get('level');
    return Response.json(level === 'GARI' ? payload : { levels: [] });
  },
});
const geometry = await provider.modelGeometry([
  { level: '@models', model: 0 },
  { level: '@import', model: 5 },
  { level: 'GARI', model: 2 },
  { level: 'GARI', model: 2 },
]);
assert.equal(geometry('GARI', 2)?.modelFlags, 6, 'The browser exporter retains the native model flags');
assert.equal(geometry('@models', 0), null);
assert.equal(geometry('@import', 5), null);
assert.deepEqual(Array.from(geometry('GARI', 2)!.subs[0].positions), [0, 0, 0, 100, 0, 0, 0, 0, 200]);
assert.deepEqual(await provider.referenceProps('GARI'), payload);
assert.deepEqual(requests, ['/api/props?level=GARI'], 'Geometry and lighting share one native map request');

const mountain = blankMountain('TRIGGERS');
const zone = addSpecialZone(mountain, 'wind-zone', [10, 20, 30]);
const folder = await buildExportFolder(mountain, provider, { lighting: false, stageSharedMedia: false });
assert.ok(!requests.some(path => decodeURIComponent(path).includes('@effects')), 'Triggers need no source assets');
const readText = (path: string) => new TextDecoder().decode(folder.files.find(file => file.path === path)!.bytes);
const groups = JSON.parse(readText('Effects.json')).extensions.slopesmith.bakedGroups;
assert.deepEqual(groups[zone.id!], ['EffectTrigger_0_Windzone1']);
assert.match(readText('Props.obj'), /^o inst\d+_EffectTrigger_0_Windzone1$/m);

for (const response of [Response.json({ levels: [] }), Response.json({ error: 'missing' }, { status: 404 })]) {
  const unavailable = browserExportProvider({
    folderName: 'FOLDER_MAP',
    existingFile: async () => false,
    request: async () => response,
  });
  await assert.rejects(
    unavailable.modelGeometry([{ level: 'MISSING_SOURCE', model: 2 }]),
    /MISSING_SOURCE.*source map/i,
  );
}
const pinned = 'asset2:ssx-tricky:TRICKY_GARI:prop:2:' + 'a'.repeat(64);
const queries: string[] = [];
const material = [{ TexturePath: 'bark.png', UnknownInt18: 0x40000, TextureFlipbook: ['branch.png'] }];
const materials = browserExportProvider({
  folderName: 'FOLDER_MAP',
  existingFile: async () => false,
  request: async path => {
    const url = new URL(path, 'http://localhost');
    const level = url.searchParams.get('level');
    assert.equal(url.pathname, '/api/props/materials');
    assert.ok(level, 'Export must never request the whole library');
    queries.push(level);
    if (level === pinned) return Response.json({ tables: { [safeDataName(pinned)]: material } });
    if (level === 'local:GARI') return Response.json({ tables: { GARI: material } });
    return Response.json({ error: 'Source table could not be read' }, { status: 500 });
  },
});
assert.equal((await materials.materialTables([])).size, 0);
assert.deepEqual(
  await materials.materialTables([pinned, 'local:GARI', pinned]),
  new Map([
    [safeDataName(pinned), material],
    [safeDataName('local:GARI'), material],
  ]),
);
assert.deepEqual(queries, [pinned, 'local:GARI']);
await assert.rejects(materials.materialTables(['BROKEN']), /BROKEN.*Source table could not be read/);
console.log('Browser export models: scoped geometry, material tables and missing-source diagnostics PASS');
