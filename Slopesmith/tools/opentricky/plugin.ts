/** Local development server only. Never accept client paths, command-line options or game data. */
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { webFiles } from './web/files';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import type { EditDoc } from '../../src/core/doc/doc-edit';
import { behindProxy, requiresAccounts } from '../../src/server/accounts/policy';
import { withProjectAssets } from '../../src/server/project-assets';
import { openProject } from '../../src/server/projects';
import { exportLevel } from '../../src/server/routes/export';

const local = new Set(['localhost', '127.0.0.1', '::1', '::ffff:127.0.0.1']);
const builder = fileURLToPath(new URL('./build.py', import.meta.url));

async function compile(source: string, output: string) {
  const proc = spawn(process.env.OPENTRICKY_PYTHON || 'python', ['-B', '-u', '-X', 'utf8', builder, source, output], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let message = '';
  const log = (chunk: Buffer) => {
    message = (message + chunk.toString()).slice(-2000);
    process.stdout.write(chunk);
  };
  proc.stdout.on('data', log);
  proc.stderr.on('data', log);
  await new Promise<void>((resolve, reject) => {
    proc.once('error', reject);
    proc.once('close', code => (code === 0 ? resolve() : reject(new Error(message || 'OpenTricky export failed'))));
  });
}

const site = (folder: string) =>
  fileURLToPath(new URL('../../../temp/opentricky-web/' + folder + '/', import.meta.url));
const mime: Record<string, string> = {
  mjs: 'text/javascript',
  js: 'text/javascript',
  wasm: 'application/wasm',
  json: 'application/json',
  zip: 'application/zip',
  whl: 'application/octet-stream',
  pack: 'application/octet-stream',
  txt: 'text/plain; charset=utf-8',
};

export function openTrickyPlugin(apiHost: string): Plugin {
  const enabled = local.has(apiHost) && !requiresAccounts() && !behindProxy();
  const webDir = site(process.env.OPENTRICKY_PREBUILT === '1' ? 'site' : 'client');
  const files = enabled ? webFiles(webDir) : new Set<string>();
  const clientBuild = files.has('setup.worker.mjs');
  if (files.size && !clientBuild && process.env.OPENTRICKY_PREBUILT !== '1') files.clear();
  let busy = false;
  return {
    name: 'slopesmith-local-opentricky',
    apply: 'serve',
    config() {
      return {
        define: {
          'import.meta.env.LOCAL_OPENTRICKY': enabled,
          'import.meta.env.OPENTRICKY_WEB': !!files.size,
          'import.meta.env.OPENTRICKY_SETUP': clientBuild,
        },
        ...(files.size && {
          server: {
            headers: {
              'Cross-Origin-Opener-Policy': 'same-origin',
              'Cross-Origin-Embedder-Policy': 'require-corp',
            },
          },
        }),
      };
    },
    configResolved(config) {
      // Never expose build artifacts through Vite's general filesystem handler.
      config.server.fs.deny.push('**/temp/opentricky-web/**');
    },
    configureServer(server) {
      // Strictly read-only. No request bodies, disc data or project identifiers
      // are needed by the private browser runtime.
      server.middlewares.use('/__opentricky/web', async (req, res) => {
        const name = req.url?.slice(1) ?? '';
        const site = req.headers['sec-fetch-site'];
        if (
          !files.has(name) ||
          !local.has(req.socket.remoteAddress ?? '') ||
          req.method !== 'GET' ||
          (site && site !== 'same-origin' && site !== 'none') ||
          !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host ?? '') ||
          requiresAccounts() ||
          behindProxy()
        ) {
          res.writeHead(404).end();
          return;
        }
        try {
          const path = join(webDir, name);
          const size = (await stat(path)).size;
          res.writeHead(200, {
            'Content-Type': mime[name.split('.').pop() ?? ''],
            'Content-Length': size,
            // Vite's own header middleware runs later. Module workers also require
            // the isolation headers when their owner uses shared WebAssembly memory.
            'Cross-Origin-Embedder-Policy': 'require-corp',
            'Cross-Origin-Resource-Policy': 'same-origin',
            'Cache-Control': 'private, no-cache',
            'X-Content-Type-Options': 'nosniff',
          });
          await pipeline(createReadStream(path), res);
        } catch {
          if (!res.headersSent) res.writeHead(404).end();
          else res.destroy();
        }
      });
      server.middlewares.use('/__opentricky', async (req, res) => {
        const host = req.headers.host ?? '';
        if (
          !local.has(apiHost) ||
          !local.has(req.socket.remoteAddress ?? '') ||
          requiresAccounts() ||
          behindProxy() ||
          req.method !== 'POST' ||
          !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) ||
          req.headers.origin !== 'http://' + host ||
          req.headers['x-slopesmith-export'] !== 'opentricky'
        ) {
          res.writeHead(403).end('Local Slopesmith editor required.');
          return;
        }
        const match = /^\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\/(\d+)$/.exec(req.url ?? '');
        if (!match) {
          res.writeHead(400).end('Invalid project or revision.');
          return;
        }
        if (busy) {
          res.writeHead(409).end('An OpenTricky export is already running.');
          return;
        }
        busy = true;
        let temp: string | undefined;
        try {
          const snapshot = await openProject(match[1]);
          if (snapshot.project.revision !== Number(match[2])) {
            res.writeHead(409).end('The saved revision changed. Please export again.');
            return;
          }
          temp = await mkdtemp(join(tmpdir(), 'slopesmith-ot-'));
          const source = join(temp, 'source');
          const output = join(temp, 'map.zip');
          await withProjectAssets(snapshot, () =>
            exportLevel(snapshot.document as unknown as EditDoc, {
              outDir: source,
              lighting: true,
              aiPaths: true,
              projectId: snapshot.project.id,
            }),
          );
          if (res.destroyed) return;
          await compile(source, output);
          if (res.destroyed) return;
          res.writeHead(200, {
            'Content-Type': 'application/zip',
            'Content-Length': (await stat(output)).size,
            'Cache-Control': 'no-store',
          });
          await pipeline(createReadStream(output), res);
        } catch (e) {
          if (!res.headersSent && !res.destroyed)
            res
              .writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
              .end(e instanceof Error ? e.message : String(e));
        } finally {
          busy = false;
          if (temp)
            await rm(temp, { recursive: true, force: true, maxRetries: 3 }).catch(e =>
              console.error('Temporary export cleanup failed', e),
            );
        }
      });
    },
  };
}
