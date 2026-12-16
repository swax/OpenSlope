// tier: fast
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webFiles } from '../tools/opentricky/web/files';

const root = mkdtempSync(join(tmpdir(), 'slopesmith-test-runtime-'));
try {
  const manifest = join(root, 'manifest.json');
  assert.equal(webFiles(root).size, 0);
  writeFileSync(manifest, '{');
  assert.equal(webFiles(root).size, 0);
  const files = [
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
    'pillow-version.whl',
    'numpy-version.whl',
  ];
  const config = {
    executable: '3'.repeat(64),
    protocol: 1,
    files: [...files, 'unused.zip', '../private.mjs', 'default.xbe', 'other.whl'],
  };
  writeFileSync(manifest, JSON.stringify(config));
  assert.equal(webFiles(root).size, 0, 'partial installs leave the editor available');
  for (const name of [...files, 'unused.zip']) writeFileSync(join(root, name), 'fixture');
  assert.deepEqual(webFiles(root), new Set(['manifest.json', ...files]));
  writeFileSync(manifest, JSON.stringify({ ...config, protocol: 2 }));
  assert.equal(webFiles(root).size, 0);
  writeFileSync(manifest, JSON.stringify({ ...config, executable: 'bad' }));
  assert.equal(webFiles(root).size, 0);
  console.log('OpenTricky runtime discovery and file permissions OK');
} finally {
  rmSync(root, { recursive: true, force: true });
}
