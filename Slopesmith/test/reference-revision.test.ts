// tier: fast
import assert from 'node:assert/strict';
import { reviseReference, type RevisionTerrain } from '../src/core/reference/revise';
import { buildMountainLevel } from '../src/core/export/level';
import { revisionPlacements, revisionRails } from '../src/core/export/revision';
import type { RawPatch } from '../src/core/reference/terrain';
import { projectAssetRequirements } from '../src/core/project/iso-requirements';
import {
  previewAssetMigration,
  applyAssetMigration,
  upgradeExactAssetReferences,
} from '../src/core/reference/asset-migration';
import { assetVersion } from '../src/core/reference/asset-version';
import { referenceAssetId } from '../src/core/reference/asset-manifest';
import { syncAuthoredSplineEffectResources, addEffectTemplateToProp, effectNode } from '../src/core/effects/authoring';
import { validateEffectsDocument } from '../src/core/effects/document';
import { migrateMountain } from '../src/core/doc/mountain';

const patch = (name: string, offset: number): RawPatch => ({
  PatchName: name,
  SurfaceType: 2,
  TexturePath: '0003.png',
  TrickOnlyPatch: true,
  LightMapPoint: [0.25, 0.25, 0.125, 0.125],
  LightmapID: 4,
  UVPoints: [
    [0, 0],
    [0, -2],
    [3, 0],
    [3, -2],
  ],
  Points: Array.from({ length: 16 }, (_, i) => [offset + (i % 4) * 100, Math.floor(i / 4) * 100, 0]),
});
const a = patch('First', 0),
  b = patch('Second', 300),
  c = patch('Alternate', 300);
c.Points[4][2] = 100; // Same endpoints as the previous seam, different tangent.
const source: RevisionTerrain = {
  patches: [a, b, c],
  splines: ['RailA', 'RailB'].map((name, originalIndex) => ({
    name,
    originalIndex,
    style: 13,
    u0: 1,
    u1: 1,
    segments: [a.Points.slice(0, 4)],
  })),
  instances: [
    { ModelID: 6, InstanceName: 'Mdl_StageArea_Start_0', Location: [0, 0, 0] },
    { ModelID: 3, InstanceName: 'Tree', Location: [100, 200, 300], Scale: [1, 2, 3] },
    { ModelID: 5, InstanceName: 'Fence', Location: [400, 500, 0] },
  ],
};
const doc = reviseReference('local:TRICKY_GARI', source, true, 'GARI');
assert.equal(doc.quads[0][1], doc.quads[1][0]);
assert.equal(doc.quads[0][3], doc.quads[1][2]);
assert.notEqual(doc.quads[1][2], doc.quads[2][2]);
const before = buildMountainLevel(doc, [], { lighting: false });
assert.deepEqual(JSON.parse(before.text['Patches.json']).Patches, source.patches);
assert.equal(before.text['AIP.json'], undefined);
assert.equal(before.text['Splines.json'], undefined);
assert.equal(before.textureSources['0003.png'].level, 'GARI');

const withEffects = migrateMountain(structuredClone(doc));
const effects = withEffects.effects!;
const nativeSpline = { id: 'spline:0000', originalIndex: 0, data: { SplineStyle: 5 } };
effects.splines.push(nativeSpline);
syncAuthoredSplineEffectResources(effects, withEffects.rails);
const firstSync = structuredClone(effects.splines);
syncAuthoredSplineEffectResources(effects, withEffects.rails);
assert.deepEqual(effects.splines, firstSync, 'Repeated Effects renders do not duplicate reference splines');

const splineId = 'spline:reference-spline:0';
const toggle = addEffectTemplateToProp(effects, withEffects.props![0].id!, 'spline-toggle');
effectNode(effects, toggle)!.references = { spline: splineId };
const newest = { ...structuredClone(effects.splines[1]), name: 'Updated rail' };
effects.splines.push(newest);
assert.match(validateEffectsDocument(effects)[0].message, /duplicate id/);
const restored = migrateMountain(JSON.parse(JSON.stringify(withEffects)));
assert.deepEqual(restored.effects!.splines, [nativeSpline, newest, firstSync[2]]);
assert.equal(effectNode(restored.effects!, toggle)?.references?.spline, splineId);
restored.rails!.shift();
syncAuthoredSplineEffectResources(restored.effects!, restored.rails);
assert.equal(effectNode(restored.effects!, toggle)?.references?.spline, null);
assert.deepEqual(
  restored.effects!.splines.map(resource => resource.id),
  ['spline:0000', 'spline:reference-spline:1'],
);
const invalid = structuredClone(restored);
invalid.effects!.splines.push(nativeSpline);
assert.throws(() => migrateMountain(invalid), /duplicate id 'spline:0000'/);

const game = 'ssx-tricky',
  map = 'TRICKY_GARI',
  key = '0003.png',
  hash = 'a'.repeat(64);
const texture = {
  game,
  map,
  kind: 'texture' as const,
  key,
  hash,
  files: {},
  id: referenceAssetId(game, map, 'texture', key, hash),
};
const sources = {
  maps: async () => [{ name: 'local:TRICKY_GARI', source: 'local' as const }],
  manifest: async () => ({ schema: 'openslope-assets/v1' as const, game, map, assets: [texture] }),
  version: async () => assetVersion(game, map, hash),
};
const pinned = structuredClone(doc);
upgradeExactAssetReferences(pinned, await previewAssetMigration(pinned, { ...sources, verify: async () => true }));
assert.equal(pinned.quadTex![0], texture.id);
assert.deepEqual(buildMountainLevel(pinned, [], { lighting: false }).textureSources, before.textureSources);
const replacement = await previewAssetMigration(doc, { ...sources, verify: async () => false });
const repainted = applyAssetMigration(
  doc,
  replacement,
  replacement.rows.filter(row => row.to).map(row => row.id),
);
assert.equal(repainted.quadTex![0], texture.id);
assert.equal(repainted.referenceRevision!.nativeTexturePages![key], 'local:TRICKY_GARI/0003.png');
assert.equal(Object.values(buildMountainLevel(repainted, [], { lighting: false }).textureSources)[0].level, texture.id);
assert.deepEqual(revisionPlacements(doc)?.edits, []);
doc.props![0].scale = 2;
doc.props!.pop();
assert.deepEqual(revisionPlacements(doc)?.edits, [
  { index: 1, model: 3, name: 'Tree', Scale: [2, 4, 6] },
  { index: 2, model: 5, name: 'Fence', hide: true },
]);
doc.rails!.shift();
assert.deepEqual(
  revisionRails(doc)?.map(rail => rail.name),
  ['InactiveSpline_0', 'RailB'],
);
doc.course.knots[0].pos[0] += 4;
assert.ok(buildMountainLevel(doc, [], { lighting: false }).text['AIP.json']);
assert.throws(() => reviseReference('server:Empty', { patches: [] }, false), /no terrain/);
const training = reviseReference('server:Training_Hill', source, false);
assert.deepEqual(projectAssetRequirements(training), { isoCourses: [], referenceMaps: ['TRAINING_HILL'] });
console.log('REFERENCE REVISION PASS');
