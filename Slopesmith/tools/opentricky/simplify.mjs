// Fit only the playable copy into the Xbox index space. The HD writer always uses the source OBJ.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { MeshoptSimplifier as opt } from 'meshoptimizer/simplifier';

await opt.ready;
const [source, dest, limit] = process.argv.slice(2);
const { Models } = JSON.parse(readFileSync(join(dest, 'Models.json'), 'utf8'));
const tasks = new Map();
for (const { ModelObjects } of Models) {
  for (const obj of ModelObjects) {
    for (const { MeshPath } of obj.MeshData ?? []) {
      if (tasks.has(MeshPath)) continue;
      const file = join(source, 'Meshes', MeshPath);
      const count = readFileSync(file, 'utf8').match(/^v /gm)?.length ?? 0;
      const weight = Math.sqrt(count) * (obj.Animation ? 2 : 1);
      tasks.set(MeshPath, { file, count, weight });
    }
  }
}
const total = k => Array.from(tasks.values()).reduce((sum, t) => sum + target(t, k), 0);
const target = (t, k) => Math.min(t.count, Math.max(6, Math.floor(t.weight * k)));
if (total(0) > Number(limit)) throw new Error('Too many distinct prop surfaces for the Xbox vertex budget.');
let low = 0,
  high = 65535;
for (let i = 0; i < 34; i++) {
  const mid = (low + high) / 2;
  if (total(mid) <= Number(limit)) low = mid;
  else high = mid;
}

// Disconnected signs and particle cards can disappear during edge collapse. Select complete
// islands spread over the model and favour the faces with the largest projected area.
function sample(faces, pos, cap) {
  const groups = [];
  for (let i = 0; i < faces.length;) {
    const [a, b, c] = faces.slice(i, i + 3);
    const length = faces[i + 3] === a && faces[i + 4] === c ? 6 : 3;
    const u = pos[b].map((v, k) => v - pos[a][k]);
    const v = pos[c].map((v, k) => v - pos[a][k]);
    const area = Math.hypot(...u.map((_, j) => u[(j + 1) % 3] * v[(j + 2) % 3] - u[(j + 2) % 3] * v[(j + 1) % 3]));
    const center = pos[a].map((p, j) => (p + pos[b][j] + pos[c][j]) / 3);
    groups.push({ ids: faces.slice(i, i + length), center, weight: Math.sqrt(area), dist: Infinity });
    i += length;
  }
  const out = [];
  let remaining = cap;
  while (remaining >= 3) {
    let best,
      top = 0;
    for (const g of groups) {
      if (g.ids.length === 6 && remaining < 4) continue;
      const score = g.weight * (out.length ? g.dist : 1);
      if (score > top) {
        best = g;
        top = score;
      }
    }
    if (!best) break;
    out.push(...best.ids);
    remaining -= best.ids.length === 6 ? 4 : 3;
    for (const g of groups) {
      const d = g.center.reduce((s, v, i) => s + (v - best.center[i]) ** 2, 0);
      g.dist = Math.min(g.dist, d);
    }
  }
  return out.length ? out : faces.slice(0, 3);
}

let vertices = 0;
for (const [name, task] of tasks) {
  const cap = target(task, low);
  const p = [],
    uv = [],
    normal = [],
    faces = [];
  for (const line of readFileSync(task.file, 'utf8').split(/\r?\n/)) {
    if (line.startsWith('v ')) p.push(line);
    if (line.startsWith('vn ')) normal.push(line);
    if (line.startsWith('vt ')) uv.push(line);
    if (line.startsWith('f '))
      for (const token of line.slice(2).trim().split(/\s+/)) faces.push(parseInt(token, 10) - 1);
  }
  let result = faces;
  if (task.count > cap) {
    const xyz = p.map(l => l.slice(2).trim().split(/\s+/).map(Number));
    const input = Uint32Array.from(faces);
    const pts = Float32Array.from(xyz.flat());
    let lo = 1,
      hi = faces.length / 3,
      best = 0;
    result = [];
    for (let pass = 0; pass < 10 && hi >= lo; pass++) {
      const n = pass === 0 ? Math.max(1, Math.floor((hi * cap) / p.length)) : (lo + hi) >> 1;
      const [indices] = opt.simplify(input, pts, 3, 3 * n, 1, ['Permissive', 'Prune']);
      const size = new Set(indices).size;
      if (size > cap) hi = n - 1;
      else {
        if (size > best) {
          result = indices;
          best = size;
        }
        lo = n + 1;
      }
      if (best >= 0.96 * cap) break;
    }
    if (best < cap * 0.5 || faces.length <= p.length * 1.5) result = sample(faces, xyz, cap);
  }
  const used = Array.from(new Set(result));
  if (!used.length) throw Error('No proxy triangles in ' + name);
  vertices += used.length;
  const remap = new Map(used.map((id, i) => [id, i + 1]));
  const lines = [p, uv, normal].flatMap(arr => used.map(i => arr[i]));
  for (let i = 0; i < result.length; i += 3) {
    const ids = Array.from(result.slice(i, i + 3), id => remap.get(id));
    lines.push('f ' + ids.map(n => [n, n, n].join('/')).join(' '));
  }
  const file = join(dest, 'Meshes', name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, lines.join('\n') + '\n');
}
console.log('Compact authored geometry:', vertices, 'vertices across', tasks.size, 'meshes');
