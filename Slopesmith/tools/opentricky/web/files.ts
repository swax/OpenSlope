import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Only accept a complete private build. An interrupted preparation must
 * leave the normal editor and the desktop ZIP endpoint usable. */
export function webFiles(directory: string): Set<string> {
  const path = join(directory, 'manifest.json');
  if (!existsSync(path)) return new Set();
  const required = [
    'opentricky.wasm',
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
    const { protocol, files, executable } = JSON.parse(readFileSync(path, 'utf8'));
    if (protocol !== 1 || !/^[a-f0-9]{64}$/.test(executable) || !Array.isArray(files)) return new Set();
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
