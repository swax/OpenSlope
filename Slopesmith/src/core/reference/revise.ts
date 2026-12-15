import { blankMountain, coursePathFromLine } from '../doc/mountain';
import { seedMeshIds } from '../doc/ids';
import { DEFAULT_SUN, type QuadMeshDoc, type Rail, type V3 } from '../doc/types';
import { sub } from '../math/vec';
import { writeCages } from '../mesh/loft-surface';
import { nativePatchOrientation } from '../paint/orientation';
import { resolveTerrainTexRef } from '../paint/textures';
import { safeDataName } from '../export/names';
import { splitMapSource } from './map-source';
import { restoreReferenceBreakables, restoreReferenceDelayedBreaks } from './revision-breakables';
import {
  referencePlacement,
  referenceMotionPathId,
  restoreReferenceCollisions,
  restoreReferenceGameplay,
  restoreReferenceFog,
  restoreReferenceHitSounds,
} from './revision-gameplay';
import { editorFromRaw, referenceSplineIsGrindRail, type RawPatch } from './terrain';
import type { RevisionTerrain } from './revision-terrain';

export type { RevisionTerrain } from './revision-terrain';

/** Rebuild the editable bicubic cage. Share coincident corners unless the same edge has two distinct
 * curves, or two corners of this patch coincide. Both cases need independent handles to survive editing. */
export function reviseReference(
  level: string,
  source: RevisionTerrain,
  retailData: boolean,
  slot?: string,
): QuadMeshDoc {
  if (!source.patches?.length) throw new Error('This reference has no terrain patches.');
  const doc = blankMountain(safeDataName(splitMapSource(level).name));
  const corners = new Map<string, number>();
  const cornerIndices = [0, 3, 12, 15];
  // Each row names both endpoints in the quad and both inner edge controls in the native patch.
  const boundaries = [
    [0, 1, 1, 2],
    [0, 2, 4, 8],
    [1, 3, 7, 11],
    [2, 3, 13, 14],
  ];
  const edges = new Map<string, string>();
  const cages: { controls: V3[] }[] = [];
  const metadata: Omit<RawPatch, 'Points'>[] = [];
  const nativeTexturePages: Record<string, string> = {};
  doc.quadPaint = {};
  doc.quadTex = {};
  doc.quadOrient = {};
  const add = (point: V3) => {
    const id = doc.vertices.length / 3;
    doc.vertices.push(...point);
    return id;
  };
  for (const [q, patch] of source.patches.entries()) {
    const { Points, ...attributes } = patch;
    if (
      !Array.isArray(Points) ||
      Points.length !== 16 ||
      !Points.every(p => Array.isArray(p) && p.length >= 3 && p.slice(0, 3).every(Number.isFinite))
    )
      throw new Error(`Patch ${q + 1} has an invalid Bézier control net.`);
    const controls = Points.map(editorFromRaw);
    const quad: number[] = [];
    for (const i of cornerIndices) {
      const key = controls[i].join(',');
      let id = corners.get(key);
      if (id === undefined) {
        id = add(controls[i]);
        corners.set(key, id);
      }
      quad.push(quad.includes(id) ? add(controls[i]) : id);
    }
    for (const [a, b, h, k] of boundaries) {
      const curve = [controls[h], controls[k]].join('/');
      const known = edges.get(`${quad[a]}>${quad[b]}`);
      if (known && known !== curve) quad[b] = add(controls[cornerIndices[b]]);
    }
    for (const [a, b, h, k] of boundaries) {
      edges.set(`${quad[a]}>${quad[b]}`, [controls[h], controls[k]].join('/'));
      edges.set(`${quad[b]}>${quad[a]}`, [controls[k], controls[h]].join('/'));
    }
    doc.quads.push(quad);
    cages.push({ controls });
    metadata.push(attributes);
    if (Number.isInteger(patch.SurfaceType) && patch.SurfaceType !== doc.baseSurface)
      doc.quadPaint[q] = patch.SurfaceType;
    if (patch.TexturePath) {
      doc.quadTex[q] = resolveTerrainTexRef(level, patch.TexturePath);
      if (slot && /^\d{4}\.png$/i.test(patch.TexturePath)) nativeTexturePages[patch.TexturePath] = doc.quadTex[q];
    }
    const orientation = nativePatchOrientation(patch.UVPoints);
    if (orientation.rot || orientation.mirror) doc.quadOrient[q] = orientation;
  }
  Object.assign(doc, seedMeshIds(0, doc.vertices.length / 3, doc.quads.length));
  writeCages(
    doc,
    cages,
    doc.quads.map((_, i) => i),
  );
  if (source.course && source.course.points.length >= 2) {
    doc.course = coursePathFromLine(source.course.points);
    if (source.course.start) doc.course.start = { pos: source.course.start };
    if (source.course.finish) doc.course.finish = { pos: source.course.finish };
    if (source.course.checkpoints?.length)
      doc.course.showoffCheckpoints = source.course.checkpoints.map(({ pos, bonusSeconds, group }) => ({
        pos: [...pos],
        bonusSeconds,
        group,
      }));
  }
  doc.laps = source.laps;
  doc.showoffSeconds = source.showoffSeconds;
  if (source.light) doc.sun = { ...DEFAULT_SUN, ...source.light };
  if (slot) doc.skybox = { source: { kind: 'level', level }, on: true };
  if (source.splines?.length) {
    doc.rails = source.splines.map((s): Rail => {
      const segments = s.segments.map(segment => segment.map(editorFromRaw));
      const nodes = [segments[0][0], ...segments.map(segment => segment[3])];
      const kind = referenceSplineIsGrindRail(s) || s.u0 === 1 ? 'grind' : 'motion';
      return {
        id: kind === 'motion' ? referenceMotionPathId(s.originalIndex) : `reference-spline:${s.originalIndex}`,
        name: s.name,
        kind,
        style: s.style,
        bare: true,
        height: 0,
        ...(s.u0 !== undefined && s.u1 !== undefined && { sourceFlags: { kind, u0: s.u0, u1: s.u1 } }),
        nodes,
        handles: nodes.map((point, i) => ({
          ...(i > 0 && { in: sub(segments[i - 1][2], point) }),
          ...(i < segments.length && { out: sub(segments[i][1], point) }),
        })),
      };
    });
  }
  doc.referenceRevision = {
    level,
    retailData,
    slot,
    ...(slot && { nativeTexturePages }),
    course: structuredClone(doc.course),
    sun: structuredClone(doc.sun),
    ...(slot && doc.rails && { rails: structuredClone(doc.rails) }),
    patches: Object.fromEntries(doc.quadIds.map((id, i) => [id, metadata[i]])),
  };
  if (source.instances?.length) {
    const placements = source.instances.flatMap((row, index) => {
      if (row.Visable === false || row.LTGState === -1 || /^Mdl_StageArea_/i.test(row.InstanceName)) return [];
      return [referencePlacement(level, row, index)];
    });
    doc.props = placements.map(p => structuredClone(p.original));
    if (slot) doc.referenceRevision.placements = placements;
  }
  restoreReferenceGameplay(doc, level, source);
  restoreReferenceCollisions(doc, level, source);
  restoreReferenceBreakables(doc, level, source);
  restoreReferenceDelayedBreaks(doc, level, source);
  restoreReferenceHitSounds(doc, level, source);
  restoreReferenceFog(doc, level, source.particleVolumes ?? []);
  return doc;
}
