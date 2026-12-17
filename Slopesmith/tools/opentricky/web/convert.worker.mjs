import { loadPyodide } from './pyodide.mjs';
import { openDisc, verifyDisc } from './xiso.mjs';
import { compress, decompress, detailKey } from './fast.mjs';

const progress = message => globalThis.postMessage({ type: 'progress', message });
const start = performance.now();
async function resource(path) {
  const result = await fetch(new URL(path, import.meta.url));
  if (!result.ok) throw new Error('Could not download ' + path);
  return result;
}
function onBytes(fn) {
  return proxy => {
    const buffer = proxy.getBuffer('u8');
    try {
      return fn(buffer.data);
    } finally {
      buffer.release();
    }
  };
}
function asBlob(obj) {
  const buffer = obj.getBuffer('u8');
  try {
    return new Blob([buffer.data]);
  } finally {
    buffer.release();
    obj.destroy();
  }
}
const code = `
import sys
from pathlib import Path
sys.path.insert(0,'/converter')
import browser_io, refpack, refpack_c
# Install bounded byte primitives before the converter imports its codecs.
refpack.unpack = lambda buf: browser_io.unpack(buf).to_bytes()
refpack_c.compress = lambda buf: browser_io.pack(buf).to_bytes()
import detail
detail.key = browser_io.key
import play_export, nc_ltg, world, play_terrain
world.xb.patch_grids = play_terrain.memoize(world.xb.patch_grids, Path('/work'), browser_io.report)
nc_ltg._squares = world.light_touches_cell
import numpy as np
# Degenerate collision faces are filtered by nc_ssfgen.repair after parsing.
with np.errstate(invalid='ignore'):
    archive, hd = play_export.compile_map(Path('/map'), Path('/disc'), Path('/work'), browser_io.report,
                                          vertex_lighting=bool(browser_io.vertexLighting))
`;

async function startCompiler(iso) {
  const files = await openDisc(iso);
  const manifest = await (await resource('manifest.json')).json();
  await verifyDisc(files, manifest);
  globalThis.postMessage({ type: 'disc' });
  const [py, zip] = await Promise.all([
    loadPyodide({ indexURL: new URL('./', import.meta.url).href, packages: ['numpy', 'pillow'] }),
    resource('converter.zip').then(r => r.arrayBuffer()),
  ]);
  py.unpackArchive(zip, 'zip', { extractDir: '/converter' });
  py.registerJsModule('browser_io', {
    vertexLighting: manifest.vertexLighting === true,
    unpack: onBytes(decompress),
    pack: onBytes(compress),
    key: onBytes(detailKey),
    report: progress,
  });
  return { files, py };
}
let ready;
globalThis.onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') {
      progress('Checking your Xbox disc');
      ready = startCompiler(data.iso);
      await ready;
      return;
    }
    if (data.type !== 'build') return;
    const { files, py } = await ready;
    const fs = py.FS;
    for (const dir of ['/map', '/disc', '/work']) fs.mkdir(dir);
    const source = new Map();
    for (const { path, bytes } of data.files) {
      if (
        !(bytes instanceof Uint8Array) ||
        /[\\:\0]/.test(path) ||
        path.split('/').some(p => !p || p === '.' || p === '..') ||
        source.has(path)
      )
        throw new Error('Invalid editor export path');
      source.set(path, bytes);
      const filename = '/map/' + path;
      fs.mkdirTree(filename.slice(0, filename.lastIndexOf('/')));
      fs.writeFile(filename, bytes, { canOwn: true });
    }
    const json = path => (source.has(path) ? JSON.parse(new TextDecoder().decode(source.get(path))) : {});
    const slot = (json('ReferenceRevision.json').slot || 'GARI').toLowerCase();
    const sky = json('Skybox/Sky.json');
    const ring =
      sky.Source === 'custom'
        ? slot
        : (sky.Ring || sky.Level || slot)
            .toLowerCase()
            .replace(/^(?:server|local):/, '')
            .replace(/^tricky_/, '');
    for (const stem of new Set([slot, ring])) {
      if (!/^[a-z0-9]+$/.test(stem)) throw new Error('Invalid donor venue name');
      const file = files.get('data/models/' + stem + '.big');
      if (!file || file.size > 64 * 1024 * 1024) throw new Error('The Xbox disc is missing a valid ' + stem + '.big');
      fs.writeFile('/disc/' + stem + '.big', new Uint8Array(await file.arrayBuffer()), { canOwn: true });
    }
    source.clear();
    if (data.grids) {
      fs.writeFile('/work/previous.grids', new Uint8Array(await data.grids.arrayBuffer()), { canOwn: true });
    }
    py.runPython(code);
    const path = '/work/current.grids';
    const grids = fs.analyzePath(path).exists ? new Blob([fs.readFile(path)]) : undefined;
    const archive = asBlob(py.globals.get('archive'));
    const detail = asBlob(py.globals.get('hd'));
    globalThis.postMessage({ type: 'course', archive, detail, grids, elapsed: performance.now() - start });
  } catch (error) {
    const message = error.message || String(error);
    const trace = message.includes('Traceback (most recent call last)');
    if (trace) console.warn('OpenTricky conversion failed', message);
    globalThis.postMessage({ type: 'error', message: trace ? message.trim().split('\n').at(-1) : message });
  }
};
