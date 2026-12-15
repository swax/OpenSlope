/** Run from Slopesmith with a USA Tricky disc and an extracted repack donor. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { NATIVE_COLLISION_MODE } from '../src/core/collision/native';
import { courseShowoffCheckpoints } from '../src/core/doc/course';
import { migrateMountain } from '../src/core/doc/mountain';
import { serializeMountain } from '../src/core/doc/serialize';
import { addEmptyEffectToProp, bindInstanceHop } from '../src/core/effects/authoring';
import { effectModeDisabledSplineIds, effectModeHiddenInstanceIds } from '../src/core/effects/mode-functions';
import { revisionDiscSlot } from '../src/core/export/disc';
import { reviseReference, type RevisionTerrain } from '../src/core/reference/revise';
import { zipStoreOnly } from '../src/app/export/zip';
import { referenceMapData } from '../src/server/reference-map-paths';
import { exportLevel } from '../src/server/routes/export';
import { forgetWorkspaceConfig } from '../src/server/workspace-config';
import { readReferenceRevisionTerrain } from '../src/shared/map-levels';

const [iso, snowknife, importer, donorDir, outputParent = tmpdir()] = process.argv.slice(2);
if (!iso || !snowknife || !importer || !donorDir)
  throw new Error(
    'Usage: reference-effects-roundtrip.ts <USA Tricky.iso> <snowknife> <openslope_import> <extracted donor> [output parent]',
  );
const donor = resolve(donorDir);
const level = basename(donor);
const slot = revisionDiscSlot(level);
assert(slot, 'Name the extracted donor directory after its Tricky course slot');
const nativeName = `TRICKY_${slot}`;
assert(existsSync(join(donor, 'SSFLogic.json')), 'The repack donor must include its full SSFLogic.json');

const root = mkdtempSync(join(resolve(outputParent), 'slopesmith-reference-effects-'));
console.log('Round-trip files:', root);
process.env.SLOPESMITH_WORKSPACE_ROOT = join(root, 'workspace');
process.env.SLOPESMITH_MAPS_ROOT = dirname(donor);
forgetWorkspaceConfig();

const run = (exe: string, ...args: string[]) =>
  execFileSync(resolve(exe), args, { stdio: 'inherit', windowsHide: true });
const json = (dir: string, file: string) => JSON.parse(readFileSync(join(dir, `${file}.json`), 'utf8'));
function nativeExtract(image: string, name: string) {
  const destination = join(root, name);
  run(importer, 'extract', resolve(image), nativeName, destination);
  return join(destination, nativeName);
}

const baseline = nativeExtract(iso, 'original');
const before = json(baseline, 'Instances').Instances as NonNullable<RevisionTerrain['instances']>;
const flags = (dir: string): number[] => json(dir, 'Models').Models.map((m: { Unknown3: number }) => m.Unknown3);
const originalFlags = flags(baseline);
assert.deepEqual(originalFlags, flags(donor), 'Native and Snowknife model flags must agree');
const source = await readReferenceRevisionTerrain(referenceMapData(), level);
assert(
  source.instances?.length === before.length &&
    source.instances.every(
      (row, index) => row.InstanceName === before[index].InstanceName && row.ModelID === before[index].ModelID,
    ),
  'Extract the donor from the same source disc so its placement indices match',
);
const doc = reviseReference(`server:${level}`, source, true, slot);
doc.name = `${slot}_ROUNDTRIP`;
const placements = doc.referenceRevision?.placements;
assert(placements && doc.props);
const originalCollider = placements.find(
  ({ original, effectSlot }) =>
    !effectSlot &&
    original.nativeCollision?.mode === NATIVE_COLLISION_MODE.triangleProxy &&
    original.nativeCollision.playerCollision,
);
assert(originalCollider, 'The donor must have a visible scenery prop with a native triangle collider');
const colliderId = originalCollider.original.id;
const prop = doc.props.find(item => item.id === colliderId);
assert(prop?.nativeCollision);
// Reproduce the revision-export case where separate art sits over a hidden native collider.
doc.props = doc.props.filter(item => item.id !== colliderId);
const replacementId = 'prop:roundtrip-hidden-collider';
// Change the lighting of just the copy. Keep the original model intact for its other instances.
doc.props.push({ ...prop, id: replacementId, visible: false, fullBright: true });
const receiver = placements.find(row => row.index !== originalCollider.index);
assert(receiver?.original.id);
assert(doc.effects);
const collision = addEmptyEffectToProp(doc.effects, replacementId, 'collision');
const destination = 'graph:roundtrip-native-receiver';
doc.effects.graphs.push({
  id: destination,
  name: 'Native receiver',
  nodes: [{ id: `${destination}/node:0`, mainType: 4, payload: { WaitTime: 0.5 } }],
});
const hop = { id: `${collision.ownerId}/node:0`, mainType: 7, payload: {} };
bindInstanceHop(doc.effects, hop, receiver.original.id, destination);
doc.effects.graphs.find(graph => graph.id === collision.ownerId)!.nodes.push(hop);
doc.lights = [{ kind: 'point', pos: prop.pos, color: '#ffCC55', intensity: 0.5, reach: 6 }];

const saved = migrateMountain(JSON.parse(JSON.stringify(serializeMountain(doc))));
const checkpoints = courseShowoffCheckpoints(saved.course);
assert.deepEqual(
  checkpoints,
  (source.course?.checkpoints ?? []).map(({ pos, bonusSeconds, group }) => ({ pos, bonusSeconds, group })),
);

const folder = join(root, 'export');
await exportLevel(saved, { outDir: folder });
assert(!existsSync(join(folder, 'AIP.json')) && !existsSync(join(folder, 'SOP.json')), 'Keep the original route files');
const exportedEffects = json(folder, 'Effects');
const revision = json(folder, 'ReferenceRevision');
const binding = doc.effects.instances.find(
  row => (row.extensions?.slopesmith as { placement?: string } | undefined)?.placement === receiver.original.id,
)!;
assert.equal(revision.effectTargets[binding.id].index, receiver.index);
assert.equal(revision.sunChanged, false);
assert.equal(exportedEffects.extensions.slopesmith.nativeCollisions[replacementId].visible, false);
const archive = join(root, `${doc.name}.snowknife.zip`);
const files = readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => {
    const path = join(entry.parentPath, entry.name);
    return { path: path.slice(folder.length + 1).replaceAll('\\', '/'), bytes: readFileSync(path) };
  });
writeFileSync(archive, new Uint8Array(await zipStoreOnly(doc.name, files).arrayBuffer()));
const image = join(root, `${doc.name}.iso`);
run(
  snowknife,
  'repack',
  resolve(iso),
  slot,
  donor,
  archive,
  image,
  '--single-course',
  '--texture-type2',
  '--no-skycolor',
);
const rebuilt = nativeExtract(image, 'reimport');

for (const suffix of ['AIP', 'SOP']) {
  const path = join('Source', `${slot}.${suffix}`);
  assert.equal(existsSync(join(rebuilt, path)), existsSync(join(baseline, path)), path);
  if (existsSync(join(baseline, path)))
    assert(readFileSync(join(baseline, path)).equals(readFileSync(join(rebuilt, path))), `${path} changed`);
}
// New props can reuse unused slots. Pages that stock terrain or materials reference must preserve their pixels.
const nativeTextures = new Set<string>();
for (const patch of json(baseline, 'Patches').Patches) if (patch.TexturePath) nativeTextures.add(patch.TexturePath);
for (const material of json(baseline, 'Materials').Materials) {
  if (material.TexturePath) nativeTextures.add(material.TexturePath);
  for (const frame of material.TextureFlipbook ?? []) nativeTextures.add(frame);
}
assert(nativeTextures.size > 0);
for (const name of nativeTextures) {
  const path = join('Textures', name);
  assert(readFileSync(join(baseline, path)).equals(readFileSync(join(rebuilt, path))), `${path} changed`);
}
const after = json(rebuilt, 'Instances').Instances as typeof before;
assert.equal(after.length, before.length + 1);
assert.equal(after[originalCollider.index].Visable, false);
assert.equal(after[originalCollider.index].PlayerCollision, false);
const collider = after.at(-1)!;
const rebuiltFlags = flags(rebuilt);
assert.deepEqual(rebuiltFlags.slice(0, originalFlags.length), originalFlags, 'Retained model flags');
assert.equal(rebuiltFlags[collider.ModelID], originalFlags[prop.model] | 0x02, 'Self-lit copy keeps other model bits');
assert.deepEqual(collider.AmbentLightColour?.slice(0, 3), [256, 256, 256]);
assert.deepEqual(collider.LightColour1?.slice(0, 3), [0, 0, 0]);
assert.equal(collider.Visable, false);
assert.equal(collider.PlayerCollision, true);
assert.equal(collider.CollsionMode, NATIVE_COLLISION_MODE.triangleProxy);
assert.equal(collider.PlayerBounceAmmount, prop.nativeCollision.bounceAmount);
assert(collider.CollsionModelPaths?.length);

for (const { index, effectSlot } of placements) {
  if (!effectSlot) continue;
  for (const key of ['InstanceName', 'EffectSlotIndex', 'PlayerCollision', 'PlayerBounce', 'PhysicsIndex'] as const)
    assert.equal(after[index][key], before[index][key], `Placement ${index}.${key}`);
}
const beforeEffects = json(baseline, 'Effects');
const afterEffects = json(rebuilt, 'Effects');
assert(
  afterEffects.graphs
    .slice(beforeEffects.graphs.length)
    .some((graph: (typeof afterEffects.graphs)[number]) =>
      graph.nodes.some(
        (node: (typeof graph.nodes)[number]) =>
          node.mainType === 7 && node.payload.Instance.InstanceIndex === receiver.index,
      ),
    ),
);
const beforeLights = json(baseline, 'Lights').Lights;
const afterLights = json(rebuilt, 'Lights').Lights;
assert.deepEqual(afterLights.slice(0, beforeLights.length), beforeLights);
assert.equal(afterLights.length, beforeLights.length + json(folder, 'Lights').Lights.length - 2);
for (const mode of ['race', 'freeride', 'showoff'] as const) {
  assert.deepEqual(effectModeHiddenInstanceIds(afterEffects, mode), effectModeHiddenInstanceIds(beforeEffects, mode));
  assert.deepEqual(effectModeDisabledSplineIds(afterEffects, mode), effectModeDisabledSplineIds(beforeEffects, mode));
}
console.log(
  `PASS: ${checkpoints.length} grouped checkpoint locations, native routes, stock textures, hidden collider, retained effect target, and stock lights.`,
);
