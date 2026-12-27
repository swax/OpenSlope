import { NATIVE_COLLISION_MODE } from '../collision/native';
import type { PlacedProp } from '../doc/types';
import {
  attachEffectToProp,
  detachEffectFromProp,
  effectAttachments,
  emptyEffectCircumstances,
  nextEffectId,
} from '../effects/authoring';
import type { EffectCircumstance } from '../effects/authoring-contract';
import {
  compatibleEffectSemanticTypes,
  type EffectGraph,
  type EffectNode,
  type EffectsDocument,
  type EffectSlot,
} from '../effects/document';
import {
  materialIdInGraph,
  nodeMaterialScope,
  uvScrollFromNode,
  uvScrollNodeFromGraph,
  uvScrollReceiverFromNode,
  type UvScrollEffect,
} from '../effects/world-effects';
import { placedPropCollisionProfile } from '../props/contact';
import { IMPORTED_PROP_LEVEL } from '../props/imported';
import {
  modelDeclaredScrolls,
  type LevelProps,
  type PropModel,
  type PropModelAnimation,
  type PropSub,
} from '../reference/props';

/**
 * Models that move only some of their materials, made ready for an export (docs/032 · Export).
 *
 * In the editor a scroll node can name one material of the model it is on. A map has no such thing: there an
 * instance scrolls whole, and it runs one motion at a time [Trailmap: 170-materials]. Retail makes a scrolling
 * surface an instance of its own, standing exactly where the rest of its prop stands, and so does this. The
 * placement keeps what stands still, along with its clip, particles and sounds, and every different scroll becomes
 * one more instance beside it.
 */

/** One of the instances a placement is exported as. */
export interface PlacementPart {
  /** What the export's joins know it by. The first part goes by the placement's own id. */
  key: string;
  subs: readonly PropSub[];
}

export interface MovingModel {
  parts: readonly PlacementPart[];
  /** What each draw does. Unity reads that off the material, so it holds even where a disc cannot follow. */
  scrolls: ReadonlyMap<PropSub, UvScrollEffect>;
}

/**
 * The effects a placement can have and still be exported in parts. On contact those are the ones that happen to the
 * rider or at the spot, which every part can bring about alike. Any other works on the instance it runs on. It
 * throws it, hides it or sends it along a path, and the parts would come away from each other.
 */
const DIVISIBLE: Partial<Record<EffectCircumstance, readonly string[]>> = {
  persistent: ['property.uv-scroll', 'property.anim-object', 'property.texture-flip', 'particle.timer', 'audio.play'],
  collision: [
    'rider.boost',
    'trick.boost',
    'rider.reset',
    'rider.teleport',
    'hud.message',
    'particle.timer',
    'particle.collision',
    'audio.play',
    'condition.human-rider',
    'condition.speed',
    'wait',
  ],
};
const meaning = (node: EffectNode): string => compatibleEffectSemanticTypes(node)?.[0] ?? '';

/** Whether riders meet a placement in one shape that is not made of what it draws: a hull or a physics body. */
function meetsAsOneShape(pp: PlacedProp, model: PropModel, contactEffect: boolean): boolean {
  const hitSound = !!pp.collisionSoundFile || (pp.collisionSound ?? -1) >= 0;
  const { mode, playerCollision } = placedPropCollisionProfile(pp, contactEffect, hitSound);
  const hull = mode === NATIVE_COLLISION_MODE.triangleProxy && !!model.collision;
  return playerCollision && (hull || mode === NATIVE_COLLISION_MODE.physicsBodySpheres);
}

/** Whether a clip carries a submesh along, on its own object or on one that object hangs from. */
function turns(clip: PropModelAnimation | undefined, sub: PropSub): boolean {
  for (let at = clip?.objects[sub.object ?? -1]; at; at = clip!.objects[at.parent])
    if (at.channels?.some(curve => !!curve?.length)) return true;
  return false;
}

/** The draws of a model that do the same thing, and the scroll node that does it. Null is standing still. */
interface Flow {
  node: EffectNode | null;
  subs: PropSub[];
}

/**
 * Sort a model's draws by what a graph does to each, what stands still first.
 *
 * An instance runs one motion. So a draw that turns with the clip, or changes its picture, goes on doing that, and
 * the texture running over it rests. `resting` says that there is one.
 */
function flowsOf(graph: EffectGraph, model: PropModel, catalogue: LevelProps) {
  const scrollMats = modelDeclaredScrolls(catalogue, model).map(scroll => scroll.mat);
  const runs = (type: string) => graph.nodes.some(node => meaning(node) === type);
  const clip = runs('property.anim-object') ? model.animation : undefined,
    flips = runs('property.texture-flip');
  const scrolls = new Map<PropSub, UvScrollEffect>();
  const flows = new Map<string, Flow>();
  let resting = false;
  for (const sub of model.subs) {
    const material = catalogue.materials.get(sub.mat);
    const scoped = { mat: sub.mat, ownMat: material?.own ?? sub.mat, scrollMats };
    let node = material?.tex ? uvScrollNodeFromGraph(graph, materialIdInGraph(graph, scoped)) : null;
    let scroll = node && uvScrollFromNode(node);
    if (scroll) scrolls.set(sub, scroll);
    if (scroll && (turns(clip, sub) || (flips && material!.frames.length > 1))) {
      resting = true;
      node = scroll = null;
    }
    const rate = JSON.stringify(scroll);
    const flow = flows.get(rate);
    if (flow) flow.subs.push(sub);
    else flows.set(rate, { node, subs: [sub] });
  }
  return { flows: [...flows.values()].sort((a, b) => +!!a.node - +!!b.node), scrolls, resting };
}

/**
 * Divide every placement whose effects name a material into its parts, and give each part an effect of its own.
 *
 * `effects` is the export's copy, and this changes it. A placement that is missing from the result has no effect that
 * names a material, and is exported as the one instance it always was.
 */
export function splitMovingModels(
  effects: EffectsDocument,
  placements: readonly PlacedProp[],
  catalogue: LevelProps,
): { models: ReadonlyMap<string, MovingModel>; warnings: string[] } {
  const divided = new Map<string, MovingModel>();
  const models = new Map(catalogue.models.map(model => [model.id, model]));
  const graphs = new Map(effects.graphs.map(graph => [graph.id, graph]));
  const slots = new Map(effects.slots.map(slot => [slot.id, slot]));
  const attached = effectAttachments(effects).filter(item => item.enabled);
  const slotOf = new Map(attached.map(item => [item.target.id, slots.get(item.slot)]));
  // Another prop's effect can run on a placement, and what it finds there is one instance.
  const calls = new Set(
    [...effects.graphs, ...effects.functions].flatMap(({ nodes }) =>
      nodes.filter(node => meaning(node) === 'instance.state').map(node => node.references?.instance),
    ),
  );
  const called = new Set(
    effects.instances
      .filter(row => calls.has(row.id))
      .map(row => (row.extensions?.slopesmith as { placement?: string } | undefined)?.placement),
  );
  const whole = new Set<string>(),
    resting = new Set<string>();

  /** Attach a slot that runs these nodes always. Instances that need the same slot share it, as retail's do. */
  const made = new Map<string, string>();
  const attach = (key: string, always: readonly EffectNode[], others: EffectSlot['circumstances']) => {
    const nodes = structuredClone([...always]);
    for (const node of nodes) {
      node.id = '';
      // An instance is all there is for its scroll to cover, so that node names no material any more.
      if (uvScrollReceiverFromNode(node)) delete node.extensions;
    }
    const circumstances = { ...others, persistent: null as string | null };
    if (!nodes.length && !Object.values(circumstances).some(Boolean)) {
      detachEffectFromProp(effects, key);
      return;
    }
    const content = JSON.stringify([nodes, circumstances]);
    let slot = made.get(content);
    if (!slot) {
      if (nodes.length) {
        const id = (circumstances.persistent = nextEffectId(effects, 'graph'));
        nodes.forEach((node, at) => (node.id = `${id}/node:${String(at).padStart(4, '0')}`));
        effects.graphs.push({ id, name: 'Model effects', nodes });
      }
      slot = nextEffectId(effects, 'slot');
      effects.slots.push({ id: slot, name: 'Model effects slot', circumstances });
      made.set(content, slot);
    }
    attachEffectToProp(effects, key, slot, 'persistent');
  };

  for (const pp of placements) {
    const { id } = pp;
    const model = pp.level === IMPORTED_PROP_LEVEL ? models.get(pp.model) : undefined;
    const slot = id ? slotOf.get(id) : undefined;
    const graph = graphs.get(slot?.circumstances.persistent ?? '');
    if (!id || !model?.subs.length || !slot || !graph?.nodes.some(node => nodeMaterialScope(node) !== null)) continue;

    const found = flowsOf(graph, model, catalogue);
    let { flows } = found;
    if (found.resting) resting.add(pp.name || model.name);
    const divisible =
      !called.has(id) &&
      !meetsAsOneShape(pp, model, !!slot.circumstances.collision) &&
      (Object.keys(slot.circumstances) as EffectCircumstance[]).every(when =>
        (graphs.get(slot.circumstances[when] ?? '')?.nodes ?? []).every(node =>
          DIVISIBLE[when]?.includes(meaning(node)),
        ),
      );
    if (flows.length > 1 && !divisible) {
      whole.add(pp.name || model.name);
      flows = [{ node: null, subs: model.subs }];
    }

    const parts = flows.map(({ subs }, at) => ({ key: at ? `${id}#part${at}` : id, subs }));
    divided.set(id, { parts, scrolls: found.scrolls });
    const [own, ...others] = flows;
    // The scrolls have been dealt out. One of no speed that names no material is not a scroll but a handle, by which
    // another effect can shift the texture, and it stays.
    const dealt = (node: EffectNode) =>
      !!uvScrollFromNode(node) || (nodeMaterialScope(node) !== null && !!uvScrollReceiverFromNode(node));
    attach(
      id,
      graph.nodes.filter(node => node === own.node || !dealt(node)),
      slot.circumstances,
    );
    others.forEach(({ node }, at) =>
      attach(parts[at + 1].key, [node!], {
        ...emptyEffectCircumstances(),
        collision: slot.circumstances.collision,
      }),
    );
  }

  const named = (names: ReadonlySet<string>) =>
    [...names]
      .slice(0, 4)
      .map(name => `"${name}"`)
      .join(', ') + (names.size > 4 ? ', …' : '');
  const warnings: string[] = [];
  if (whole.size)
    warnings.push(
      `a disc shows the moving textures of these standing still: ${named(whole)}. An instance scrolls whole there, so ` +
        'a moving part has to be an instance of its own, and these cannot be divided: an effect needs the prop in ' +
        "one piece, another prop's effect runs on it, or riders meet it as a hull or a physics body. The moving " +
        'part placed as a model of its own does move.',
    );
  if (resting.size)
    warnings.push(
      `a part of these turns or changes its picture, and its texture moves as well: ${named(resting)}. An instance ` +
        'does one thing at a time, so a disc shows that texture standing still.',
    );
  return { models: divided, warnings };
}
