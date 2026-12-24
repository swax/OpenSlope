// tier: fast
// environment: dom
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { revisionAnimationProps } from '../src/app/public/revision-animations';
import { createPropAssets } from '../src/app/viewport/scene/prop-assets';
import { createPropsLayer } from '../src/app/viewport/scene/props';
import { createReferenceEffectsLayer } from '../src/app/viewport/scene/reference-effects';
import { defaultMountain } from '../src/core/doc/mountain';
import {
  attachEffectTemplateToProp,
  createEmptyEffectsDocument,
  effectAttachments,
} from '../src/core/effects/authoring';
import { IMPORTED_PROP_LEVEL } from '../src/core/props/imported';
import { decodeProps, type PropsPayload } from '../src/core/reference/props';
import { referencePlacement } from '../src/core/reference/revision-gameplay';
import type { MapDataSource } from '../src/shared/map-data';
import { installTestDom } from './dom-test-support';
import { installSilentAudio } from './silent-audio-support';

const cleanupDom = installTestDom();
const cleanupAudio = installSilentAudio();
const rows = [0, 1, 2].map(i => ({
  InstanceName: 'deck' + i,
  ModelID: 1,
  EffectSlotIndex: i,
  Location: [i * 500, 0, 0] as [number, number, number],
  CollsionMode: 1,
  SurfaceType: 12,
}));
const trigger = {
  InstanceName: 'landing',
  ModelID: 0,
  EffectSlotIndex: 3,
  Location: [0, 600, 0],
  Scale: [0.5, 1, 1],
  Visable: false,
  PlayerCollision: true,
  CollsionMode: 2,
};
const delta = {
  mainType: 0,
  payload: { type0: { SubType: 257, type0Sub257: { U0: 2, U1: 0, U2: 30, U3: 30, U7: 3 } } },
};
const grant = { mainType: 3, payload: { type3: { U0: 2, U1: 30 } } };
const disc = {
  functions: [],
  slots: [
    ...rows.map((_, i) => ({ id: 's' + i, circumstances: { persistent: 'g' + i } })),
    { id: 's3', circumstances: { collision: 'hit' } },
  ],
  graphs: [
    ...rows.map((_, i) => ({ id: 'g' + i, nodes: i === 0 ? [delta, grant] : [delta] })),
    {
      id: 'hit',
      nodes: [
        { mainType: 0, payload: { type0: { SubType: 2, Debounce: 1 } } },
        ...rows.map((_, i) => ({
          mainType: 7,
          payload: {},
          references: { instance: 'instance:00' + i, effectGraph: 'step' },
        })),
      ],
    },
    { id: 'step', nodes: [grant] },
  ],
};
const files: Record<string, unknown> = {
  'DEMO/Instances.json': { Instances: [...rows, trigger] },
  'DEMO/Effects.json': disc,
  'DEMO/Models.json': { Models: [{ ModelName: 'sensor', ModelObjects: [{ MeshData: [{ MeshPath: 'box.obj' }] }] }] },
};
const io = {
  root: '',
  async readJsonOr<T>(path: string, fallback: T) {
    return structuredClone((files[path] as T) ?? fallback);
  },
  async readTextOrNull(path: string) {
    return path === 'DEMO/Meshes/box.obj' ? 'v -400 -100 0\nv 400 -100 0\nv 0 100 300\nf 1 2 3\n' : null;
  },
} as MapDataSource;
const doc = defaultMountain();
const level = 'server:DEMO';
const placements = rows.map((row, i) => referencePlacement(level, row, i));
doc.referenceRevision = { level, retailData: true, slot: 'DEMO', placements, course: doc.course, patches: {} };
doc.effects = createEmptyEffectsDocument('DEMO');
doc.props = placements.map(({ original }, i) => ({
  ...original,
  level: IMPORTED_PROP_LEVEL,
  model: 7,
  name: 'Repainted deck',
  nativeCollision: { mode: 1, playerCollision: true, playerBounce: true, responseMass: 1e30, bounceAmount: 0.5 },
  ...(i === 2 ? { surface: 13 } : {}),
}));
const imported: PropsPayload = {
  level: IMPORTED_PROP_LEVEL,
  instances: [],
  materials: [],
  models: [
    {
      id: 7,
      name: 'Deck',
      rotation: { clipFrames: 30, axis: 0, segments: [[0, 0, 30, 0, 0, 1]] },
      subs: [
        {
          mat: -1,
          pos: Buffer.from(new Float32Array([0, 0, 0, 100, 0, 0, 0, 100, 0]).buffer).toString('base64'),
          idx: Buffer.from(new Uint32Array([0, 1, 2]).buffer).toString('base64'),
          uv: Buffer.alloc(24).toString('base64'),
        },
      ],
    },
  ],
};
const saved = structuredClone(doc);
const play = await revisionAnimationProps(doc, imported, io);
assert.deepEqual(doc, saved);
assert.equal(play.props?.length, 4);
const box = play.props![3];
assert.deepEqual(box.pos, [0, 1.5, -6]);
assert.deepEqual(box.effectTrigger?.size, [4, 3, 2]);
assert.deepEqual(
  play.props!.slice(0, 3).map(p => p.surface),
  [12, 12, 13],
);
assert.equal(await revisionAnimationProps(play, imported, io), play);
assert.equal(await revisionAnimationProps(doc, null, io), doc);
const edited = structuredClone(doc);
edited.referenceRevision!.placements![0].effectSlot = 'removed';
edited.props!.splice(1, 1);
attachEffectTemplateToProp(
  edited.effects!,
  edited.props![1].id!,
  { key: 'override', circumstances: { persistent: [grant] } },
  'Edited',
);
assert.equal(await revisionAnimationProps(edited, imported, io), edited);
assert.equal(effectAttachments(edited.effects!).length, 1);

const stage = {
  scene: new THREE.Scene(),
  camera: new THREE.PerspectiveCamera(),
  worldRoot: new THREE.Group(),
  refRoot: new THREE.Group(),
  cb: {},
  gizmo: { dragging: false },
  gizmoKind: null,
  attachGizmo() {},
  detachGizmo() {},
};
stage.scene.add(stage.camera, stage.worldRoot, stage.refRoot);
const assets = createPropAssets();
assets.propTex.material = () => new THREE.MeshLambertMaterial();
assets.syncLiveModels(decodeProps(imported));
const layer = createPropsLayer(stage as never, assets, {
  authoredLights: [],
  authoredLightsVisible: false,
  authoredRigData: null,
} as never);
const runtime = createReferenceEffectsLayer(stage as never, {
  resetSceneRuntime: () => layer.clearRuntimeAnimObjects(),
  startAnimDelta: (obj, e) => obj.kind === 'authored' && layer.startRuntimeAnimObject(obj.id, e, true),
  controlProperty: (obj, c, v) => obj.kind === 'authored' && layer.controlRuntimePropProperty(obj.id, c, v),
});
layer.setPlacedProps(play.props!, null, [], play.effects);
runtime.setAuthoredData(play.props!, play.effects);
const colliders = layer.rideColliders();
assert.deepEqual(
  colliders.map(c => c.solid),
  [true, true, true, false],
);
const poses = () =>
  colliders.slice(0, 3).map(c =>
    c.liveMatrix!()
      .toArray()
      .map(v => +v.toFixed(6)),
  );
const rest = poses();
const raised = () => poses().map((pose, i) => pose.some((v, j) => v !== rest[i][j]));
const camera = new THREE.Vector3();
function tick(frames: number) {
  for (let i = 0; i < frames; i++) {
    runtime.step(1 / 60, camera, camera, 'authored');
    layer.stepWorldEffects(1 / 60);
  }
}
function hit() {
  runtime.propCollision({ kind: 'authored', id: box.id! }, camera, new THREE.Vector3(0, 0, 1), 10);
  tick(65);
}
runtime.beginPlay('authored');
tick(65);
assert.deepEqual(raised(), [true, false, false]);
const hold = poses();
tick(100);
assert.deepEqual(poses(), hold);
hit();
assert.deepEqual(raised(), [false, true, true]);
assert.ok(layer.resetRuntimePropEffects(doc.props[1].id!));
assert.deepEqual(raised(), [false, false, true]);
assert.equal(layer.propHasBudgetedAnimation(doc.props[1].id!), false);
hit();
assert.deepEqual(poses(), hold);
runtime.endPlay();
assert.deepEqual(poses(), rest);
assert.equal(layer.propHasBudgetedAnimation(doc.props[0].id!), false);
cleanupAudio();
await cleanupDom();
console.log('REVISION ANIMATION TEST PASSED');
