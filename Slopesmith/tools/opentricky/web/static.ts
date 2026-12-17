/** Build the release frontend or an isolated static preview. Neither reads a disc. */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';
import { clientSnapshot } from './snapshot';

const args = process.argv.slice(2);
const release = args.length === 1 && args[0] === '--release';
if (
  !release &&
  args.length &&
  (args.length !== 2 || args[0] !== '--preview' || !/^[1-9]\d{0,4}$/.test(args[1]) || Number(args[1]) > 65535)
) {
  throw new Error('Expected --release or --preview <local Slopesmith API port>.');
}
const app = fileURLToPath(new URL('../../../', import.meta.url));
const cache = join(app, '../temp/opentricky-web');
const input = join(cache, 'client');
const bundle = await clientSnapshot(input);

const outDir = release ? join(app, 'dist') : await mkdtemp(join(cache, 'static-'));
await build({
  root: app,
  define: {
    'import.meta.env.OPENTRICKY_WEB': true,
    'import.meta.env.OPENTRICKY_SETUP': true,
    'import.meta.env.OPENTRICKY_NOTICES': true,
    'import.meta.env.LOCAL_OPENTRICKY': false,
  },
  build: { outDir, emptyOutDir: release },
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
if (!release)
  await writeFile(
    join(outDir, '_headers'),
    ['/*', ...headerLines(isolation), '/__opentricky/web/*', ...headerLines(resourceHeaders), ''].join('\n'),
    { flag: 'wx' },
  );
// Only application pages get the shell. Serving index.html for a missing
// tool would turn a real 404 into a misleading compiler or Wasm decode error.
const pages = ['/maps', '/maps/', '/isos', '/isos/', '/editor', '/editor/*', '/play', '/play/*'];
if (!release)
  await writeFile(join(outDir, '_redirects'), pages.map(path => path + ' /index.html 200\n').join(''), { flag: 'wx' });
console.log(release ? 'Slopesmith release frontend' : 'Local static build', outDir);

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
