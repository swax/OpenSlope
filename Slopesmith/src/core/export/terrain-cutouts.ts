import { buildReferenceMesh, type RawPatch } from '../reference/terrain';
import type { MaterialCombiner } from './materials';
import type { BakedPropGroup } from './props';
import { isSceneryPatch, sceneryBatches } from './terrain-scenery';
import { toRaw } from './level';

/** Imported games can draw masked geometry in the terrain pass. Xbox terrain
 * is opaque, so draw these patches as cutout meshes at their native UVs.
 * Keep a solid proxy for the underlying surface, even for invisible bridges.
 * Local groups give the game usable bounds for culling and collision.
 * Patches in `distant` are out of reach of the race and can use a flat hull. */
export function bakeTerrainCutouts(
  pages: ReadonlyMap<string, RawPatch[]>,
  combiner: MaterialCombiner,
  distant?: ReadonlySet<RawPatch>,
) {
  const groups: (BakedPropGroup & { ambient?: number[] })[] = [];
  for (const [tile, patches] of pages) {
    const slot = combiner.resolveTileSlot(tile, [], false, 'cutout');
    for (const batch of sceneryBatches(patches)) {
      const mesh = buildReferenceMesh(batch, undefined, 2);
      const { positions, uvs, indices, lightColor } = mesh;
      const ambient = lightColor ? [0, 0, 0] : undefined;
      if (ambient && lightColor)
        for (let j = 0; j < lightColor.length; j++) ambient[j % 3] += (lightColor[j] * 256 * 3) / lightColor.length;
      const colors: number[] | undefined = lightColor ? [] : undefined;
      if (colors && lightColor) {
        const byte = (x: number) => Math.min(255, Math.max(0, Math.round(x * 128)));
        for (let j = 0; j < lightColor.length; j += 3)
          colors.push(
            byte(lightColor[j]) | (byte(lightColor[j + 1]) << 8) | (byte(lightColor[j + 2]) << 16) | 0xff000000,
          );
      }
      const raw: number[] = [];
      for (let j = 0; j < positions.length; j += 3)
        raw.push(...toRaw([positions[j], positions[j + 1], positions[j + 2]]));
      // The visual mesh keeps its curved midpoints. Solid scenery only
      // needs its outer quad for a contact hull, keeping the Xbox collision
      // table within budget for courses containing entire cities.
      // Masked trail surfaces and hidden bridges keep the curved collision.
      const flat = batch.every(p => isSceneryPatch(p) || distant?.has(p));
      const hull = flat ? buildReferenceMesh(batch, undefined, 1) : mesh;
      const positionsRaw: number[] = hull === mesh ? raw : [];
      if (hull !== mesh)
        for (let j = 0; j < hull.positions.length; j += 3)
          positionsRaw.push(...toRaw([hull.positions[j], hull.positions[j + 1], hull.positions[j + 2]]));
      groups.push({
        name: 'ImportSolid_Cutout_' + groups.length,
        ambient,
        origin: raw.slice(0, 3),
        collision: { positions: positionsRaw, indices: Array.from(hull.indices) },
        subs: [
          {
            slot,
            material: 'mat_' + slot,
            object: 0,
            positions: raw,
            colors,
            // Patch V starts at the top of the image. Model data uses
            // OBJ's bottom origin, including when packed directly as OTM.
            uvs: Array.from(uvs, (v, i) => (i % 2 ? 1 - v : v)),
            indices: Array.from(indices),
          },
        ],
      });
    }
  }
  return groups;
}
