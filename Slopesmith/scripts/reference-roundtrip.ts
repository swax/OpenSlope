/** Run from Slopesmith: npx tsx scripts/reference-roundtrip.ts <USA Tricky.iso> <snowknife> <openslope_import> [output parent]. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { reviseReference, type RevisionTerrain } from '../src/core/reference/revise';
import { serializeMountain } from '../src/core/doc/serialize';
import { migrateMountain } from '../src/core/doc/mountain';
import { zipStoreOnly } from '../src/app/export/zip';
import type { RawPatch } from '../src/core/reference/terrain';
import { readLevelCourse, readLevelLights, readLevelPatches, readLevelSplines } from '../src/server/routes/levels';
import { exportLevel } from '../src/server/routes/export';
import { forgetWorkspaceConfig } from '../src/server/workspace-config';

const [iso, exe, importer, outputParent = tmpdir()] = process.argv.slice(2);
if (!iso || !exe || !importer) throw new Error('Supply the source USA Tricky ISO, snowknife, and openslope_import.');
const root = mkdtempSync(join(resolve(outputParent), 'slopesmith-reference-roundtrip-'));
console.log('Round-trip files:', root);
process.env.SLOPESMITH_WORKSPACE_ROOT = join(root, 'workspace');
process.env.SLOPESMITH_MAPS_ROOT = join(root, 'Maps');
mkdirSync(process.env.SLOPESMITH_MAPS_ROOT);
forgetWorkspaceConfig();
const donor = join(root, 'Maps', 'GARI');
const revised = join(root, 'reimport');
const folder = join(root, 'export');
const archive = join(root, 'GARI_REV_1.snowknife.zip');
const image = join(root, 'GARI_REV_1.iso');
const run = (...args: string[]) => execFileSync(resolve(exe), args, { stdio: 'inherit', windowsHide: true });
const json = (dir: string, file: string) => JSON.parse(readFileSync(join(dir, file + '.json'), 'utf8'));
run('import', resolve(iso), 'GARI', donor);
const baseline = json(donor, 'Instances').Instances as NonNullable<RevisionTerrain['instances']>;
const source = await readLevelPatches('GARI');
const document = reviseReference(
  'server:GARI',
  {
    ...source,
    course: await readLevelCourse('GARI'),
    light: await readLevelLights('GARI'),
    splines: await readLevelSplines('GARI'),
    instances: baseline,
  },
  true,
  'GARI',
);
document.name = 'GARI_REV_1';
const surface = source.patches[0].SurfaceType === 3 ? 1 : 3;
document.quadPaint![0] = surface;
document.quadTwist![0][0][1] += 0.5;
const prop = document.props![0];
prop.pos[0] += 1;
const propIndex = document.referenceRevision!.placements![0].index;
const saved = migrateMountain(JSON.parse(JSON.stringify(serializeMountain(document))));
await exportLevel(saved, { outDir: folder });
const files = readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => {
    const path = join(entry.parentPath, entry.name);
    return { path: path.slice(folder.length + 1).replaceAll('\\', '/'), bytes: readFileSync(path) };
  });
writeFileSync(archive, new Uint8Array(await zipStoreOnly(document.name, files).arrayBuffer()));
run('repack', resolve(iso), 'GARI', donor, archive, image, '--single-course', '--texture-type2', '--no-skycolor');
run('import', image, 'GARI', revised);
function compareTerrain(originals: RawPatch[], patches: RawPatch[]) {
  assert.equal(patches.length, originals.length);
  let maxError = 0;
  for (const [i, { Points, ...metadata }] of patches.entries()) {
    const { Points: expected, ...attributes } = originals[i];
    assert.deepEqual(metadata, i === 0 ? { ...attributes, SurfaceType: surface } : attributes, `Patch ${i}`);
    assert.equal(Points.length, 16);
    for (const [j, point] of Points.entries()) {
      assert.equal(point.length, 3);
      for (let axis = 0; axis < 3; axis++) {
        const edit = i === 0 && j === 5 && axis === 2 ? 50 : 0;
        maxError = Math.max(maxError, Math.abs(point[axis] - expected[j][axis] - edit));
      }
    }
  }
  assert(maxError < 0.1, `Terrain exceeded 1 mm of native floating-point error: ${maxError} cm`);
  return maxError;
}
const patches = json(revised, 'Patches').Patches as RawPatch[];
const maxError = compareTerrain(json(donor, 'Patches').Patches, patches);
const instances = json(revised, 'Instances').Instances as typeof baseline;
assert.equal(instances.length, baseline.length);
for (const [index, actual] of instances.entries()) {
  const original = baseline[index];
  if (index !== propIndex) assert.deepEqual(actual, original, `Placement ${index}`);
  else {
    assert.deepEqual({ ...actual, Location: original.Location }, original, 'Moved placement metadata');
    original.Location.forEach((n, i) => assert(Math.abs(actual.Location[i] - n + (i === 0 ? 100 : 0)) < 0.1));
  }
}
for (const file of [
  'Lights',
  'Splines',
  'AIP',
  'SOP',
  'Effects',
  'Models',
  'Materials',
  'ParticleInstances',
  'ParticleModels',
  'World',
])
  assert.deepEqual(json(revised, file), json(donor, file), file);
// Exercise the importer Slopesmith uses to load a disc. It independently validates the course archive
// and its audio dependencies, including the playlist on a compact image.
function nativeImport(input: string, directory: string) {
  execFileSync(resolve(importer), ['extract', resolve(input), 'TRICKY_GARI', directory], {
    stdio: 'inherit',
    windowsHide: true,
  });
  return join(directory, 'TRICKY_GARI');
}
const nativeOriginal = nativeImport(iso, join(root, 'native-original'));
const nativeEdited = nativeImport(image, join(root, 'native-reimport'));
const nativeError = compareTerrain(json(nativeOriginal, 'Patches').Patches, json(nativeEdited, 'Patches').Patches);
assert.deepEqual(
  readFileSync(join(nativeEdited, 'Source', 'GARI.SSH')),
  readFileSync(join(nativeOriginal, 'Source', 'GARI.SSH')),
  'The native terrain and scenery texture bank must survive byte-for-byte',
);
// Snowknife extracts the PS2 headers independently of the native reader.
const flags = (dir: string) => json(dir, 'Models').Models.map((m: { Unknown3: number }) => m.Unknown3);
assert.deepEqual(flags(nativeOriginal), flags(donor), 'Native model flags on import');
assert.deepEqual(flags(nativeEdited), flags(donor), 'Native model flags after terrain and pose edits');
const initialRows = json(nativeOriginal, 'Instances').Instances;
const expectedProp = initialRows[propIndex];
expectedProp.Location[0] -= 100;
expectedProp.TransformMatrix[12] -= 100;
assert.deepEqual(json(nativeEdited, 'Instances').Instances, initialRows, 'Native placements');
console.log(
  `PASS: ${patches.length} patches, ${instances.length} placements; maximum terrain error ${Math.max(maxError, nativeError).toFixed(4)} cm.`,
);
