import { textFile, type ExportFile } from '../../core/export/files';
import type { PropsPayload } from '../../core/reference/props';
import { revisionDiscSlot } from '../../core/export/disc';
import { mapSourceId } from '../../core/reference/map-source';
import { downhillGrid } from './open-tricky-start';
import { exposedGrinds } from './open-tricky-rails';
import { reviseReference } from '../../core/reference/revise';
import { readReferenceRevisionTerrain } from '../../shared/map-levels';
import { mapLimit, READ_CONCURRENCY, type MapDataSource } from '../../shared/map-data';
import { DEFAULT_KNOT_PROFILE, GATE_COUNT, GATE_SPACING, startFrame } from '../../core/doc/course';
import { DEFAULT_SUN, type QuadMeshDoc, type SunLight, type V3 } from '../../core/doc/types';
import { downhillScenery, downhillRoute, downhillSection, openLap } from './open-tricky-route';
import { add, len, mul, sub } from '../../core/math/vec';
import { surfaceSamplesAt } from '../../core/mesh/surface-height';
import {
  editorFromRaw,
  extractAiCourse,
  patchLightColor,
  referenceLightmapIds,
  type CoursePathFile,
  type RawPatch,
} from '../../core/reference/terrain';
import { decodeReferenceLightmap, referenceLightmapEncoding } from '../../core/reference/lightmap';
import { LIGHTMAP_W, sampleTileRGB, type LightmapSet } from '../../core/lighting/lightmap';
import type { Rgba } from '../../core/paint/ground-textures';
import { decodePng } from './png';
import { analyzeTexturePixels } from '../../core/props/texture-alpha';
import { resolveTerrainTexRef } from '../../core/paint/textures';
import { joinPcm16Wav } from '../../core/export/wav';
import type { ReferenceMusicGraph } from '../../core/reference/music';

export interface DiscReference {
  id: string;
  name: string;
  source: MapDataSource;
  /** A start with a heading but no race line, as on Avalanche and Mad Trix. */
  downhill?: { start: V3[]; patchCount: number };
  /** A motorized circuit can have a better descent than its original start. */
  circuit?: V3[];
  /** Spans of the circuit that cross a hole in the snow. */
  gaps?: boolean[];
}

/** Build only after Start race. The preview stays a reference for the entire session.
 * Tricky slots inherit native Xbox scenery and paths. Other games supply the whole course. */
export async function discRaceDocument(
  { id, name, source, downhill }: DiscReference,
  signal: AbortSignal,
  selection: number | V3 = 0,
  sprint?: V3[],
) {
  signal.throwIfAborted();
  const terrain = await readReferenceRevisionTerrain(source, id);
  signal.throwIfAborted();
  if (sprint) {
    terrain.course = { points: sprint };
    terrain.laps = 1;
  } else if (terrain.course && id.startsWith('SLEDSTORM_')) {
    terrain.course.points = openLap(terrain.course.points);
  }
  const generated = !terrain.course && downhill;
  if (generated) {
    const visible = terrain.patches.filter(patch => patch.Visable !== false);
    const line = downhillRoute(visible, generated.start);
    if (line) {
      const { patches, points } = downhillSection(visible, line, selection);
      terrain.patches = patches;
      terrain.course = { points, start: points[0] };
    }
  }
  if (!terrain.course || terrain.course.points.length < 2)
    throw new Error('This map has no racing line. Use Revise to add a course before racing it in OpenTricky.');
  // A streamed SSX 3 run can label only the approach from the hub as its
  // race line. Prefer the chain beginning at the actual doors if it covers
  // more of the mountain. A short join radius keeps separate sections apart.
  if (/^SSX3B?_/i.test(id) && !terrain.course.start) {
    const doors = (terrain.instances ?? [])
      .filter(p => /_startgatedoor/i.test(p.InstanceName))
      .map(p => editorFromRaw(p.Location));
    if (doors.length) {
      const center = mul(doors.reduce(add), 1 / doors.length);
      const paths = await source.readJsonOr<CoursePathFile>(id + '/AIP.json', {});
      signal.throwIfAborted();
      const route = extractAiCourse(paths, 20, center);
      const length = (line: typeof doors) => line.reduce((s, p, i) => (i ? s + len(sub(p, line[i - 1])) : 0), 0);
      if (route && length(route) > length(terrain.course.points)) terrain.course = { points: route };
    }
  }
  const slot = revisionDiscSlot(id);
  if (!slot) terrain.patches = terrain.patches.filter(patch => patch.Visable !== false);
  const level = mapSourceId('local', id);
  let cutouts: Map<string, RawPatch[]> | undefined;
  let scenery: Set<RawPatch> | undefined;
  if (id.startsWith('MADTRIX_')) {
    const split = await splitDiscCutouts(
      terrain.patches,
      level,
      async name => {
        const bytes = await source.readBytesOrNull(id + '/Textures/' + name);
        return bytes && decodePng(bytes);
      },
      signal,
    );
    terrain.patches = split.terrain;
    cutouts = split.pages;
  } else if (id.startsWith('SLEDSTORM_')) {
    // Sled Storm stores steep cliffs as lit snow patches. Batch those walls,
    // then the snow farthest from the race, as solid scenery so the entire
    // circuit fits. The game stalls on the loading screen when it doesn't.
    // A practice marker needs real terrain under its grid, even off the line.
    const routes = [terrain.course.points];
    if (typeof selection !== 'number') routes.push([selection, selection]);
    const split = splitScenery(terrain.patches, level, undefined, routes);
    terrain.patches = split.terrain;
    cutouts = split.pages;
    scenery = split.scenery;
  }
  const doc = reviseReference(level, terrain, true, slot);
  doc.title = name;
  if (id.startsWith('MADTRIX_') && doc.rails?.length) doc.rails = exposedGrinds(doc);
  if (!slot) {
    // The editor simplifies the line for hand editing. Keep the disc's bends, drops
    // and first heading for generated gate, opponent and respawn paths.
    // The route search found one clear corridor. Let the AI spread
    // across the grid plus a metre on each side. The usual 30 m carve
    // range would send opponents into the scenery on a city street.
    const width = generated ? (GATE_COUNT - 1) * GATE_SPACING + 2 : DEFAULT_KNOT_PROFILE.width;
    doc.course.knots = terrain.course.points.map(pos => ({ pos, ...DEFAULT_KNOT_PROFILE, width }));
    if (generated) doc.course.start = { pos: downhillGrid(doc) };
    else if (!doc.course.start) seatStart(doc);
    if (await source.pathExists(id + '/Skybox/Models.json'))
      doc.skybox = { source: { kind: 'level', level: id }, on: true };
  }
  signal.throwIfAborted();
  // Preserve each placement's baked colours, including the importer's
  // average for players that support one light per instance.
  const propLights: Record<string, { rgb: number[]; vertex?: string }> = {};
  if (!slot)
    terrain.instances?.forEach((row, index) => {
      const rgb = row.AmbentLightColour?.slice(0, 3);
      if (rgb?.length === 3 && rgb.every(Number.isFinite) && !row.LightColour1)
        propLights['reference-prop:' + index] = { rgb, vertex: row.VertexLighting };
    });
  return {
    doc,
    cutouts,
    scenery,
    patches: terrain.patches,
    propLights,
    fitLight: !slot && !terrain.light,
    read: (path: string) => source.readBytesOrNull(id + '/' + path),
  };
}

/** Mad Trix includes whole scenery models and even invisible supports
 * in Patches.json. Use the same alpha rule as the preview, once per tile. */
export async function splitDiscCutouts(
  patches: RawPatch[],
  level: string,
  image: (name: string) => Promise<Rgba | null>,
  signal: AbortSignal,
) {
  const masked = new Set<string>();
  const names = [...new Set(patches.flatMap(p => (p.TexturePath ? [p.TexturePath] : [])))];
  await mapLimit(names, READ_CONCURRENCY, async name => {
    signal.throwIfAborted();
    const pixels = await image(name);
    if (!pixels) return;
    const { kind } = analyzeTexturePixels(pixels.data, pixels.w, pixels.h);
    if (kind === 'clear' || kind === 'cutout') masked.add(name);
  });
  signal.throwIfAborted();
  return splitScenery(patches, level, masked);
}

function splitScenery(patches: RawPatch[], level: string, masked = new Set<string>(), routes?: V3[][]) {
  const scenery = new Set(downhillScenery(patches, routes));
  const pages = new Map<string, RawPatch[]>();
  const terrain = patches.filter(p => {
    if (!p.TexturePath || (!masked.has(p.TexturePath) && !scenery.has(p))) return true;
    const tile = resolveTerrainTexRef(level, p.TexturePath);
    const rows = pages.get(tile) ?? [];
    rows.push(p);
    pages.set(tile, rows);
    return false;
  });
  return { terrain, pages, scenery };
}

// Some imported racing lines start at the very back edge of the snow. Leave
// room for the boards and countdown camera when a full row fits farther in.
function seatStart(doc: QuadMeshDoc) {
  const { pos, fwd, side } = startFrame(doc.course);
  const seat = add(pos, mul(fwd, 7));
  const [back, middle, left, right] = surfaceSamplesAt(
    doc,
    [add(pos, mul(fwd, -2)), seat, add(seat, mul(side, -4)), add(seat, mul(side, 4))].map(
      ([x, y, z]) => [x, z, y] as const,
    ),
  );
  if (back && Math.abs(back.height - pos[1]) < 2) return;
  if (
    !middle ||
    !left ||
    !right ||
    Math.abs(middle.height - seat[1]) > 1 ||
    Math.abs(left.height - middle.height) > 0.5 ||
    Math.abs(right.height - middle.height) > 0.5
  )
    return;
  seat[1] = middle.height;
  doc.course.start = { pos: seat };
}

type DiscRead = (path: string) => Promise<Uint8Array | null>;

/** A non-branching one-track graph is a single recording split for streaming.
 * Traverse the links, not directory order. Leave adaptive stems to the Xbox
 * soundtrack instead of playing just the first four seconds on repeat. */
function recording(graph: ReferenceMusicGraph) {
  if (graph.Tracks !== 1 || !graph.Samples?.length) return;
  if (graph.Samples.length === 1) return graph.Samples;
  if (graph.Events || graph.Samples.length > 1024 || !graph.Nodes?.length) return;
  const seen = new Set<number>();
  const sequence = [];
  let next = 0;
  while (!seen.has(next)) {
    const node = graph.Nodes[next];
    if (!node || node.Index !== next || node.Links.length > 1) return;
    seen.add(next);
    if (node.Sample) {
      const sample = graph.Samples[node.Sample - 1];
      if (!sample) return;
      sequence.push(sample);
    }
    if (!node.Links.length) break;
    next = node.Links[0];
  }
  if (new Set(sequence).size === graph.Samples.length) return sequence;
}

/** Join PCM at its native rate before Web Audio resamples it. Scheduling each
 * chunk independently adds gaps and resampling transients at the boundaries. */
async function joinRecording(paths: string[], read: DiscRead, signal: AbortSignal) {
  let size = 0;
  const pieces = [];
  for (const path of paths) {
    signal.throwIfAborted();
    const bytes = await read(path);
    if (!bytes?.length) return;
    size += bytes.byteLength;
    if (size > 64 << 20) return;
    pieces.push(bytes);
  }
  signal.throwIfAborted();
  return joinPcm16Wav(pieces);
}

export async function discRaceMusic(read: DiscRead, signal: AbortSignal) {
  const index = async (path: string) => {
    signal.throwIfAborted();
    const bytes = await read('Audio/Music/' + path);
    if (bytes) return JSON.parse(new TextDecoder().decode(bytes));
  };
  const playlist: unknown = await index('playlist.json');
  if (!Array.isArray(playlist)) return;
  for (const song of playlist) {
    if (typeof song !== 'string' || !/^[\w-]+$/.test(song)) continue;
    const graph: ReferenceMusicGraph | undefined = await index(song + '/graph.json');
    const samples = graph && recording(graph);
    if (!samples?.every(s => /^[\w-]+\.wav$/i.test(s.Wav) && s.Seconds > 0)) continue;
    signal.throwIfAborted();
    const paths = samples.map(sample => 'Audio/Music/' + song + '/' + sample.Wav);
    const audio =
      paths.length === 1
        ? ((await read(paths[0].replace(/\.wav$/i, '.opus'))) ?? (await read(paths[0])))
        : await joinRecording(paths, read, signal);
    if (audio?.length) return audio;
  }
}

/** Decode the same light as the preview. On Tour can use over a hundred
 * source pages. The exporter samples those into Tricky's 8x8 tiles. */
export async function discRaceLightmaps(
  patches: RawPatch[],
  read: DiscRead,
  signal: AbortSignal,
): Promise<LightmapSet | undefined> {
  const ids = referenceLightmapIds(patches);
  if (!ids.length && !patches.some(p => p.LightColorPoints)) return;
  const maps: LightmapSet = new Map();
  await mapLimit(ids, READ_CONCURRENCY, async id => {
    signal.throwIfAborted();
    const bytes = await read('Lightmaps/' + String(id).padStart(4, '0') + '.png');
    if (!bytes) return;
    const image = await decodePng(bytes);
    if (image.w === LIGHTMAP_W && image.h === LIGHTMAP_W)
      maps.set(id, decodeReferenceLightmap(image.data, referenceLightmapEncoding(patches, id)));
  });
  signal.throwIfAborted();
  if (maps.size === ids.length) return maps;
}

/** When an imported scene has no directional rig, recover the light for
 * moving objects from the shaded and open parts of the actual run. The
 * Xbox interprets sun and ambient as half the authored light strengths.
 * Use one centre per patch so different atlas densities and unused texels
 * don't skew exposure. Only use snow and ice, never sky or building cards. */
export function trackSun(patches: RawPatch[], maps: LightmapSet): SunLight | undefined {
  const colors: V3[] = [];
  for (const patch of patches) {
    if (patch.SurfaceType !== 1 && patch.SurfaceType !== 5) continue;
    const tile = patch.LightMapPoint;
    const map = maps.get(patch.LightmapID ?? -1);
    const rgb =
      patch.LightColorPoints?.length === 16
        ? patchLightColor(patch.LightColorPoints, 0.5, 0.5)
        : map && tile && tile.length === 4
          ? sampleTileRGB(map.rgb, tile[0], tile[1], tile[2], tile[3], 0.5, 0.5)
          : undefined;
    if (rgb?.every(Number.isFinite) && Math.max(...rgb) > 0) colors.push(rgb);
  }
  if (!colors.length) return;
  const luminance = ([r, g, b]: V3) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  colors.sort((a, b) => luminance(a) - luminance(b));
  function band(min: number, max: number) {
    const sample = colors.slice(Math.floor(min * colors.length), Math.ceil(max * colors.length));
    const mean = mul(sample.reduce(add), 1 / sample.length);
    const peak = Math.max(...mean);
    const tint =
      '#' +
      mean
        .map(c =>
          Math.round((255 * c) / peak)
            .toString(16)
            .padStart(2, '0'),
        )
        .join('');
    return { peak, tint };
  }
  const sky = band(0.05, 0.25);
  const sun = band(0.65, 0.9);
  return {
    ...DEFAULT_SUN,
    skyTint: sky.tint,
    ambient: Math.max(0.45, Math.min(1, 1.5 * sky.peak)),
    sunTint: sun.tint,
    sun: 2 * sun.peak,
  };
}

/** A revised course normally keeps its disc props. A Snowknife remodel can own
 * an additional, named page and replacement geometry. Send only these static
 * models and their associated collision meshes to the local converter. */
export async function referenceFiles(
  props: PropsPayload,
  texture: (name: string) => Promise<Uint8Array>,
): Promise<ExportFile[]> {
  const lights = props.instances.map(({ i, m, n, la, lk }) => ({ i, m, n, la, lk }));
  const files = [textFile('ReferenceLighting.json', JSON.stringify(lights))];
  const pages = props.materials.filter(
    m =>
      m.tex &&
      !m.frames?.length &&
      !/^\d{4}\.png$/i.test(m.tex) &&
      /^[a-z0-9_][a-z0-9_-]*\.png$/i.test(m.tex) &&
      Number.isSafeInteger(m.id) &&
      m.id >= 0,
  );
  const ids = new Set(pages.map(page => page.id));
  const models = props.models.filter(
    model =>
      !model.rotation &&
      !model.animation &&
      model.subs.some(s => ids.has(s.mat)) &&
      model.subs.every(s => s.nor && s.piece === undefined && s.object === undefined),
  );
  if (!models.length) return files;
  const used = new Set(models.flatMap(model => model.subs.map(s => s.mat)));
  const materials = [];
  for (const page of pages) {
    if (!used.has(page.id)) continue;
    const path = 'reference/' + page.id + '.png';
    const bytes = await texture(page.tex!);
    // Textures can be backed by the editor's asset cache. Don't detach it.
    files.push({ path: 'Textures/' + path, bytes: bytes.slice() });
    materials.push({ id: page.id, path, mode: page.alphaMode ?? (page.blend ? 'blend' : 'opaque') });
  }
  const mids = new Set(models.map(model => model.id));
  const placements = props.instances.filter(row => mids.has(row.m)).map(({ i, n, m, cp }) => ({ i, n, m, cp }));
  const shapes = new Set(placements.flatMap(row => row.cp ?? []));
  const collision = props.collisionMeshes?.filter(mesh => shapes.has(mesh.id)) ?? [];
  files.push(textFile('ReferenceModels.json', JSON.stringify({ models, materials, placements, collision })));
  return files;
}
