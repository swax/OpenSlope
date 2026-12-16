// Optional end-to-end check with your local editor, runtime and Xbox disc.
// Keep the ISO, workspace, generated game and screenshots out of the test tree.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const [address, image] = process.argv.slice(2);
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
  await page.context().route('**/*', route => {
    const request = route.request();
    const target = new URL(request.url());
    if (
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
    if (message.text().startsWith('HD:')) console.log(message.text());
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
  await panel.getByText('Preparing the mountain', { exact: true }).waitFor({ timeout: 90000 });
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await verifyClosed();

  for (const width of ['960', '1280']) {
    await play.click();
    assert.ok(await start.isEnabled(), 'The accepted ISO should remain available in this tab');
    await panel.locator('select').selectOption(width);
    const began = Date.now();
    await start.click();
    await running.or(error).waitFor({ timeout: 600000 });
    if (await error.isVisible()) throw new Error(await error.innerText());
    const canvas = running.locator('canvas');
    assert.equal(await canvas.getAttribute('width'), width);
    console.log('Race', width, 'started in', Math.round((Date.now() - began) / 1000), 'seconds');
    await page.waitForTimeout(10500);
    await page.keyboard.down('d');
    await page.waitForTimeout(600);
    await page.keyboard.up('d');
    await page.keyboard.press('Enter', { delay: 250 });
    await page.waitForTimeout(1200);
    assert.match(await running.locator('.sp-ot-fps').innerText(), /^[1-9]\d* fps$/);
    if (width === '960') await page.keyboard.press('Escape');
    else await panel.getByRole('button', { name: 'Exit to editor' }).click();
    await verifyClosed();
  }
  await play.click();
  await panel.getByRole('button', { name: 'Forget' }).click();
  assert.ok(await start.isDisabled());
  await page.keyboard.press('Escape');
  await verifyClosed();
  console.log('PASS: invalid disc, cancellation, repeated races, return to editor and local runtime requests');
} finally {
  await browser.close();
}
