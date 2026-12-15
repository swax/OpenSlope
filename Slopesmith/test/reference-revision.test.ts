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
import {
  authoredEffectBindings,
  authoredInstanceEffectCall,
  authoredRollerMasses,
  authoredPropMaterialEffects,
  createEmptyEffectsDocument,
  detachEffectFromProp,
  effectNode,
  syncAuthoredSplineEffectResources,
  addEffectTemplateToProp,
} from '../src/core/effects/authoring';
import { validateEffectsDocument } from '../src/core/effects/document';
import { effectModeHiddenInstanceIds } from '../src/core/effects/mode-functions';
import { migrateMountain } from '../src/core/doc/mountain';
import { serializeMountain } from '../src/core/doc/serialize';
import { authoredAmbientOffsetRaw } from '../src/core/effects/external-sound';
import { placedPropContactState } from '../src/core/props/contact';
import { restoreReferenceBreakables, restoreReferenceDelayedBreaks } from '../src/core/reference/revision-breakables';
import {
  restoreReferenceCollisions,
  restoreReferenceFog,
  restoreReferenceGameplay,
  restoreReferenceHitSounds,
} from '../src/core/reference/revision-gameplay';
import { effectPlayCommand } from '../src/core/effects/play-runtime';
import { createFogVolume } from '../src/core/particles/volumes';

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

// A shared model may have a self-lit instance and shaded copies. Check every key, ignoring alpha.
const lights = reviseReference(
  'server:GARI',
  {
    ...source,
    instances: [{}, { LightColour1: [3, 0, 0] }, { LightColour2: [0, 4, 0] }, { LightColour3: [0, 0, 5] }].map(
      (keys, index) => ({
        ModelID: 5,
        InstanceName: `Lamp_${index}`,
        Location: [index, 0, 0] as [number, number, number],
        AmbentLightColour: [256, 256, 256, 128],
        LightColour1: [0, 0, 0, 128],
        ...keys,
      }),
    ),
  },
  true,
  'GARI',
);
const savedLights = migrateMountain(JSON.parse(JSON.stringify(serializeMountain(lights))));
assert.deepEqual(
  savedLights.props!.map(p => !!p.fullBright),
  [true, false, false, false],
);
assert.deepEqual(revisionPlacements(savedLights)?.edits, [], 'Reading original lights must not create replacements');
delete savedLights.props![0].fullBright;
assert.deepEqual(revisionPlacements(savedLights)?.additions, [savedLights.props![0]]);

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

const nativeEffects = createEmptyEffectsDocument('MESA');
const emptyCircumstances = {
  persistent: null,
  collision: null,
  slot3: null,
  slot4: null,
  trigger: null,
  slot6: null,
  slot7: null,
};
// A native moving object's host is invisible. Recover its path and motion without
// turning unrelated hidden scenery or a malformed binding into a placement.
{
  const fx = createEmptyEffectsDocument('Mover');
  fx.slots.push({ id: 'run', originalIndex: 7, circumstances: { ...emptyCircumstances, persistent: 'patrol' } });
  fx.graphs.push({
    id: 'patrol',
    nodes: [
      { id: 'guard', mainType: 5, payload: { type5: { U0: 3, U1: 0, U2: 0 } } },
      { id: 'once', mainType: 0, payload: { type0: { SubType: 2, Debounce: -1 } } },
      {
        id: 'travel',
        mainType: 2,
        payload: { type2: { SubType: 1, SplineAnimation: { AnimationSpeed: 1.5 } } },
        references: { spline: 'spline:9' },
      },
      { id: 'walk', mainType: 0, payload: { type0: { SubType: 256 } } },
    ],
  });
  const host = {
    InstanceName: 'Animated patrol',
    ModelID: 8,
    Location: [0, 0, 0] as [number, number, number],
    Visable: false,
    PlayerCollision: false,
    EffectSlotIndex: 7,
    AmbentLightColour: [256, 256, 256],
  };
  const patrol: RevisionTerrain = {
    patches: source.patches,
    effects: fx,
    instances: [{ ...host, EffectSlotIndex: -1 }, host],
    splines: [{ name: 'Walk', originalIndex: 9, style: -1, u0: -1, u1: -2, segments: [a.Points.slice(0, 4)] }],
  };
  const load = () => reviseReference('server:ELYSIUM', patrol, true, 'ELYSIUM');
  const reopened = migrateMountain(JSON.parse(JSON.stringify(serializeMountain(load()))));
  assert.deepEqual(
    reopened.props!.map(p => p.id),
    ['reference-prop:1'],
  );
  assert.equal(reopened.props![0].fullBright, true);
  assert.notEqual(reopened.props![0].visible, false);
  const effects = reopened.effects!;
  syncAuthoredSplineEffectResources(effects, reopened.rails);
  const slot = reopened.referenceRevision!.placements![0].effectSlot;
  const graph = effects.slots.find(row => row.id === slot)!.circumstances.persistent;
  const nodes = effects.graphs.find(row => row.id === graph)!.nodes;
  assert.deepEqual(
    nodes.map(n => n.semanticType),
    ['spline.animation', 'property.anim-object'],
  );
  assert.equal(nodes[0].references?.spline, `spline:${reopened.rails![0].id}`);
  assert.equal(effects.splines.find(s => s.id === nodes[0].references?.spline)?.originalIndex, 0);
  assert.deepEqual(revisionPlacements(reopened)?.edits, []);
  nodes[0].payload.type2 = { SubType: 1, SplineAnimation: { AnimationSpeed: 2 } };
  assert.deepEqual(revisionPlacements(reopened)?.additions, reopened.props);
  fx.graphs[0].nodes[2].references = { spline: 'spline:8' };
  assert.equal(load().props!.length, 0, 'A missing native path stays hidden');
  fx.graphs[0].nodes[2].references = { spline: 'spline:9' };
  fx.graphs[0].nodes.shift();
  assert.equal(load().props!.length, 0, 'Do not reinterpret another trigger pattern as a guarded mover');
}
nativeEffects.slots = [
  { id: 'source-gem', originalIndex: 4, circumstances: { ...emptyCircumstances, collision: 'pickup' } },
  { id: 'source-crowd', originalIndex: 48, circumstances: { ...emptyCircumstances, persistent: 'crowd-box' } },
];
nativeEffects.graphs = [
  {
    id: 'pickup',
    nodes: [
      { id: 'pickup/score', mainType: 14, payload: { MultiplierScore: 3 } },
      { id: 'pickup/hide', mainType: 0, payload: { type0: { SubType: 5, DeadNodeMode: 2 } } },
    ],
  },
  {
    id: 'crowd-box',
    nodes: [
      { id: 'crowd-box/draw', mainType: 0, payload: { type0: { SubType: 17, CrowdEffect: { U0: 0, U1: 4, U2: 4 } } } },
    ],
  },
];
const gem = {
  ModelID: 12,
  InstanceName: 'Gem',
  Location: [20, 40, 60] as [number, number, number],
  LTGState: 2,
  EffectSlotIndex: 4,
  CollsionMode: 2,
  PlayerCollision: true,
  U0: 0,
};
const crowd = {
  ModelID: 16,
  InstanceName: 'Spectators',
  Location: [120, 40, 60] as [number, number, number],
  EffectSlotIndex: 48,
  PlayerCollision: false,
  AmbentLightColour: [256, 256, 256, 128],
  Sounds: { ExternalSounds: [{ U0: 0, SoundIndex: 97, U2: 50, U3: -100, U4: 300, U5: 8325, U6: 2 }] },
};
const gameplay = { patches: [a], effects: nativeEffects, instances: [gem, { ...gem, InstanceName: 'Gem 2' }, crowd] };
const revised = reviseReference('server:MESA', gameplay, true, 'MESA');
assert.deepEqual(validateEffectsDocument(revised.effects!), []);
const [pickup, nextPickup, spectators] = revised.props!;
assert.equal(pickup.specialKind, 'gem');
assert.equal(pickup.modePresence, 'showoff');
assert.equal(pickup.nativeCollision?.mode, 2);
assert.equal(pickup.nativeCollision?.responseMass, 0);
assert.equal(authoredPropMaterialEffects(revised.effects, spectators.id)?.crowd, true);
assert.equal(spectators.fullBright, true);
assert.equal(spectators.ambientSound, 97);
assert.equal(spectators.ambientRadius, 83.25);
assert.deepEqual(authoredAmbientOffsetRaw(spectators.ambientOffset), [50, -100, 300]);
const nothingToRestore = {
  gems: 0,
  crowds: 0,
  crowdSounds: 0,
  boostPads: 0,
  resetZones: 0,
  flags: 0,
  warningSigns: 0,
  checkpoints: 0,
  movers: 0,
};
assert.deepEqual(restoreReferenceGameplay(revised, 'server:MESA', gameplay), nothingToRestore);
const reopened = migrateMountain(JSON.parse(JSON.stringify(serializeMountain(revised))));
assert.deepEqual(revisionPlacements(reopened)?.edits, [], 'Unedited native effects leave their instances intact');
const bindings = authoredEffectBindings(reopened.effects!, reopened.props!);
const pickupBindings = bindings.filter(binding => binding.circumstance === 'collision');
assert.deepEqual(
  pickupBindings.map(binding => binding.graph.nodes[0].payload.MultiplierScore),
  [3, 3],
);
pickupBindings[0].graph.nodes[0].payload.MultiplierScore = 5;
assert.equal(pickupBindings[1].graph.nodes[0].payload.MultiplierScore, 3);
assert.deepEqual(
  revisionPlacements(reopened)?.additions?.map(prop => prop.id),
  [pickup.id],
);
detachEffectFromProp(reopened.effects!, spectators.id!);
assert.deepEqual(
  revisionPlacements(reopened)?.additions?.map(prop => prop.id),
  [pickup.id, spectators.id],
);
const replacedEffects = revisionPlacements(reopened)!.edits.filter(edit => 'hide' in edit);
assert.deepEqual(
  replacedEffects.map(edit => [edit.replacementId, !!edit.effectRemoved]),
  [
    [pickup.id, false],
    [spectators.id, true],
  ],
  'A modified placement carries its baked group key while a detached effect stays detached',
);
assert.deepEqual(restoreReferenceGameplay(reopened, 'server:MESA', gameplay), nothingToRestore);
assert.equal(reopened.props?.[1].id, nextPickup.id);
const legacy = reviseReference('server:MESA', { ...gameplay, effects: null, instances: [gem] }, true, 'MESA');
assert.equal(legacy.props?.[0].specialKind, undefined);
assert.deepEqual(restoreReferenceGameplay(legacy, 'server:MESA', gameplay), { ...nothingToRestore, gems: 1 });

const contactEffects = createEmptyEffectsDocument('MESA');
contactEffects.slots = [
  {
    id: 'speed-pad',
    originalIndex: 0,
    circumstances: { ...emptyCircumstances, collision: 'speed', persistent: 'scroll' },
  },
  { id: 'trick-pad', originalIndex: 1, circumstances: { ...emptyCircumstances, collision: 'trick' } },
  { id: 'reset', originalIndex: 42, circumstances: { ...emptyCircumstances, collision: 'recover' } },
];
contactEffects.graphs = [
  { id: 'speed', nodes: [{ id: 'speed/boost', mainType: 17, payload: { type17: 5 } }] },
  { id: 'trick', nodes: [{ id: 'trick/boost', mainType: 18, payload: { type18: 15 } }] },
  { id: 'recover', nodes: [{ id: 'recover/reset', mainType: 13, payload: { type13: 0 } }] },
  {
    id: 'scroll',
    nodes: [{ id: 'scroll/uv', mainType: 0, payload: { type0: { SubType: 10, UVScroll: { U1: -0.05 } } } }],
  },
];
const pad = { ...gem, LTGState: 0, EffectSlotIndex: 0, Visable: true, PlayerBounce: false };
const hiddenReset = { ...pad, InstanceName: 'Invisible reset', EffectSlotIndex: 42, Visable: false };
const visibleReset = {
  ...hiddenReset,
  InstanceName: 'Stand reset',
  Visable: true,
  CollsionMode: 1,
  CollsionModelPaths: ['1.obj'],
};
const contactSource = {
  patches: [a],
  effects: contactEffects,
  instances: [pad, { ...pad, EffectSlotIndex: 1 }, hiddenReset, visibleReset, { ...hiddenReset, LTGState: -1 }],
};
const freshContact = reviseReference('server:MESA', contactSource, true, 'MESA');
const savedContact = reviseReference('server:MESA', { ...contactSource, effects: null }, true, 'MESA');
assert.deepEqual(restoreReferenceGameplay(savedContact, 'server:MESA', contactSource), {
  ...nothingToRestore,
  boostPads: 2,
  resetZones: 2,
});
for (const imported of [freshContact, savedContact]) {
  const roundtrip = migrateMountain(JSON.parse(JSON.stringify(serializeMountain(imported))));
  assert.deepEqual(validateEffectsDocument(roundtrip.effects!), []);
  assert.equal(roundtrip.props?.length, 4);
  const commands = authoredEffectBindings(roundtrip.effects!, roundtrip.props!)
    .filter(binding => binding.circumstance === 'collision')
    .map(binding => effectPlayCommand(binding.graph.nodes[0]));
  assert.deepEqual(commands, [
    { kind: 'speed-boost', amount: 5 },
    { kind: 'trick-boost', seconds: 15 },
    { kind: 'rider-reset' },
    { kind: 'rider-reset' },
  ]);
  assert.equal(authoredPropMaterialEffects(roundtrip.effects, 'reference-prop:0')?.uvScroll?.uPerTick, -0.05);
  assert.equal(roundtrip.props!.find(prop => prop.id === 'reference-prop:2')?.visible, false);
  assert.deepEqual(roundtrip.props!.find(prop => prop.id === 'reference-prop:3')?.nativeCollision?.instanceSource, {
    level: 'server:MESA',
    index: 3,
  });
  assert.deepEqual(revisionPlacements(roundtrip)?.edits, [], 'all four native rows are kept in the original disc slot');
  roundtrip.props = roundtrip.props!.filter(prop => prop.id !== 'reference-prop:2');
  detachEffectFromProp(roundtrip.effects!, 'reference-prop:3');
  assert.deepEqual(restoreReferenceGameplay(roundtrip, 'server:MESA', contactSource), nothingToRestore);
}
const nativeFog = {
  ...createFogVolume([12, -20, 45]),
  id: 'particle-volume:0',
  donor: 'MESA',
  texture: 'asset2:ssx-tricky:TRICKY_MESA:texture:particles%2Ffog0.png:' + 'a'.repeat(64),
};
const fogSource = { patches: [a], particleVolumes: [nativeFog] };
const fogRevision = reviseReference('server:MESA', fogSource, true, 'MESA');
assert.deepEqual(fogRevision.particleVolumes, [nativeFog]);
assert.notEqual(fogRevision.particleVolumes![0].objects, nativeFog.objects);
assert.equal(
  JSON.parse(buildMountainLevel(fogRevision, [], { lighting: false }).text['ParticleInstances.json']).Particles.length,
  1,
);
const oldFogRevision = reviseReference('server:MESA', { patches: [a] }, true, 'MESA');
assert.equal(buildMountainLevel(oldFogRevision, [], { lighting: false }).text['ParticleInstances.json'], undefined);
const customFog = { ...createFogVolume([2, 3, 4]), name: 'Custom fog' };
oldFogRevision.particleVolumes = [customFog];
assert.equal(restoreReferenceFog(oldFogRevision, 'server:MESA', [nativeFog]), 1);
assert.deepEqual(oldFogRevision.particleVolumes, [customFog, nativeFog]);
const alreadyCopied = reviseReference('server:MESA', { patches: [a] }, true, 'MESA');
alreadyCopied.particleVolumes = [{ ...nativeFog, id: 'fog-volume-1', texture: undefined }];
assert.equal(restoreReferenceFog(alreadyCopied, 'server:MESA', [nativeFog]), 0);
assert.equal(alreadyCopied.particleVolumes.length, 1);
const reopenedFog = migrateMountain(JSON.parse(JSON.stringify(serializeMountain(fogRevision))));
reopenedFog.particleVolumes = [];
assert.equal(restoreReferenceFog(reopenedFog, 'server:MESA', [nativeFog]), 0);
const removedFog = buildMountainLevel(reopenedFog, [], { lighting: false }).text;
assert.deepEqual(JSON.parse(removedFog['ParticleInstances.json']), { Particles: [] });
assert.deepEqual(JSON.parse(removedFog['ParticleModels.json']), { ParticlePrefabs: [] });

const animationEffects = createEmptyEffectsDocument('MESA');
animationEffects.graphs = [
  {
    id: 'wave',
    nodes: [{ id: 'wave/flag', mainType: 0, payload: { type0: { SubType: 13, type0Sub13: { U1: 1.5, U2: 25 } } } }],
  },
  {
    id: 'flash',
    nodes: [
      {
        id: 'flash/flip',
        mainType: 0,
        payload: { type0: { SubType: 11, TextureFlip: { Direction: 0, Speed: 3.5, Length: 0 } } },
      },
    ],
  },
];
animationEffects.slots = animationEffects.graphs.map((graph, originalIndex) => ({
  id: `animation-slot:${originalIndex}`,
  originalIndex,
  circumstances: { ...emptyCircumstances, persistent: graph.id },
}));
const animationSource = {
  patches: [a],
  effects: animationEffects,
  instances: [
    { ...pad, InstanceName: 'Flg_Flag_Long1_1000', EffectSlotIndex: 0 },
    { ...pad, InstanceName: 'Mdl_WarningSign_Cliff_1000', EffectSlotIndex: 1 },
    { ...pad, InstanceName: 'Mdl_CheckPoint_Top_1000', EffectSlotIndex: 1 },
    { ...pad, InstanceName: 'Mdl_Lcd_ScreenLogo_1000', EffectSlotIndex: 1 },
  ],
};
const freshAnimations = reviseReference('server:MESA', animationSource, true, 'MESA');
assert.deepEqual(revisionPlacements(freshAnimations)?.edits, []);
assert.deepEqual(
  authoredEffectBindings(freshAnimations.effects!, freshAnimations.props!).map(binding => binding.prop.id),
  ['reference-prop:0', 'reference-prop:1', 'reference-prop:2'],
);
const savedAnimations = reviseReference('server:MESA', { ...animationSource, effects: null }, true, 'MESA');
const replaced = savedAnimations.props![0];
Object.assign(replaced, { level: '@import', model: 999, name: 'Custom banner' });
const art = structuredClone(replaced);
assert.deepEqual(restoreReferenceGameplay(savedAnimations, 'server:MESA', animationSource), {
  ...nothingToRestore,
  warningSigns: 1,
  checkpoints: 1,
});
assert.deepEqual(
  restoreReferenceGameplay(savedAnimations, 'server:MESA', animationSource, {
    replacedFlagIds: new Set([replaced.id!]),
  }),
  { ...nothingToRestore, flags: 1 },
);
assert.deepEqual(replaced, art);
const savedBinding = authoredEffectBindings(savedAnimations.effects!, savedAnimations.props!).find(
  binding => binding.prop.id === replaced.id,
);
assert.deepEqual(effectPlayCommand(savedBinding!.graph.nodes[0]), {
  kind: 'flag-wave',
  variant: 0,
  amplitude: 1.5,
  wavelength: 25,
});
assert.equal(authoredPropMaterialEffects(savedAnimations.effects, 'reference-prop:1')?.textureFlip?.speed, 3.5);
assert.deepEqual(revisionPlacements(savedAnimations)?.additions, [replaced]);
const artChange = revisionPlacements(savedAnimations)!.edits.find(edit => 'hide' in edit);
assert(artChange && 'replacementId' in artChange && artChange.replacementId === replaced.id);
assert(!artChange.effectRemoved, 'A reskin keeps native effects that the editor did not import');

const impactRow = {
  ...pad,
  CollsionMode: 1,
  CollsionModelPaths: ['tree.obj'],
  InstanceName: 'Tree',
  IncludeSound: true,
  Sounds: { CollisonSound: 72 },
};
const impacts = {
  patches: [a],
  instances: [
    impactRow,
    { ...impactRow, InstanceName: 'Rock', Sounds: { CollisonSound: 6 } },
    { ...impactRow, InstanceName: 'Warning sign', Sounds: { CollisonSound: 44 } },
    { ...impactRow, InstanceName: 'Muted', IncludeSound: false },
    { ...impactRow, InstanceName: 'Decorative', PlayerCollision: false },
    { ...impactRow, InstanceName: 'Proxy absent', CollsionModelPaths: null },
    { ...impactRow, InstanceName: 'Native silence', Sounds: { CollisonSound: 0 } },
  ],
};
const freshHits = reviseReference('server:MESA', impacts, true, 'MESA');
assert.deepEqual(
  freshHits.props?.map(prop => prop.collisionSound),
  [72, 6, 44, undefined, undefined, undefined, undefined],
);
assert.deepEqual(
  revisionPlacements(freshHits)?.edits,
  [],
  'Native hit sounds do not trigger replacements in the original slot',
);
const oldHits = reviseReference(
  'server:MESA',
  { ...impacts, instances: impacts.instances.map(row => ({ ...row, Sounds: null })) },
  true,
  'MESA',
);
oldHits.props![1].collisionSoundFile = 'author-rock.wav';
oldHits.props![2].collisionSound = 0;
assert.equal(restoreReferenceHitSounds(oldHits, 'server:MESA', impacts, new Set(['reference-prop:1'])), 0);
assert.equal(restoreReferenceHitSounds(oldHits, 'server:MESA', impacts), 1);
assert.equal(oldHits.props![0].collisionSound, 72);
assert.equal(oldHits.props![1].collisionSoundFile, 'author-rock.wav');
assert.equal(oldHits.props![2].collisionSound, 0);
delete oldHits.props![0].collisionSound;
assert.equal(
  restoreReferenceHitSounds(oldHits, 'server:MESA', impacts),
  0,
  'An intentionally removed native cue stays removed',
);

const solidContact = { PlayerCollision: true, PlayerBounce: true, U0: 1e30, PlayerBounceAmmount: 0.5 };
const sceneryRows = [
  { ...impactRow, ...solidContact, InstanceName: 'Trunk', CollsionMode: 2 },
  { ...impactRow, ...solidContact, InstanceName: 'Foliage', U0: 0 },
  { ...impactRow, ...solidContact, InstanceName: 'Rock' },
  {
    ...impactRow,
    ...solidContact,
    InstanceName: 'Screen',
    CollsionMode: 3,
    PhysicsIndex: 8,
    PlayerBounceAmmount: 0.03,
  },
  { ...impactRow, ...solidContact, InstanceName: 'Pass-through sign', PlayerBounce: false },
  { ...impactRow, ...solidContact, InstanceName: 'Missing proxy', CollsionModelPaths: [] },
  { ...impactRow, ...solidContact, InstanceName: 'Disabled contact', CollsionMode: 2, PlayerCollision: false },
];
const scenerySource = { patches: [a], instances: sceneryRows };
const sceneryLevel = 'server:MESA';
const freshScenery = reviseReference(sceneryLevel, scenerySource, true, 'MESA');
const [trunk, foliage, rock, screen, sign, missingProxy, disabled] = freshScenery.props!;
assert.equal(trunk.nativeCollision?.mode, 2);
assert.equal(trunk.nativeCollision?.instanceSource, undefined);
assert.equal(foliage.nativeCollision?.playerBounce, true);
assert.equal(foliage.nativeCollision?.responseMass, 0);
assert.equal(rock.nativeCollision?.bounceAmount, 0.5);
assert.deepEqual(rock.nativeCollision?.instanceSource, { level: sceneryLevel, index: 2 });
assert.deepEqual(screen.nativeCollision?.physicsSource, { level: sceneryLevel, body: 8, instance: 3 });
assert.equal(screen.nativeCollision?.bounceAmount, 0.03);
assert.equal(sign.nativeCollision?.playerBounce, false);
assert.equal(foliage.collisionSound, 72);
assert.equal(missingProxy.nativeCollision?.mode, 0);
assert.equal(disabled.nativeCollision?.playerCollision, false);
assert.deepEqual(
  freshScenery.props?.map(prop => placedPropContactState(prop, false, false)),
  ['solid', 'through', 'solid', 'solid', 'through', 'none', 'none'],
);
assert.deepEqual(revisionPlacements(freshScenery)?.edits, []);

const oldScenery = reviseReference(
  sceneryLevel,
  { patches: [a], instances: sceneryRows.map(row => ({ ...row, CollsionMode: undefined })) },
  true,
  'MESA',
);
oldScenery.props![2].bounce = 0.9;
Object.assign(oldScenery.props![4], { level: '@import', name: 'Custom sign art' });
oldScenery.props![6].solid = true;
assert.equal(restoreReferenceCollisions(oldScenery, sceneryLevel, scenerySource), 4);
assert.equal(oldScenery.props![2].nativeCollision, undefined);
assert.equal(oldScenery.props![4].nativeCollision, undefined);
assert.equal(oldScenery.props![6].nativeCollision, undefined);
const reopenedScenery = migrateMountain(JSON.parse(JSON.stringify(serializeMountain(oldScenery))));
assert.equal(restoreReferenceCollisions(reopenedScenery, sceneryLevel, scenerySource), 0);
assert.deepEqual(reopenedScenery.props![1].nativeCollision, foliage.nativeCollision);
assert.deepEqual(reopenedScenery.props![3].nativeCollision, screen.nativeCollision);
assert(revisionPlacements(reopenedScenery)?.retained.has('reference-prop:3'));

const breakEffects = createEmptyEffectsDocument('MESA');
breakEffects.slots = [
  { id: 'logo', originalIndex: 0, circumstances: { ...emptyCircumstances, collision: 'break', persistent: 'display' } },
  { id: 'scan', originalIndex: 1, circumstances: { ...emptyCircumstances, persistent: 'scanlines' } },
  { id: 'sign', originalIndex: 2, circumstances: { ...emptyCircumstances, collision: 'knock' } },
];
breakEffects.graphs = [
  { id: 'break', nodes: [{ id: 'call', mainType: 21, payload: {}, references: { function: 'break-logo' } }] },
  {
    id: 'hide',
    nodes: [
      {
        id: 'kill',
        mainType: 0,
        semanticType: 'property.breakable-kill',
        payload: { type0: { SubType: 5, DeadNodeMode: 4 } },
      },
    ],
  },
  {
    id: 'throw',
    nodes: [
      {
        id: 'shards',
        mainType: 0,
        semanticType: 'property.mesh-animation',
        payload: { type0: { SubType: 20, type0Sub20: { U0: 1, U2: 2 } } },
      },
    ],
  },
  {
    id: 'knock',
    nodes: [
      {
        id: 'roller',
        mainType: 0,
        semanticType: 'property.roller',
        payload: { type0: { SubType: 0, type0Sub0: { U0: 5, U2: 0.5 } } },
      },
    ],
  },
  {
    id: 'display',
    nodes: [
      {
        id: 'display/node',
        mainType: 0,
        semanticType: 'property.texture-flip',
        payload: { type0: { TextureFlip: { Speed: 1 } } },
      },
    ],
  },
  {
    id: 'scanlines',
    nodes: [
      {
        id: 'scan/node',
        mainType: 0,
        semanticType: 'property.uv-scroll',
        payload: { type0: { UVScroll: { U2: -0.00417 } } },
      },
    ],
  },
];
breakEffects.functions = [
  {
    id: 'break-logo',
    name: 'BreakLogoTest',
    nodes: [0, 1, 2].map(index => ({
      id: `break-logo/${index}`,
      mainType: 7,
      payload: {},
      references: { instance: `instance:00000${index}`, effectGraph: index === 1 ? 'throw' : 'hide' },
    })),
  },
];
const breakableSource = {
  patches: [a],
  effects: breakEffects,
  instances: [
    { ...pad, InstanceName: 'Station display', EffectSlotIndex: 0, U0: 0 },
    {
      ...pad,
      InstanceName: 'Display debris',
      Visable: false,
      PlayerCollision: false,
      CollsionMode: 0,
      EffectSlotIndex: -1,
    },
    { ...pad, InstanceName: 'Display overlay', CollsionMode: 0, PlayerCollision: false, EffectSlotIndex: 1 },
    {
      ...pad,
      ...solidContact,
      InstanceName: 'Knockable barrier',
      CollsionMode: 3,
      PhysicsIndex: 7,
      EffectSlotIndex: 2,
    },
    { ...pad, InstanceName: 'Custom billboard', CollsionMode: 0, EffectSlotIndex: -1 },
  ],
};
const stockBreakables = reviseReference(sceneryLevel, breakableSource, true, 'MESA');
const oldBreakables = reviseReference(sceneryLevel, { ...breakableSource, effects: null }, true, 'MESA');
Object.assign(
  oldBreakables.props!.find(prop => prop.id === 'reference-prop:4')!,
  { name: 'Custom art', level: '@import' },
);
const editedBillboard = structuredClone(oldBreakables.props!.find(prop => prop.id === 'reference-prop:4'));
assert.deepEqual(restoreReferenceBreakables(oldBreakables, sceneryLevel, breakableSource), {
  knockables: 1,
  linkedBreaks: 1,
});
for (const imported of [stockBreakables, oldBreakables]) {
  const roundtrip = migrateMountain(JSON.parse(JSON.stringify(serializeMountain(imported))));
  const effects = roundtrip.effects!;
  const props = roundtrip.props!;
  assert.deepEqual(validateEffectsDocument(effects), []);
  assert.deepEqual(restoreReferenceBreakables(roundtrip, sceneryLevel, breakableSource), {
    knockables: 0,
    linkedBreaks: 0,
  });
  assert.equal(authoredRollerMasses(effects, props).get('reference-prop:3'), 5);
  const fn = effects.functions.find(fn => fn.name === 'BreakLogoTest')!;
  const calls = fn.nodes.map(node => authoredInstanceEffectCall(effects, props, node)!);
  assert.deepEqual(
    calls.map(call => call.target?.id),
    ['reference-prop:0', 'reference-prop:1', 'reference-prop:2'],
  );
  assert.deepEqual(
    calls.map(call => effectPlayCommand(call.graph!.nodes[0])?.kind),
    ['instance-hide', 'mesh-throw', 'instance-hide'],
  );
  assert.equal(calls[1].target?.visible, false);
  assert.deepEqual(
    revisionPlacements(roundtrip)?.edits.map(edit => edit.index),
    imported === stockBreakables ? [] : [4],
  );
  calls[1].graph!.nodes[0].payload = {};
  assert(revisionPlacements(roundtrip)?.edits.some(edit => edit.index === 0 && 'hide' in edit && edit.hide));
}
assert.deepEqual(
  oldBreakables.props!.find(prop => prop.id === 'reference-prop:4'),
  editedBillboard,
);

const glassEffects = createEmptyEffectsDocument('MESA');
const glassHide = breakEffects.graphs.find(graph => graph.id === 'hide')!;
const glassShards = breakEffects.graphs.find(graph => graph.id === 'throw')!;
const glassCall = (id: string, index: number, graph: string) => ({
  id,
  mainType: 7,
  semanticType: 'instance.state',
  payload: {},
  references: { instance: `instance:00000${index}`, effectGraph: graph },
});
glassEffects.graphs = [
  glassHide,
  glassShards,
  {
    id: 'glass-hit',
    nodes: [
      { id: 'glass-wait', mainType: 4, payload: { WaitTime: 0.05 } },
      { ...glassHide.nodes[0], id: 'glass-hide' },
      glassCall('glass-scatter', 1, glassShards.id),
    ],
  },
];
glassEffects.slots = [
  {
    id: 'glass-slot',
    originalIndex: 0,
    circumstances: { ...emptyCircumstances, collision: 'glass-hit' },
  },
];
glassEffects.functions = [
  {
    id: 'glass-modes',
    name: 'HideRace',
    nodes: [
      glassCall('hide-whole', 0, glassHide.id),
      glassCall('hide-shards', 1, glassHide.id),
      glassCall('hide-other', 2, glassHide.id),
    ],
  },
  ...['FreerideMode', 'ShowoffMode'].map(name => ({
    id: name,
    name,
    nodes: [{ id: `${name}-call`, mainType: 21, payload: {}, references: { function: 'glass-modes' } }],
  })),
];
const glassSource = {
  patches: [a],
  effects: glassEffects,
  instances: [
    {
      ...impactRow,
      ...solidContact,
      InstanceName: 'Breakable pane',
      U0: 0.2,
      EffectSlotIndex: 0,
      Sounds: { CollisonSound: 63 },
    },
    {
      ...pad,
      InstanceName: 'Pane debris',
      ModelID: 7,
      Visable: false,
      PlayerCollision: false,
      CollsionMode: 0,
      EffectSlotIndex: -1,
    },
    { ...pad, InstanceName: 'Nearby scenery', EffectSlotIndex: -1 },
  ],
};
const preGlass = reviseReference(
  sceneryLevel,
  {
    ...glassSource,
    effects: null,
    instances: glassSource.instances.map(row => ({ ...row, CollsionMode: undefined, IncludeSound: false })),
  },
  true,
  'MESA',
);
assert.equal(restoreReferenceDelayedBreaks(preGlass, sceneryLevel, glassSource), 1);
for (const imported of [preGlass, reviseReference(sceneryLevel, glassSource, true, 'MESA')]) {
  const glass = migrateMountain(JSON.parse(JSON.stringify(serializeMountain(imported))));
  const effects = glass.effects!;
  assert.equal(restoreReferenceDelayedBreaks(glass, sceneryLevel, glassSource), 0);
  assert.deepEqual(validateEffectsDocument(effects), []);
  assert.deepEqual(revisionPlacements(glass)?.edits, []);
  const pane = glass.props!.find(p => p.id === 'reference-prop:0')!;
  assert.equal(pane.nativeCollision?.responseMass, 0.2);
  assert.equal(pane.collisionSound, 63);
  const nodes = authoredEffectBindings(effects, glass.props!).find(binding => binding.prop.id === pane.id)!.graph.nodes;
  assert.equal(nodes[0].payload.WaitTime, 0.05);
  assert.equal(effectPlayCommand(nodes[1])?.kind, 'instance-hide');
  const debris = authoredInstanceEffectCall(effects, glass.props!, nodes[2])!;
  assert.equal(debris.target?.id, 'reference-prop:1');
  assert.equal(debris.target?.visible, false);
  assert.equal(effectPlayCommand(debris.graph!.nodes[0])?.kind, 'mesh-throw');
  assert.equal(effectModeHiddenInstanceIds(effects, 'race').size, 0);
  for (const mode of ['freeride', 'showoff'] as const) {
    const hidden = effectModeHiddenInstanceIds(effects, mode);
    assert.deepEqual(
      effects.instances.filter(row => hidden.has(row.id)).map(row => row.extensions),
      [{ slopesmith: { placement: 'reference-prop:1' } }, { slopesmith: { placement: 'reference-prop:0' } }],
    );
  }
}
console.log('REFERENCE REVISION PASS');
