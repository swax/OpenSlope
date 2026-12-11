import type { PlacedProp, PropBehaviour, V3 } from '../../core/doc/types';
import { AUTHORED_MODEL_LEVEL, authoredModelLevelProps, findModelByNumber } from '../../core/doc/models';
import { IMPORTED_PROP_LEVEL } from '../../core/props/imported';
import { isEffectTriggerProp } from '../../core/effects/trigger-volume';
import type { NativeArt } from '../../core/export/provider';
import { boostPadPreset, type BoostPadKind } from '../../core/props/boost-pad';
import {
  GEM_PRESETS,
  genericGemEffect,
  placeGemProp,
  promoteGem,
  type GemArtwork,
  type GemModel,
} from '../../core/props/gem';
import type { PropEffectTemplate } from '../../core/props/effect-defaults';
import { mapGame, type MapSourceChoice } from '../../core/reference/map-game';
import { mapSourceId, splitMapSource } from '../../core/reference/map-source';
import { dropOrphanedAssemblyLights, wholeAssembly } from '../../core/props/assembly';
import {
  applyBehaviour,
  baselineBehaviour,
  behaviourRecords,
  groupMemberDefaults,
  instanceBehaviour,
  resolvePropDefaults,
  sameBehaviour,
  sanitizePropBehaviour,
  stampBehaviour,
  type ResolvedPropDefaults,
  type StampBehaviour,
} from '../../core/props/defaults';
import {
  attachEffectTemplateToProp,
  attachEffectToProp,
  attachModelEffectsToProp,
  createEmptyEffectsDocument,
  detachEffectFromProp,
  effectAttachments,
  nextPlacedPropId,
} from '../../core/effects/authoring';
import type { LevelProps } from '../../core/reference/props';
import type { UvScrollEffect } from '../../core/effects/world-effects';
import { authoredSignLights, authoredFreeLights, type LocalBox } from '../../core/lighting/sign-lights';
import { authoredGroupLights, type GroupDef, type GroupsPayload } from '../../core/reference/groups';
import {
  hasSelectedSet,
  selectedSetLights,
  setSelectedSet,
  type ArmedProp,
  type HeldEffect,
  type Store,
} from '../state/store';
import type { Mode, Viewport } from '../viewport/viewport';
import type { PropLibrary } from './library';
import type { PropPreview } from './preview';
import { dropScreensForProp } from './screens';
import { toast } from '../ui/components/toast';
import { fetchJson, postJson } from '../net/fetch-json';
import { createPropLevelLoader, type PropLoadOptions } from './level-loader';
import { assetMapChoices, pinAssetMap, pinReferenceAsset } from '../net/asset-versions';
import { normalizeReusedReferences } from '../net/reference-reuse';
import { parseAssetVersion } from '../../core/reference/asset-version';

/**
 * Placed-prop ops (docs/012 + 015): the prop domain around a placement — the model geometry caches (base
 * offsets + local bounding boxes), the per-level prop payload + mined group-def fetches, arming a prop or a
 * whole group for placement, the delete / multi-select ops, and the authored light rig (billboard sign lights
 * + free lights + a group placement's light members) that re-derives on every scene rebuild.
 */

export type PropOpsDeps = {
  store: Store;
  viewport: Viewport;
  propLevels: Map<string, LevelProps>; // fetched prop payloads, shared by the library + placement geometry
  groupDefIdx: Map<string, GroupDef>; // "<level>:<id>" -> mined group def, for placements to resolve
  propLib: PropLibrary;
  propPreview: PropPreview;
  setMode: (m: Mode) => void;
  scheduleRebuild: () => void;
  rebuildTools: () => void;
  updateCmdSheet: () => void;
};

export function createPropOps(deps: PropOpsDeps) {
  const {
    store,
    viewport,
    propLevels,
    groupDefIdx,
    propLib,
    propPreview,
    setMode,
    scheduleRebuild,
    rebuildTools,
    updateCmdSheet,
  } = deps;

  const groupDefsByLevel = new Map<string, Promise<GroupDef[]>>(); // /api/groups fetches, one per level (docs/015)
  const loadedGroupLevels = new Set<string>(); // includes successfully loaded empty group catalogues
  const pickedDefaults = new Map<string, ResolvedPropDefaults>();
  let armGeneration = 0;
  const propLoader = createPropLevelLoader({
    levels: propLevels,
    url: level =>
      level === IMPORTED_PROP_LEVEL ? '/api/custom-props' : `/api/props?level=${encodeURIComponent(level)}`,
    register: (props, cached) => {
      // Re-imports keep their model numbers while replacing geometry; extracted levels register once.
      if (props.level === IMPORTED_PROP_LEVEL && !cached) viewport.syncLiveModels(props);
      else viewport.registerPropModels(props);
    },
  });

  /** Short prop label: drop the "Mdl_" prefix and the trailing "_<n>" instance suffix (matches the library). */
  const shortPropName = (n: string) => n.replace(/^Mdl_/, '').replace(/_\d+$/, '');

  /**
   * What a held prop will stamp (docs/069), by how it was picked up:
   *  - `behaviour`: copying a placement (MMB, or a replacement pick) — its own settings, exactly;
   *  - `sourceIndex`: an exact reference instance (MMB on the reference, or its inspector's ＋ place) — that
   *    instance's own contact, surface, hit sound, self-lighting and mode layer;
   *  - neither: a library pick — the MODEL's defaults.
   * The effect follows the same source (docs/069 · Effects): the model's portable effect, the instance's own, or
   * — with `placementId` — the copied placement's effect slot, which the copies then share.
   */
  type ArmFrom = {
    behaviour?: PropBehaviour;
    sourceIndex?: number;
    placementId?: string;
    groupDefinition?: GroupDef;
    preset?: ReturnType<typeof boostPadPreset>;
  };

  function armBehaviour(
    level: string,
    model: number,
    from: ArmFrom,
  ): Pick<ArmedProp, 'behaviour' | 'from' | 'effect' | 'specialKind'> {
    if (from.preset)
      return {
        behaviour: structuredClone(from.preset.behaviour),
        from: 'preset',
        specialKind: from.preset.effect.key.startsWith('boost-pad:speed') ? 'speed-boost' : 'trick-boost',
        effect: { kind: 'template', template: structuredClone(from.preset.effect) },
      };
    if (from.behaviour)
      return {
        behaviour: stampBehaviour(level, from.behaviour),
        from: 'placement',
        specialKind: store.mdoc.props?.find(prop => prop.id === from.placementId)?.specialKind,
        ...withEffect(placementEffect(from.placementId)),
      };
    const props = propLevels.get(level);
    const source =
      typeof from.sourceIndex === 'number'
        ? props?.instances.find(instance => instance.sourceIndex === from.sourceIndex)
        : undefined;
    if (source) {
      const template = source.effect !== undefined ? props?.effects?.[source.effect] : undefined;
      return {
        behaviour: {
          ...instanceBehaviour(level, source),
          ...props?.models.find(entry => entry.id === model)?.defaults,
        },
        from: 'instance',
        ...withEffect(template ? { kind: 'template', template: structuredClone(template) } : undefined),
      };
    }
    return {
      behaviour: propDefaults(level, model).behaviour,
      from: 'defaults',
      ...withEffect(modelEffect(level, model)),
    };
  }

  const withEffect = (effect: HeldEffect | undefined) => (effect ? { effect } : {});

  /** The portable effect a shipped level's model hands new placements (docs/069 · Effects), with how many of its
   *  visible copies carry it. None for the author's own models, whose effects they attach themselves. */
  function modelEffect(level: string, model: number): HeldEffect | undefined {
    const props = propLevels.get(level);
    const found = props?.models.find(candidate => candidate.id === model)?.effect;
    const template = found ? props?.effects?.[found.template] : undefined;
    return template && found
      ? { kind: 'template', template: structuredClone(template), matching: found.matching, total: found.total }
      : undefined;
  }

  /** The effect slot a placement carries, for its copies to share. */
  function placementEffect(placementId: string | undefined): HeldEffect | undefined {
    const effects = store.mdoc.effects;
    if (!effects || !placementId) return undefined;
    const attachment = effectAttachments(effects).find(item => item.enabled && item.target.id === placementId);
    return attachment && effects.slots.some(slot => slot.id === attachment.slot)
      ? { kind: 'slot', slot: attachment.slot, circumstance: attachment.circumstance }
      : undefined;
  }

  /** The defaults a new placement of this model starts with: the author's saved ones for their own models,
   *  derived from the level's placements for a shipped one, else the standard starting point (docs/069). */
  function propDefaults(level: string, model: number): ResolvedPropDefaults {
    return pickedDefaults.get(`${level}:${model}`) ?? resolvePropDefaults(level, model, propLevels.get(level));
  }

  /**
   * What a group picked from the library stamps (docs/069): each member its OWN model's defaults, so a tree
   * arrives with a solid trunk under ride-through, rustling leaves. The placement's own fields are the leader's,
   * for anything that reads the placement whole. Members that would all behave alike carry no per-member record.
   */
  function groupDefaults(level: string, def: GroupDef): StampBehaviour {
    if (def.props.some(member => member.level)) {
      const members = Object.fromEntries(
        def.props.map(member => [
          String(member.model),
          structuredClone(propDefaults(member.level ?? level, member.model).behaviour),
        ]),
      );
      const leader = members[String(def.props[0].model)];
      return { ...leader, memberBehaviour: members };
    }
    const members = groupMemberDefaults(
      level,
      def.props.map(m => m.model),
      propLevels.get(level),
    );
    const leader = propDefaults(level, def.props[0].model).behaviour;
    const alike = Object.values(members).every(member => sameBehaviour(member, { ...leader, modePresence: undefined }));
    return alike ? leader : { ...leader, memberBehaviour: members };
  }

  /** The existing single placements of one model — what "apply to placed" would change. Groups and effect
   *  triggers are not placements OF a model in that sense, and a prop line's members take their settings from
   *  the line, which would put its own back at the next re-layout (docs/070). */
  function placementsOfModel(level: string, model: number): PlacedProp[] {
    return (store.mdoc.props ?? []).filter(
      p => p.level === level && p.model === model && !p.group && !p.line && !isEffectTriggerProp(p),
    );
  }

  /**
   * Save `behaviour` as this model's defaults (docs/069), or clear them with null. Only the author's own models
   * have somewhere to keep them: a tiled model's record is in the document (so the save is an ordinary,
   * undoable document edit), an imported one's is its catalogue file. False for a shipped level's model.
   */
  async function saveModelDefaults(level: string, model: number, behaviour: PropBehaviour | null): Promise<boolean> {
    const clean = behaviour ? sanitizePropBehaviour(behaviour) : null;
    if (level === AUTHORED_MODEL_LEVEL) {
      const record = findModelByNumber(store.mdoc, model);
      if (!record) return false;
      if (clean) record.defaults = clean;
      else delete record.defaults;
      syncAuthoredModelLevel(); // the resolver reads the re-baked level; renderDoc would get there a frame later
      scheduleRebuild();
      return true;
    }
    if (level === IMPORTED_PROP_LEVEL) {
      await postJson(`/api/custom-prop-defaults?id=${model}`, JSON.stringify(clean));
      // Patched in place rather than refetched: nothing else in the catalogue changed, and a refetch would
      // re-register every imported model's geometry for one record's behaviour.
      const entry = propLevels.get(level)?.models.find(m => m.id === model);
      if (entry) {
        if (clean) entry.defaults = clean;
        else delete entry.defaults;
      }
      return true;
    }
    return false;
  }

  /** Give every existing placement of the model `behaviour` — the explicit way to push changed defaults onto
   *  props already on the mountain, since placements copy rather than link. Returns how many changed. */
  function applyBehaviourToPlaced(level: string, model: number, behaviour: PropBehaviour): number {
    const placed = placementsOfModel(level, model);
    for (const p of placed) applyBehaviour(p, stampBehaviour(level, behaviour));
    if (placed.length) {
      scheduleRebuild();
      rebuildTools();
    }
    return placed.length;
  }

  const propBaseOffsetCache = new Map<string, number>(); // `${level}:${model}` -> the model's lowest point above its origin (editor m)
  /**
   * How far a model's LOWEST vertex sits above its origin, in editor metres. Model geometry is raw cm, Z-up, and
   * RAW_TO_EDITOR maps vertical rawZ → editorY = rawZ/100, so this is minRawZ/100. Placement subtracts
   * scale×this from the clicked terrain height so the prop's bottom rests on the ground (a model whose origin is
   * its base has offset ≈ 0 and doesn't move; a centre-origin model lifts by half its height). 0 if not loaded.
   */
  function propBaseOffset(level: string, model: number): number {
    const key = `${level}:${model}`;
    const cached = propBaseOffsetCache.get(key);
    if (cached !== undefined) return cached;
    const m = propLevels.get(level)?.models.find(mm => mm.id === model);
    if (!m) return 0; // geometry not loaded yet (rare — armProp loads it before you can place)
    let minZ = Infinity;
    for (const s of m.subs)
      for (let k = 2; k < s.positions.length; k += 3) if (s.positions[k] < minZ) minZ = s.positions[k];
    const base = Number.isFinite(minZ) ? minZ / 100 : 0;
    propBaseOffsetCache.set(key, base);
    return base;
  }

  const propBoxCache = new Map<string, LocalBox | null>(); // `${level}:${model}` -> model-local bbox (raw cm)
  /** A placed prop model's local bounding box (raw cm), from the loaded prop geometry — what a billboard's sign
   *  light is derived from. Null until the level's props are fetched (rebuildAuthoredRig re-runs on load). */
  function authoredBoxOf(level: string, model: number): LocalBox | null {
    const key = `${level}:${model}`;
    if (propBoxCache.has(key)) return propBoxCache.get(key)!;
    const m = propLevels.get(level)?.models.find(mm => mm.id === model);
    if (!m) return null; // geometry not loaded yet
    const min: V3 = [Infinity, Infinity, Infinity],
      max: V3 = [-Infinity, -Infinity, -Infinity];
    for (const s of m.subs)
      for (let k = 0; k < s.positions.length; k += 3)
        for (let j = 0; j < 3; j++) {
          const v = s.positions[k + j];
          if (v < min[j]) min[j] = v;
          if (v > max[j]) max[j] = v;
        }
    const box = Number.isFinite(min[0]) ? { min, max } : null;
    propBoxCache.set(key, box);
    return box;
  }

  /** Rebuild the authored local lights — the billboard sign lights (derived from the doc's billboards) plus the
   *  hand-placed free lights — and hand them to the viewport (gizmos + terrain glow + billboard tint). Called in
   *  the scene rebuild BEFORE the placed props, so the tint is ready when they're built. The same combined set
   *  the export bakes into the lightmap + writes to Lights.json (docs/013). */
  function rebuildAuthoredRig() {
    const sign = authoredSignLights(store.mdoc.props, authoredBoxOf);
    const free = authoredFreeLights(store.mdoc.lights);
    const grp = authoredGroupLights(store.mdoc.props, defOfPlaced); // a group placement's light members (docs/015)
    viewport.setAuthoredLights([...sign, ...free, ...grp]);
  }

  /** The mined def a group placement references, or null while its level's defs are still loading. */
  function defOfPlaced(pp: PlacedProp): GroupDef | null {
    return pp.group ? (pp.groupDefinition ?? groupDefIdx.get(`${pp.level}:${pp.group}`) ?? null) : null;
  }

  /** Keep the actual layout and lights; a leader's hash alone cannot identify the other members. */
  async function freezeGroup(level: string, def: GroupDef): Promise<GroupDef> {
    const result = structuredClone(def);
    await Promise.all(
      result.props.map(async member => {
        member.level = await pinReferenceAsset(member.level ?? level, 'prop', String(member.model));
        await ensurePropLevel(member.level);
      }),
    );
    result.level = result.props[0].level!;
    return result;
  }

  /** Clipboard and old line templates get the same exact-match policy as texture reuse. */
  async function prepareReferences<T>(value: T): Promise<T> {
    const result = structuredClone(value);
    async function visit(node: unknown): Promise<void> {
      if (!node || typeof node !== 'object' || ArrayBuffer.isView(node)) return;
      const prop = node as Partial<PlacedProp>;
      const source = typeof prop.level === 'string' ? parseAssetVersion(prop.level) : null;
      if (prop.group && !prop.groupDefinition && source && !source.kind) {
        try {
          const def = (await ensureGroupDefs(prop.level!)).find(entry => entry.id === prop.group);
          if (def) {
            const frozen = await freezeGroup(prop.level!, def);
            prop.groupDefinition = frozen;
            prop.level = frozen.level;
            console.info(
              `[assets] Auto-updated ${frozen.props.length} exact group member reference(s) to asset2 while reusing content.`,
            );
          }
        } catch {
          // Retain the bank and group together when the original layout cannot be verified.
        }
      }
      await Promise.all(Object.values(node).map(visit));
    }
    await visit(result);
    const normalized = await normalizeReusedReferences(result);
    const levels = new Set<string>();
    function collect(node: unknown): void {
      if (!node || typeof node !== 'object' || ArrayBuffer.isView(node)) return;
      const owner = node as Record<string, unknown>;
      if (
        typeof owner.level === 'string' &&
        parseAssetVersion(owner.level)?.kind &&
        (typeof owner.model === 'number' || typeof owner.body === 'number')
      )
        levels.add(owner.level);
      Object.values(node).forEach(collect);
    }
    collect(normalized);
    // A line's footprint must be available before it replaces its old members. Missing geometry keeps its
    // normal missing-asset handling; an exact identity never becomes permission to substitute other art.
    await Promise.all([...levels].map(level => ensurePropLevel(level).catch(() => undefined)));
    return normalized;
  }

  /**
   * Fetch a level's mined group defs once (deduped by the promise cache) and register them with the viewport
   * (member rendering) + the index (light derivation, Tools member list). Shared by the Prop Library's Groups
   * section, group arming, and the doc-load sync.
   */
  function ensureGroupDefs(level: string): Promise<GroupDef[]> {
    let p = groupDefsByLevel.get(level);
    if (!p) {
      p = (async () => {
        const payload = await fetchJson<GroupsPayload>(`/api/groups?level=${encodeURIComponent(level)}`);
        if (payload.error) throw new Error(payload.error);
        for (const d of payload.groups) groupDefIdx.set(`${level}:${d.id}`, d);
        viewport.registerGroupDefs(level, payload.groups);
        loadedGroupLevels.add(level);
        return payload.groups;
      })();
      p.catch(() => groupDefsByLevel.delete(level)); // a failed fetch retries next time
      groupDefsByLevel.set(level, p);
    }
    return p;
  }

  /** A placement's seating offset: a group seats on its LOWEST member (the assembly's base), a plain prop on
   *  its own model — how far the bottom sits above the placement origin, editor metres. */
  function placedBaseOffset(pp: Pick<PlacedProp, 'level' | 'model' | 'group' | 'groupDefinition'>): number {
    const def = pp.group ? (pp.groupDefinition ?? groupDefIdx.get(`${pp.level}:${pp.group}`)) : undefined;
    if (!def) return propBaseOffset(pp.level, pp.model);
    let min = Infinity;
    for (const m of def.props) min = Math.min(min, propBaseOffset(m.level ?? pp.level, m.model) + m.relPos[1]);
    return Number.isFinite(min) ? min : 0;
  }

  /**
   * Fetch + decode a level's props once (cached in propLevels), and register its model geometry with the
   * viewport so placements of that level can render. Shared by the Prop Library, prop placement, and the
   * reference props view — so a level's few-MB payload is fetched at most once per session.
   */
  function ensurePropLevel(level: string, options?: PropLoadOptions): Promise<LevelProps> {
    if (level === AUTHORED_MODEL_LEVEL) return Promise.resolve(syncAuthoredModelLevel()); // live in-doc definitions, never fetched
    return propLoader.ensure(level, options);
  }

  function prefetchPropLevel(level: string): void {
    if (level !== AUTHORED_MODEL_LEVEL) propLoader.prefetch(level);
  }

  /** Re-bake the authored models' pseudo-level from the live document: the library payload, the seating
   *  offsets, and the viewport geometry all refresh together. renderDoc calls this every rebuild, so an
   *  edited model's placements re-render live; unchanged models skip on a content signature downstream. */
  function syncAuthoredModelLevel(): LevelProps {
    const lp = authoredModelLevelProps(store.mdoc);
    propLevels.set(AUTHORED_MODEL_LEVEL, lp);
    for (const key of [...propBaseOffsetCache.keys()])
      if (key.startsWith(`${AUTHORED_MODEL_LEVEL}:`)) propBaseOffsetCache.delete(key);
    for (const key of [...propBoxCache.keys()])
      if (key.startsWith(`${AUTHORED_MODEL_LEVEL}:`)) propBoxCache.delete(key);
    viewport.syncLiveModels(lp);
    return lp;
  }

  /** Refetch the imported-prop catalogue after a record changed server-side. The library's Replace action
   *  puts new geometry under the SAME model number, so every geometry-derived cache keyed on that number has
   *  to go with it — otherwise the model's placements keep seating and boxing against the mesh it replaced. */
  async function reloadImportedProps(): Promise<LevelProps> {
    propLevels.delete(IMPORTED_PROP_LEVEL);
    propLoader.invalidate(IMPORTED_PROP_LEVEL);
    for (const key of [...propBaseOffsetCache.keys()])
      if (key.startsWith(`${IMPORTED_PROP_LEVEL}:`)) propBaseOffsetCache.delete(key);
    for (const key of [...propBoxCache.keys()]) if (key.startsWith(`${IMPORTED_PROP_LEVEL}:`)) propBoxCache.delete(key);
    const lp = await ensurePropLevel(IMPORTED_PROP_LEVEL);
    scheduleRebuild(); // placements of a replaced model re-render against the new geometry
    return lp;
  }

  /** Ensure every level referenced by the doc's placed props has its geometry loaded — and, for group
   *  placements, its mined group defs. Return whether assets arrived that need another object render. Undo
   *  uses the retry; progressive loading waits before rendering, while sync redraws only for new assets.
   *  Authored models are already refreshed by renderMountainObjects, including on the first load. */
  async function syncPropGeom(rebuild = true): Promise<boolean> {
    const modelProps = (store.mdoc.props ?? []).filter(p => !isEffectTriggerProp(p));
    const levels = new Set([
      ...modelProps.map(p => p.level),
      ...modelProps.flatMap(p => p.groupDefinition?.props.map(member => member.level ?? p.level) ?? []),
      ...(store.mdoc.propLines ?? []).flatMap(line => [
        line.template.level,
        ...(line.template.groupDefinition?.props.map(member => member.level ?? line.template.level) ?? []),
      ]),
      ...modelProps.flatMap(p =>
        behaviourRecords(p).flatMap(value => [
          ...(value.nativeCollision?.physicsSource ? [value.nativeCollision.physicsSource.level] : []),
          ...(value.nativeCollision?.instanceSource ? [value.nativeCollision.instanceSource.level] : []),
        ]),
      ),
      ...(store.mdoc.propLines ?? []).flatMap(line =>
        behaviourRecords(line.template).flatMap(value => value.nativeCollision?.physicsSource?.level ?? []),
      ),
    ]);
    const defLevels = new Set(modelProps.filter(p => p.group && !p.groupDefinition).map(p => p.level));
    const loads = [
      ...[...levels].filter(l => l !== AUTHORED_MODEL_LEVEL && !propLevels.has(l)).map(level => ensurePropLevel(level)),
      ...[...defLevels].filter(l => !loadedGroupLevels.has(l)).map(ensureGroupDefs),
    ];
    if (!loads.length) return false;
    const changed = (
      await Promise.all(
        loads.map(load =>
          load.then(
            () => true,
            () => false,
          ),
        ),
      )
    ).some(Boolean);
    if (changed && rebuild) scheduleRebuild();
    return changed;
  }

  /**
   * Give a freshly stamped placement what the held prop carries beyond its own fields (docs/069 · Effects): the
   * held effect — a shipped model's portable one, through the slot every placement of it shares, or a copied
   * placement's own slot — and then whatever effects the model declared for itself, so a snow gun goes down
   * already throwing snow. One path for a single drop and for a prop line's members (docs/070).
   */
  function stampHeldEffects(
    id: string,
    armed: Pick<ArmedProp, 'level' | 'model' | 'name' | 'effect' | 'effectOff' | 'specialKind'>,
  ) {
    const prop = store.mdoc.props?.find(item => item.id === id);
    if (prop && armed.specialKind) prop.specialKind = armed.specialKind;
    // Before the declared effects, so a copy of an imported prop shares its source's effect rather than growing
    // a slot of its own.
    const held = armed.effect;
    if (held && !armed.effectOff) {
      const effects = (store.mdoc.effects ??= createEmptyEffectsDocument(store.mdoc.name));
      if (held.kind === 'template') attachEffectTemplateToProp(effects, id, held.template, shortPropName(armed.name));
      else if (effects.slots.some(slot => slot.id === held.slot))
        attachEffectToProp(effects, id, held.slot, held.circumstance);
    }
    // Emitters and scrolling surfaces become ordinary nodes in an ordinary graph the Effects editor then owns;
    // this only fires for a prop with no attachment yet, so retuning or deleting it never touches the next stamp.
    const declared = modelDeclarations(armed.level, armed.model);
    if (declared.emitters.length || declared.scrolls.length || declared.clip) {
      const effects = (store.mdoc.effects ??= createEmptyEffectsDocument(store.mdoc.name));
      attachModelEffectsToProp(effects, id, declared);
    }
  }

  /** While set, the next prop picked up — from the Library, or middle-clicked in the world — is handed here
   *  instead of being held: a prop line swapping its model (docs/070). One-shot; answers whether it took it. */
  let pickInterceptor: ((armed: ArmedProp) => boolean) | null = null;
  function interceptNextPick(take: ((armed: ArmedProp) => boolean) | null) {
    pickInterceptor = take;
  }
  /** Offer a pick to the interceptor first; true when it took the pick and nothing should be held. */
  function intercepted(armed: ArmedProp): boolean {
    const take = pickInterceptor;
    if (!take) return false;
    pickInterceptor = null;
    return take(armed);
  }

  type Replacement = { doc: Store['mdoc']; selection: (PlacedProp | undefined)[]; targets: PlacedProp[] };
  let replacement: Replacement | null = null;

  function replacementSelection() {
    const indices = store.multiSel.length ? store.multiSel : store.selectedProp === null ? [] : [store.selectedProp];
    return [...new Set(indices)].map(index => store.mdoc.props?.[index]);
  }

  /** A replacement belongs to this document and selection, never to reused array indices after undo. */
  function isReplacingProp(): boolean {
    const request = replacement;
    if (!request) return false;
    const selection = replacementSelection();
    if (
      store.currentMode !== 'props' ||
      store.mdoc !== request.doc ||
      selection.length !== request.selection.length ||
      selection.some(prop => !request.selection.includes(prop)) ||
      store.armedProp
    )
      replacement = null;
    return replacement !== null;
  }

  function replaceSelectedProp() {
    const selection = replacementSelection();
    const targets = selection.filter((prop): prop is PlacedProp => !!prop && !prop.line && !isEffectTriggerProp(prop));
    if (!targets.length) return;
    // The multi-selection inspector is also available after narrowing an Edit marquee to props.
    if (store.currentMode !== 'props') setMode('props');
    pickInterceptor = null;
    replacement = { doc: store.mdoc, selection, targets };
    lightJoin = null;
    rebuildTools();
    updateCmdSheet();
  }

  function cancelPropReplacement() {
    if (!replacement) return;
    replacement = null;
    rebuildTools();
    updateCmdSheet();
  }

  /**
   * A selected GROUP waiting for a light (docs/015 · Authored groups): its panel's ⊞ add a light…, completed by the
   * next click on a free light, which joins it. Like a replacement it belongs to this document and this selection,
   * and lapses the moment either changes.
   */
  let lightJoin: { doc: Store['mdoc']; group: string } | null = null;

  /** What the next world click should pick to complete a pending tie — or null when none is pending. */
  function lightJoinWaitsFor(): 'light' | null {
    const join = lightJoin;
    if (!join) return null;
    if (
      store.currentMode !== 'props' ||
      store.mdoc !== join.doc ||
      store.armedProp ||
      wholeAssembly(store.mdoc, store.multiSel) !== join.group
    )
      lightJoin = null;
    return lightJoin ? 'light' : null;
  }

  /** Start waiting for a light to add to the selected group. */
  function startLightJoin() {
    replacement = null;
    const group = wholeAssembly(store.mdoc, store.multiSel);
    lightJoin = group ? { doc: store.mdoc, group } : null;
    rebuildTools();
    updateCmdSheet();
  }

  function cancelLightJoin() {
    if (!lightJoin) return;
    lightJoin = null;
    rebuildTools();
    updateCmdSheet();
  }

  /** Complete a pending tie with the clicked light, which joins the group; the group stays selected. Answers
   *  whether the click was the tie's to take. */
  function finishLightJoin(lightId: string): boolean {
    if (!lightJoinWaitsFor()) return false;
    const group = lightJoin!.group;
    lightJoin = null;
    const light = store.mdoc.lights?.find(entry => entry.id === lightId);
    if (!light) return true;
    light.assembly = group;
    store.selectedLight = null;
    store.selectedProp = null;
    store.multiSel = [...store.multiSel];
    scheduleRebuild();
    rebuildTools();
    updateCmdSheet();
    toast(`${light.name ?? `${light.kind} light`} now moves with its group.`, 'ok');
    return true;
  }

  /** Consume even a cancelled request, so a late asset load cannot arm a prop or replace another target. */
  function finishReplacement(request: Replacement | null, armed: ArmedProp, sourceId?: string): boolean {
    if (!request) return false;
    if (!isReplacingProp() || replacement !== request) return true;
    replacement = null;
    const { targets, doc } = request;
    let replaced = 0;
    for (const target of targets) {
      // Picking a member of the selection uses it as the source for the others, leaving its own effects intact.
      if (sourceId && sourceId === target.id) continue;
      target.id ??= nextPlacedPropId(doc.props ?? []);
      target.level = armed.level;
      target.model = armed.model;
      target.name = armed.name;
      if (armed.group) target.group = armed.group;
      else delete target.group;
      if (armed.groupDefinition) target.groupDefinition = structuredClone(armed.groupDefinition);
      else delete target.groupDefinition;
      if (armed.specialKind) target.specialKind = armed.specialKind;
      else delete target.specialKind;
      applyBehaviour(target, armed.behaviour);
      if (doc.effects) detachEffectFromProp(doc.effects, target.id);
      stampHeldEffects(target.id, armed);
      replaced++;
    }
    if (replaced) {
      scheduleRebuild();
      toast(
        `Replaced ${replaced} prop${replaced === 1 ? '' : 's'} with ${shortPropName(armed.name)} — undo restores the original${replaced === 1 ? '' : 's'}.`,
        'ok',
      );
    }
    rebuildTools();
    updateCmdSheet();
    return true;
  }

  /** Leave prop-line drawing and drop a line selection (docs/070): holding something new ends both. */
  function leavePropLine() {
    store.lineDrawing = false;
    viewport.setLineDrawing(false);
    store.selectedLine = null;
    store.selectedLineNode = null;
  }

  /** Pick up a prop (from the Library, or middle-clicking a reference / placed prop): arm placement mode, drop
   *  any placed-prop selection (so the preview shows what you're now holding), and jump to Props mode. The
   *  viewport shows it as a ghost under the cursor; a click drops it, Esc puts it down. */
  async function armProp(level: string, model: number, name: string, from: ArmFrom = {}) {
    const generation = ++armGeneration;
    const doc = store.mdoc;
    const request = isReplacingProp() ? replacement : null;
    let defaults: ReturnType<typeof armBehaviour>;
    try {
      level = await pinAssetMap(level);
      await ensurePropLevel(level);
      // Instance-derived defaults/effects belong to the source bank, before geometry is scoped to one prop.
      defaults = structuredClone(armBehaviour(level, model, from));
      const inherited = structuredClone(propDefaults(level, model));
      const sourceLevel = level;
      level = await pinReferenceAsset(level, 'prop', String(model));
      if (level !== sourceLevel) await ensurePropLevel(level);
      const bodies = new Set<string>();
      for (const behaviour of [defaults.behaviour, inherited.behaviour]) {
        const physics = behaviour?.nativeCollision?.physicsSource;
        if (!physics) continue;
        physics.level = await pinReferenceAsset(physics.level, 'body', String(physics.body));
        bodies.add(physics.level);
      }
      for (const body of bodies) await ensurePropLevel(body);
      if (level !== sourceLevel) pickedDefaults.set(`${level}:${model}`, inherited);
    } catch (e) {
      toast(`props load failed: ${e}`, 'err');
      return;
    }
    if (store.mdoc !== doc || generation !== armGeneration) return;
    const armed: ArmedProp = { level, model, name, ...defaults };
    if (finishReplacement(request, armed, from.placementId)) return;
    if (intercepted(armed)) return;
    store.armedProp = armed;
    leavePropLine();
    store.selectedProp = null; // holding a new prop deselects any placed one (the gizmo releases on the next rebuild)
    store.multiSel = []; // …and any box selection
    // …and a picked reference instance, whose inspector would otherwise sit where the held prop's panel belongs
    store.selectedRefProp = null;
    viewport.clearRefPropSelection();
    viewport.setLightArmed(false); // arming a prop cancels a held light
    store.railDrawing = false;
    viewport.setRailArmed(false); // …and cancels rail drawing
    store.gemArmed = false;
    viewport.setGemArmed(false);
    store.trickTool = null; // …and leaves the trick tools
    viewport.setPropArmed({ level, model, baseOffset: propBaseOffset(level, model) });
    if (store.currentMode !== 'props') setMode('props');
    else {
      scheduleRebuild();
      rebuildTools();
      updateCmdSheet();
    }
    propLib.highlight(level, model);
    toast(`${shortPropName(name)} — click to place · Alt+scroll or ← → turns it · Esc puts it down`, 'info');
  }

  /** Quick placement of a visible pad with its contact and boost already wired. */
  async function armBoostPad(kind: BoostPadKind) {
    try {
      const art = await fetchJson<NativeArt>('/api/props/native-art');
      const pad = art.boostPads?.[kind];
      if (!pad) {
        toast(`No ${kind} boost pad model is available. Import a course with boost pads first.`, 'err');
        return;
      }
      await ensurePropLevel(pad.level);
      await armProp(pad.level, pad.model, pad.name, {
        preset: boostPadPreset(kind, propDefaults(pad.level, pad.model).behaviour),
      });
    } catch (e) {
      toast(`Boost pad load failed: ${e}`, 'err');
    }
  }

  async function prepareGemModel(source: Pick<GemModel, 'level' | 'model'>, template?: PropEffectTemplate) {
    const level = await pinReferenceAsset(source.level, 'prop', String(source.model));
    const library = await ensurePropLevel(level);
    const model = library.models.find(item => item.id === source.model);
    if (!model?.subs.length) throw new Error('This model has no placeable geometry.');
    return {
      model: { level, model: model.id, name: model.name },
      defaults: baselineBehaviour(level),
      effect: template ?? genericGemEffect(!!(model.animation || model.rotation)),
    };
  }

  async function preparePresetModel(level: string, tier: NativeArt['gemTiers'][number]) {
    const bank = await pinAssetMap(level);
    const source = await prepareGemModel({ level: bank, model: tier.model }, tier.effect);
    if (!tier.effect) return source;
    await ensurePropLevel(bank);
    const defaults = structuredClone(propDefaults(bank, tier.model));
    pickedDefaults.set(`${source.model.level}:${tier.model}`, defaults);
    return { ...source, defaults: defaults.behaviour };
  }

  // A new/imported map library has a new catalogue. Share its tier scans across previews and drops.
  const tierScans = new WeakMap<MapSourceChoice, Promise<NativeArt['gemTiers']>>();
  async function prepareGem(artwork: GemArtwork) {
    if (typeof artwork !== 'string') return prepareGemModel(artwork);
    const preset = GEM_PRESETS[artwork];
    const maps = (await assetMapChoices())
      .filter(map => mapGame(map) === preset.game)
      .sort((a, b) => Number(a.variant === 'mod') - Number(b.variant === 'mod'));
    let failure: unknown;
    for (const map of maps) {
      const level = mapSourceId(map.source ?? splitMapSource(map.name).source ?? 'server', map.name);
      try {
        let scan = tierScans.get(map);
        if (!scan) {
          scan = fetchJson<NativeArt['gemTiers']>(`/api/props/gem-art?level=${encodeURIComponent(level)}`).catch(
            error => {
              tierScans.delete(map);
              throw error;
            },
          );
          tierScans.set(map, scan);
        }
        const source = (await scan).find(item => item.tier === preset.tier);
        if (source) return await preparePresetModel(level, source);
      } catch (error) {
        failure = error;
      }
    }
    if (failure) throw failure;
    throw new Error(`Import a course containing the ${preset.label} crystal or choose a Prop Library model.`);
  }

  /** Resolve the artwork before adding the pickup to the current document. */
  async function placeGem(pos: V3, value: number, artwork: GemArtwork): Promise<PlacedProp | null> {
    const doc = store.mdoc;
    try {
      const source = await prepareGem(artwork);
      if (store.mdoc !== doc) return null;
      return placeGemProp(doc, { pos, value }, source.model, source.defaults, source.effect);
    } catch (e) {
      toast(`Could not place gem: ${e instanceof Error ? e.message : e}`, 'err');
      return null;
    }
  }

  async function editableGem(id: string): Promise<PlacedProp | null> {
    const doc = store.mdoc;
    const gem = doc.gems?.find(item => item.id === id);
    if (!gem) return null;
    const value = gem.value ?? 2;
    try {
      // Legacy gems follow the original tier donor until the author explicitly changes their artwork.
      const art = await fetchJson<NativeArt>('/api/props/native-art');
      const tier = art.gemTiers.find(item => item.tier === (value >= 5 ? 5 : value >= 3 ? 3 : 2));
      if (!art.gemLevel || !tier) throw new Error('Import a course with this gem’s artwork first.');
      const source = await preparePresetModel(art.gemLevel, tier);
      if (store.mdoc !== doc || !doc.gems?.includes(gem) || (gem.value ?? 2) !== value) return null;
      return promoteGem(doc, id, source.model, source.defaults, source.effect);
    } catch (e) {
      toast(`Could not open gem tools: ${e instanceof Error ? e.message : e}`, 'err');
      return null;
    }
  }

  /** Pick up a GROUP (from the Library's Groups section, or middle-clicking a placed group): arm the whole
   *  assembly for placement — the ghost previews every member; a click drops ONE placement that carries them
   *  all (docs/015). The armed leader model is what the placement stores / previews. */
  async function armGroupById(level: string, id: string, from: ArmFrom = {}) {
    const generation = ++armGeneration;
    const request = isReplacingProp() ? replacement : null;
    const doc = store.mdoc;
    let def: GroupDef | undefined;
    let armed: ArmedProp;
    try {
      if (from.groupDefinition) def = structuredClone(from.groupDefinition);
      else {
        level = await pinAssetMap(level);
        await ensurePropLevel(level);
        def = (await ensureGroupDefs(level)).find(d => d.id === id);
      }
      if (!def) throw new Error(`no group "${id}" in ${level}`);
      const behaviour = structuredClone(
        from.behaviour ? stampBehaviour(level, from.behaviour) : groupDefaults(level, def),
      );
      const groupDefinition = await freezeGroup(level, def);
      async function pinBodies(value: PropBehaviour) {
        const physics = value.nativeCollision?.physicsSource;
        if (physics) {
          physics.level = await pinReferenceAsset(physics.level, 'body', String(physics.body));
          await ensurePropLevel(physics.level);
        }
        await Promise.all(Object.values(value.memberBehaviour ?? {}).map(pinBodies));
      }
      await pinBodies(behaviour);
      for (const member of groupDefinition.props) {
        const inherited = structuredClone(propDefaults(from.groupDefinition ? member.level! : level, member.model));
        await pinBodies(inherited.behaviour);
        pickedDefaults.set(`${member.level}:${member.model}`, inherited);
      }
      armed = {
        level: groupDefinition.level,
        model: def.props[0].model,
        name: def.name,
        group: def.id,
        groupDefinition,
        behaviour,
        from: from.behaviour ? 'placement' : 'defaults',
        ...(from.behaviour ? withEffect(placementEffect(from.placementId)) : {}),
      };
    } catch (e) {
      toast(`groups load failed: ${e}`, 'err');
      return;
    }
    if (store.mdoc !== doc || generation !== armGeneration) return;
    const leader = def.props[0];
    // A group gets no effect default: until an effect can attach to one member, it would attach to the whole
    // group, which Test plays as one prop and the ISO as one copy per member. A copied group keeps its own.
    if (finishReplacement(request, armed, from.placementId)) return;
    if (intercepted(armed)) return;
    store.armedProp = armed;
    leavePropLine();
    store.selectedProp = null;
    store.multiSel = [];
    store.selectedRefProp = null;
    viewport.clearRefPropSelection();
    viewport.setLightArmed(false);
    store.railDrawing = false;
    viewport.setRailArmed(false);
    store.gemArmed = false;
    viewport.setGemArmed(false);
    store.trickTool = null;
    viewport.setPropArmed({
      level: armed.level,
      model: leader.model,
      baseOffset: placedBaseOffset(armed),
      group: def.id,
      groupDefinition: armed.groupDefinition,
    });
    if (store.currentMode !== 'props') setMode('props');
    else {
      scheduleRebuild();
      rebuildTools();
      updateCmdSheet();
    }
    propLib.highlight(level, null); // a group isn't a single model tile
    const bits = [`${def.props.length} prop${def.props.length > 1 ? 's' : ''}`];
    if (def.lights.length) bits.push(`${def.lights.length} light${def.lights.length > 1 ? 's' : ''}`);
    toast(`${def.name} (${bits.join(' + ')}) — click to place · Alt+scroll or ← → turns it · Esc puts it down`, 'info');
  }

  /** Put the held prop down (Esc in placement mode): back to select mode, where clicks grab placed props. */
  function disarmProp() {
    armGeneration++;
    cancelPropReplacement();
    if (!store.armedProp) return;
    store.armedProp = null;
    viewport.setPropArmed(null);
    propLib.highlight(propLib.level, null);
    if (store.currentMode === 'props') {
      rebuildTools();
      updateCmdSheet();
    }
  }

  /** Clear whichever prop/light inspector currently owns Props mode. This is the shared path behind the
   *  visible Deselect action and Props-mode Escape, so reference callbacks, viewport decoration and the idle
   *  launcher return together. */
  function deselectPropOrLight() {
    replacement = null;
    const selected =
      store.selectedProp !== null ||
      hasSelectedSet(store) ||
      store.selectedRefProp !== null ||
      store.selectedLight !== null ||
      store.selectedRefLight !== null ||
      store.selectedScreen !== null ||
      store.selectedRefScreen !== null ||
      store.selectedLine !== null;
    if (!selected) return;
    leavePropLine();
    pickInterceptor = null; // a pending "swap prop" belonged to the line being let go
    store.selectedProp = null;
    store.multiSel = [];
    store.selectedRefProp = null;
    store.selectedLight = null;
    store.selectedRefLight = null;
    store.selectedScreen = null; // a screen's inspector uses the same deselect (docs/051)
    store.selectedRefScreen = null;
    viewport.clearRefPropSelection();
    viewport.clearScreenSelection();
    scheduleRebuild();
    rebuildTools();
    updateCmdSheet();
  }

  /** Remove the selected placed prop (Delete key or the Tools button). */
  function deleteSelectedProp() {
    replacement = null;
    if (store.selectedProp === null || !store.mdoc.props) return;
    const id = store.mdoc.props[store.selectedProp]?.id;
    if (id && store.mdoc.effects) detachEffectFromProp(store.mdoc.effects, id);
    // A screen attached to this board goes with it: the thing it named no longer exists, and a rectangle
    // hanging where a billboard used to stand is worse than no screen (docs/051).
    dropScreensForProp(store.mdoc, id);
    const group = store.mdoc.props[store.selectedProp]?.assembly;
    store.mdoc.props.splice(store.selectedProp, 1);
    // A group's lights go with its last prop (docs/015 · Authored groups).
    if (group) dropOrphanedAssemblyLights(store.mdoc, [group]);
    store.selectedProp = null;
    scheduleRebuild();
    rebuildTools();
  }

  /** Remove every box-selected prop (Delete key or the Tools button). Spliced highest-index first so the
   *  remaining doc indices stay valid while the set drains. */
  function deleteMultiSelProps() {
    replacement = null;
    if (!hasSelectedSet(store)) return;
    const props = store.mdoc.props ?? [];
    const groups = new Set(store.multiSel.map(i => store.mdoc.props?.[i]?.assembly).filter((id): id is string => !!id));
    // The free lights selected beside the props go with them (docs/015 · Authored groups).
    const lights = new Set(selectedSetLights(store));
    if (lights.size) store.mdoc.lights = (store.mdoc.lights ?? []).filter(light => !light.id || !lights.has(light.id));
    for (const i of [...store.multiSel].sort((a, b) => b - a)) {
      const id = props[i]?.id;
      if (id && store.mdoc.effects) detachEffectFromProp(store.mdoc.effects, id);
      dropScreensForProp(store.mdoc, id);
      props.splice(i, 1);
    }
    dropOrphanedAssemblyLights(store.mdoc, groups); // a deleted group takes its lights (docs/015)
    setSelectedSet(store, [], []);
    scheduleRebuild();
    rebuildTools();
  }

  /** Drop one prop from the selection without deleting it. Any remaining lights stay selected together. */
  function removeFromMultiSel(index: number) {
    const lights = selectedSetLights(store);
    const props = store.multiSel.filter(i => i !== index);
    if (!props.length && lights.length === 1) {
      setSelectedSet(store, [], []);
      store.selectedLight = lights[0];
    } else setSelectedSet(store, props, lights);
    scheduleRebuild(); // its outline drops; the group gizmo re-seats on the smaller set's centroid
    rebuildTools();
  }

  /** Drop one free light from the selected set (its list row's ✕) — the light itself stays. */
  function removeLightFromMultiSel(id: string) {
    const lights = selectedSetLights(store).filter(light => light !== id);
    setSelectedSet(store, [...store.multiSel], !store.multiSel.length && lights.length === 1 ? [] : lights);
    if (!store.multiSel.length && lights.length === 1) store.selectedLight = lights[0];
    scheduleRebuild(); // its outline drops
    rebuildTools();
  }

  /** Point out one prop of the box selection (the list row click): flash it in 3D + show it in the preview card. */
  function identifyMultiProp(index: number) {
    const p = store.mdoc.props?.[index];
    if (!p) return;
    viewport.flashProp(index);
    // The prop's own id, because that is what an effect binds to — with twenty panes sharing one model name,
    // the model line says WHAT you selected and this says WHICH.
    propPreview.show(
      p.level,
      p.model,
      shortPropName(p.name),
      propLevels.get(p.level),
      defOfPlaced(p),
      p.id ?? `#${index}`,
      propLevels,
    );
  }

  /** Everything a model declared for ITSELF (docs/032), for the auto-attach a placement of it performs:
   *  emitters, plus the scrolling surfaces named by material so each lands on the right submesh. */
  function modelDeclarations(
    level: string,
    model: number,
  ): {
    emitters: { fields: Record<string, number> }[];
    scrolls: { mat: number; effect: UvScrollEffect }[];
    clip: boolean;
  } {
    const props = propLevels.get(level);
    const m = props?.models.find(x => x.id === model);
    if (!props || !m) return { emitters: [], scrolls: [], clip: false };
    const scrolls: { mat: number; effect: UvScrollEffect }[] = [];
    for (const mat of new Set(m.subs.map(s => s.mat))) {
      const effect = props.materials.get(mat)?.scroll;
      if (effect) scrolls.push({ mat, effect });
    }
    // Only an IMPORTED model's clip auto-attaches. A borrowed reference model may well have one too, but
    // that is a level's own animation and the author asks for it in the Effects editor — stamping down a
    // reference blimp should not start it flying on its own.
    return {
      emitters: m.emitters ?? [],
      scrolls,
      clip: level === IMPORTED_PROP_LEVEL && !!m.animation?.objects.length,
    };
  }

  return {
    modelDeclarations,
    propDefaults,
    groupDefaults,
    modelEffect,
    placementsOfModel,
    saveModelDefaults,
    applyBehaviourToPlaced,
    stampHeldEffects,
    interceptNextPick,
    replaceSelectedProp,
    cancelPropReplacement,
    isReplacingProp,
    lightJoinWaitsFor,
    startLightJoin,
    cancelLightJoin,
    finishLightJoin,
    removeLightFromMultiSel,
    shortPropName,
    propBaseOffset,
    authoredBoxOf,
    rebuildAuthoredRig,
    defOfPlaced,
    ensureGroupDefs,
    prepareReferences,
    placedBaseOffset,
    ensurePropLevel,
    prefetchPropLevel,
    syncPropGeom,
    syncAuthoredModelLevel,
    reloadImportedProps,
    armProp,
    armBoostPad,
    prepareGem,
    placeGem,
    editableGem,
    armGroupById,
    disarmProp,
    deselectPropOrLight,
    deleteSelectedProp,
    deleteMultiSelProps,
    removeFromMultiSel,
    identifyMultiProp,
  };
}

export type PropOps = ReturnType<typeof createPropOps>;
