import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Client builds never expose a generated game binary. Keep this allowlist
// independent from the prepared manifest even for locally built packages.
export const clientBuildFiles = JSON.parse(
  readFileSync(new URL('./builder.json', import.meta.url), 'utf8'),
) as string[];

/** Match locked.py's gitlink + LF-normalized versions.json. The checkout
 * may be absent or have local edits, neither of which changes the pin. */
export function sourceLockDigest(): string {
  const entry = execFileSync('git', ['ls-files', '--stage', '--', 'OpenTricky'], {
    cwd: fileURLToPath(new URL('../../../', import.meta.url)),
    windowsHide: true,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const pin = /^160000 ([0-9a-f]{40}) 0\tOpenTricky$/.exec(entry.trimEnd());
  if (!pin) throw new Error('Expected the Slopesmith/OpenTricky submodule in the OpenSlope index');
  const lock = readFileSync(new URL('./versions.json', import.meta.url), 'utf8');
  return createHash('sha256')
    .update(pin[1] + '\n' + lock.replaceAll('\r\n', '\n'))
    .digest('hex');
}

/** Only accept a complete build. An interrupted preparation must
 * leave the normal editor and the desktop ZIP endpoint usable. */
export function webFiles(directory: string): Set<string> {
  const path = join(directory, 'manifest.json');
  if (!existsSync(path)) return new Set();
  const required = [
    'opentricky.mjs',
    'xiso.mjs',
    'course.mjs',
    'vertex.mjs',
    'webgl.mjs',
    'play.worker.mjs',
    'audio.worklet.mjs',
    'convert.worker.mjs',
    'fast.mjs',
    'converter.zip',
    'pyodide.mjs',
    'pyodide.asm.js',
    'pyodide.asm.wasm',
    'python_stdlib.zip',
    'pyodide-lock.json',
  ];
  try {
    const { protocol, files, executable, assets, translation, sourceLock } = JSON.parse(readFileSync(path, 'utf8'));
    // A deliberately local checkout has no stamp. A locked package must still
    // match after switching branches or pulling a dependency upgrade.
    if (sourceLock !== undefined && sourceLock !== sourceLockDigest()) return new Set();
    const sha = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
    if (!sha(executable) || !Array.isArray(files)) return new Set();
    if (protocol === 2) {
      if (!sha(translation) || files.includes('opentricky.wasm')) return new Set();
      const tools = [...clientBuildFiles, 'opentricky.mjs'];
      if (!tools.every(n => sha(assets?.[n])) || Object.keys(assets).length !== tools.length) return new Set();
      required.push(...clientBuildFiles);
    } else if (protocol === 1) {
      required.push('opentricky.wasm');
    } else return new Set();
    if (sourceLock !== undefined) required.push('licenses.html');
    const allowed = new Set(required);
    for (const pkg of ['numpy', 'pillow']) {
      const wheel = files.find(
        name => typeof name === 'string' && name.startsWith(pkg + '-') && /^[\w.-]+\.whl$/.test(name),
      );
      if (!wheel) return new Set();
      allowed.add(wheel);
    }
    for (const name of allowed) if (!files.includes(name) || !existsSync(join(directory, name))) return new Set();
    allowed.add('manifest.json');
    return allowed;
  } catch {
    return new Set();
  }
}
