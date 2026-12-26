import type { V3 } from '../../core/doc/types';
import { patchPoint } from '../../core/math/bezier';
import { sampleSpine } from '../../core/math/spine';
import { add, len, mul, norm, sub } from '../../core/math/vec';
import { chamfer, rasterize } from '../../core/mesh/retopology/contour-raster';
import { editorFromRaw, type RawPatch } from '../../core/reference/terrain';
import { isSceneryPatch, sceneryBatches, trailConnector } from '../../core/export/terrain-scenery';

/** Prefer to keep all of the snow in the terrain pass. Its curved edges
 * share both visual samples and collision with the surrounding trail.
 * With known routes, distant snow can move too if the walls aren't enough. */
export function downhillScenery(visible: RawPatch[], routes?: V3[][]): RawPatch[] {
  if (visible.length <= SECTION_PATCHES) return [];
  // One terrain patch costs 720 + 320 bytes in the Xbox geometry bank.
  // A grouped mesh still needs a model, compact draw and placement (about
  // 3/4 of a patch). Many small groups can exceed memory even on short runs.
  function free(scenery: RawPatch[]) {
    const terrain = visible.length - scenery.length;
    if (!terrain || terrain > SECTION_PATCHES) return -1;
    return SECTION_PATCHES - terrain - Math.ceil(sceneryBatches(scenery).length * 0.75);
  }
  const scenery = visible.filter(isSceneryPatch);
  if (free(scenery) < 0) {
    if (!routes) return [];
    // Every patch moved into a batch frees more than it costs, so search
    // for the shortest run of the farthest patches that fits.
    const ranked = [...scenery, ...farthestFirst(visible.filter(batchable(scenery)), routes)];
    let low = scenery.length,
      high = ranked.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (free(ranked.slice(0, middle)) < 0) low = middle + 1;
      else high = middle;
    }
    const moved = ranked.slice(0, low);
    return free(moved) < 0 ? [] : moved;
  }
  const solids = scenery.filter(p => p.SurfaceType === 9);
  if (free(solids) >= 0) return solids;

  // Match corners to 1 cm. Keep steep banks sharing the trail's snow
  // first. A mesh hull interpolates the edge differently from the game's
  // terrain collider and can leave a gap at the base of a curved wall.
  const corners = (p: RawPatch) => [0, 3, 12, 15].map(i => p.Points[i].map(Math.round).join('/'));
  const moved = new Set(scenery);
  const trail = new Set<string>();
  const matching = new Set<string>();
  for (const p of visible) {
    if (p.SurfaceType !== 1 || !p.TexturePath || p.Points.length !== 16 || moved.has(p)) continue;
    for (const key of corners(p)) {
      trail.add(key);
      matching.add(p.TexturePath + ':' + key);
    }
  }
  const walls = scenery.filter(
    p => p.SurfaceType === 9 || !corners(p).some(key => matching.has(p.TexturePath + ':' + key)),
  );
  const room = free(walls);
  if (room < 0) return scenery;
  if (!room) return walls;
  // A street may change materials at the bank. Spend remaining terrain
  // slots on low walls joining the snow ahead of entire building facades.
  const banks = walls.flatMap(p => {
    if (p.SurfaceType !== 1 || !corners(p).some(key => trail.has(key))) return [];
    const z = p.Points.map(q => q[2]);
    return [{ p, height: Math.max(...z) - Math.min(...z) }];
  });
  banks.sort((a, b) => a.height - b.height);
  const keep = new Set(banks.slice(0, room).map(b => b.p));
  const separate = walls.filter(p => !keep.has(p));
  return free(separate) >= 0 ? separate : walls;
}

/** The scenery pass needs a texture and the source's vertex lighting. */
function batchable(moved: RawPatch[]) {
  const skip = new Set(moved);
  return (p: RawPatch) => !skip.has(p) && !!p.TexturePath && p.LightColorPoints?.length === 16;
}

/** Order patches by horizontal distance from their bounds to the nearest route. */
function farthestFirst(patches: RawPatch[], routes: V3[][]) {
  const spans = routes.flatMap(line => line.slice(1).map((b, i) => [line[i], b]));
  const rows = patches.map(patch => {
    const points = patch.Points.map(editorFromRaw);
    const x = points.map(p => p[0]),
      z = points.map(p => p[2]);
    const cx = (Math.min(...x) + Math.max(...x)) / 2,
      cz = (Math.min(...z) + Math.max(...z)) / 2;
    const radius = Math.max(...points.map(p => Math.hypot(p[0] - cx, p[2] - cz)));
    let distance = Infinity;
    for (const [a, b] of spans) {
      const dx = b[0] - a[0],
        dz = b[2] - a[2];
      const along = ((cx - a[0]) * dx + (cz - a[2]) * dz) / (dx * dx + dz * dz || 1);
      const t = Math.max(0, Math.min(1, along));
      distance = Math.min(distance, Math.hypot(cx - a[0] - t * dx, cz - a[2] - t * dz));
    }
    return { patch, distance: distance - radius };
  });
  return rows.sort((a, b) => b.distance - a.distance).map(row => row.patch);
}

export function downhillPatchCount(visible: RawPatch[]) {
  return visible.length - downhillScenery(visible).length;
}

interface RouteNode {
  cell: number;
  y: number;
  price: number;
  parent?: RouteNode;
  obstacle: number;
}

/** Mad Trix and Avalanche supply a supported start and heading, without a
 * race line. Find a downhill practice route on the snow for this run only.
 * Never bridge disconnected islands or use a prop/sky as the destination. */
export function downhillRoute(patches: RawPatch[], gate: V3[]): V3[] | null {
  if (gate.length < 2 || !gate.every(point => point.every(Number.isFinite))) return null;
  const vertices: V3[] = [],
    faces: number[][] = [];
  const start = gate[0];
  let radius = 0;
  for (const patch of patches) {
    // Mad Trix's snow/ice classification leaves ski tracks and exposed rock
    // in the same hard-surface class as buildings, trees and helicopters.
    if (patch.Visable === false || (patch.SurfaceType !== 1 && patch.SurfaceType !== 5 && !trailConnector(patch)))
      continue;
    const cp = patch.Points.map(editorFromRaw);
    if (cp.length !== 16 || cp.some(p => !p.every(Number.isFinite))) continue;
    for (const p of cp) radius = Math.max(radius, Math.abs(p[0] - start[0]), Math.abs(p[2] - start[2]));
    const base = vertices.length;
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        vertices.push(patchPoint(cp, i / 2, j / 2));
        if (i && j) {
          const k = base + 3 * i + j;
          faces.push([k - 4, k - 3, k, k - 1]);
        }
      }
  }
  if (!faces.length || !radius) return null;
  // Sample every four metres, more coarsely on large mountains. Keep all
  // layers at a cell so the ride can pass under bridges and through caves.
  const cells: RouteNode[][] = [];
  const field = rasterize({ vertices, faces }, Math.max(4, radius / 900), (cell, y) => {
    const column = (cells[cell] ??= []);
    if (!column.some(a => Math.abs(a.y - y) < 0.25)) column.push({ cell, y, price: Infinity, obstacle: 0 });
  });
  chamfer(field);
  const { clearance, width, x0, z0, step } = field;
  const point = ({ cell, y }: RouteNode): V3 => [x0 + (cell % width) * step, y, z0 + Math.floor(cell / width) * step];
  const direction = norm(sub(gate[gate.length - 1], start));
  const ahead = add(start, mul(direction, 8));
  let first: RouteNode | undefined,
    nearest = step * 2;
  for (const column of cells)
    if (column)
      for (const node of column) {
        const d = len(sub(point(node), ahead));
        if (d < nearest) {
          nearest = d;
          first = node;
        }
      }
  if (!first) return null;
  // An integer-cost search. Hills, steep drops and narrow edges cost
  // more than a gentle descent through the middle of a wide trail.
  const queue: RouteNode[][] = [[first]];
  const neighbors = [-width - 1, -width, -width + 1, -1, 1, width - 1, width, width + 1];
  // A trail can continue underneath a building. Keep a rider's worth of
  // clearance from the scenery on this deck, leaving higher bridges alone.
  const adjacent = [0, ...neighbors];
  for (const patch of patches) {
    if (patch.Visable === false || patch.SurfaceType === 1) continue;
    const points = patch.Points.map(editorFromRaw);
    for (let i = 0; i < points.length; i++) {
      const [x, y, z] = points[i];
      const col = Math.round((x - x0) / step),
        row = Math.round((z - z0) / step);
      if (col < 0 || row < 0 || col >= width || row >= field.depth) continue;
      // An arch support can extend from below the snow to several storeys
      // above it with no control point at rider height. Cover vertical
      // spans in this column, without treating a high bridge as solid.
      let low = y,
        high = y;
      for (const j of [i % 4 ? i - 1 : -1, i - 4]) {
        const q = points[j];
        if (!q || Math.hypot(q[0] - x, q[2] - z) > step / 2) continue;
        low = Math.min(low, q[1]);
        high = Math.max(high, q[1]);
      }
      const at = row * width + col;
      for (const offset of adjacent)
        for (const node of cells[at + offset] ?? []) {
          if (high - node.y < 0.6 || low - node.y > 5) continue;
          node.obstacle = Math.max(node.obstacle, offset ? (high - low > 5 ? 28 : 9) : 90);
        }
    }
  }
  first.price = 0;
  let last = first;
  for (let price = 0; price < queue.length; price++) {
    for (const i of queue[price] ?? []) {
      if (i.price !== price) continue;
      // Require space for the finish gate on a gentle, supported runout.
      if (
        i.y < last.y &&
        clearance[i.cell] >= 2 * step &&
        neighbors.every(delta => cells[i.cell + delta]?.some(n => Math.abs(n.y - i.y) <= step / 2))
      )
        last = i;
      // A short lip can hide a landing a cell away. Only allow the extra
      // step across covered ground and prefer continuous snow.
      const here = point(i);
      const incoming = i.parent && sub(here, point(i.parent));
      for (const delta of neighbors)
        for (let span = 1; span <= 2; span++) {
          const column = cells[i.cell + delta * span];
          if (!column) break;
          const distance = step * span * (Math.abs(delta) === width || Math.abs(delta) === 1 ? 1 : Math.SQRT2);
          for (const j of column) {
            const rise = j.y - i.y;
            if (rise > distance * 0.75 || rise < -distance * 2) continue;
            // Don't send riders straight back over a lip on the deck below.
            if (incoming) {
              const dir = sub(point(j), here);
              if (incoming[0] * dir[0] + incoming[2] * dir[2] < -1e-3) continue;
            }
            const next =
              price +
              j.obstacle +
              (span - 1) * 100 +
              Math.round(
                distance * (1 + 12 / clearance[j.cell]) + Math.max(0, rise) * 30 + Math.max(0, -rise - distance) * 4,
              );
            if (next >= j.price) continue;
            j.price = next;
            j.parent = i;
            (queue[next] ??= []).push(j);
          }
        }
    }
  }
  if (first.y - last.y < 20) return null;
  const line: V3[] = [];
  for (let i: RouteNode | undefined = last; i; i = i.parent) line.push(point(i));
  line.reverse();
  // Keep a runout after the finish. Average adjacent samples to remove grid
  // stair-steps before fitting the normal course spline.
  const route = [start, line[0]];
  for (let i = 3; i < line.length - 5; i += 3) {
    route.push(mul(add(add(line[i - 1], line[i + 1]), mul(line[i], 2)), 0.25));
  }
  return route.length >= 5 ? route : null;
}

// A rider's pace on snow, fitted to recorded races: about 10 m/s on the flat
// and 24 m/s on a steep descent. Metres and seconds.
const PUSH = 0.58,
  DRAG = 0.0058,
  GRAVITY = 9.8,
  LAUNCH = 8,
  STALL = 5;

/** Mark each point of a line whose span from the previous point crosses a
 * hole in the snow. A rider who falls in returns to the lip with no speed,
 * then falls in again. The line may float over a bump, so accept snow up
 * to 20 m above or below it. */
export function snowGaps(line: V3[], patches: RawPatch[]): boolean[] {
  const cell = (x: number, z: number) => Math.floor(x / 2) + ',' + Math.floor(z / 2);
  const area = (x: number, z: number) => Math.floor(x / 32) + ',' + Math.floor(z / 32);
  const samples: { span: number; y: number; bare: boolean }[] = [];
  const cells = new Map<string, typeof samples>();
  const areas = new Set<string>();
  for (let i = 1; i < line.length; i++) {
    const step = sub(line[i], line[i - 1]);
    const count = Math.ceil(Math.hypot(step[0], step[2]));
    for (let k = 0; k < count; k++) {
      const [x, y, z] = add(line[i - 1], mul(step, k / count));
      const sample = { span: i, y, bare: true };
      samples.push(sample);
      const key = cell(x, z);
      cells.set(key, [...(cells.get(key) ?? []), sample]);
      areas.add(area(x, z));
    }
  }
  for (const patch of patches) {
    if (patch.Points.length !== 16) continue;
    const points = patch.Points.map(editorFromRaw);
    const xs = points.map(p => p[0]),
      zs = points.map(p => p[2]);
    const x0 = Math.min(...xs),
      x1 = Math.max(...xs),
      z0 = Math.min(...zs),
      z1 = Math.max(...zs);
    let near = false;
    for (let x = Math.floor(x0 / 32); x <= Math.floor(x1 / 32); x++)
      for (let z = Math.floor(z0 / 32); z <= Math.floor(z1 / 32); z++) near ||= areas.has(x + ',' + z);
    if (!near) continue;
    const steps = Math.max(2, Math.ceil(Math.hypot(x1 - x0, z1 - z0)));
    for (let u = 0; u <= steps; u++) {
      for (let v = 0; v <= steps; v++) {
        const [x, y, z] = patchPoint(points, u / steps, v / steps);
        for (const sample of cells.get(cell(x, z)) ?? []) if (Math.abs(sample.y - y) < 20) sample.bare = false;
      }
    }
  }
  const gaps = line.map(() => false);
  for (let start = 0; start < samples.length;) {
    let end = start;
    while (end < samples.length && samples[end].bare) end++;
    if (end - start >= 5) for (let i = start; i < end; i++) gaps[samples[i].span] = true;
    start = end + 1;
  }
  return gaps;
}

/** Motorized circuits can open with an uphill launch. Find the longest
 * ride down the existing centreline, in either direction, that keeps its
 * momentum over short climbs. Reject holes, long jumps and near-vertical
 * steps, and prefer a real descent to a similar distance on the flat. */
export function circuitDescent(points: V3[], gaps?: boolean[]) {
  let best: { points: V3[]; reverse: boolean } | undefined,
    bestScore = 0;
  for (const line of [points, [...points].reverse()]) {
    for (let start = 0; start + 3 < line.length; start++) {
      let distance = 0,
        speed2 = LAUNCH ** 2;
      for (let end = start + 1; end < line.length; end++) {
        const [x, y, z] = sub(line[end], line[end - 1]);
        const step = Math.hypot(x, z);
        if (step > 130 || y > step || y < -1.6 * step) break;
        if (gaps?.[line === points ? end : points.length - end]) break;
        // On a constant slope the squared speed decays towards a limit.
        const run = Math.hypot(step, y);
        const limit = run ? (PUSH - (GRAVITY * y) / run) / DRAG : speed2;
        speed2 = limit + (speed2 - limit) * Math.exp(-2 * DRAG * run);
        if (speed2 < STALL ** 2) break;
        distance += step;
        const drop = line[start][1] - line[end][1];
        if (distance < 120 || drop < 20 || end - start < 3) continue;
        const score = distance + 2 * drop;
        if (score > bestScore) {
          bestScore = score;
          best = { points: line.slice(start, end + 1), reverse: line !== points };
        }
      }
    }
  }
  return best;
}

/** Horizontal length for a route label, such as 750 m or 3.2 km. */
export function routeLength(points: V3[]) {
  let metres = 0;
  for (let i = 1; i < points.length; i++)
    metres += Math.hypot(points[i][0] - points[i - 1][0], points[i][2] - points[i - 1][2]);
  return metres < 995 ? `${Math.round(metres / 10) * 10} m` : `${(metres / 1000).toFixed(1)} km`;
}

/** End a lap this far short of its own starting grid, in metres. */
const LAP_GAP = 100;

/** The game checks a rider who is off the race line against its whole
 * length. Where a lap closes on its own start, the nearest point to the
 * grid can be past the finish, which ends the race for that rider. Stop
 * the lap early so sliding back from the start isn't a finish. */
export function openLap(points: V3[]): V3[] {
  const [start] = points;
  const samples = sampleSpine(points.map(pos => ({ pos })));
  let last = samples.length - 1;
  while (last > 0 && Math.hypot(samples[last].pos[0] - start[0], samples[last].pos[2] - start[2]) < LAP_GAP) last--;
  if (!last || last === samples.length - 1) return points;
  const { pos, k } = samples[last];
  return [...points.slice(0, Math.ceil(k)), pos];
}

/** Leave space for models, lightmaps and the sky in the game's course
 * memory. Large terrain-only imports can contain over 19,000 patches. */
const SECTION_PATCHES = 30 * 256;
export const downhillSections = (patchCount: number) => Math.max(1, Math.ceil(patchCount / SECTION_PATCHES));

// A uniform split can put the camera inside a building or start riders
// facing a wall. Look a few knots uphill for a clear approach, retaining
// overlap with the preceding section. Work relative to the slope, so
// rising snow behind the grid isn't mistaken for a wall.
function sectionGrid(patches: RawPatch[], line: V3[], target: number) {
  const nearby = patches
    .filter(p => p.Points.some(q => len(sub(editorFromRaw(q), line[target])) < 280))
    .map(p => p.Points.map(editorFromRaw));
  let best = target,
    cost = Infinity;
  const first = Math.max(Math.ceil(target / 2), target - 12);
  for (let i = target; i >= first; i--) {
    const p = line[i];
    const [dx, dy, dz] = sub(line[i + 1], p);
    const run = Math.hypot(dx, dz);
    if (!run) continue;
    const x = dx / run,
      z = dz / run,
      grade = dy / run;
    let score = target - i + 60 * Math.max(0, Math.abs(grade + 0.3) - 0.22);
    for (let j = i + 2; j <= Math.min(i + 4, line.length - 1); j++) {
      const [a, , b] = sub(line[j], p);
      score += Math.max(0, Math.abs(a * z - b * x) - 4);
    }
    for (const points of nearby) {
      let near = Infinity,
        far = -Infinity,
        left = Infinity,
        right = -Infinity,
        low = Infinity,
        high = -Infinity;
      for (const q of points) {
        const a = q[0] - p[0],
          b = q[2] - p[2];
        const along = a * x + b * z,
          across = a * z - b * x,
          height = q[1] - p[1] - grade * along;
        near = Math.min(near, along);
        far = Math.max(far, along);
        left = Math.min(left, across);
        right = Math.max(right, across);
        low = Math.min(low, height);
        high = Math.max(high, height);
      }
      if (far < -13 || near > 48 || low > 7 || high < 1.5 || left > 7 || right < -7) continue;
      score += near < 10 ? 100 : 8;
    }
    if (score < cost) {
      cost = score;
      best = i;
    }
  }
  return best;
}

/** Keep the original geometry and lighting around a contiguous stretch of
 * trail. Neighbouring runs overlap so the finish is on supported snow and
 * the next start isn't blind. Keep source ordering for repeatable exports. */
export function downhillSection(patches: RawPatch[], line: V3[], selection: number | V3) {
  const count = downhillSections(downhillPatchCount(patches));
  if (count === 1) return { patches, points: line };
  const span = (line.length - 1) / count;
  let index: number;
  if (typeof selection === 'number') index = selection;
  else {
    let nearest = 0;
    for (let i = 1; i < line.length; i++)
      if (len(sub(line[i], selection)) < len(sub(line[nearest], selection))) nearest = i;
    index = Math.min(count - 1, Math.floor(nearest / span));
  }
  if (!Number.isInteger(index) || index < 0 || index >= count || span < 4)
    throw new Error('No downhill section is available here. Choose a different start.');
  const target = Math.round(index * span) - 2;
  const first = index ? sectionGrid(patches, line, target) : 0;
  const points = line.slice(first, Math.round((index + 1) * span) + 3);
  const path = typeof selection === 'number' ? points : [selection, ...points];
  const ranked = patches.map((patch, i) => {
    // Distance to the patch bounds keeps large ice walls and bridges when
    // one edge of a patch is much closer to the ride than its centre.
    const lo = [Infinity, Infinity, Infinity],
      hi = [-Infinity, -Infinity, -Infinity];
    for (const raw of patch.Points) {
      const p = editorFromRaw(raw);
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], p[k]);
        hi[k] = Math.max(hi[k], p[k]);
      }
    }
    let distance = Infinity;
    for (const p of path) {
      let d = 0;
      for (let k = 0; k < 3; k++) d += Math.max(0, lo[k] - p[k], p[k] - hi[k]) ** 2;
      distance = Math.min(distance, d);
    }
    return { i, distance };
  });
  ranked.sort((a, b) => a.distance - b.distance);
  const keep = new Set(ranked.slice(0, SECTION_PATCHES).map(row => row.i));
  return { points, patches: patches.filter((_, i) => keep.has(i)) };
}
