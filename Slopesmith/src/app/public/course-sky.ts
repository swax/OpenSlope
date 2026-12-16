import { skyRingFromDocument, type SkyRing, type SkyRingDocument } from '../../core/sky/ring';
import { splitMapSource } from '../../core/reference/map-source';
import { nativeSkyFiles } from '../../shared/map-sky';
import type { MapDataSource } from '../../shared/map-data';
import type { ExportFile } from '../../core/export/files';
import { parseObj } from '../../shared/map-props';

function pack({ path, bytes }: ExportFile) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { path, bytes: btoa(s) };
}

/** Browser disc imports retain the meshes and pages but can predate Ring.json.
 * Match Snowknife's SkyRingExporter using the original paired OBJ positions and UVs.
 * An unrecognized dome must never be sliced as if it were a Tricky wall ring. */
export function measureSkyRing(files: ExportFile[]): SkyRing | null {
  const sheets = new Map(files.map(file => [file.path, file.bytes]));
  const meshes = files
    .flatMap(({ path, bytes }) => {
      const match = /^Skybox\/Meshes\/(\d+)\.obj$/i.exec(path);
      if (!match) return [];
      const { v, vt } = parseObj(new TextDecoder().decode(bytes));
      if (!v.length || v.length / 3 !== vt.length / 2 || !v.every(Number.isFinite) || !vt.every(Number.isFinite))
        return [];
      const points = Array.from({ length: v.length / 3 }, (_, i) => ({
        x: v[3 * i],
        y: v[3 * i + 1],
        z: v[3 * i + 2],
        u: vt[2 * i],
        v: vt[2 * i + 1],
      }));
      const top = points.reduce((z, p) => Math.max(z, p.z), -Infinity);
      const bottom = points.reduce((z, p) => Math.min(z, p.z), Infinity);
      return [{ index: Number(match[1]), points, top, bottom }];
    })
    .sort((a, b) => a.index - b.index);
  const epsilon = 0.01;
  const walls = meshes.filter(m => m.top - m.bottom > epsilon);
  const ground = meshes.filter(m => m.top - m.bottom <= epsilon);
  if (ground.length !== 1 || !walls.length || meshes.some((m, i) => m.index !== i)) return null;
  const vertices = walls.flatMap(m => m.points);
  const heights: number[] = [];
  for (const { z } of vertices) {
    if (!heights.some(h => Math.abs(h - z) <= epsilon)) heights.push(z);
    if (heights.length > 3) return null;
  }
  if (heights.length !== 3) return null;
  const [top, mid, bottom] = heights.sort((a, b) => b - a);
  // Each wall spans one band. Tricky uses twice as many panels below the horizon as above it.
  const upper = walls.filter(m => Math.abs(m.top - top) <= epsilon && Math.abs(m.bottom - mid) <= epsilon);
  const lower = walls.filter(m => Math.abs(m.top - mid) <= epsilon && Math.abs(m.bottom - bottom) <= epsilon);
  if (upper.length + lower.length !== walls.length) return null;
  const az = ({ x, y }: { x: number; y: number }) => {
    const angle = (Math.atan2(y, x) * 180) / Math.PI;
    return 180 - Math.abs(angle) <= 0.001 ? 180 : angle;
  };
  const tiles: SkyRingDocument['Tiles'] = [];
  for (const { index } of meshes) {
    const bytes = sheets.get('Skybox/Textures/' + String(index).padStart(4, '0') + '.png');
    if (!bytes || bytes.length < 24) return null;
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (data.getUint32(0) !== 0x89504e47 || data.getUint32(12) !== 0x49484452) return null;
    tiles.push({ Width: data.getUint32(16), Height: data.getUint32(20) });
  }
  return skyRingFromDocument({
    Schema: 'openslope-sky-ring/v1',
    Radius: vertices.reduce((sum, p) => sum + Math.hypot(p.x, p.y), 0) / vertices.length,
    TopZ: top,
    MidZ: mid,
    BottomZ: bottom,
    GroundIndex: ground[0].index,
    GroundUvRadius: ground[0].points.reduce((r, p) => Math.max(r, Math.hypot(p.u - 0.5, p.v - 0.5)), 0),
    Panels: walls.map(m => ({
      Index: m.index,
      Band: Math.abs(m.top - top) <= epsilon ? 'upper' : 'lower',
      AzFrom: az(m.points.reduce((a, p) => (p.u < a.u ? p : a))),
      AzTo: az(m.points.reduce((a, p) => (p.u > a.u ? p : a))),
    })),
    Tiles: tiles,
  } satisfies SkyRingDocument);
}

/** The guest API never serves a retail sky. Obtain the geometry from this device. */
export async function courseSky(source: MapDataSource, courses: readonly string[], url: URL) {
  const level = splitMapSource(url.searchParams.get('level') || courses[0] || '').name;
  const missing = () => Response.json({ error: 'Load the source sky on this device.' }, { status: 404 });
  if (url.pathname === '/api/skybox') return Response.json({ nativeLevels: courses });
  if (!level) return missing();
  if (url.pathname === '/api/skybox/page') {
    const slot = url.searchParams.get('index') ?? '';
    if (!/^\d{1,4}$/.test(slot)) return missing();
    const bytes = await source.readBytesOrNull(level + '/Skybox/Textures/' + slot.padStart(4, '0') + '.png');
    return bytes ? new Response(new Uint8Array(bytes)) : missing();
  }
  if (url.pathname !== '/api/skybox/native' && url.pathname !== '/api/skybox/ring') return missing();
  if (!(await source.pathExists(level + '/Skybox/Models.json'))) return missing();
  const files = await nativeSkyFiles(source, level);
  if (url.pathname === '/api/skybox/native' && url.searchParams.get('files') === '1')
    return Response.json({ files: files.map(pack) });
  if (url.pathname !== '/api/skybox/ring') return missing();
  const ring = skyRingFromDocument(await source.readJsonOr(level + '/Skybox/Ring.json', null)) ?? measureSkyRing(files);
  if (!ring) return missing();
  return Response.json({ level, ring, files: files.filter(f => !f.path.startsWith('Skybox/Textures/')).map(pack) });
}
