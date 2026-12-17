import type { RawPatch } from '../reference/terrain';
import type { V3 } from '../doc/types';
import { cross, len, sub } from '../math/vec';

export function trailConnector(patch: RawPatch) {
  return patch.SurfaceType === 9 && /(?:^|_)(?:ski_path|rock|rck)(?=[_.0-9])/i.test(patch.TexturePath ?? '');
}

/** Mad Trix stores static architecture in the same table as the snow.
 * These patches can use the prop pass without spending Xbox terrain slots.
 * Keep ski paths and rocky trail connections in the rideable surface. */
export function isSceneryPatch(patch: RawPatch) {
  if (!patch.TexturePath || patch.LightColorPoints?.length !== 16 || trailConnector(patch)) return false;
  if (patch.SurfaceType === 9) return true;
  if (patch.SurfaceType !== 1 || patch.Points.length !== 16) return false;
  // Snow also coats the walls of buildings and cliffs. Only move a face
  // when its whole span is nearly vertical. Raw coordinates are Z-up.
  const points = patch.Points;
  const diagonal = (i: number, j: number) => sub(points[i] as V3, points[j] as V3);
  const normal = cross(diagonal(15, 0), diagonal(12, 3));
  return Math.abs(normal[2]) < 0.38 * len(normal);
}

/** Share the same spatial and per-draw limits when estimating memory
 * for the section picker and when actually exporting solid scenery. */
export function sceneryBatches(patches: readonly RawPatch[]) {
  const current = new Map<string, RawPatch[]>();
  const groups: RawPatch[][] = [];
  for (const patch of patches) {
    const cell = patch.Points[0].map(c => Math.floor(c / 12000)).join('/');
    const key = patch.TexturePath + '/' + cell;
    let group = current.get(key);
    if (!group || group.length === 96) {
      group = [];
      groups.push(group);
      current.set(key, group);
    }
    group.push(patch);
  }
  return groups;
}
