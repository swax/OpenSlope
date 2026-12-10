import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { createServer } from 'vite';
import { startApiService } from '../src/server/main';
import { chromiumExecutable } from './browser-test-support';

const root = mkdtempSync(join(tmpdir(), 'slopesmith-sled-storm-'));
process.env.SLOPESMITH_WORKSPACE_ROOT = join(root, 'workspace');
process.env.SLOPESMITH_MAPS_ROOT = join(root, 'Maps');
const image = join(root, 'sled-storm.bin');
execFileSync(
  process.platform === 'win32' ? 'python' : 'python3',
  [
    '-c',
    [
      'import sys; from pathlib import Path; sys.path.insert(0, sys.argv[1])',
      'from sled_storm_import_test import sled_disc',
      'Path(sys.argv[2]).write_bytes(sled_disc())',
    ].join('\n'),
    resolve('../Native/tests'),
    image,
  ],
  { windowsHide: true },
);

const api = await startApiService({ host: '127.0.0.1', port: 0 });
const vite = await createServer({
  root: process.cwd(),
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, proxy: { '/api': { target: api.url, ws: true } } },
});
let browser: Browser | undefined;
try {
  await vite.listen();
  const origin = vite.resolvedUrls!.local[0].replace(/\/$/, '');
  browser = await chromium.launch({
    executablePath: chromiumExecutable(),
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  await page.goto(`${origin}/isos`);
  await page.locator('#public-iso').setInputFiles(image);
  await page.locator('.public-iso-status').filter({ hasText: 'sled-storm.bin · 1 map found' }).waitFor();
  const game = page.getByRole('button', { name: 'Sled Storm', exact: true });
  assert.equal(await game.getAttribute('aria-pressed'), 'true');
  const cedar = page.locator('.public-iso-map[data-course="SLEDSTORM_TRACK01"]');
  const play = cedar.getByRole('link', { name: 'Play Cedar Canyon', exact: true });
  await cedar.getByRole('button', { name: 'Load local Cedar Canyon', exact: true }).click();
  await play.waitFor();
  assert(await cedar.getByRole('link', { name: 'Inspect Cedar Canyon', exact: true }).isVisible());
  await page.reload();
  const visualFiles = await page.evaluate(
    async ([modulePath, course]) => {
      const { readCachedCourse } = await import(/* @vite-ignore */ modulePath);
      const files: Map<string, Blob> = await readCachedCourse(course);
      const image = await createImageBitmap(files.get('textures/sled-storm-tile.png')!);
      const size = [image.width, image.height];
      image.close();
      return {
        size,
        hasScenery: [...files.keys()].some(path => /^meshes\/.+\.obj$/.test(path)),
        hasSky: files.has('skybox/textures/sled-backdrop-dome-morn.png'),
        hasHorizon: files.has('skybox/textures/sled-backdrop-horizon-hill.png'),
      };
    },
    ['/src/app/public/iso-cache.ts', 'SLEDSTORM_TRACK01'],
  );
  assert.deepEqual(visualFiles, { size: [4, 2], hasScenery: true, hasSky: true, hasHorizon: true });
  await game.click();
  await play.click();
  const ready = page.getByRole('button', { name: 'Play', exact: true });
  await ready.or(page.getByText('Could not finish loading', { exact: true })).waitFor({ timeout: 90_000 });
  assert(await ready.isVisible(), (await page.locator('#load-detail').textContent()) ?? 'Play did not open');
  await page.evaluate(async () => {
    const path = '/src/app/ride/session.ts';
    const { TestRide } = (await import(/* @vite-ignore */ path)) as typeof import('../src/app/ride/session');
    const start = TestRide.prototype.start;
    TestRide.prototype.start = function (...args) {
      Object.assign(window, { sledRideForTest: this });
      return start.apply(this, args);
    };
  });
  await ready.click();
  await page.getByRole('button', { name: 'Exit play', exact: true }).waitFor();
  const grounded = await page.evaluate(async () => {
    const ride = (window as typeof window & { sledRideForTest: import('../src/app/ride/session').TestRide })
      .sledRideForTest;
    let grounded = 0;
    for (let i = 0; i < 20; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      if (ride.state.grounded) grounded++;
    }
    return grounded;
  });
  assert(grounded > 8, 'The Sled Storm terrain supports the browser rider through spawn');
  console.log('Sled Storm BIN scan, textured scenery and sky, cache restoration and grounded riding passed.');
} finally {
  await browser?.close();
  await vite.close();
  await api.close();
}
