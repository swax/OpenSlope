import { canonicalJson } from '../doc/canonical';
import { NATIVE_COLLISION_MODE } from '../collision/native';
import type { RaceMode } from '../doc/race';
import type { PlacedProp, QuadMeshDoc } from '../doc/types';
import {
  attachEffectToProp,
  bindInstanceHop,
  createEmptyEffectsDocument,
  effectAttachments,
  emptyEffectCircumstances,
  nextEffectId,
} from '../effects/authoring';
import type { EffectGraph, EffectNode, EffectSlot, EffectsDocument } from '../effects/document';
import {
  effectModeFunction,
  effectModeFunctionName,
  effectModeHiddenInstanceIds,
  effectModeNodes,
} from '../effects/mode-functions';
import { effectPlayCommand } from '../effects/play-runtime';
import type { RevisionTerrain } from './revision-terrain';
import {
  referenceCollisionProfile,
  referencePlacement,
  restoreReferenceCollisions,
  restoreReferenceHitSounds,
  revisionEffectSignatures,
} from './revision-gameplay';

type Row = NonNullable<RevisionTerrain['instances']>[number];
type Graphs = ReadonlyMap<string, EffectGraph>;
type Originals = Map<number, ReturnType<typeof referencePlacement>>;

const placementId = (index: number) => `reference-prop:${index}`;

function cloneNodes(id: string, nodes: readonly EffectNode[]): EffectNode[] {
  return nodes.map((node, index) => {
    const { originalIndex, ...fields } = structuredClone(node);
    return { ...fields, id: `${id}/node:${index.toString().padStart(4, '0')}` };
  });
}

function addGraph(doc: EffectsDocument, graph: EffectGraph, name: string): EffectGraph {
  const id = nextEffectId(doc, 'graph');
  const result = { id, name, nodes: cloneNodes(id, graph.nodes) };
  doc.graphs.push(result);
  return result;
}

function addSlot(doc: EffectsDocument, name: string, collision?: string, persistent?: string): EffectSlot {
  const slot = {
    id: nextEffectId(doc, 'slot'),
    name,
    circumstances: { ...emptyEffectCircumstances(), collision: collision ?? null, persistent: persistent ?? null },
  };
  doc.slots.push(slot);
  return slot;
}

function displayGraph(graphs: Graphs, slot?: EffectSlot) {
  const graph = graphs.get(slot?.circumstances.persistent ?? '');
  return graph?.nodes.every(
    node =>
      (node.semanticType === 'property.texture-flip' || node.semanticType === 'property.uv-scroll') &&
      !Object.values(node.references ?? {}).some(ref => ref != null),
  )
    ? graph
    : undefined;
}

function instanceCall(node: EffectNode, graphs: Graphs, instances: readonly Row[]) {
  if (node.mainType !== 7) return null;
  const match = /^instance:(\d+)$/.exec(node.references?.instance ?? '');
  if (!match) return null;
  const index = Number(match[1]);
  const row = instances[index];
  const graph = graphs.get(node.references?.effectGraph ?? '');
  return row && row.LTGState !== -1 && graph ? { index, row, graph } : null;
}

function matchesPlacement(level: string, originals: Originals, index: number, row: Row, prop?: PlacedProp) {
  return (
    !!prop &&
    prop.model === row.ModelID &&
    prop.name === row.InstanceName &&
    prop.level === (originals.get(index)?.original.level ?? level)
  );
}

function addHiddenPlacement(doc: QuadMeshDoc, level: string, index: number, row: Row) {
  const placement = referencePlacement(level, row, index);
  const profile = referenceCollisionProfile(level, row, index);
  if (profile) placement.original.nativeCollision = profile;
  const prop = structuredClone(placement.original);
  (doc.props ??= []).push(prop);
  if (doc.referenceRevision?.slot) (doc.referenceRevision.placements ??= []).push(placement);
  return { placement, prop };
}

function retainImportedSlots(doc: QuadMeshDoc, originals: Originals, restoredSlots: ReadonlyMap<number, string>) {
  if (!doc.effects || !doc.referenceRevision || !restoredSlots.size) return;
  const signatures = revisionEffectSignatures(doc.effects);
  for (const [index, slot] of restoredSlots) {
    const original = originals.get(index);
    const signature = signatures.get(slot);
    if (!original || !signature) continue;
    original.effectSlot = slot;
    (doc.referenceRevision.effectSlots ??= {})[slot] = signature;
  }
}

function linkedBreak(
  document: EffectsDocument,
  graphs: Graphs,
  collision: EffectGraph,
  instances: readonly Row[],
  host: number,
) {
  const [call, ...after] = collision.nodes;
  if (after.length || call?.mainType !== 21) return null;
  const fn = document.functions.find(fn => fn.id === call.references?.function);
  if (fn?.nodes.length !== 3) return null;
  const targets = [];
  for (const node of fn.nodes) {
    const call = instanceCall(node, graphs, instances);
    if (call?.graph.nodes.length !== 1) return null;
    const kind = effectPlayCommand(call.graph.nodes[0])?.kind;
    if (kind === 'mesh-throw' ? call.row.Visable !== false : kind !== 'instance-hide' || call.row.Visable === false)
      return null;
    targets.push({ ...call, kind });
  }
  if (
    new Set(targets.map(target => target.index)).size !== 3 ||
    targets.filter(target => target.kind === 'mesh-throw').length !== 1 ||
    !targets.some(target => target.index === host && target.kind === 'instance-hide')
  )
    return null;
  return { fn, targets };
}

/** Restore native knockable bodies and linked break effects, including initially hidden debris receivers. */
export function restoreReferenceBreakables(doc: QuadMeshDoc, level: string, source: RevisionTerrain) {
  const counts = { knockables: 0, linkedBreaks: 0 };
  const revision = doc.referenceRevision;
  if (revision?.level !== level || !source.effects || !source.instances?.length) return counts;
  const native = source.effects;
  const slots = new Map(native.slots.map((slot, index) => [slot.originalIndex ?? index, slot]));
  const graphs = new Map(native.graphs.map(graph => [graph.id, graph]));
  const originals = new Map(revision.placements?.map(row => [row.index, row]));
  const props = new Map(doc.props?.map(prop => [prop.id, prop]));
  const attached = new Set(doc.effects && effectAttachments(doc.effects).map(item => item.target.id));
  const restoredSlots = new Map<number, string>();
  const knockSlots = new Map<string, EffectSlot>();

  function attach(effects: EffectsDocument, index: number, slot: EffectSlot) {
    const id = placementId(index);
    attachEffectToProp(effects, id, slot.id, slot.circumstances.collision ? 'collision' : 'persistent');
    restoredSlots.set(index, slot.id);
    attached.add(id);
  }

  for (const [index, row] of source.instances.entries()) {
    if (!row || row.Visable === false || row.LTGState === -1 || row.PlayerCollision === false) continue;
    const id = placementId(index);
    if (
      !matchesPlacement(level, originals, index, row, props.get(id)) ||
      attached.has(id) ||
      originals.get(index)?.effectSlot
    )
      continue;
    const slot = slots.get(row.EffectSlotIndex ?? -1);
    const collision = graphs.get(slot?.circumstances.collision ?? '');
    if (!slot || !collision) continue;

    if (
      row.CollsionMode === NATIVE_COLLISION_MODE.physicsBodySpheres &&
      (row.PhysicsIndex ?? -1) >= 0 &&
      Object.entries(slot.circumstances).every(([circumstance, graph]) => circumstance === 'collision' || !graph) &&
      collision.nodes.length === 1 &&
      effectPlayCommand(collision.nodes[0])?.kind === 'roller'
    ) {
      const effects = (doc.effects ??= createEmptyEffectsDocument(doc.name));
      let knockSlot = knockSlots.get(slot.id);
      if (!knockSlot) {
        const graph = addGraph(effects, collision, 'Knockable prop');
        knockSlot = addSlot(effects, 'Knockable prop', graph.id);
        knockSlots.set(slot.id, knockSlot);
      }
      attach(effects, index, knockSlot);
      counts.knockables++;
      continue;
    }

    const broken = linkedBreak(native, graphs, collision, source.instances, index);
    if (
      !broken ||
      broken.targets.some(target => {
        const prop = props.get(placementId(target.index));
        return prop
          ? !matchesPlacement(level, originals, target.index, target.row, prop)
          : target.row.Visable !== false || originals.has(target.index);
      })
    )
      continue;
    const effects = (doc.effects ??= createEmptyEffectsDocument(doc.name));
    const fnId = nextEffectId(effects, 'function');
    const nodes = cloneNodes(fnId, broken.fn.nodes);
    effects.functions.push({ id: fnId, name: broken.fn.name, nodes });
    const collisionGraph = addGraph(effects, collision, `${row.InstanceName} · break`);
    collisionGraph.nodes[0].references = { function: fnId };

    const persistent = displayGraph(graphs, slot);
    const idle = persistent && addGraph(effects, persistent, `${row.InstanceName} · display`);
    attach(effects, index, addSlot(effects, row.InstanceName, collisionGraph.id, idle?.id));
    for (const [i, { index: target, row: receiver, graph }] of broken.targets.entries()) {
      const targetId = placementId(target);
      if (!props.has(targetId)) {
        const { placement, prop } = addHiddenPlacement(doc, level, target, receiver);
        props.set(targetId, prop);
        originals.set(target, placement);
      }
      const targetGraph = addGraph(effects, graph, `${receiver.InstanceName} · on break`);
      bindInstanceHop(effects, nodes[i], targetId, targetGraph.id);

      if (target === index || attached.has(targetId) || originals.get(target)?.effectSlot) continue;
      const receiverIdle = displayGraph(graphs, slots.get(receiver.EffectSlotIndex ?? -1));
      if (receiverIdle) {
        const idle = addGraph(effects, receiverIdle, `${receiver.InstanceName} · display`);
        attach(effects, target, addSlot(effects, receiver.InstanceName, undefined, idle.id));
      }
    }
    counts.linkedBreaks++;
  }

  retainImportedSlots(doc, originals, restoredSlots);
  return counts;
}

function copyBreakableModeHides(
  effects: EffectsDocument,
  native: EffectsDocument,
  graphs: Graphs,
  rows: readonly Row[],
  targets: ReadonlySet<number>,
) {
  // Other scenery may share the same retail function. Copy the calls for the restored props.
  const hideGraphs = new Map<string, string>();
  for (const mode of ['race', 'freeride', 'showoff'] satisfies RaceMode[]) {
    const bound = effectModeHiddenInstanceIds(effects, mode);
    const hidden = new Set(
      effects.instances
        .filter(row => bound.has(row.id))
        .map(row => {
          const owner = row.extensions?.slopesmith as { placement?: string } | undefined;
          return owner?.placement;
        }),
    );
    let entry = effectModeFunction(effects, mode);
    for (const node of effectModeNodes(native, mode)) {
      const call = instanceCall(node, graphs, rows);
      if (!call || !targets.has(call.index) || hidden.has(placementId(call.index))) continue;
      if (call.graph.nodes.length !== 1 || effectPlayCommand(call.graph.nodes[0])?.kind !== 'instance-hide') continue;
      const kill = call.graph.nodes[0];
      const key = canonicalJson({ semanticType: kill.semanticType, payload: kill.payload });
      let graphId = hideGraphs.get(key);
      if (!graphId) {
        graphId = addGraph(effects, call.graph, 'Hide breakable prop for mode').id;
        hideGraphs.set(key, graphId);
      }
      if (!entry) {
        entry = { id: nextEffectId(effects, 'function'), name: effectModeFunctionName(mode), nodes: [] };
        effects.functions.push(entry);
      }
      const [copy] = cloneNodes(entry.id, [node]);
      copy.id = nextEffectId(effects, `${entry.id}/node`);
      bindInstanceHop(effects, copy, placementId(call.index), graphId);
      entry.nodes.push(copy);
      hidden.add(placementId(call.index));
    }
  }
}

/** Import delayed collision breaks with their native debris and mode bindings. */
export function restoreReferenceDelayedBreaks(doc: QuadMeshDoc, level: string, source: RevisionTerrain): number {
  const revision = doc.referenceRevision;
  const native = source.effects;
  const rows = source.instances;
  if (revision?.level !== level || !native || !rows?.length) return 0;
  const slots = new Map(native.slots.map((slot, index) => [slot.originalIndex ?? index, slot]));
  const graphs = new Map(native.graphs.map(graph => [graph.id, graph]));
  const originals = new Map(revision.placements?.map(row => [row.index, row]));
  const props = new Map(doc.props?.map(prop => [prop.id, prop]));
  const attached = new Set(doc.effects && effectAttachments(doc.effects).map(item => item.target.id));
  const restoredSlots = new Map<number, string>();
  const modeTargets = new Set<number>();

  for (const [index, row] of rows.entries()) {
    if (!row || row.Visable === false || row.LTGState === -1 || row.PlayerCollision === false) continue;
    const id = placementId(index);
    if (
      !matchesPlacement(level, originals, index, row, props.get(id)) ||
      attached.has(id) ||
      originals.get(index)?.effectSlot
    )
      continue;
    const slot = slots.get(row.EffectSlotIndex ?? -1);
    const collision = graphs.get(slot?.circumstances.collision ?? '');
    if (collision?.nodes.length !== 3) continue;
    const [wait, hide, hop] = collision.nodes;
    if (
      wait.mainType !== 4 ||
      typeof wait.payload.WaitTime !== 'number' ||
      wait.payload.WaitTime <= 0 ||
      effectPlayCommand(hide)?.kind !== 'instance-hide'
    )
      continue;
    const called = instanceCall(hop, graphs, rows);
    if (
      called?.row.Visable !== false ||
      called.graph.nodes.length !== 1 ||
      effectPlayCommand(called.graph.nodes[0])?.kind !== 'mesh-throw'
    )
      continue;
    const debris = props.get(placementId(called.index));
    if (debris ? !matchesPlacement(level, originals, called.index, called.row, debris) : originals.has(called.index))
      continue;

    if (!debris) {
      const { placement, prop } = addHiddenPlacement(doc, level, called.index, called.row);
      props.set(prop.id, prop);
      originals.set(called.index, placement);
    }
    const effects = (doc.effects ??= createEmptyEffectsDocument(doc.name));
    const hit = addGraph(effects, collision, `${row.InstanceName} · break`);
    const debrisGraph = addGraph(effects, called.graph, `${called.row.InstanceName} · debris`);
    bindInstanceHop(effects, hit.nodes[2], placementId(called.index), debrisGraph.id);
    const attachedSlot = addSlot(effects, row.InstanceName, hit.id);
    attachEffectToProp(effects, id, attachedSlot.id, 'collision');
    restoredSlots.set(index, attachedSlot.id);
    modeTargets.add(index);
    modeTargets.add(called.index);
  }

  if (doc.effects && restoredSlots.size) {
    const ids = new Set([...restoredSlots.keys()].map(placementId));
    restoreReferenceCollisions(doc, level, source, ids);
    restoreReferenceHitSounds(doc, level, source, ids);
    copyBreakableModeHides(doc.effects, native, graphs, rows, modeTargets);
    retainImportedSlots(doc, originals, restoredSlots);
  }
  return restoredSlots.size;
}
