import type { PlacedProp, QuadMeshDoc } from '../../core/doc/types';
import { CUSTOM_TEX_LEVEL, makeTexRef, parseTexRef } from '../../core/paint/textures';
import { recordFromReferenceProp } from '../../core/props/adopt';
import { copyPlacements, type PropClipboard } from '../../core/props/clipboard';
import { placedPropCollisionProfile } from '../../core/props/contact';
import { behaviourOf, instanceBehaviour } from '../../core/props/defaults';
import type { PropEffectTemplate } from '../../core/props/effect-defaults';
import { IMPORTED_PROP_LEVEL, type ImportedPropRecord } from '../../core/props/imported';
import { ownGeometry } from '../../core/props/kind';
import { propRotationFromRaw } from '../../core/props/pose';
import type { LevelProps } from '../../core/reference/props';
import { editorFromRaw } from '../../core/reference/terrain';
import { pinReferenceAssets } from '../net/asset-versions';
import { clientAssetUrl } from '../net/client';
import { postJson } from '../net/fetch-json';
import { readReferenceSource, referencePlacements } from '../net/reference-source';

/** Pin each distinct model and physics donor in batches, just as a single middle-click pins both. */
async function pinPlacements(clip: PropClipboard) {
  async function pin(kind: 'prop' | 'body') {
    const banks = new Map<string, Map<string, { level: string }[]>>();
    for (const { prop } of clip.entries) {
      const item = kind === 'prop' ? prop : prop.nativeCollision?.physicsSource;
      if (!item) continue;
      const key = String('model' in item ? item.model : item.body);
      let bank = banks.get(item.level);
      if (!bank) banks.set(item.level, (bank = new Map()));
      const items = bank.get(key) ?? [];
      items.push(item);
      bank.set(key, items);
    }
    await Promise.all(
      [...banks].map(async ([level, bank]) => {
        const ids = await pinReferenceAssets(level, kind, [...bank.keys()]);
        for (const [key, items] of bank) for (const item of items) item.level = ids.get(key)!;
      }),
    );
  }
  await Promise.all([pin('prop'), pin('body')]);
}

/** A saved mountain's own art lives behind temporary snapshot URLs. Read it at copy time, but write
 * nothing to the destination library until the user actually clicks to place the set. */
function snapshotArt(level: LevelProps, models: Set<number>) {
  const records = new Map<number, Omit<ImportedPropRecord, 'id'>>();
  const textures = new Map<string, Promise<Blob>>();
  async function readTexture(ref: string) {
    const name = parseTexRef(ref).name;
    const response = await readReferenceSource(`/api/texture?${new URLSearchParams({ level: level.level, name })}`);
    if (!response?.ok) throw new Error(`Could not copy reference texture ${name}.`);
    return response.blob();
  }
  for (const model of level.models) {
    if (!models.has(model.id)) continue;
    const { record } = recordFromReferenceProp(level, model, model.name);
    records.set(model.id, record);
    for (const mat of record.materials)
      for (const ref of [mat.tex, ...(mat.frames ?? [])])
        if (ref && !textures.has(ref)) textures.set(ref, readTexture(ref));
  }

  const ready = Promise.all(textures.values());
  const saved = new WeakMap<QuadMeshDoc, Map<number, number>>();
  async function install(clip: PropClipboard, doc: QuadMeshDoc, current: () => boolean) {
    const check = () => {
      if (!current()) throw new Error('The destination changed during paste.');
    };
    let ids = saved.get(doc);
    if (!ids) saved.set(doc, (ids = new Map()));
    const tiles = new Map<string, string>();
    for (const [model, record] of records) {
      if (ids.has(model)) continue;
      const copy = structuredClone(record);
      for (const mat of copy.materials) {
        for (const ref of [mat.tex, ...(mat.frames ?? [])]) {
          if (!ref || tiles.has(ref)) continue;
          const blob = await textures.get(ref)!;
          check();
          const { name } = await postJson<{ name: string }>(
            clientAssetUrl(`/api/texture-upload?name=${encodeURIComponent(copy.name)}`),
            blob,
          );
          tiles.set(ref, makeTexRef(CUSTOM_TEX_LEVEL, name));
        }
        if (mat.tex) mat.tex = tiles.get(mat.tex)!;
        if (mat.frames) mat.frames = mat.frames.map(frame => tiles.get(frame)!);
      }
      check();
      const { id } = await postJson<{ id: number }>(
        clientAssetUrl(`/api/custom-prop-import?name=${encodeURIComponent(copy.name)}`),
        JSON.stringify(copy),
      );
      ids.set(model, id);
    }
    const result = structuredClone(clip);
    for (const { prop } of result.entries) {
      if (prop.level !== level.level) continue;
      prop.level = IMPORTED_PROP_LEVEL;
      prop.model = ids.get(prop.model)!;
    }
    return result;
  }
  return { ready, install };
}

/** Capture placements in the reference's own data frame. A shifted reference must give the same clipboard. */
export function copyReferenceProps(
  level: LevelProps,
  sources: readonly number[],
  groundAt: (x: number, z: number, nearY: number) => number | null,
) {
  const selected = new Set(sources);
  const models = new Map(level.models.map(model => [model.id, model]));
  const originals = referencePlacements(level.level);
  const localModels = new Set<number>();
  const props: PlacedProp[] = [];
  const effects: (PropEffectTemplate | undefined)[] = [];
  for (const inst of level.instances) {
    if (!selected.delete(inst.sourceIndex)) continue;
    const model = models.get(inst.model);
    if (!model) return null;
    const original = originals?.[inst.sourceIndex];
    const borrowed = original && !ownGeometry(original.level) ? original : null;
    if (originals && !borrowed) localModels.add(inst.model);
    // A saved project's borrowed models keep their original asset identities. Its private model
    // numbers, placement ids, groups, label ids and effect slots have no meaning on another map.
    props.push({
      level: borrowed?.level ?? level.level,
      model: borrowed?.model ?? inst.model,
      name: inst.name.trim() || model.name,
      pos: editorFromRaw(inst.loc),
      ...propRotationFromRaw(inst.rot),
      scale: inst.scale[0] || 1,
      ...(original
        ? { ...behaviourOf(original), nativeCollision: placedPropCollisionProfile(original) }
        : { ...instanceBehaviour(level.level, inst), ...model.defaults }),
    });
    effects.push(inst.effect === undefined ? undefined : structuredClone(level.effects?.[inst.effect]));
  }
  const clip = copyPlacements(
    { name: level.level, props },
    props.map((_, i) => i),
    groundAt,
  );
  if (!clip || selected.size) return null;
  const art = localModels.size ? snapshotArt(level, localModels) : null;
  const ready = Promise.all([pinPlacements(clip), art?.ready]);
  // The user may never paste. Observe failures now, and report them when paste awaits this same promise.
  void ready.catch(() => {});
  return { clip, effects, ready, install: art?.install };
}

export type ReferenceCopy = NonNullable<ReturnType<typeof copyReferenceProps>>;
