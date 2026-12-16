import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Client builds never expose a generated game binary. Keep this allowlist
// independent from the prepared manifest even for locally built packages.
export const clientBuildFiles = JSON.parse(
  readFileSync(new URL('./builder.json', import.meta.url), 'utf8'),
) as string[];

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
    const { protocol, files, executable, assets, translation } = JSON.parse(readFileSync(path, 'utf8'));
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
