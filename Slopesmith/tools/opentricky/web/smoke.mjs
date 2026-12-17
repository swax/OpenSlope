// Optional end-to-end check with your local editor, runtime and Xbox disc.
// Keep the ISO, workspace, generated game and screenshots out of the test tree.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { compareCourse, observeCourse } from './parity.mjs';

const [address, image, desktopZip] = process.argv.slice(2);
if (!address || !image) throw new Error('Pass a local /editor/ URL and the path to your USA Xbox ISO.');
const url = new URL(address);
if (
  !['http:', 'https:'].includes(url.protocol) ||
  !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
  !url.pathname.startsWith('/editor/')
)
  throw new Error('This test only accepts a loopback editor URL.');

const browser = await chromium.launch({
  executablePath: process.env.OPENTRICKY_CHROME || chromium.executablePath(),
  headless: true,
  args: ['--enable-gpu', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])],
});
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 850 }, serviceWorkers: 'block' });
  const unexpected = [];
  const errors = [];
  const requested = [];
  const builds = [];
  let reused = 0;
  page.on('response', res => {
    if (new URL(res.url()).pathname.startsWith('/__opentricky/web/') && !res.ok()) {
      unexpected.push([res.status(), new URL(res.url()).pathname]);
    }
  });
  await page.context().route('**/*', route => {
    const request = route.request();
    const target = new URL(request.url());
    if (target.pathname.startsWith('/__opentricky/web/')) requested.push(target.pathname.split('/').at(-1));
    if (
      target.pathname.endsWith('/opentricky.wasm') ||
      (/^https?:$/.test(target.protocol) && target.origin !== url.origin) ||
      (target.pathname.startsWith('/__opentricky/') && request.method() !== 'GET')
    ) {
      unexpected.push([request.method(), target.origin, target.pathname]);
      return route.abort();
    }
    return route.continue();
  });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.text() === 'OpenTricky course reused') reused++;
    if (message.text().startsWith('HD:')) console.log(message.text());
    if (message.text().startsWith('OpenTricky local build ')) builds.push(message.text().split(' ')[3]);
  });
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 120000 });
  assert.ok(
    await page.evaluate(() => globalThis.crossOriginIsolated),
    'Start the local dev server after installing the runtime.',
  );
  await page.locator('#load-status').waitFor({ state: 'attached', timeout: 60000 });
  await page.locator('#load-status.show').waitFor({ state: 'detached', timeout: 600000 });
  await page.keyboard.press('7');
  const play = page.getByText('▶ Play in OpenTricky', { exact: true }).first();
  const panel = page.locator('.sp-ot');
  const file = panel.locator('input[type=file]');
  const start = panel.getByRole('button', { name: 'Start race', exact: true });
  const running = page.locator('.sp-ot.running');
  const error = page.locator('.sp-ot-progress.error');
  const gameWorkers = () => page.workers().filter(w => w.url().includes('/__opentricky/web/'));
  async function verifyClosed() {
    await panel.waitFor({ state: 'detached' });
    const timeout = Date.now() + 5000;
    while (gameWorkers().length && Date.now() < timeout) await page.waitForTimeout(100);
    assert.deepEqual(
      gameWorkers().map(w => w.url()),
      [],
      'OpenTricky workers still active',
    );
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
  }

  await play.click();
  assert.ok(await start.isDisabled());
  await file.setInputFiles({ name: 'invalid.iso', mimeType: 'application/octet-stream', buffer: Buffer.alloc(4096) });
  await start.click();
  await error.waitFor();
  assert.match(await error.innerText(), /Xbox/);
  await file.setInputFiles(resolve(image));
  await panel.getByRole('button', { name: 'Try again' }).click();
  await panel.getByText('Building OpenTricky on this device', { exact: true }).or(error).waitFor({ timeout: 90000 });
  if (await error.isVisible()) throw new Error(await error.innerText());
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await verifyClosed();

  const clear = panel.getByRole('button', { name: 'Clear build' });
  const waitForRace = async timeout => {
    await running.or(error).waitFor({ timeout });
    if (await error.isVisible()) throw new Error(await error.innerText());
  };
  if (desktopZip) await observeCourse(page);
  for (const width of ['960', '1280']) {
    const first = width === '960';
    await play.click();
    assert.ok(await start.isEnabled(), 'The accepted ISO should remain available in this tab');
    if (!first) await clear.waitFor({ state: 'visible' });
    await panel.getByRole('button', { name: first ? 'Classic 4:3' : 'Widescreen 16:9' }).click();
    await panel.locator('select').selectOption(width);
    requested.length = 0;
    const began = Date.now();
    await start.click();
    await waitForRace(1500000);
    assert.equal(reused, first ? 0 : 1, 'An unchanged course should survive an aspect ratio change');
    assert.equal(requested.includes('convert.worker.mjs'), first);
    assert.equal(requested.includes('converter.zip'), first);
    assert.equal(builds.at(-1), first ? 'built' : 'hit');
    for (const asset of ['clang.wasm.pack', 'lld.wasm.pack', 'host.pack', 'tools.zip']) {
      assert.equal(requested.includes(asset), first, asset);
    }
    assert.equal(
      requested.filter(asset => asset === 'decoder.wasm').length,
      first ? 1 : 0,
      'Use the integrity-checked decoder once per cold build',
    );
    const canvas = running.locator('canvas');
    assert.equal(await canvas.getAttribute('width'), width);
    assert.equal(await canvas.getAttribute('height'), '720');
    console.log('Race', width, 'started in', Math.round((Date.now() - began) / 1000), 'seconds');
    await running.getByRole('button', { name: 'Fullscreen', exact: true }).click();
    const expanded = running.locator('.sp-ot-player:fullscreen');
    await expanded.waitFor();
    const bounds = await canvas.boundingBox();
    const ratio = Number(width) / 720;
    assert.ok(Math.abs(bounds.width - Math.min(1360, 850 * ratio)) < 1);
    assert.ok(Math.abs(bounds.width - bounds.height * ratio) < 1);
    await page.keyboard.press('Escape');
    await expanded.waitFor({ state: 'detached' });
    assert.ok(await running.isVisible(), 'Leaving fullscreen keeps the race running');
    await page.keyboard.press('Alt+Enter');
    await running.getByRole('button', { name: 'Exit fullscreen' }).click();
    await expanded.waitFor({ state: 'detached' });
    await page.waitForTimeout(10500);
    await page.keyboard.down('d');
    await page.waitForTimeout(600);
    await page.keyboard.up('d');
    await page.keyboard.press('Enter', { delay: 250 });
    await page.waitForTimeout(1200);
    assert.match(await running.locator('.sp-ot-fps').innerText(), /^[1-9]\d* fps$/);
    if (first) {
      requested.length = 0;
      const restart = Date.now();
      await panel.getByRole('button', { name: 'Restart race' }).click();
      await running.waitFor({ state: 'detached' });
      await waitForRace(150000);
      for (const asset of ['setup.worker.mjs', 'convert.worker.mjs', 'converter.zip', 'clang.wasm.pack']) {
        assert.ok(!requested.includes(asset), 'Restart should reuse the course and game');
      }
      console.log('Restarted in', Math.round((Date.now() - restart) / 1000), 'seconds');
      await page.keyboard.press('Escape');
    } else await panel.getByRole('button', { name: 'Exit to editor' }).click();
    await verifyClosed();
  }
  if (desktopZip) await compareCourse(page, resolve(desktopZip));
  await play.click();
  await clear.click();
  await clear.waitFor({ state: 'hidden' });
  await panel.getByRole('button', { name: 'Forget' }).click();
  assert.ok(await start.isDisabled());
  await page.keyboard.press('Escape');
  await verifyClosed();
  console.log(
    'PASS: invalid disc, cancellation, cold build, cached game and course, 4:3 and 16:9, restart, local requests and cleanup',
  );
} finally {
  await browser.close();
}
