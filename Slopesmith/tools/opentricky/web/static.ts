/** Build a separate static Slopesmith client with the in-browser compiler.
 * Only --preview starts a loopback server. Neither mode reads an ISO or writes to dist. */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';
import { webFiles } from './files';

const args = process.argv.slice(2);
if (
  args.length &&
  (args.length !== 2 || args[0] !== '--preview' || !/^[1-9]\d{0,4}$/.test(args[1]) || Number(args[1]) > 65535)
) {
  throw new Error('Optional argument --preview requires the local Slopesmith API port.');
}
const app = fileURLToPath(new URL('../../../', import.meta.url));
const cache = join(app, '../temp/opentricky-web');
const input = join(cache, 'client');
const allowed = webFiles(input);
if (!allowed.has('setup.worker.mjs') || allowed.has('opentricky.wasm')) {
  throw new Error('Run tools/opentricky/web/prepare.py with a client compiler package first.');
}

// Snapshot exactly the reviewed tool set. Never recursively copy a build directory.
// The developer's optional native build, private tests and discs may be beside it.
const config = await readFile(join(input, 'manifest.json'));
const manifest = JSON.parse(config.toString('utf8'));
const bundle = new Map([['manifest.json', config]]);
for (const name of allowed) {
  if (name === 'manifest.json') continue;
  const data = await readFile(join(input, name));
  const digest = createHash('sha256').update(data).digest('hex');
  if (manifest.integrity?.[name] !== digest || (manifest.assets[name] && manifest.assets[name] !== digest)) {
    throw new Error('Missing or changed OpenTricky tool. Run prepare.py again. File ' + name);
  }
  bundle.set(name, data);
}
if (manifest.files.length !== bundle.size - 1 || !manifest.files.every((name: string) => bundle.has(name))) {
  throw new Error('Unrecognized entries in the OpenTricky package.');
}

const outDir = await mkdtemp(join(cache, 'static-'));
await build({
  root: app,
  define: {
    'import.meta.env.OPENTRICKY_WEB': true,
    'import.meta.env.OPENTRICKY_SETUP': true,
    'import.meta.env.LOCAL_OPENTRICKY': false,
  },
  build: { outDir, emptyOutDir: false },
});
// Add lazy tools after the offline app shell. An editor visit must not fetch
// two compilers, Python and its packages until the user starts a local run.
const tools = join(outDir, '__opentricky/web');
await mkdir(tools, { recursive: true });
for (const [name, data] of bundle) await writeFile(join(tools, name), data, { flag: 'wx' });
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};
const resourceHeaders = {
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-cache, no-transform',
};
const headerLines = (headers: Record<string, string>) => Object.entries(headers).map(([k, v]) => `  ${k}: ${v}`);
await writeFile(
  join(outDir, '_headers'),
  ['/*', ...headerLines(isolation), '/__opentricky/web/*', ...headerLines(resourceHeaders), ''].join('\n'),
  { flag: 'wx' },
);
// Only application pages get the shell. Serving index.html for a missing
// tool would turn a real 404 into a misleading compiler or Wasm decode error.
const pages = ['/maps', '/maps/', '/isos', '/isos/', '/editor', '/editor/*', '/play', '/play/*'];
await writeFile(join(outDir, '_redirects'), pages.map(path => path + ' /index.html 200\n').join(''), { flag: 'wx' });
console.log('Local static build', outDir);

if (args[0] === '--preview') {
  const server = await preview({
    root: app,
    configFile: false,
    appType: 'mpa',
    build: { outDir },
    preview: {
      host: '127.0.0.1',
      cors: false,
      headers: isolation,
      proxy: { '/api': { target: 'http://127.0.0.1:' + args[1], ws: true } },
    },
    plugins: [
      {
        name: 'opentricky-local-preview',
        configurePreviewServer({ middlewares }) {
          middlewares.use((request, response, next) => {
            const path = request.url?.split('?')[0] ?? '';
            if (pages.some(page => (page.endsWith('*') ? path.startsWith(page.slice(0, -1)) : path === page)))
              request.url = '/index.html';
            if (path.startsWith('/__opentricky/web/')) {
              for (const [key, value] of Object.entries(resourceHeaders)) response.setHeader(key, value);
            }
            next();
          });
        },
      },
    ],
  });
  server.printUrls();
}
