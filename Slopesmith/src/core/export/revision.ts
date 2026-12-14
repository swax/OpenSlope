import type { QuadMeshDoc, PlacedProp, Rail } from '../doc/types';
import { rawInstanceQuat } from './props';
import { canonicalJson } from '../doc/canonical';
import { toRaw } from './level';
import { revisionDiscSlot } from './disc';
import { effectAttachments } from '../effects/authoring';
import { revisionEffectSignatures } from '../reference/revision-gameplay';

/** Retail effects address splines by ordinal. Keep those slots across deletes and reordering,
 * then append newly drawn paths. A retired rail keeps a non-grind route for native consumers. */
export function revisionRails(doc: QuadMeshDoc): Rail[] | undefined {
  const source = doc.referenceRevision?.rails;
  if (!source?.length) return doc.rails;
  const current = new Map(doc.rails?.map(rail => [rail.id, rail]));
  const native = new Set(source.map(rail => rail.id));
  const rows = source.map((original, index): Rail => {
    const rail = current.get(original.id);
    if (rail && rail.nodes.length >= 2) return rail;
    return {
      id: `retired-spline:${index}`,
      name: `InactiveSpline_${index}`,
      kind: 'motion',
      bare: true,
      height: 0,
      nodes: original.nodes,
      handles: original.handles,
    };
  });
  return rows.concat((doc.rails ?? []).filter(rail => !native.has(rail.id)));
}

/** Native instances keep their ordinals so effect, sound, collision and model joins survive a terrain edit.
 * Send pose edits to the original row. A placement whose behaviour/model changed is replaced by the
 * ordinary authored prop exporter, with its old row retired in place. */
export function revisionPlacements(doc: QuadMeshDoc) {
  const revision = doc.referenceRevision;
  const slot = revisionDiscSlot(revision?.slot);
  if (!revision || !slot) return;
  const retained = new Map<string, { index: number; model: number; name: string }>();
  const current = new Map(doc.props?.map(p => [p.id, p]));
  const edits = [];
  const attached = new Map(doc.effects && effectAttachments(doc.effects).map(a => [a.target.id, a]));
  const signatures = revision.effectSlots && doc.effects ? revisionEffectSignatures(doc.effects) : null;
  const behaviour = ({ pos, yaw, pitch, roll, scale, labels, assembly, ...rest }: PlacedProp) => rest;
  for (const { index, original, scale, effectSlot } of revision.placements ?? []) {
    const id = original.id!;
    const prop = current.get(id);
    const target = { index, model: original.model, name: original.name };
    const attachment = attached.get(id);
    const effectChanged = effectSlot
      ? !attachment?.enabled ||
        attachment.slot !== effectSlot ||
        !signatures?.has(effectSlot) ||
        signatures.get(effectSlot) !== revision.effectSlots?.[effectSlot]
      : !!attachment;
    if (!prop || canonicalJson(behaviour(prop)) !== canonicalJson(behaviour(original)) || effectChanged) {
      // A hidden native row can be a deletion or a reskin. Export the stable key used by
      // Effects.json's bakedGroups so downstream converters can follow the replacement
      // without guessing from name, position or export order. Respect detached behaviour.
      edits.push({
        ...target,
        hide: true,
        ...(prop && { replacementId: id }),
        ...(prop && effectSlot && !attachment?.enabled && { effectRemoved: true }),
      });
      continue;
    }
    retained.set(id, target);
    const moved = prop.pos.some((n, i) => n !== original.pos[i]);
    const rotated =
      prop.yaw !== original.yaw ||
      (prop.pitch ?? 0) !== (original.pitch ?? 0) ||
      (prop.roll ?? 0) !== (original.roll ?? 0);
    if (moved || rotated || prop.scale !== original.scale)
      edits.push({
        ...target,
        ...(moved && { Location: toRaw(prop.pos) }),
        ...(rotated && { Rotation: rawInstanceQuat(prop) }),
        ...(prop.scale !== original.scale && { Scale: scale.map(n => (n * prop.scale) / original.scale) }),
      });
  }
  return { slot, edits, retained, additions: doc.props?.filter(p => !p.id || !retained.has(p.id)) };
}
