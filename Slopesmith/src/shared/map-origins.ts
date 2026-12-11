import {
  joinMapPath as join,
  safeMapName as safeDataName,
  mapLimit,
  READ_CONCURRENCY,
  type MapDataSource,
} from './map-data';
import {
  MAP_ORIGIN_FILE,
  MAP_ORIGIN_SCHEMA,
  UNCLASSIFIED_EXPORT_REASON,
  UNMARKED_ORIGIN,
  normalizeMapOrigin,
  originSummary,
  type MapOriginRecord,
  type MapOriginSummary,
} from '../core/export/origin';
import { SLOPESMITH_EXPORT_MANIFEST, isSlopesmithExportManifest } from '../core/export/manifest';
import { normalizeMapDisplayName, normalizeMapGame } from '../core/reference/map-game';

/** Level folders under Maps/ that carry a Patches.json (extracted or Slopesmith-authored). */
export async function listLevels(io: MapDataSource): Promise<string[]> {
  // Offline import commands publish through a hidden sibling and rename only once their contract is complete.
  // Never advertise one of those staging folders if a long import writes Patches.json while the server is open.
  const dirs = (await io.listEntries(io.root))
    .filter(entry => entry.isDirectory && !entry.name.startsWith('.'))
    .map(entry => entry.name);
  const present = await mapLimit(dirs, READ_CONCURRENCY, name => io.pathExists(join(io.root, name, 'Patches.json')));
  return dirs.filter((_name, index) => present[index]).sort();
}

/**
 * What a map folder is, and whether it carries retail bytes (core/export/origin.ts).
 *
 * Three answers in falling order of authority. `Origin.json` is the folder saying so itself, written by
 * whichever tool produced it. Without one, a `Slopesmith.json` export manifest still identifies the folder as
 * authored, and its provenance block answers the second question — an export made before that block existed
 * says nothing, and is read as carrying retail data rather than as clean. With neither, the folder is an
 * extract: an unmarked directory in a Maps library got there by `snowknife import`, and the failure that
 * matters is describing retail bytes as authored, not describing an authored mountain as an extract until its
 * author re-exports it.
 *
 * Never throws. A folder that cannot be read at all reads as retail, which is the conservative direction.
 */
export async function readLevelOrigin(io: MapDataSource, name: string): Promise<MapOriginRecord> {
  return (await readLevelSource(io, name)).origin;
}

async function readLevelSource(
  io: MapDataSource,
  name: string,
): Promise<{ origin: MapOriginRecord; displayName?: string; variant?: 'mod' }> {
  const safe = safeDataName(name);
  const dir = join(io.root, safe);
  const [raw, imported] = await Promise.all([
    io.readJsonOr<unknown>(join(dir, MAP_ORIGIN_FILE), null),
    io.readJsonOr<{ Game?: unknown; DisplayName?: unknown; Variant?: unknown } | null>(join(dir, 'Import.json'), null),
  ]);
  const stated = normalizeMapOrigin(raw);
  const game = stated?.Game ?? normalizeMapGame(imported?.Game);
  const displayName = normalizeMapDisplayName(imported?.DisplayName);
  const source = (origin: MapOriginRecord) => ({
    origin,
    ...(displayName ? { displayName } : {}),
    ...(imported?.Variant === 'mod' ? { variant: 'mod' as const } : {}),
  });
  if (stated) return source({ ...stated, ...(game ? { Game: game } : {}) });

  const manifest = await io.readJsonOr<unknown>(join(dir, SLOPESMITH_EXPORT_MANIFEST), null);
  if (!isSlopesmithExportManifest(manifest)) return source({ ...UNMARKED_ORIGIN, ...(game ? { Game: game } : {}) });
  const provenance = manifest.provenance;
  const reasons = (provenance?.reasons ?? []).filter(reason => reason.startsWith('retail-'));
  // `retailDerived` absent is the legacy case, not a denial: the guard that computes it postdates these
  // folders, so there is no evidence either way and the conservative reading stands.
  const retailData = provenance ? provenance.retailDerived : true;
  return source({
    Schema: MAP_ORIGIN_SCHEMA,
    Origin: 'slopesmith',
    RetailData: retailData,
    Reasons: retailData ? (reasons.length ? reasons : [UNCLASSIFIED_EXPORT_REASON]) : [],
  });
}

/** Source summaries for the reference picker or an asset catalogue, with bounded concurrent metadata reads. */
export async function listLevelOrigins(io: MapDataSource, selected?: readonly string[]): Promise<MapOriginSummary[]> {
  const names = selected ?? (await listLevels(io));
  return mapLimit(names, READ_CONCURRENCY, async name => {
    const { origin, ...presentation } = await readLevelSource(io, name);
    return { ...originSummary(name, origin), ...presentation };
  });
}
