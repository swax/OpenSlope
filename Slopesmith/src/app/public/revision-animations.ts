import { Box3, Matrix4, Quaternion, Vector3 } from 'three';
import { NATIVE_COLLISION_MODE } from '../../core/collision/native';
import type { PlacedProp, QuadMeshDoc, V3 } from '../../core/doc/types';
import {
  attachEffectTemplateToProp,
  bindInstanceHop,
  createEmptyEffectsDocument,
  effectAttachments,
  nextEffectId,
} from '../../core/effects/authoring';
import type { EffectGraph, EffectNode } from '../../core/effects/document';
import { effectPlayCommand } from '../../core/effects/play-runtime';
import { EFFECT_TRIGGER_LEVEL } from '../../core/effects/trigger-volume';
import { animDeltaFromNode } from '../../core/effects/world-effects';
import { IMPORTED_PROP_LEVEL } from '../../core/props/imported';
import { splitMapSource } from '../../core/reference/map-source';
import type { PropsPayload } from '../../core/reference/props';
import type { RevisionTerrain } from '../../core/reference/revision-terrain';
import { joinMapPath, type MapDataSource } from '../../shared/map-data';
import { readMapEffectsDocument } from '../../shared/map-effects';
import { readModelGeometries, type ModelGeom } from '../../shared/map-props';
import { RAW_TO_EDITOR } from '../viewport/constants';

type Row = NonNullable<RevisionTerrain['instances']>[number] & { SurfaceType?: number };

function grantsFrames(node: EffectNode) {
  const command = effectPlayCommand(node);
  return command?.kind === 'property-control' && command.command === 2;
}

// Native mode 2 tests a world-aligned box. The model origin can be off-centre and the scale nonuniform.
function triggerBox(row: Row, index: number, model: ModelGeom): PlacedProp | null {
  const matrix = new Matrix4()
    .compose(
      new Vector3(...row.Location),
      new Quaternion().fromArray(row.Rotation ?? [0, 0, 0, 1]),
      new Vector3(...(row.Scale ?? [1, 1, 1])),
    )
    .premultiply(RAW_TO_EDITOR);
  const bounds = new Box3();
  for (const { positions } of model.subs) bounds.union(new Box3().setFromArray(positions).applyMatrix4(matrix));
  if (bounds.isEmpty()) return null;
  return {
    id: `reference-prop:${index}`,
    name: row.InstanceName,
    level: EFFECT_TRIGGER_LEVEL,
    model: 0,
    scale: 1,
    yaw: 0,
    pos: bounds.getCenter(new Vector3()).toArray() as V3,
    effectTrigger: { size: bounds.getSize(new Vector3()).toArray() as V3 },
  };
}

/** Older revisions retained the animated meshes but omitted their gated players and invisible landing
 * triggers. Reconnect only those disc graphs for Play. Keep the project and the race export untouched. */
export async function revisionAnimationProps(doc: QuadMeshDoc, imported: PropsPayload | null, io: MapDataSource) {
  const revision = doc.referenceRevision;
  if (!revision?.retailData || !revision.slot || !revision.placements?.length || !imported) return doc;
  const clips = new Set(imported.models.filter(m => m.animation || m.rotation).map(m => m.id));
  const props = new Map(doc.props?.map(p => [p.id, p]));
  const attached = new Set(doc.effects && effectAttachments(doc.effects).map(a => a.target.id));
  const candidates = revision.placements.filter(({ original, effectSlot }) => {
    const prop = props.get(original.id);
    return (
      original.id &&
      !effectSlot &&
      !attached.has(original.id) &&
      prop?.level === IMPORTED_PROP_LEVEL &&
      clips.has(prop.model)
    );
  });
  if (!candidates.length) return doc;

  const level = splitMapSource(revision.level).name;
  const dir = joinMapPath(io.root, level);
  const [source, { Instances: rows }] = await Promise.all([
    readMapEffectsDocument(io, dir),
    io.readJsonOr<{ Instances?: Row[] }>(joinMapPath(dir, 'Instances.json'), {}),
  ]);
  if (!source || !rows) return doc;
  const slots = new Map(source.slots.map((slot, i) => [slot.originalIndex ?? i, slot]));
  const graphs = new Map(source.graphs.map(g => [g.id, g]));
  const receivers = new Map<number, { id: string; graph: EffectGraph; row: Row }>();
  for (const { index, original } of candidates) {
    const row = rows[index];
    if (!row || row.InstanceName !== original.name || row.ModelID !== original.model) continue;
    const slot = slots.get(row.EffectSlotIndex ?? -1);
    const graph = graphs.get(slot?.circumstances.persistent ?? '');
    if (graph?.nodes.length && animDeltaFromNode(graph.nodes[0]) && graph.nodes.slice(1).every(grantsFrames))
      receivers.set(index, { id: original.id!, graph, row });
  }
  if (!receivers.size) return doc;

  const known = new Set(revision.placements.map(p => p.index));
  const triggers = rows.flatMap((row, index) => {
    const id = `reference-prop:${index}`;
    if (
      known.has(index) ||
      props.has(id) ||
      attached.has(id) ||
      row.Visable !== false ||
      row.LTGState === -1 ||
      !row.PlayerCollision ||
      row.CollsionMode !== NATIVE_COLLISION_MODE.boundingBox
    )
      return [];
    const slot = slots.get(row.EffectSlotIndex ?? -1);
    const graph = graphs.get(slot?.circumstances.collision ?? '');
    if (!graph || graph.nodes[0]?.semanticType !== 'property.debounce') return [];
    const calls = [];
    for (const node of graph.nodes.slice(1)) {
      const match = /^instance:(\d+)$/.exec(node.references?.instance ?? '');
      const grant = graphs.get(node.references?.effectGraph ?? '');
      if (node.mainType !== 7 || !match || !grant?.nodes.length || !grant.nodes.every(grantsFrames)) return [];
      const target = receivers.get(Number(match[1]));
      if (target) calls.push({ node, grant, target });
    }
    return calls.length ? [{ index, row, graph, calls }] : [];
  });
  if (!triggers.length) return doc;
  const models = await readModelGeometries(io, level, new Set(triggers.map(t => t.row.ModelID)));
  const effects = doc.effects ? structuredClone(doc.effects) : createEmptyEffectsDocument(doc.name);
  const added: PlacedProp[] = [];
  const grants = new Map<string, string>();
  for (const { index, row, graph, calls } of triggers) {
    const model = models.get(row.ModelID);
    const box = model && triggerBox(row, index, model);
    if (!box) continue;
    const collision = [graph.nodes[0]];
    for (const { node, grant, target } of calls) {
      if (
        attachEffectTemplateToProp(
          effects,
          target.id,
          { key: 'play:' + target.graph.id, circumstances: { persistent: target.graph.nodes } },
          'Gated animation',
        )
      ) {
        // A missing surface makes the board treat the moving deck as a wall.
        const prop = props.get(target.id)!;
        const row = target.row;
        if (
          prop.surface === undefined &&
          row.SurfaceType !== undefined &&
          row.SurfaceType >= 0 &&
          prop.nativeCollision?.mode === row.CollsionMode
        )
          props.set(target.id, { ...prop, surface: row.SurfaceType });
      }
      let id = grants.get(grant.id);
      if (!id) {
        id = nextEffectId(effects, 'graph');
        effects.graphs.push({ id, nodes: grant.nodes.map((n, i) => ({ ...n, id: `${id}/node:${i}` })) });
        grants.set(grant.id, id);
      }
      const call = structuredClone(node);
      bindInstanceHop(effects, call, target.id, id);
      collision.push(call);
    }
    attachEffectTemplateToProp(effects, box.id!, { key: 'play:' + graph.id, circumstances: { collision } }, box.name);
    added.push(box);
  }
  return added.length
    ? { ...doc, props: [...(doc.props ?? []).map(p => (p.id ? props.get(p.id)! : p)), ...added], effects }
    : doc;
}
