/** Exercise the installed site's real Caddy directives and module worker without a game disc. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const root = resolve(process.argv[2] ?? '.');
const dist = join(root, 'dist');
const temp = await mkdtemp(join(tmpdir(), 'slopesmith-web-'));
const host = '127.0.0.1';
const tools = '/__opentricky/web/';
const caddy = process.env.CADDY || 'caddy';
const servers = [];
async function listen(name) {
  const server = createServer((req, res) => res.end(name + req.url));
  servers.push(server);
  server.listen(0, host);
  await once(server, 'listening');
  return host + ':' + server.address().port;
}

let proxy, browser;
try {
  const api = await listen('api');
  const relay = await listen('relay');
  const origin = 'http://' + (await listen('port'));
  await new Promise(resolve => servers.pop().close(resolve));
  const site = execFileSync(
    process.env.PYTHON ?? 'python',
    ['-B', '-c', "import release_manager as r;print(r.caddy_site(r.Path('.'), 'example.test'))"],
    { cwd: join(root, 'deploy'), encoding: 'utf8' },
  )
    .replace('example.test {', origin + ' {\n\tbind ' + host)
    .replaceAll('/opt/slopesmith/current/dist', JSON.stringify(dist.replaceAll('\\', '/')))
    .replaceAll('127.0.0.1:5180', api)
    .replaceAll('127.0.0.1:5181', relay);
  const config = join(temp, 'Caddyfile');
  await writeFile(
    config,
    '{\n\tadmin off\n\tauto_https off\n\tpersist_config off\n\tstorage file_system {\n\t\troot ' +
      JSON.stringify(temp.replaceAll('\\', '/')) +
      '\n\t}\n}\n\n' +
      site,
  );
  execFileSync(caddy, ['validate', '--config', config], { stdio: 'pipe', windowsHide: true });
  proxy = spawn(caddy, ['run', '--config', config], { stdio: 'inherit', windowsHide: true });
  const get = path => fetch(origin + path, { signal: AbortSignal.timeout(10000) });
  for (let tries = 0; ; tries++) {
    try {
      await (await get('/')).body.cancel();
      break;
    } catch (error) {
      if (tries >= 80 || proxy.exitCode !== null) throw error;
      await delay(100);
    }
  }
  for (const [path, target] of [
    ['/api/play/session', 'relay'],
    ['/api/auth/session', 'api'],
    ['/api/session', 'api'],
    ['/api/livekit/rtc', 'api'],
  ]) {
    assert.equal(await (await get(path)).text(), target + path);
  }
  function isolated(response) {
    assert.equal(response.status, 200, response.url);
    assert.equal(response.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.equal(response.headers.get('cross-origin-embedder-policy'), 'require-corp');
  }
  for (const path of ['/maps', '/play/example', '/editor/example', '/isos']) {
    const res = await get(path);
    isolated(res);
    assert.match(res.headers.get('cache-control'), /no-cache/);
    assert.equal(await res.text(), await readFile(join(dist, 'index.html'), 'utf8'));
  }
  const assets = await readdir(join(dist, 'assets'));
  const entry = assets.find(name => /^open-tricky-.*\.js$/.test(name));
  assert(entry, 'OpenTricky is absent from the compiled editor');
  const client = await get('/assets/' + entry);
  assert.match(client.headers.get('cache-control'), /immutable/);
  assert.match(await client.text(), /licenses\.html/);
  const manifest = await (await get(tools + 'manifest.json')).json();
  assert.equal(manifest.protocol, 2);
  for (const name of [
    'setup.worker.mjs',
    'pyodide.asm.js',
    'decoder.wasm',
    'host.pack',
    'licenses.html',
    'compiler-notices.txt',
  ]) {
    const res = await get(tools + name);
    isolated(res);
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(res.headers.get('cache-control'), 'no-cache, no-transform');
    if (name.endsWith('js')) assert.match(res.headers.get('content-type'), /javascript/);
    if (name.endsWith('.wasm')) assert.equal(res.headers.get('content-type'), 'application/wasm');
    if (name.endsWith('.pack')) assert.equal(res.headers.get('content-encoding'), null);
    const hash = createHash('sha256')
      .update(new Uint8Array(await res.arrayBuffer()))
      .digest('hex');
    assert.equal(hash, manifest.integrity[name], name);
  }
  for (const path of ['opentricky.wasm', 'missing.mjs', 'default.xbe'])
    assert.equal((await get(tools + path)).status, 404);
  browser = await chromium.launch({ executablePath: process.env.SLOPESMITH_CHROMIUM });
  const page = await browser.newPage();
  const requested = [];
  page.on('request', req => {
    if (req.url().startsWith(origin + tools)) requested.push(req.url());
  });
  await page.goto(origin + '/maps');
  assert.deepEqual(requested, [], 'the app shell must not eagerly download the compiler');
  assert(await page.evaluate(() => globalThis.crossOriginIsolated && typeof SharedArrayBuffer === 'function'));
  const reply = await page.evaluate(
    base =>
      new Promise((resolve, reject) => {
        const worker = new globalThis.Worker(base + 'setup.worker.mjs', { type: 'module' });
        const timeout = setTimeout(() => reject(new Error('Setup worker timed out')), 15000);
        worker.onerror = e => reject(new Error(e.message || 'Worker failed to load'));
        worker.onmessage = ({ data }) => {
          clearTimeout(timeout);
          worker.terminate();
          resolve(data);
        };
        worker.postMessage({ type: 'init', iso: new Blob([]) });
      }),
    tools,
  );
  assert.equal(reply.type, 'error');
  assert.match(reply.message, /Invalid Xbox disc image/);
  console.log('OpenTricky Caddy smoke passed with isolated Chromium, setup worker, notices and API routing.');
} finally {
  await browser?.close();
  if (proxy && proxy.exitCode === null && proxy.pid) {
    const stopped = once(proxy, 'exit');
    proxy.kill();
    await stopped;
  }
  for (const server of servers) server.close();
  await rm(temp, { recursive: true, force: true });
}
