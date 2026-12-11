import { joinMapPath as join, safeMapName as safeDataName, type MapDataSource } from './map-data';
import {
  CANONICAL_SEMANTIC_TYPES,
  compatibleEffectSemanticTypes,
  type EffectsDocument,
  type JsonObject,
} from '../core/effects/document';
import type { V3 } from '../core/doc/types';
import { type ReferenceEffectInstance, type ReferenceEffectsPayload } from '../core/reference/effects';
import { particleVolumesFromNative } from '../core/particles/volumes';
import { readParticleTextureReference } from './map-particle-texture';
import { NATIVE_COLLISION_MODE, nativeContactState, type NativeCollisionMode } from '../core/collision/native';
import { isReferenceCourseHelper, prepareReferenceCourseHelpers } from '../core/props/course-helpers';

interface RawInstance {
  InstanceName?: string;
  ModelID?: number;
  Location?: number[];
  Rotation?: number[];
  Scale?: number[];
  EffectSlotIndex?: number;
  LTGState?: number;
  Visable?: boolean;
  IncludeSound?: boolean;
  Sounds?: { CollisonSound?: number } | null;
  PlayerCollision?: boolean;
  PlayerBounce?: boolean;
  CollsionMode?: number;
  CollsionModelPaths?: string[];
  PhysicsIndex?: number;
  U0?: number;
}

interface RawModel {
  ModelName?: string;
}

const vec3 = (raw: number[] | undefined, fallback: V3): V3 =>
  raw && raw.length >= 3 ? [Number(raw[0]), Number(raw[1]), Number(raw[2])] : fallback;

function instanceContact(raw: RawInstance): 'through' | 'solid' {
  const mode = Number.isInteger(raw.CollsionMode)
    ? (raw.CollsionMode as NativeCollisionMode)
    : NATIVE_COLLISION_MODE.none;
  const contact = nativeContactState({
    visible: raw.Visable !== false,
    playerCollision: raw.PlayerCollision !== false,
    playerBounce: raw.PlayerBounce !== false,
    mode,
    responseMass: typeof raw.U0 === 'number' ? raw.U0 : 1e30,
    hasTriangleProxy: !!raw.CollsionModelPaths?.length,
    hasPhysicsBody: typeof raw.PhysicsIndex === 'number' && raw.PhysicsIndex >= 0,
  });
  // A `none` row can never dispatch a real contact; treating it as through is the safe audio fallback for an
  // older/incomplete extraction while keeping a non-blocking response if some other contact proxy supplies it.
  return contact === 'solid' ? 'solid' : 'through';
}

/** Native writes physics to a sidecar and leaves semantic labels implicit in the native opcodes. Read both
 * Native and Snowknife extracts into the same browser/runtime contract without changing stored game files. */
export async function readMapEffectsDocument(io: MapDataSource, directory: string): Promise<EffectsDocument | null> {
  const [document, physics] = await Promise.all([
    io.readJsonOr<EffectsDocument | null>(join(directory, 'Effects.json'), null),
    io.readJsonOr<{ PhysicsHeaders?: { PhysicsDatas?: JsonObject[] }[] } | null>(join(directory, 'Physics.json'), null),
  ]);
  if (
    !document ||
    !Array.isArray(document.slots) ||
    !Array.isArray(document.graphs) ||
    !Array.isArray(document.functions)
  )
    return null;
  // Retire the old streamed-import approximation on read, including existing browser ISO caches.
  // Diagonal reset planes were expanded into boxes that can overlap valid riding/recovery terrain.
  // Keep slot order and authored reset graphs intact; no ISO reimport or draft rewrite is needed.
  for (const slot of document.slots)
    if (slot.id === 'openslope-playtest:reset:slot' && slot.circumstances.collision === 'openslope-playtest:reset')
      slot.circumstances.collision = null;
  for (const owner of [...document.graphs, ...document.functions])
    for (const node of owner.nodes ?? []) {
      if (node.semanticType !== undefined) continue;
      const meanings = compatibleEffectSemanticTypes(node);
      // Receiver-dependent controls and unknown opcodes retain their original meaning rather than guessing.
      if (meanings?.length === 1 && CANONICAL_SEMANTIC_TYPES.has(meanings[0])) node.semanticType = meanings[0];
    }
  for (const [index, header] of (physics?.PhysicsHeaders ?? []).entries()) {
    if (!Array.isArray(header.PhysicsDatas)) continue;
    const record = document.physics?.find((record, row) => (record.originalIndex ?? row) === index);
    if (record && !Array.isArray(record.data.PhysicsDatas)) record.data.PhysicsDatas = header.PhysicsDatas;
  }
  return document;
}

/** Standalone PBD fog can exist independently of the map's SSF effects and scenery. */
export async function readReferenceParticleVolumes(io: MapDataSource, level: string) {
  const safe = safeDataName(level);
  const dir = join(io.root, safe);
  const [instances, models] = await Promise.all([
    io.readJsonOr<{ Particles?: unknown[] } | null>(join(dir, 'ParticleInstances.json'), null),
    io.readJsonOr<{ ParticlePrefabs?: unknown[] } | null>(join(dir, 'ParticleModels.json'), null),
  ]);
  const volumes = particleVolumesFromNative(instances?.Particles, models?.ParticlePrefabs);
  if (!volumes.length) return volumes;
  const texture = await readParticleTextureReference(io, 'fog0.png', [safe]).catch(() => undefined);
  return volumes.map(volume => ({ ...volume, donor: safe, ...(texture && { texture }) }));
}

/** Read the canonical instance-to-effect-slot join used by the reference Effects viewer/runtime. */
export async function readReferenceEffects(io: MapDataSource, level: string): Promise<ReferenceEffectsPayload> {
  const safe = safeDataName(level);
  const dir = join(io.root, safe);
  // Effects.json and Instances.json are the two large reads of this route and are independent, so they are
  // fetched together rather than one after the other.
  const [rawDocument, rawInstancesFile, particleVolumes] = await Promise.all([
    readMapEffectsDocument(io, dir),
    io.readJsonOr<{ Instances?: RawInstance[] } | null>(join(dir, 'Instances.json'), null),
    readReferenceParticleVolumes(io, safe),
  ]);
  if (rawDocument === null) throw new Error(`${safe} has no Effects.json; re-extract or re-export the level`);
  if (!rawInstancesFile) throw new Error(`no Instances.json for ${safe}; re-extract or re-export the level`);
  const rawModels = (await io.readJsonOr<{ Models?: RawModel[] }>(join(dir, 'Models.json'), {})).Models ?? [];
  const helperGame = rawDocument.target?.game;
  const helperSource = helperGame && ['ssx-on-tour', 'ssx-3', 'ssx-3-beta'].includes(helperGame) ? helperGame : safe;
  const rawInstances = prepareReferenceCourseHelpers(
    helperSource,
    rawInstancesFile.Instances ?? [],
    id => rawModels[id]?.ModelName,
  );
  const instances: ReferenceEffectInstance[] = rawInstances.map((raw, index) => ({
    index,
    name: String(raw.InstanceName ?? `Instance ${index}`),
    modelName: String(
      rawModels[Number(raw.ModelID ?? -1)]?.ModelName ?? raw.InstanceName ?? `Model ${raw.ModelID ?? -1}`,
    ),
    model: Number(raw.ModelID ?? -1),
    loc: vec3(raw.Location, [0, 0, 0]),
    rot:
      raw.Rotation && raw.Rotation.length >= 4
        ? [Number(raw.Rotation[0]), Number(raw.Rotation[1]), Number(raw.Rotation[2]), Number(raw.Rotation[3])]
        : [0, 0, 0, 1],
    scale: vec3(raw.Scale, [1, 1, 1]),
    effectSlotIndex: Number.isInteger(raw.EffectSlotIndex) ? Number(raw.EffectSlotIndex) : -1,
    ltgState: Number.isInteger(raw.LTGState) ? Number(raw.LTGState) : 0,
    visible: raw.Visable !== false,
    ...(isReferenceCourseHelper(helperSource, raw.InstanceName, rawModels[Number(raw.ModelID ?? -1)]?.ModelName)
      ? { editorHelper: true }
      : {}),
    // The ADL collision-sound EVENT id (not a bank slot - core/effects/collision-sound.ts resolves it).
    // -1 = the instance ships no sound record; authored-silent ids (e.g. 0) are carried as-is.
    collisionSound:
      raw.IncludeSound !== false && raw.Sounds && Number.isInteger(raw.Sounds.CollisonSound)
        ? Number(raw.Sounds.CollisonSound)
        : -1,
    contact: instanceContact(raw),
  }));
  return {
    level: safe,
    document: rawDocument,
    instances,
    particleVolumes,
  };
}
