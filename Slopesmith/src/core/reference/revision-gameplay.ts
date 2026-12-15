import { canonicalJson } from '../doc/canonical';
import type { PlacedProp, QuadMeshDoc, V3 } from '../doc/types';
import { NATIVE_COLLISION_MODE, nativeContactState, type NativeCollisionMode } from '../collision/native';
import {
  attachEffectTemplateToProp,
  authoredMotionPathSplineId,
  createEmptyEffectsDocument,
  effectAttachments,
  syncAuthoredSplineEffectResources,
} from '../effects/authoring';
import {
  compatibleEffectSemanticTypes,
  type EffectNode,
  type EffectsDocument,
  type EffectSlot,
} from '../effects/document';
import { crowdBoxFromNode, isTextureFlipPulse, textureFlipFromNode } from '../effects/world-effects';
import { collisionProfileFromSourceInstance, placedPropContactState } from '../props/contact';
import { DEFAULT_EFFECT_CIRCUMSTANCES, type PropEffectNode, type PropEffectTemplate } from '../props/effect-defaults';
import { isSelfLit } from '../lighting/prop-lights';
import { gemEffectTemplate } from '../props/gem';
import { propRotationFromQuat, tiltFields } from '../props/pose';
import { SPECIAL_LABELS } from '../props/special';
import { nextParticleVolumeId, uniqueParticleVolumeName, type ParticleVolume } from '../particles/volumes';
import { referenceSplineOriginalIndex } from './effects';
import { editorFromRaw } from './terrain';
import type { RevisionTerrain } from './revision-terrain';

type RevisionInstance = NonNullable<RevisionTerrain['instances']>[number];
type RevisionPlacement = NonNullable<NonNullable<QuadMeshDoc['referenceRevision']>['placements']>[number];
type ContactKind = 'speed-boost' | 'trick-boost' | 'reset-zone';
type EffectGraphs = ReadonlyMap<string, EffectsDocument['graphs'][number]>;

const animationLabels = {
  flags: 'Flag wave',
  warningSigns: 'Warning sign animation',
  checkpoints: 'Checkpoint animation',
  movers: 'Motion path',
};
type AnimationKind = keyof typeof animationLabels;

function fogPlacementKey({ id, donor, texture, ...placement }: ParticleVolume): string {
  return canonicalJson(placement);
}

/** Compile the native row's shape, response gates, and asset references for the editable placement. */
export function referenceCollisionProfile(level: string, row: RevisionInstance, index: number) {
  const mode = row.CollsionMode;
  if (
    mode === undefined ||
    !Number.isInteger(mode) ||
    mode < NATIVE_COLLISION_MODE.none ||
    mode > NATIVE_COLLISION_MODE.physicsBodySpheres
  )
    return;
  const hasTriangleProxy = !!row.CollsionModelPaths?.length;
  const hasPhysicsBody = Number.isInteger(row.PhysicsIndex) && row.PhysicsIndex! >= 0;
  return {
    ...collisionProfileFromSourceInstance(level, {
      sourceIndex: index,
      // A mode with no extracted shape has no native contact. Do not substitute the render mesh.
      shape:
        (mode === NATIVE_COLLISION_MODE.triangleProxy && !hasTriangleProxy) ||
        (mode === NATIVE_COLLISION_MODE.physicsBodySpheres && !hasPhysicsBody)
          ? NATIVE_COLLISION_MODE.none
          : mode,
      playerCollision: row.PlayerCollision,
      responseMass: row.U0,
      playerBounce: row.PlayerBounce,
      bounce: row.PlayerBounceAmmount,
      physicsBody: hasPhysicsBody ? row.PhysicsIndex : undefined,
    }),
    ...(mode === NATIVE_COLLISION_MODE.triangleProxy && hasTriangleProxy ? { instanceSource: { level, index } } : {}),
  };
}

/** Repair old revisions, leaving replaced models and authored collision settings alone. */
export function restoreReferenceCollisions(
  doc: QuadMeshDoc,
  level: string,
  source: RevisionTerrain,
  placementIds?: ReadonlySet<string>,
): number {
  const revision = doc.referenceRevision;
  if (revision?.level !== level || !source.instances?.length) return 0;
  const originals = new Map(revision.placements?.map(row => [row.original.id, row.original]));
  let restored = 0;
  for (const prop of doc.props ?? []) {
    if (!prop.id || (placementIds && !placementIds.has(prop.id))) continue;
    const match = /^reference-prop:(\d+)$/.exec(prop.id);
    if (!match) continue;
    const index = Number(match[1]);
    const row = source.instances[index];
    const original = originals.get(prop.id);
    if (
      !row ||
      row.LTGState === -1 ||
      prop.model !== row.ModelID ||
      prop.name !== row.InstanceName ||
      prop.level !== (original?.level ?? level) ||
      prop.nativeCollision ||
      original?.nativeCollision ||
      prop.bounce !== undefined ||
      prop.solid !== (original ? original.solid : row.PlayerCollision === false ? false : undefined)
    )
      continue;
    const profile = referenceCollisionProfile(level, row, index);
    if (!profile) continue;
    prop.nativeCollision = profile;
    if (original) original.nativeCollision = structuredClone(profile);
    restored++;
  }
  return restored;
}

/** Copy the native impact event without turning decorative or replaced art into a collider. */
export function restoreReferenceHitSounds(
  doc: QuadMeshDoc,
  level: string,
  source: RevisionTerrain,
  placementIds?: ReadonlySet<string>,
): number {
  const revision = doc.referenceRevision;
  if (revision?.level !== level || !source.instances?.length) return 0;
  const originals = new Map(revision.placements?.map(row => [row.original.id, row.original]));
  let restored = 0;
  for (const prop of doc.props ?? []) {
    if (!prop.id || (placementIds && !placementIds.has(prop.id))) continue;
    const match = /^reference-prop:(\d+)$/.exec(prop.id);
    const row = match && source.instances[Number(match[1])];
    const original = originals.get(prop.id);
    if (
      !row ||
      row.LTGState === -1 ||
      prop.model !== row.ModelID ||
      prop.name !== row.InstanceName ||
      prop.level !== (original?.level ?? level) ||
      prop.collisionSound !== undefined ||
      prop.collisionSoundFile ||
      original?.collisionSound !== undefined ||
      row.IncludeSound === false
    )
      continue;
    const event = row.Sounds?.CollisonSound;
    if (typeof event !== 'number' || !Number.isSafeInteger(event) || event <= 0) continue;
    const contact = nativeContactState({
      mode: (row.CollsionMode ?? 0) as NativeCollisionMode,
      visible: row.Visable !== false,
      playerCollision: row.PlayerCollision !== false,
      playerBounce: row.PlayerBounce === true,
      responseMass: row.U0 ?? 0,
      hasTriangleProxy: !!row.CollsionModelPaths?.length,
      hasPhysicsBody: (row.PhysicsIndex ?? -1) >= 0,
    });
    if (contact === 'none' || placedPropContactState(prop, false, false) === 'none') continue;
    prop.collisionSound = event;
    if (original) original.collisionSound = event;
    restored++;
  }
  return restored;
}

/** Restore missing native fog without overwriting authored volumes or undoing later deletions. */
export function restoreReferenceFog(doc: QuadMeshDoc, level: string, source: readonly ParticleVolume[]): number {
  const revision = doc.referenceRevision;
  if (!revision || revision.level !== level || revision.particleVolumesImported || !source.length) return 0;
  const volumes = (doc.particleVolumes ??= []);
  const existing = new Map<string, number>();
  for (const volume of volumes) {
    const key = fogPlacementKey(volume);
    existing.set(key, (existing.get(key) ?? 0) + 1);
  }
  const before = volumes.length;
  for (const original of source) {
    const key = fogPlacementKey(original);
    const alreadyPlaced = existing.get(key) ?? 0;
    if (alreadyPlaced > 0) {
      existing.set(key, alreadyPlaced - 1);
      continue;
    }
    const volume = structuredClone(original);
    if (!volume.texture) volume.donor = level;
    if (volumes.some(existing => existing.id === volume.id)) volume.id = nextParticleVolumeId(volumes);
    volume.name = uniqueParticleVolumeName(volumes, volume.name);
    volumes.push(volume);
  }
  revision.particleVolumesImported = true;
  return volumes.length - before;
}

// The model bit is shared with many shaded placements. Only the instance's
// ambient and three key colours tell us whether the artist chose self-lighting.
function selfLit(row: RevisionInstance): boolean {
  return isSelfLit(row.AmbentLightColour, [row.LightColour1, row.LightColour2, row.LightColour3]);
}

export function referencePlacement(level: string, row: RevisionInstance, index: number): RevisionPlacement {
  const [x, y, z, w] = row.Rotation ?? [0, 0, 0, 1];
  const scale: V3 = row.Scale ?? [1, 1, 1];
  const rotation = propRotationFromQuat([x, -z, y, w]);
  const original: PlacedProp = {
    id: `reference-prop:${index}`,
    level,
    model: row.ModelID,
    name: row.InstanceName,
    pos: editorFromRaw(row.Location),
    scale: scale[0] || 1,
    yaw: rotation.yaw,
    ...tiltFields(rotation),
    ...(selfLit(row) && { fullBright: true }),
    ...(row.Visable === false && { visible: false }),
    ...(row.PlayerCollision === false && { solid: false }),
    ...(row.LTGState === 2 && { modePresence: 'showoff' }),
  };
  return { index, original, scale };
}

const contactKinds = new Map<string, ContactKind>([
  ['rider.boost', 'speed-boost'],
  ['trick.boost', 'trick-boost'],
  ['rider.reset', 'reset-zone'],
]);
const contactNodes = new Set([
  ...contactKinds.keys(),
  'property.uv-scroll',
  'particle.timer',
  'property.node-tombstone',
]);

function portableRevisionNode(node: EffectNode): PropEffectNode | null {
  const compatible = node.semanticType ? null : compatibleEffectSemanticTypes(node);
  const semanticType = node.semanticType ?? (compatible?.length === 1 ? compatible[0] : undefined);
  if (!semanticType || Object.values(node.references ?? {}).some(ref => ref != null)) return null;
  return { mainType: node.mainType, semanticType, payload: node.payload };
}

function portableContactNode(node: EffectNode): PropEffectNode | null {
  const portable = portableRevisionNode(node);
  return portable && contactNodes.has(portable.semanticType ?? '') ? portable : null;
}

/** The path prefix lets the effect editor distinguish motion from grind rails. */
export const referenceMotionPathId = (index: number) => `path:reference-spline:${index}`;

// The game hides a mover's stationary host and spawns the moving copies from its persistent effect.
// Only recover the complete, guarded single-path pattern that Snowknife can compile again.
function moverTemplate(
  doc: QuadMeshDoc,
  source: EffectsDocument,
  slot: EffectSlot,
  graphs: EffectGraphs,
): { kind: AnimationKind; template: PropEffectTemplate } | null {
  const graph = slot.circumstances.persistent;
  if (!graph || Object.values(slot.circumstances).filter(Boolean).length !== 1) return null;
  const nodes = graphs.get(graph)?.nodes;
  if (!nodes || nodes.length < 3) return null;
  const [guard, delay, move, ...tail] = nodes;
  if (
    portableRevisionNode(guard)?.semanticType !== 'condition.no-live-node' ||
    portableRevisionNode(delay)?.semanticType !== 'property.debounce' ||
    (delay.payload.type0 as { Debounce?: number })?.Debounce !== -1
  )
    return null;
  const { spline, ...other } = move.references ?? {};
  const motion = portableRevisionNode({ ...move, references: other });
  if (motion?.semanticType !== 'spline.animation') return null;
  const index = referenceSplineOriginalIndex(source, spline);
  if (index === null) return null;
  const path = doc.rails?.find(r => r.id === referenceMotionPathId(index));
  const target = path && authoredMotionPathSplineId(path);
  if (!target || !path || path.nodes.length < 2) return null;
  const persistent: PropEffectNode[] = [{ ...motion, references: { spline: target } }];
  for (const node of tail) {
    const animation = portableRevisionNode(node);
    if (animation?.semanticType !== 'property.anim-object') return null;
    persistent.push(animation);
  }
  // Snowknife emits the guard and debounce on compilation. Keep only the editable actions.
  return { kind: 'movers', template: { key: `revision-mover:${slot.id}`, circumstances: { persistent } } };
}

function animationTemplate(level: string, row: RevisionInstance, slot: EffectSlot | undefined, graphs: EffectGraphs) {
  if (!slot || row.Visable === false || !slot.circumstances.persistent) return null;
  const nodes = graphs.get(slot.circumstances.persistent)?.nodes;
  if (!nodes?.length) return null;
  const portable = nodes.map(portableRevisionNode);
  if (!portable.every(node => node !== null)) return null;

  let kind: AnimationKind;
  if (portable.every(node => node.semanticType === 'property.flag')) kind = 'flags';
  else {
    if (
      !nodes.every(node => {
        const flip = textureFlipFromNode(node);
        return flip && flip.speed > 0 && !isTextureFlipPulse(flip);
      })
    )
      return null;
    if (/^(?:Mdl_)?WarningSign(?:_|$)/i.test(row.InstanceName)) kind = 'warningSigns';
    else if (/^(?:Mdl_)?Checkpoint(?:_|$)/i.test(row.InstanceName)) kind = 'checkpoints';
    else return null;
  }
  const template: PropEffectTemplate = {
    key: `revision-animation:${level}:${slot.id}`,
    circumstances: { persistent: portable },
  };
  return { kind, template };
}

function contactTemplate(level: string, slot: EffectSlot, graphs: EffectGraphs) {
  const collision = slot.circumstances.collision;
  if (!collision) return null;
  const kinds = new Set(
    (graphs.get(collision)?.nodes ?? []).flatMap(node => {
      const kind = contactKinds.get(portableContactNode(node)?.semanticType ?? '');
      return kind ? [kind] : [];
    }),
  );
  if (kinds.size !== 1) return null;
  const kind = [...kinds][0];
  const circumstances: PropEffectTemplate['circumstances'] = {};
  const columns: ReadonlySet<string> = new Set(DEFAULT_EFFECT_CIRCUMSTANCES);
  for (const [column, graphId] of Object.entries(slot.circumstances)) {
    if (!graphId) continue;
    const nodes = graphs.get(graphId)?.nodes.map(portableContactNode);
    if (!columns.has(column) || !nodes || !nodes.every(node => node !== null)) return null;
    circumstances[column as keyof typeof circumstances] = nodes;
  }
  return { kind, template: { key: `revision-contact:${level}:${slot.id}`, circumstances } };
}

function contactProfile(level: string, row: RevisionInstance, index: number) {
  const mode = row.CollsionMode;
  if (
    row.PlayerCollision === false ||
    (mode !== NATIVE_COLLISION_MODE.boundingBox &&
      (mode !== NATIVE_COLLISION_MODE.triangleProxy || !row.CollsionModelPaths?.length))
  )
    return null;
  return {
    ...collisionProfileFromSourceInstance(level, {
      shape: mode,
      playerCollision: true,
      responseMass: row.U0,
      playerBounce: row.PlayerBounce,
      bounce: row.PlayerBounceAmmount,
    }),
    instanceSource: { level, index },
  };
}

/** Identify the behavior an attachment applies so an unchanged native row can keep its original slot on export. */
export function revisionEffectSignatures(document: EffectsDocument): Map<string, string> {
  const graphs = new Map(document.graphs.map(graph => [graph.id, graph]));
  const functions = new Map(document.functions.map(fn => [fn.id, fn]));
  const instances = new Map(document.instances.map(instance => [instance.id, instance]));
  return new Map(
    document.slots.map(slot => {
      const columns = Object.fromEntries(
        Object.entries(slot.circumstances).map(([column, id]) => [column, id ? (graphs.get(id)?.nodes ?? null) : null]),
      );
      const dependencies: Record<string, unknown> = {};
      function collect(nodes: readonly EffectNode[]) {
        for (const { references } of nodes) {
          const fn = references?.function;
          if (fn && !(fn in dependencies)) {
            const nodes = functions.get(fn)?.nodes ?? null;
            dependencies[fn] = nodes;
            if (nodes) collect(nodes);
          }
          const graph = references?.effectGraph;
          if (graph && !(graph in dependencies)) {
            const nodes = graphs.get(graph)?.nodes ?? null;
            dependencies[graph] = nodes;
            if (nodes) collect(nodes);
          }
          const instance = references?.instance;
          if (instance) dependencies[instance] = instances.get(instance) ?? null;
        }
      }
      for (const nodes of Object.values(columns)) if (nodes) collect(nodes);
      return [slot.id, canonicalJson(Object.keys(dependencies).length ? { columns, dependencies } : columns)];
    }),
  );
}

function crowdTemplate(level: string, slot: EffectSlot | undefined, graphs: EffectGraphs): PropEffectTemplate | null {
  if (!slot?.circumstances.persistent) return null;
  const graph = graphs.get(slot.circumstances.persistent);
  const crowds = graph ? graph.nodes.filter(crowdBoxFromNode) : [];
  if (!crowds.length) return null;
  return {
    key: `revision-crowd:${level}:${slot.id}`,
    circumstances: {
      persistent: crowds.map(node => ({
        mainType: node.mainType,
        semanticType: 'property.crowd-box',
        payload: node.payload,
      })),
    },
  };
}

function crowdAmbience(row: RevisionInstance): Partial<PlacedProp> | null {
  if (row.IncludeSound === false) return null;
  const sound = row.Sounds?.ExternalSounds?.find(
    item =>
      item?.U0 === 0 &&
      item.SoundBank === undefined &&
      [97, 98, 99].includes(item.SoundIndex) &&
      Number.isFinite(item.U5) &&
      item.U5 > 0,
  );
  if (!sound) return null;
  const [x, y, z] = editorFromRaw([sound.U2 ?? 0, sound.U3 ?? 0, sound.U4 ?? 0]);
  const offset: V3 = [x || 0, y || 0, z || 0];
  return {
    ambientSound: sound.SoundIndex,
    ambientRadius: sound.U5 / 100,
    ...(Number.isFinite(sound.U6) && { ambientFalloff: sound.U6 }),
    ...(offset.some(value => value !== 0) && { ambientOffset: offset }),
  };
}

/** Materialize native gameplay whose bindings can travel with their original props. */
export function restoreReferenceGameplay(
  doc: QuadMeshDoc,
  level: string,
  source: RevisionTerrain,
  options: { replacedFlagIds?: ReadonlySet<string> } = {},
): {
  gems: number;
  crowds: number;
  crowdSounds: number;
  boostPads: number;
  resetZones: number;
  flags: number;
  warningSigns: number;
  checkpoints: number;
  movers: number;
} {
  const counts = {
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
  const sourceEffects = source.effects;
  const slots = new Map(sourceEffects?.slots.map((slot, index) => [slot.originalIndex ?? index, slot]));
  const graphs = new Map(sourceEffects?.graphs.map(graph => [graph.id, graph]));
  const gemTemplates = new Map<number, PropEffectTemplate | null>();
  const crowdTemplates = new Map<number, PropEffectTemplate | null>();
  const contacts = new Map<number, NonNullable<ReturnType<typeof contactTemplate>>>();
  for (const [index, slot] of slots) {
    const contact = contactTemplate(level, slot, graphs);
    if (contact) contacts.set(index, contact);
  }
  const revision = doc.referenceRevision;
  const nativeCrowdAudio = !!revision?.slot || sourceEffects?.target?.game === 'ssx-tricky';
  const originals = new Map(revision?.placements?.map(row => [row.original.id, row]));
  const attached = new Set(doc.effects && effectAttachments(doc.effects).map(attachment => attachment.target.id));
  const imported = new Set<string>();
  const placements = new Map(doc.props?.map(prop => [prop.id, prop]));

  for (const [index, row] of (source.instances ?? []).entries()) {
    if (!row || row.LTGState === -1) continue;
    const id = `reference-prop:${index}`;
    let original = originals.get(id);
    let prop = placements.get(id);
    const nativeSlot = row.EffectSlotIndex ?? -1;
    const action = contacts.get(nativeSlot);
    const profile = action && contactProfile(level, row, index);
    const slot = slots.get(nativeSlot);
    const hidden = !prop && !original && row.Visable === false;
    const mover =
      hidden && row.PlayerCollision === false && sourceEffects && slot
        ? moverTemplate(doc, sourceEffects, slot, graphs)
        : null;
    if (hidden && (mover || (action?.kind === 'reset-zone' && profile))) {
      original = referencePlacement(level, row, index);
      // The editor displays the moving copy. The compiler hides its stationary host.
      if (mover) delete original.original.visible;
      prop = structuredClone(original.original);
      (doc.props ??= []).push(prop);
      if (revision) (revision.placements ??= []).push(original);
      originals.set(id, original);
    }
    if (!prop) continue;
    const originalArtwork =
      prop.model === row.ModelID &&
      prop.name === row.InstanceName &&
      prop.level === (original?.original.level ?? level);
    const animation =
      !attached.has(id) && !original?.effectSlot ? (mover ?? animationTemplate(level, row, slot, graphs)) : null;
    // A deliberately replaced flag keeps its current art and takes only the motion from its original row.
    const replacedFlag =
      animation?.kind === 'flags' &&
      options.replacedFlagIds?.has(id) &&
      original?.original.model === row.ModelID &&
      original.original.name === row.InstanceName;
    if (!originalArtwork && !replacedFlag) continue;

    const settings: Partial<PlacedProp> = {};
    const ambience = originalArtwork && nativeCrowdAudio ? crowdAmbience(row) : null;
    if (
      ambience &&
      prop.ambientSound === undefined &&
      !prop.ambientSoundFile &&
      original?.original.ambientSound === undefined
    ) {
      Object.assign(settings, ambience);
      counts.crowdSounds++;
    }

    if (sourceEffects && slots.has(nativeSlot) && !attached.has(id) && !original?.effectSlot) {
      const isGem = originalArtwork && row.LTGState === 2 && row.CollsionMode === 2 && row.PlayerCollision !== false;
      if (isGem && !gemTemplates.has(nativeSlot))
        gemTemplates.set(nativeSlot, gemEffectTemplate(level, sourceEffects, nativeSlot));
      if (!crowdTemplates.has(nativeSlot))
        crowdTemplates.set(nativeSlot, crowdTemplate(level, slots.get(nativeSlot), graphs));
      const gem = isGem ? gemTemplates.get(nativeSlot) : null;
      const crowd = originalArtwork ? crowdTemplates.get(nativeSlot) : null;
      const contact = originalArtwork && profile ? action : undefined;
      const template = gem ?? crowd ?? contact?.template ?? animation?.template;
      if (template) {
        const effects = (doc.effects ??= createEmptyEffectsDocument(doc.name));
        // A pickup can be tuned on its own. Reset zones share their original native slot.
        const binding =
          gem || (contact && contact.kind !== 'reset-zone') ? { ...template, key: `${template.key}:${id}` } : template;
        const label = gem
          ? 'Showoff gem'
          : crowd
            ? 'Crowd box'
            : contact
              ? SPECIAL_LABELS[contact.kind]
              : animationLabels[animation!.kind];
        attachEffectTemplateToProp(effects, id, binding, label);
        imported.add(id);
        if (gem) {
          counts.gems++;
          if (!prop.specialKind) settings.specialKind = 'gem';
          if (!prop.nativeCollision && prop.solid !== false) {
            settings.nativeCollision = {
              mode: 2,
              playerCollision: true,
              responseMass: row.U0 ?? 0,
              playerBounce: row.PlayerBounce === true,
              bounceAmount: row.PlayerBounceAmmount ?? 0,
            };
          }
        } else if (crowd) {
          counts.crowds++;
          if (prop.fullBright === undefined && selfLit(row)) settings.fullBright = true;
        } else if (contact && profile) {
          if (contact.kind === 'reset-zone') counts.resetZones++;
          else counts.boostPads++;
          if (!prop.specialKind) settings.specialKind = contact.kind;
          if (!prop.nativeCollision) settings.nativeCollision = profile;
        } else if (animation) {
          counts[animation.kind]++;
        }
      }
    }
    Object.assign(prop, settings);
    if (original) Object.assign(original.original, structuredClone(settings));
  }

  if (counts.movers && doc.effects) syncAuthoredSplineEffectResources(doc.effects, doc.rails);
  if (revision && doc.effects && imported.size) {
    const signatures = revisionEffectSignatures(doc.effects);
    const baselines = (revision.effectSlots ??= {});
    for (const attachment of effectAttachments(doc.effects)) {
      const original = originals.get(attachment.target.id);
      const signature = signatures.get(attachment.slot);
      if (!original || !signature || !imported.has(attachment.target.id)) continue;
      original.effectSlot = attachment.slot;
      baselines[attachment.slot] = signature;
    }
  }
  return counts;
}
