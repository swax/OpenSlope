import type { Gem, PlacedProp } from '../doc/types';
import { compatibleEffectSemanticTypes, type EffectsDocument } from '../effects/document';
import {
  addEffectNodeTemplate,
  addEmptyEffectToProp,
  attachEffectTemplateToProp,
  createEmptyEffectsDocument,
  effectAttachments,
  effectNode,
  nextPlacedPropId,
} from '../effects/authoring';
import type { PropEffectTemplate } from './effect-defaults';
import { DEFAULT_EFFECT_CIRCUMSTANCES } from './effect-defaults';
import type { StampBehaviour } from './defaults';
import { EFFECT_TEMPLATES, type EffectTemplateId } from '../effects/authoring-catalogue';

export const GEM_PRESETS = {
  'tricky-yellow': { label: 'Tricky · Yellow', game: 'ssx-tricky', tier: 2 },
  'tricky-orange': { label: 'Tricky · Orange', game: 'ssx-tricky', tier: 3 },
  'tricky-red': { label: 'Tricky · Red', game: 'ssx-tricky', tier: 5 },
  'ssx3-gold': { label: 'SSX 3 · Gold', game: 'ssx-3', tier: 2 },
  'ssx3-blue': { label: 'SSX 3 · Blue', game: 'ssx-3', tier: 3 },
  'ssx3-silver': { label: 'SSX 3 · Silver', game: 'ssx-3', tier: 5 },
  'ssx3-black': { label: 'SSX 3 · Black', game: 'ssx-3', tier: 10 },
} as const;

export type GemModel = Pick<PlacedProp, 'level' | 'model' | 'name'>;
export type GemTarget = PlacedProp | Gem;
export type GemArtwork = keyof typeof GEM_PRESETS | GemModel;
export interface GemToolSettings {
  artwork: GemArtwork;
  height: number;
  value: number;
}

/** Ordinary prop art needs only the one-shot pickup. A model with a clip can also play it. */
export function genericGemEffect(animated: boolean): PropEffectTemplate {
  const nodes = (id: EffectTemplateId) => [...EFFECT_TEMPLATES.find(template => template.id === id)!.nodes!];
  return {
    key: 'gem:custom',
    circumstances: {
      collision: [...nodes('score-multiplier'), ...nodes('node-tombstone')],
      ...(animated ? { persistent: nodes('anim-object') } : {}),
    },
  };
}

/** Supply the new artwork's clip driver only when the pickup owns a slot with no persistent graph. */
export function addGemClip(effects: EffectsDocument | undefined, prop: PlacedProp, template: PropEffectTemplate) {
  const clip = template.circumstances.persistent?.find(node => node.semanticType === 'property.anim-object');
  if (!clip || !effects || !prop.id) return;
  const attachments = effectAttachments(effects);
  const attached = attachments.find(item => item.enabled && item.target.id === prop.id);
  const slot = attached && effects.slots.find(item => item.id === attached.slot);
  if (
    !slot ||
    slot.circumstances.persistent ||
    attachments.some(item => item.slot === slot.id && item.target.id !== prop.id)
  )
    return;
  const selection = addEffectNodeTemplate(effects, addEmptyEffectToProp(effects, prop.id, 'persistent'), 'anim-object');
  const node = selection && effectNode(effects, selection);
  if (node) node.payload = structuredClone(clip.payload);
}

/** A retail gem's complete, self-contained spin / pickup chain, with fresh authoring identities. */
export function gemEffectTemplate(level: string, doc: EffectsDocument, slotIndex: number): PropEffectTemplate | null {
  const slot = doc.slots.find((item, index) => (item.originalIndex ?? index) === slotIndex);
  if (!slot) return null;
  const circumstances: PropEffectTemplate['circumstances'] = {};
  const portable = new Set(['property.anim-object', 'score.multiplier', 'particle.timer', 'property.node-tombstone']);
  for (const [column, graphId] of Object.entries(slot.circumstances)) {
    if (!graphId) continue;
    if (!(DEFAULT_EFFECT_CIRCUMSTANCES as readonly string[]).includes(column)) return null;
    const graph = doc.graphs.find(item => item.id === graphId);
    const nodes = graph?.nodes.map(node => {
      if (node.semanticType) return node;
      const meanings = compatibleEffectSemanticTypes(node);
      return meanings?.length === 1 ? { ...node, semanticType: meanings[0] } : node;
    });
    if (
      !nodes ||
      nodes.some(
        node => !portable.has(node.semanticType ?? '') || Object.values(node.references ?? {}).some(ref => ref != null),
      )
    )
      return null;
    circumstances[column as keyof typeof circumstances] = nodes.map(node => ({
      mainType: node.mainType,
      semanticType: node.semanticType,
      payload: structuredClone(node.payload),
      references: {},
    }));
  }
  if (!circumstances.collision?.some(node => node.semanticType === 'score.multiplier')) return null;
  return { key: `gem:${level}:${slotIndex}`, circumstances };
}

/** A new gem uses an ordinary prop and editable graphs, with its artwork already pinned by the caller. */
export function placeGemProp(
  doc: { name: string; gems?: Gem[]; props?: PlacedProp[]; effects?: EffectsDocument },
  gem: Pick<Gem, 'pos' | 'value'>,
  model: { level: string; model: number; name: string },
  defaults: StampBehaviour,
  template: PropEffectTemplate,
): PlacedProp {
  const props = (doc.props ??= []);
  const prop: PlacedProp = {
    ...structuredClone(defaults),
    ...model,
    id: nextPlacedPropId(props),
    specialKind: 'gem',
    pos: [...gem.pos],
    yaw: 0,
    scale: 1,
    modePresence: 'showoff',
    nativeCollision: { mode: 2, playerCollision: true, responseMass: 0, playerBounce: false, bounceAmount: 0 },
  };
  const effect = structuredClone(template);
  // Each gem owns its multiplier.
  effect.key = `${template.key}:${prop.id}`;
  for (const node of effect.circumstances.collision ?? [])
    if (node.semanticType === 'score.multiplier') node.payload.MultiplierScore = gem.value ?? 2;
  attachEffectTemplateToProp((doc.effects ??= createEmptyEffectsDocument(doc.name)), prop.id!, effect, 'Gem');
  props.push(prop);
  return prop;
}

/** Upgrade only the requested legacy gem. It becomes a real prop with real editable graphs, once. */
export function promoteGem(
  doc: { name: string; gems?: Gem[]; props?: PlacedProp[]; effects?: EffectsDocument },
  id: string,
  model: { level: string; model: number; name: string },
  defaults: StampBehaviour,
  template: PropEffectTemplate,
): PlacedProp | null {
  const gem = doc.gems?.find(item => item.id === id);
  if (!gem) return null;
  const prop = placeGemProp(doc, gem, model, defaults, template);
  doc.gems = doc.gems!.filter(item => item !== gem);
  return prop;
}
