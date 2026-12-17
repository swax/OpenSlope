/** Check the staged files again after copying dist, before signing any inventory. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clientSnapshot } from './snapshot';

const [dist, revision] = process.argv.slice(2);
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: fileURLToPath(new URL('../../../', import.meta.url)), encoding: 'utf8' });
if (revision !== git('rev-parse', 'HEAD').trim()) throw new Error('Release revision must match the source checkout.');
const pin = git('rev-parse', 'HEAD:Slopesmith/OpenTricky').trim();
const versions = git('show', 'HEAD:Slopesmith/tools/opentricky/web/versions.json').replaceAll('\r\n', '\n');
const expected = createHash('sha256')
  .update(pin + '\n' + versions)
  .digest('hex');
const root = join(dist, '__opentricky');
const web = join(root, 'web');
const bundle = await clientSnapshot(web);
if ((await readdir(root)).length !== 1 || (await readdir(web)).length !== bundle.size) {
  throw new Error('Unexpected files in the OpenTricky release directory.');
}
const manifest = JSON.parse(bundle.get('manifest.json')!.toString());
if (manifest.slopesmith !== revision || manifest.sourceLock !== expected) {
  throw new Error('The packaged OpenTricky client must come from this release. Run npm run build:release.');
}
const converter = JSON.parse(versions).converter;
const notices = bundle.get('licenses.html')!.toString();
for (const required of [
  'GPL-3.0-only',
  'GNU GENERAL PUBLIC LICENSE',
  'compiler-notices.txt',
  'https://github.com/swax/OpenTricky/tree/' + pin,
  converter.repository.slice(0, -4) + '/tree/' + converter.commit,
  'https://github.com/swax/OpenSlope/tree/' + revision,
]) {
  if (!notices.includes(required)) throw new Error('Missing OpenTricky license or source reference: ' + required);
}
if ((await readFile(join(dist, 'sw.js'), 'utf8')).includes('/__opentricky/')) {
  throw new Error('OpenTricky tools must stay out of the offline shell.');
}
console.log('Verified OpenTricky release', pin, bundle.size, 'files');
