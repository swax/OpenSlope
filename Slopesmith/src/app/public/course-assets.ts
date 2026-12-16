import type { EditDoc } from '../../core/doc/doc-edit';
import type { PropsPayload } from '../../core/reference/props';
import { parseAssetVersion } from '../../core/reference/asset-version';
import { findMapChoice, mapSourceId, splitMapSource } from '../../core/reference/map-source';
import { IMPORTED_PROP_LEVEL } from '../../core/props/imported';
import type { MapDataSource } from '../../shared/map-data';
import { readMaterialTables, readModelGeometries } from '../../shared/map-props';
import { parseTexRef } from '../../core/paint/textures';

function availableAssets(availableLevels: readonly string[]) {
  const available = availableLevels.map(name => ({ name }));
  const hasLevel = (level: string) => {
    return (
      !!parseAssetVersion(level) ||
      level.startsWith('@') ||
      level.toLowerCase() === 'custom' ||
      !!findMapChoice(available, level)
    );
  };
  const hasTexture = (ref: string) => hasLevel(parseTexRef(ref).level);
  return { hasLevel, hasTexture };
}

/** Keep authored geometry playable even when some of its disc art is absent from this device. */
export function publicMountainDocument(document: EditDoc, availableLevels: readonly string[], placeholders = false): EditDoc {
  const { hasLevel, hasTexture } = availableAssets(availableLevels);
  return {
    ...document,
    quadTex: Object.fromEntries(Object.entries(document.quadTex ?? {}).filter(([, ref]) => placeholders || hasTexture(ref))),
    models: document.models?.map(model => ({
      ...model,
      texture: model.texture && (placeholders || hasTexture(model.texture)) ? model.texture : undefined,
      frames: model.frames?.filter(ref => placeholders || hasTexture(ref)),
    })),
    props: document.props?.filter(prop => placeholders || hasLevel(prop.level)),
    particleVolumes: document.particleVolumes?.filter(volume => !volume.texture || hasTexture(volume.texture)),
    skybox:
      document.skybox?.source.kind === 'level' && !hasLevel(document.skybox.source.level) ? undefined : document.skybox,
  };
}

/** A revision can repaint a native mesh with a named texture installed only in the author's library.
 * A visitor can use the corresponding disc page when the same placement and material layout survive.
 * Never rewrite a pinned asset, an owned Custom page, an animation, or the stored project. */
export async function devicePropTextures(document: EditDoc, imported: PropsPayload, io: MapDataSource) {
  const revision = document.referenceRevision;
  if (!revision?.retailData || !revision.placements?.length || parseAssetVersion(revision.level)) return imported;
  const level = splitMapSource(revision.level).name;
  const candidates = new Set<number>();
  for (const material of imported.materials) {
    if (!material.tex || material.frames?.length) continue;
    const ref = parseTexRef(material.tex);
    if (ref.level !== revision.level || !/^[a-z_][\w-]*\.png$/i.test(ref.name)) continue;
    if (!(await io.pathExists(`${level}/Textures/${ref.name}`))) candidates.add(material.id);
  }
  if (!candidates.size) return imported;
  const originals = new Map(revision.placements.map(row => [row.original.id, row.original.model]));
  const models = new Map(imported.models.map(model => [model.id, model]));
  const pairs = (document.props ?? []).flatMap(prop => {
    const original = prop.id && originals.get(prop.id);
    const model = prop.level === IMPORTED_PROP_LEVEL && models.get(prop.model);
    return typeof original === 'number' && model && model.subs.some(s => candidates.has(s.mat))
      ? [{ original, model }] : [];
  });
  if (!pairs.length) return imported;
  // Avoid decoding instances, effects, collisions and crowd data for the whole course.
  const source = await Promise.all([
    readModelGeometries(io, level, new Set(pairs.map(p => p.original))),
    readMaterialTables(io, [level]),
  ]).catch(() => null);
  if (!source) return imported;
  const [native, tables] = source;
  const pages = tables.get(level);
  if (!pages) return imported;
  const painted = new Map(imported.materials.map(m => [m.id, m.tex]));
  const matches = new Map<number, Set<string>>();
  for (const { original, model } of pairs) {
    const subs = native.get(original)?.subs;
    if (!subs || subs.length !== model.subs.length) continue;
    // Require a second, unchanged material as evidence the slots are still in order.
    const siblings = model.subs.flatMap((s, i) => {
      const tex = painted.get(s.mat);
      return tex?.startsWith(revision.level + '/') && !candidates.has(s.mat)
        ? [tex === revision.level + '/' + pages[subs[i].mat]?.TexturePath] : [];
    });
    if (!siblings.length || !siblings.every(Boolean)) continue;
    for (const [i, sub] of model.subs.entries()) {
      const page = pages[subs[i].mat]?.TexturePath;
      if (!candidates.has(sub.mat) || !page || !/^\d+\.png$/i.test(page)) continue;
      const choices = matches.get(sub.mat) ?? new Set<string>();
      choices.add(page);
      matches.set(sub.mat, choices);
    }
  }
  if (!matches.size) return imported;
  return {
    ...imported,
    materials: imported.materials.map(material => {
      const choices = matches.get(material.id);
      return choices?.size === 1
        ? { ...material, tex: mapSourceId('local', level) + '/' + [...choices][0] }
        : material;
    }),
  };
}

/** Imported geometry is custom, but its material slots may have been repainted with game textures. */
export function publicPropPayload(payload: PropsPayload, availableLevels: readonly string[], placeholders = false): PropsPayload {
  const { hasTexture } = availableAssets(availableLevels);
  return {
    ...payload,
    materials: payload.materials.map(material => ({
      ...material,
      tex: material.tex && (placeholders || hasTexture(material.tex)) ? material.tex : null,
      frames: material.frames?.filter(ref => placeholders || hasTexture(ref)),
    })),
  };
}
