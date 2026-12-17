// Opt-in local-disc validation. A fresh guest context shares the compiled
// player between courses, but never reads the user's browser profile.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const [address, xbox, ...imports] = process.argv.slice(2);
if (!address || !xbox || !imports.length)
  throw new Error('Pass a loopback site URL, the USA Xbox Tricky ISO and one or more COURSE_ID=disc-file pairs.');
const site = new URL(address);
if (!['http:', 'https:'].includes(site.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(site.hostname))
  throw new Error('This test requires a loopback server.');
const cases = imports.map(pair => {
  const match = /^([a-zA-Z0-9_]+)=(.+)$/.exec(pair);
  if (!match) throw new Error('Expected COURSE_ID=disc-file.');
  return { id: match[1], disc: resolve(match[2]) };
});
for (const file of [xbox, ...cases.map(c => c.disc)]) assert((await stat(file)).isFile(), 'Expected a disc file');
let output;
if (process.env.OPENTRICKY_SCREENSHOTS) {
  const dir = resolve(process.env.OPENTRICKY_SCREENSHOTS);
  await mkdir(dir, { recursive: true });
  output = await mkdtemp(join(dir, 'races-'));
  console.log('Local captures', output);
}
// Several whole discs can exhaust an incognito context's in-memory blob
// storage. Use a disposable disk-backed profile, removed on close.
const context = await chromium.launchPersistentContext('', {
  viewport: { width: 1360, height: 850 },
  serviceWorkers: 'block',
  executablePath: process.env.OPENTRICKY_CHROME || chromium.executablePath(),
  headless: true,
  args: ['--enable-gpu', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])],
});
const failed = [];
try {
  const blocked = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (
      (/^https?:$/.test(url.protocol) && url.origin !== site.origin) ||
      url.pathname.startsWith('/api/projects') ||
      url.pathname.endsWith('/opentricky.wasm')
    ) {
      blocked.push(url.pathname);
      return route.abort();
    }
    return route.continue();
  });
  // Exercise the public route even on a dev server with accounts disabled.
  await context.route('**/api/auth/session', route => route.fulfill({ status: 401, json: { accounts: 'required' } }));
  for (const { id, disc } of cases) {
    const page = await context.newPage();
    const errors = [];
    await page.routeWebSocket(/\/\?token=/i, () => {});
    page.on('pageerror', error => errors.push(error.message));
    const button = name => page.getByRole('button', { name, exact: true });
    const shot = async suffix => {
      if (output) await page.screenshot({ path: join(output, `${id}-${suffix}.jpg`), quality: 92 });
    };
    try {
      console.log('Importing', id);
      await page.goto(new URL('/isos', site).href, { waitUntil: 'domcontentloaded' });
      await page.locator('#public-iso').setInputFiles(disc);
      const selector = `article.public-iso-map[data-course="${id}"]`;
      const card = page.locator(selector);
      await card.waitFor({ state: 'attached', timeout: 90000 });
      if ((await card.getAttribute('data-state')) !== 'loaded') {
        await card.locator('button[aria-label^="Load local"]').click();
        await page
          .locator(selector + ':is([data-state="loaded"],[data-state="error"])')
          .waitFor({ state: 'attached', timeout: 300000 });
        assert.equal(
          await card.getAttribute('data-state'),
          'loaded',
          await card.locator('.public-iso-load-status').textContent(),
        );
      }
      const href = await card.locator('a.public-iso-open').getAttribute('href');
      assert(href, 'Missing Play link');
      const link = new URL(href, site);
      assert.equal(link.origin, site.origin);
      assert.equal(link.searchParams.get('reference'), id);
      assert.equal(link.searchParams.get('source'), 'iso');
      await page.goto(link.href, { waitUntil: 'domcontentloaded' });
      const menu = button('More play options');
      await menu.waitFor({ timeout: 120000 });
      let count = 1;
      for (let i = 0; i < count; i++) {
        await menu.click();
        await button('Play in OpenTricky').click();
        const panel = page.getByRole('dialog', { name: 'Play in OpenTricky' });
        await panel.waitFor();
        const parts = panel.getByRole('combobox', { name: /^(Downhill section|Course route)$/ });
        if (await parts.count()) {
          count = await parts.locator('option').count();
          await parts.selectOption({ index: i });
        }
        if (id === 'MADTRIX_LV_LAS_VEGAS') assert.equal(count, 1, 'Las Vegas fits as a single course');
        console.log('Starting', id, i + 1, 'of', count);
        await panel.locator('input[type=file]').setInputFiles(resolve(xbox));
        await button('Start race').click();
        await page.locator('.sp-ot.running, .sp-ot-progress.error').waitFor({ timeout: 900000 });
        if (await page.locator('.sp-ot-progress.error').count()) throw new Error(await panel.innerText());
        await button('Exit to map').waitFor();
        if (id === 'MADTRIX_LV_LAS_VEGAS') await button('Mute music').waitFor();
        await page.keyboard.down('w');
        await page.waitForTimeout(11500);
        await page.keyboard.up('w');
        await shot(i + 1);
        const fps = await panel.locator('.sp-ot-fps').innerText();
        assert(parseFloat(fps) > 0, 'No frames from the player');
        await button('Exit to map').click();
        await panel.waitFor({ state: 'detached' });
        await menu.waitFor();
        assert.equal(page.url(), link.href);
        assert.deepEqual(errors, []);
        console.log('Played', id, i + 1, fps);
      }
      await button('Play').click();
      await button('Exit play').click({ timeout: 60000 });
      await menu.waitFor();
      assert.deepEqual(errors, []);
      console.log('PASS', id);
    } catch (e) {
      failed.push(id);
      console.error('FAIL', id, e, errors);
      await shot('failed').catch(() => {});
    } finally {
      await page.close();
    }
  }
  assert.deepEqual(blocked, [], 'Unexpected external, prebuilt game or project request');
  assert.deepEqual(failed, []);
} finally {
  await context.close();
}
