import { canonicalDiscCourse, registerDiscCourseNames } from '../../core/reference/disc-courses';
import { registerCourseLayouts, type CourseLayout } from '../../core/reference/course-layout';

export const ISO_GAMES = [
  { id: 'tricky', name: 'SSX Tricky', system: 'PS2', support: 'Full support' },
  { id: 'tricky-gba', name: 'SSX Tricky (GBA)', system: 'GBA', support: '8 courses · Preliminary support' },
  { id: 'ssx', name: 'SSX', system: 'PS2', support: 'Partial support' },
  { id: 'ssx3', name: 'SSX 3', system: 'PS2', support: 'Preliminary support' },
  { id: 'ssx3-beta', name: 'SSX 3 Beta', system: 'PS2', support: 'July 2003 preview · Preliminary support' },
  { id: 'ontour', name: 'SSX On Tour', system: 'PS2', support: 'Preliminary support' },
  { id: 'avalanche', name: '1080° Avalanche', system: 'GameCube', support: '25 course layouts · Preliminary support' },
  { id: 'madtrix', name: 'Jonny Moseley Mad Trix', system: 'PS2', support: '11 courses · Preliminary support' },
  { id: 'sled-storm', name: 'Sled Storm', system: 'PS2', support: '7 courses · Scenery, collision, sky and audio' },
] as const;

export type IsoGame = (typeof ISO_GAMES)[number]['id'];
export interface SavedIsoDisc {
  game: IsoGame;
  file: File;
  courses: string[];
  names?: Record<string, string>;
  layouts?: Record<string, CourseLayout>;
}

export function isoGameForCourse(course: string): IsoGame {
  if (/^SSXGBA_/i.test(course)) return 'tricky-gba';
  if (/^MADTRIX_/i.test(course)) return 'madtrix';
  if (/^SLEDSTORM_/i.test(course)) return 'sled-storm';
  if (/^AVALANCHE_/i.test(course)) return 'avalanche';
  if (/^SSX_/i.test(course)) return 'ssx';
  if (/^SSX3B_/i.test(course)) return 'ssx3-beta';
  if (/^SSX3_/i.test(course)) return 'ssx3';
  if (/^SSXOT_/i.test(course)) return 'ontour';
  return 'tricky';
}

/** Disc blobs stay in their own store so restoring a source never changes the extracted-map cache. */
function openDiscs(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('slopesmith-local-isos', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('discs', { keyPath: 'game' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Browser storage is unavailable.'));
  });
}

export async function savedIsoDiscs(): Promise<SavedIsoDisc[]> {
  const db = await openDiscs();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('discs').objectStore('discs').getAll();
      request.onsuccess = () => {
        const discs = request.result as SavedIsoDisc[];
        for (const disc of discs) {
          // Saved source inventories predate namespaced Tricky IDs. Extract new maps under the new IDs,
          // while the separate map cache and saved projects retain their original keys.
          if (disc.game === 'tricky') {
            disc.courses = disc.courses.map(canonicalDiscCourse);
            if (disc.names)
              disc.names = Object.fromEntries(
                Object.entries(disc.names).map(([id, title]) => [canonicalDiscCourse(id), title]),
              );
            if (disc.layouts)
              disc.layouts = Object.fromEntries(
                Object.entries(disc.layouts).map(([id, layout]) => [canonicalDiscCourse(id), layout]),
              );
          }
          registerDiscCourseNames(disc.names);
          registerCourseLayouts(disc.layouts);
        }
        resolve(discs);
      };
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

async function writeDiscs(run: (store: IDBObjectStore) => void, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const db = await openDiscs();
  try {
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('discs', 'readwrite');
      const abort = () => transaction.abort();
      const finish = () => signal?.removeEventListener('abort', abort);
      signal?.addEventListener('abort', abort, { once: true });
      transaction.oncomplete = () => {
        finish();
        resolve();
      };
      transaction.onerror = transaction.onabort = () => {
        finish();
        reject(
          signal?.aborted
            ? signal.reason
            : (transaction.error ?? new Error('The ISO could not be saved in this browser.')),
        );
      };
      try {
        run(transaction.objectStore('discs'));
      } catch (error) {
        transaction.abort();
        finish();
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

export async function saveIsoDisc(disc: SavedIsoDisc, signal?: AbortSignal): Promise<void> {
  await writeDiscs(store => store.put(disc), signal);
  void navigator.storage?.persist?.().catch(() => {});
}

export const clearSavedIsoDiscs = (): Promise<void> => writeDiscs(store => store.clear());
export const removeSavedIsoDisc = (game: IsoGame): Promise<void> => writeDiscs(store => store.delete(game));
