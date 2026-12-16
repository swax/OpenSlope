import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sourceLockDigest, webFiles } from './files';

/** Collect only the approved, verified browser files before writing a static site.
 * A manual development build or an old revision must never reach deployment. */
export async function clientSnapshot(input: string) {
  const allowed = webFiles(input);
  if (!allowed.has('setup.worker.mjs') || allowed.has('opentricky.wasm')) {
    throw new Error('Incomplete or outdated OpenTricky client. Run npm run build:opentricky.');
  }

  // Snapshot exactly the reviewed tool set. Never recursively copy a build directory.
  // The developer's optional native build, private tests and discs may be beside it.
  const config = await readFile(join(input, 'manifest.json'));
  const manifest = JSON.parse(config.toString('utf8'));
  if (manifest.sourceLock !== sourceLockDigest()) {
    throw new Error('Unpinned or outdated OpenTricky client. Run npm run build:opentricky.');
  }
  const bundle = new Map([['manifest.json', config]]);
  for (const name of allowed) {
    if (name === 'manifest.json') continue;
    const data = await readFile(join(input, name));
    const digest = createHash('sha256').update(data).digest('hex');
    if (manifest.integrity?.[name] !== digest || (manifest.assets[name] && manifest.assets[name] !== digest)) {
      throw new Error('Missing or changed OpenTricky tool. Run npm run build:opentricky. File ' + name);
    }
    bundle.set(name, data);
  }
  if (manifest.files.length !== bundle.size - 1 || !manifest.files.every((name: string) => bundle.has(name))) {
    throw new Error('Unrecognized entries in the OpenTricky package.');
  }
  return bundle;
}
