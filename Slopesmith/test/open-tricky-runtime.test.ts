// tier: fast
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { clientSnapshot } from '../tools/opentricky/web/snapshot';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
  const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
  const lock = readFileSync(new URL('../tools/opentricky/web/versions.json', import.meta.url), 'utf8');
  const pins = JSON.parse(lock);
  assert.deepEqual(Object.keys(pins).sort(), ['converter', 'emsdk']);
  assert.match(pins.converter.commit, /^[a-f0-9]{40}$/);
  assert.match(pins.converter.repository, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\.git$/);
  const revision = execFileSync('git', ['rev-parse', '--verify', ':Slopesmith/OpenTricky'], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    encoding: 'utf8',
  }).trim();
  assert.match(revision, /^[a-f0-9]{40}$/);
  const sourceLock = sha(revision + '\n' + lock.replaceAll('\r\n', '\n'));
  const integrity = Object.fromEntries(allowed.map(name => [name, sha(readFileSync(join(root, name)))]));
  const assets = Object.fromEntries(toolNames.map(name => [name, integrity[name]]));
  const client = { ...builder, files: allowed, assets, integrity };
  writeFileSync(manifest, JSON.stringify(client));
  assert.ok(webFiles(root).size, 'explicit development builds are available locally');
  await assert.rejects(clientSnapshot(root), /Unpinned/);
  const oldPlayer = sha('0'.repeat(40) + '\n' + lock.replaceAll('\r\n', '\n'));
  writeFileSync(manifest, JSON.stringify({ ...client, sourceLock: oldPlayer }));
  assert.equal(webFiles(root).size, 0, 'a stale pin is hidden on the dev server too');
  await assert.rejects(clientSnapshot(root), /outdated/);
  writeFileSync(manifest, JSON.stringify({ ...client, sourceLock }));
  await assert.rejects(clientSnapshot(root), /Incomplete/, 'pinned builds require license notices');
  allowed.push('licenses.html');
  writeFileSync(join(root, 'licenses.html'), 'notices');
  integrity['licenses.html'] = sha('notices');
  writeFileSync(manifest, JSON.stringify({ ...client, sourceLock }));
  const output = await clientSnapshot(root);
  assert.deepEqual(new Set(output.keys()), new Set(['manifest.json', ...allowed]));
  assert.equal(output.has('opentricky.wasm'), false);
  writeFileSync(manifest, JSON.stringify({ ...client, sourceLock, files: [...allowed, 'unused.zip'] }));
  await assert.rejects(clientSnapshot(root), /Unrecognized/);
  writeFileSync(manifest, JSON.stringify({ ...client, sourceLock }));
  writeFileSync(join(root, 'play.worker.mjs'), 'stale');
  await assert.rejects(clientSnapshot(root), /changed OpenTricky tool/);
  console.log('OpenTricky runtime discovery, locked deployment and file permissions OK');
} finally {
  rmSync(root, { recursive: true, force: true });
}
