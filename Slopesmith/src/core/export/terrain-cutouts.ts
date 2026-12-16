import { buildReferenceMesh, type RawPatch } from '../reference/terrain';
import type { MaterialCombiner } from './materials';
import type { BakedPropGroup } from './props';
import { toRaw } from './level';

/** Imported games can draw masked geometry in the terrain pass. Xbox terrain
 * is opaque, so draw these patches as cutout meshes at their native UVs.
 * Keep a solid proxy for the underlying surface, even for invisible bridges.
 * Local groups give the game usable bounds for culling and collision. */
export function bakeTerrainCutouts(pages: ReadonlyMap<string, RawPatch[]>, combiner: MaterialCombiner) {
  const groups: BakedPropGroup[] = [];
  for (const [tile, patches] of pages) {
    const slot = combiner.resolveTileSlot(tile, [], false, 'cutout');
    const cells = new Map<string, RawPatch[]>();
    for (const patch of patches) {
      const [x, y, z] = patch.Points[0];
      const cell = [x, y, z].map(c => Math.floor(c / 12000)).join('/');
      const list = cells.get(cell) ?? [];
      list.push(patch);
      cells.set(cell, list);
    }
    for (const cell of cells.values()) {
      for (let i = 0; i < cell.length; i += 96) {
        const batch = cell.slice(i, i + 96);
        const { positions, uvs, indices } = buildReferenceMesh(batch, undefined, 2);
        const raw: number[] = [];
        for (let j = 0; j < positions.length; j += 3)
          raw.push(...toRaw([positions[j], positions[j + 1], positions[j + 2]]));
        groups.push({
          name: 'ImportSolid_Cutout_' + groups.length,
          origin: raw.slice(0, 3),
          subs: [
            {
              slot,
              material: 'mat_' + slot,
              object: 0,
              positions: raw,
              uvs: Array.from(uvs),
              indices: Array.from(indices),
            },
          ],
        });
      }
    }
  }
  return groups;
}
