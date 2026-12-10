import { discCourseName, normalizeMapDisplayName } from './disc-courses';
import { splitMapSource, type MapSource } from './map-source';
import { parseAssetVersion } from './asset-version';
export { normalizeMapDisplayName } from './disc-courses';

export const TRICKY_CUSTOM_GAME = 'ssx-tricky-custom';

/** Stable source identities shared by map catalogues and their Game → Map pickers. */
const GAME_LABELS: Readonly<Record<string, string>> = {
  slopesmith: 'Custom',
  ssx: 'SSX',
  'ssx-tricky': 'SSX Tricky',
  [TRICKY_CUSTOM_GAME]: 'SSX Tricky (Custom)',
  'ssx-tricky-gba': 'SSX Tricky (GBA)',
  'ssx-3': 'SSX 3',
  'ssx-3-beta': 'SSX 3 Beta',
  'ssx-on-tour': 'SSX On Tour',
  '1080-avalanche': '1080° Avalanche',
  'jonny-moseley-mad-trix': 'Jonny Moseley Mad Trix',
  'sled-storm': 'Sled Storm',
  unknown: 'Unknown',
};

const TRICKY_COURSES = new Set([
  'ALASKA',
  'ALOHA',
  'ELYSIUM',
  'GARI',
  'MEGAPLE',
  'MERQUER',
  'MESA',
  'PIPE',
  'SMOKEMTN',
  'SNOW',
  'TRICK',
  'UNTRACK',
]);

export function normalizeMapGame(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().toLowerCase() : undefined;
}

export function mapGame(source: { name: string; game?: string; course?: string; origin?: string }): string {
  const version = parseAssetVersion(source.name);
  if (version) return version.game;
  if (source.origin === 'slopesmith' || ['Custom', '@models', '@import'].includes(source.name)) return 'slopesmith';
  const explicit = normalizeMapGame(source.game);
  if (explicit) return explicit;
  // Legacy folders retain known course identities. An arbitrary folder name never implies Tricky.
  for (const value of [source.course, source.name]) {
    const name = splitMapSource(value ?? '').name.toUpperCase();
    if (name.startsWith('SSXGBA_')) return 'ssx-tricky-gba';
    if (name.startsWith('SSXOT_')) return 'ssx-on-tour';
    if (name.startsWith('SSX3B_')) return 'ssx-3-beta';
    if (name.startsWith('SSX3_')) return 'ssx-3';
    if (name.startsWith('SSX_')) return 'ssx';
    if (name.startsWith('TRICKY_')) return 'ssx-tricky';
    if (name.startsWith('AVALANCHE_')) return '1080-avalanche';
    if (name.startsWith('MADTRIX_')) return 'jonny-moseley-mad-trix';
    if (name.startsWith('SLEDSTORM_')) return 'sled-storm';
    if (TRICKY_COURSES.has(name)) return 'ssx-tricky';
  }
  return 'unknown';
}

export const mapGameLabel = (game: string): string => (Object.hasOwn(GAME_LABELS, game) ? GAME_LABELS[game] : game);

/** Catalogue grouping is independent of the game and slot used by asset identities. */
export function mapCatalogueGame(source: MapSourceChoice): string {
  const game = mapGame(source);
  return game === 'ssx-tricky' && source.variant === 'mod' ? TRICKY_CUSTOM_GAME : game;
}

/** Prefer source metadata, retaining legacy labels and stable folder IDs. */
export function mapDisplayName(source: MapSourceChoice): string {
  const version = parseAssetVersion(source.name);
  if (version) return mapDisplayName({ ...source, name: version.map, game: version.game });
  const game = mapGame(source);
  if (game === 'slopesmith') return splitMapSource(source.name).name;
  const imported = normalizeMapDisplayName(source.displayName);
  if (imported) return imported;
  for (const course of [source.course, source.name]) {
    if (!course) continue;
    const name = splitMapSource(course).name;
    const title = discCourseName(name);
    if (title === name) continue;
    const prefix = `${mapGameLabel(game)} · `;
    return title.startsWith(prefix) ? title.slice(prefix.length) : title;
  }
  return splitMapSource(source.name).name;
}

const GAME_NAME_QUALIFIERS: Readonly<Record<string, readonly string[]>> = {
  ssx: ['SSX'],
  'ssx-tricky': ['SSX Tricky'],
  'ssx-tricky-gba': ['SSX Tricky (GBA)', 'SSX Tricky'],
  'ssx-3': ['SSX 3'],
  'ssx-3-beta': ['SSX 3 Beta', 'SSX 3'],
  'ssx-on-tour': ['SSX On Tour', 'On Tour'],
  '1080-avalanche': ['1080° Avalanche', '1080 Avalanche'],
  'jonny-moseley-mad-trix': ['Jonny Moseley Mad Trix', 'Mad Trix'],
  'sled-storm': ['Sled Storm'],
};

/** Use only when the game is already shown. Preserve layout/variant qualifiers and authored map names. */
export function mapNameInGame(source: MapSourceChoice, title = mapDisplayName(source)): string {
  const qualifiers = GAME_NAME_QUALIFIERS[mapGame(source)] ?? [];
  let result = title;
  let previous: string;
  do {
    previous = result;
    for (const game of qualifiers) {
      const prefix = `${game} · `;
      const suffix = ` (${game})`;
      if (result.toLowerCase().startsWith(prefix.toLowerCase())) result = result.slice(prefix.length);
      if (result.toLowerCase().endsWith(suffix.toLowerCase())) result = result.slice(0, -suffix.length);
    }
  } while (previous !== result);
  return result || title;
}

/** A mixed-game list needs one explicit owner, independently of its imported or legacy title spelling. */
export function mapLabelWithGame(source: MapSourceChoice, title?: string): string {
  const game = mapCatalogueGame(source);
  const name = mapNameInGame(source, title);
  return game === 'unknown' ? name : `${mapGameLabel(game)} · ${name}`;
}

export interface MapSourceChoice {
  name: string;
  source?: MapSource;
  displayName?: string;
  variant?: 'mod';
  game?: string;
  origin?: string;
  course?: string;
  label?: string;
}
