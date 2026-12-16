import { mapLimit } from '../../shared/map-data';

/** The editor's document and provider responses are JSON data or file bytes.
 * Use the full unsaved values, without rounding coordinates or dropping IDs.
 * A missing hash makes this launch uncached, never a reason to refuse play. */
export async function fingerprint(input: unknown): Promise<string | undefined> {
  try {
    const raw = input instanceof Uint8Array;
    const bytes = raw ? input : new TextEncoder().encode(JSON.stringify(input));
    const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
    return (
      (raw ? 'file:' : 'json:') + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
    );
  } catch {
    return undefined;
  }
}

/** Save only small fingerprints and instructions for repeating each read.
 * A new project can use identical paths. The caller also keys by workspace,
 * project, converter, marker and the actual selected File. */
export class CourseInputs {
  private readonly checks: (() => Promise<boolean>)[] = [];
  private complete = true;

  readonly observe = async <T>(load: () => Promise<T>): Promise<T> => {
    try {
      const value = await load();
      const hash = await fingerprint(value);
      if (hash) this.checks.push(() => matches(load, hash));
      else this.complete = false;
      return value;
    } catch (error) {
      // An optional input may recover on the next export.
      this.complete = false;
      throw error;
    }
  };

  async current(signal: AbortSignal) {
    let valid = this.complete;
    await mapLimit(this.checks, 6, async read => {
      signal.throwIfAborted();
      if (valid && !(await read())) valid = false;
    });
    signal.throwIfAborted();
    return valid;
  }
}

async function matches(load: () => Promise<unknown>, hash: string) {
  try {
    return (await fingerprint(await load())) === hash;
  } catch {
    return false;
  }
}

export interface PreparedCourse {
  archive: Blob;
  detail: Blob;
  track?: Blob;
  grids?: Blob;
}

export interface CourseKey {
  scope: string;
  key: string;
  disc: File;
  sources: CourseInputs;
}

interface Entry extends CourseKey {
  course: PreparedCourse;
}

/** A single short-lived entry for the current tab. No disc data or map is
 * written to the game build cache. Publish only once the race actually loads. */
export class CourseCache {
  private last?: Entry;
  private timer?: ReturnType<typeof setTimeout>;

  remember(entry: Entry) {
    this.clear();
    this.last = entry;
    this.timer = setTimeout(() => this.clear(), 10 * 60 * 1000);
  }

  clear() {
    clearTimeout(this.timer);
    this.last = undefined;
  }

  /** Only the converter can check whether a previous set of grids is still exact. */
  grids(disc: File, scope?: string) {
    const last = this.last;
    return last && last.disc === disc && last.scope === scope ? last.course.grids : undefined;
  }

  async lookup(disc: File, key: string | undefined, signal: AbortSignal): Promise<Entry | undefined> {
    const last = this.last;
    if (!last) return;
    if (last.disc === disc && last.key === key && (await last.sources.current(signal)) && this.last === last)
      return last;
    if (this.last === last) this.clear();
  }
}
