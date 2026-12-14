import * as THREE from 'three';

// Once per 25 m of travel, with the next 25 m already present so an approaching patch never pops in.
const STEP = 25;

/** A render-only index. The editor and ride queries depend on the original face-to-patch order.
 * Opaque and cutout terrain tiles can be grouped by material even when their patches aren't adjacent.
 * The draw geometry shares the source attributes, including any replacements made during relighting. */
export function createTerrainDraw(source: THREE.BufferGeometry, stride: number, bounds: Float32Array) {
  const draw = new THREE.BufferGeometry();
  draw.attributes = source.attributes;
  const index = new THREE.BufferAttribute(new Uint32Array(source.index!.count), 1).setUsage(THREE.DynamicDrawUsage);
  draw.setIndex(index);
  const lastEye = new THREE.Vector3();
  let lastRange: number | null = null;
  let lastIndex: THREE.BufferAttribute | null = null;
  let dirty = true;

  function geometry(eye: THREE.Vector3, range: number | null) {
    const src = source.index!;
    if (
      !dirty &&
      lastIndex === src &&
      lastRange === range &&
      (range === null || lastEye.distanceToSquared(eye) < STEP * STEP)
    )
      return draw;
    dirty = false;
    lastEye.copy(eye);
    lastRange = range;
    lastIndex = src;
    draw.clearGroups();
    const limit = range === null ? Infinity : (range + STEP) ** 2;
    let cursor = 0;
    const groups = source.groups.length
      ? [...source.groups].sort((a, b) => (a.materialIndex ?? 0) - (b.materialIndex ?? 0))
      : [{ start: 0, count: src.count, materialIndex: 0 }];
    for (const group of groups) {
      const from = cursor;
      for (let i = group.start; i < group.start + group.count; i += stride) {
        if (range !== null) {
          const b = (i / stride) * 6;
          const dx = Math.max(0, bounds[b] - eye.x, eye.x - bounds[b + 3]);
          const dy = Math.max(0, bounds[b + 1] - eye.y, eye.y - bounds[b + 4]);
          const dz = Math.max(0, bounds[b + 2] - eye.z, eye.z - bounds[b + 5]);
          if (dx * dx + dy * dy + dz * dz > limit) continue;
        }
        index.array.set(src.array.subarray(i, i + stride), cursor);
        cursor += stride;
      }
      if (cursor === from || !source.groups.length) continue;
      const last = draw.groups.at(-1);
      if (last && last.materialIndex === group.materialIndex) last.count += cursor - from;
      else draw.addGroup(from, cursor - from, group.materialIndex);
    }
    draw.setDrawRange(0, cursor);
    index.clearUpdateRanges();
    if (cursor) index.addUpdateRange(0, cursor);
    index.needsUpdate = true;
    draw.boundingSphere = null;
    return draw;
  }
  return {
    geometry,
    invalidate() {
      dirty = true;
    },
    dispose() {
      draw.dispose();
    },
  };
}
