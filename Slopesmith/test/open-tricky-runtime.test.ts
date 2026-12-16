// tier: fast
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clientBuildFiles, webFiles } from '../tools/opentricky/web/files';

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
  const toolNames = [...clientBuildFiles, 'opentricky.mjs'];
  const allowed = [...files.slice(1), ...clientBuildFiles];
  const builder = {
    executable: config.executable,
    protocol: 2,
    translation: '4'.repeat(64),
    assets: Object.fromEntries(toolNames.map(n => [n, 'a'.repeat(64)])),
    files: [...allowed, 'unused.zip', 'default.xbe', 'recomp_0000.c', '../private.mjs'],
  };
  const probe = (edits: Partial<typeof builder> = {}) => {
    writeFileSync(manifest, JSON.stringify({ ...builder, ...edits }));
    return webFiles(root);
  };
  assert.equal(probe().size, 0, 'a partial browser toolchain stays hidden');
  for (const name of clientBuildFiles) writeFileSync(join(root, name), 'tools');
  assert.deepEqual(probe(), new Set(['manifest.json', ...allowed]));
  assert.equal(probe({ files: [...allowed, 'opentricky.wasm'] }).size, 0);
  assert.equal(probe({ files: allowed.filter(n => n !== 'host.pack') }).size, 0);
  assert.equal(probe({ translation: 'not a fingerprint' }).size, 0);
  assert.equal(probe({ assets: { ...builder.assets, 'sysroot.pack': 'bad' } }).size, 0);
  assert.equal(probe({ assets: { ...builder.assets, 'default.xbe': config.executable } }).size, 0);
  assert.equal(probe({ files: allowed.map(n => (n.startsWith('numpy-') ? 'numpy-../x.whl' : n)) }).size, 0);
  console.log('OpenTricky runtime discovery and file permissions OK');
} finally {
  rmSync(root, { recursive: true, force: true });
}
