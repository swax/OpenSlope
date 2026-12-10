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
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${origin}/isos`);
  await page.locator('#public-iso').setInputFiles(image);
  await page.locator('.public-iso-status').filter({ hasText: 'sled-storm.bin · 1 map found' }).waitFor();
  const game = page.getByRole('button', { name: 'Sled Storm', exact: true });
  assert.equal(await game.getAttribute('aria-pressed'), 'true');
  const cedar = page.locator('.public-iso-map[data-course="SLEDSTORM_TRACK01"]');
  const play = cedar.getByRole('link', { name: 'Play Cedar Canyon', exact: true });
  const inspect = cedar.getByRole('link', { name: 'Inspect Cedar Canyon', exact: true });
  await cedar.getByRole('button', { name: 'Load local Cedar Canyon', exact: true }).click();
  await play.waitFor();
  assert(await inspect.isVisible());
  const overview = await context.newPage();
  await overview.addInitScript(async () => {
    const path = '/src/app/viewport/viewport.ts';
    const { Viewport } = (await import(/* @vite-ignore */ path)) as typeof import('../src/app/viewport/viewport');
    const setFog = Viewport.prototype.setReferenceFog;
    Viewport.prototype.setReferenceFog = function (fog) {
      setFog.call(this, fog);
      if (fog?.amount)
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const scene = Reflect.get(this, 'scene') as import('three').Scene;
            Object.assign(window, { sledOverviewHasFog: scene.fog !== null });
          }),
        );
    };
  });
  await overview.goto(new URL((await inspect.getAttribute('href'))!, origin).href);
  await overview.waitForFunction(() => typeof Reflect.get(window, 'sledOverviewHasFog') === 'boolean', undefined, {
    timeout: 30_000,
  });
  assert.equal(
    await overview.evaluate(() => Reflect.get(window, 'sledOverviewHasFog')),
    false,
    'Course fog stays off in the editor overview',
  );
  await overview.close();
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
        hasCollision: files.has('collision/sled-storm-scenery.obj'),
        hasFlare: files.has('textures/sled-storm-sun-flare.png'),
        hasAtmosphere: files.has('world.json'),
      };
    },
    ['/src/app/public/iso-cache.ts', 'SLEDSTORM_TRACK01'],
  );
  assert.deepEqual(visualFiles, {
    size: [4, 2],
    hasScenery: true,
    hasSky: true,
    hasHorizon: true,
    hasCollision: true,
    hasFlare: true,
    hasAtmosphere: true,
  });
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
  // Play creates the ride before the next viewport frame installs its atmosphere.
  await page.waitForFunction(() => {
    const ride = (window as typeof window & { sledRideForTest?: import('../src/app/ride/session').TestRide })
      .sledRideForTest;
    if (!ride) return false;
    const scene = (Reflect.get(ride, 'o') as { scene: import('three').Scene }).scene;
    if (!scene.fog) return false;
    const sun = scene.getObjectByName('sun-god-rays.sun') as
      import('three').Mesh<import('three').BufferGeometry, import('three').ShaderMaterial> | undefined;
    return sun?.material.uniforms.useSprite.value === true;
  });
  const run = await page.evaluate(() => {
    const ride = (window as typeof window & { sledRideForTest: import('../src/app/ride/session').TestRide })
      .sledRideForTest;
    const options = Reflect.get(ride, 'o') as {
      obstacles: import('../src/app/ride/obstacles').RideObstacleSource[];
      scene: import('three').Scene;
    };
    const ramp = options.obstacles.find(obstacle => obstacle.solid && obstacle.surface === 1);
    const model = Reflect.get(ride, 'model') as import('../src/app/ride/physics').RideModel;
    const terrainSupportsBoard = model.seatAtSpawn() && ride.state.groundKey === null;
    const index = ramp?.geometry?.index;
    const fog = options.scene.fog as import('three').Fog | null;
    const hasFog = fog?.near === 10 && fog.far === 500;
    if (!ramp?.geometry || !index)
      return { terrainSupportsBoard, triangles: 0, rampSupportsBoard: false, wallBlocks: false, hasFog };
    const pos = ramp.geometry.getAttribute('position');
    const [p, q, r, a, b, c] = Array.from({ length: 6 }, (_, i) =>
      ride.state.pos.clone().fromBufferAttribute(pos, index.getX(i)).applyMatrix4(ramp.matrixWorld),
    );
    const center = p.add(q).add(r).divideScalar(3);
    model.warpTo(center, ride.state.fwd, 0);
    const rampSupportsBoard = model.seatAtSpawn() && ride.state.groundKey === ramp.key;
    const normal = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
    const wall = a.add(b).add(c).divideScalar(3);
    const hit = model.castCameraObstacle(wall.clone().add(normal), wall.clone().sub(normal));
    return {
      terrainSupportsBoard,
      triangles: index.count / 3,
      rampSupportsBoard,
      wallBlocks: hit?.key === ramp.key,
      hasFog,
    };
  });
  assert(run.terrainSupportsBoard, 'The Sled Storm terrain supports the browser rider at spawn');
  assert.equal(run.triangles, 2, 'The imported ramp and wall reach the solid, rideable obstacle solver');
  assert(run.rampSupportsBoard, 'The board seats on the original ramp polygon');
  assert(run.wallBlocks, 'The wall intersects a solid obstacle ray');
  assert(run.hasFog, 'Play uses the fog distances from the BIN');
  console.log('Sled Storm BIN scan, scenery, atmosphere, collision and cache restoration passed.');
} finally {
  await browser?.close();
  await vite.close();
  await api.close();
}
