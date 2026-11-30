// tier: integration
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { chromiumExecutable } from './browser-test-support';
import { encodePng } from '../src/server/routes/png';

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('./scene-toolboxes.fixture.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  logLevel: 'silent',
  plugins: [
    {
      name: 'vite-text-imports',
      setup(plugin) {
        plugin.onResolve({ filter: /\?raw$/ }, args => ({
          path: resolve(args.resolveDir, args.path.slice(0, -4)),
          namespace: 'raw',
        }));
        plugin.onLoad({ filter: /.*/, namespace: 'raw' }, args => ({
          contents: readFileSync(args.path, 'utf8'),
          loader: 'text',
        }));
        plugin.onResolve({ filter: /^virtual:slopesmith-dependency-notices$/ }, args => ({
          path: args.path,
          namespace: 'notices',
        }));
        plugin.onLoad({ filter: /.*/, namespace: 'notices' }, () => ({ contents: 'export default "";' }));
      },
    },
  ],
});
const browser = await chromium.launch({ executablePath: chromiumExecutable(), headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 1100 } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const css = ['base', 'dock', 'toolbar']
    .map(name => readFileSync(new URL(`../src/app/styles/${name}.css`, import.meta.url), 'utf8'))
    .join('\n');
  const png = encodePng({ w: 2, h: 2, data: new Uint8Array(16).fill(255) });
  let uploads = 0;
  await page.route('http://scene.test/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/texture-upload') {
      assert.equal(url.searchParams.get('purpose'), 'map-media');
      assert(route.request().postDataBuffer()?.subarray(0, 8).equals(png.subarray(0, 8)));
      return route.fulfill({ json: { name: `${url.searchParams.get('name')}-${++uploads}.png` } });
    }
    if (url.pathname === '/api/texture') return route.fulfill({ contentType: 'image/png', body: png });
    return route.fulfill(
      url.pathname.startsWith('/api/')
        ? { contentType: 'application/json', body: '{"songs":[]}' }
        : { contentType: 'text/html', body: `<!doctype html><style>${css}body{margin:0;background:#152331}</style>` },
    );
  });
  await page.goto('http://scene.test/');
  await page.addScriptTag({ type: 'module', content: bundle.outputFiles[0].text });
  await page.waitForFunction(() => (window as any).sceneToolboxes);
  const category = (name: string) => page.locator('.sp-scene-categories .sp-out-row').filter({ hasText: name });
  const targets = page.getByRole('group', { name: 'Scene toolbox mountain' });
  const choose = (target: string) => targets.getByRole('button', { name: target, exact: true }).click();
  const beforeSwitch = async (selector: string) => {
    const control = await page.locator(selector).boundingBox();
    const split = await targets.boundingBox();
    assert(control && split && control.y + control.height <= split.y, `${selector} precedes the target switch`);
  };
  assert(await category('Reference: Garibaldi').count());
  assert(!(await targets.isVisible()), 'The reference picker does not show the detail switch');
  await category('Map Details').click();
  assert(!(await targets.isVisible()));
  await page.getByLabel('Title', { exact: true }).fill('Glacier Ridge');
  await page.getByLabel('Author', { exact: true }).fill('Ada');
  const description = page.getByLabel('Description', { exact: true });
  await description.fill('Follow the blue gates through the trees.');
  await category('Course').click();
  assert(!(await description.isVisible()));
  await category('Map Details').click();
  assert.deepEqual(await page.evaluate(() => (window as any).sceneToolboxes.state().credits), [
    'Glacier Ridge',
    'Ada',
    'Follow the blue gates through the trees.',
  ]);
  const file = { name: 'mountain.png', mimeType: 'image/png', buffer: png };
  await page.getByLabel('Title image', { exact: true }).setInputFiles(file);
  await page.getByRole('img', { name: 'Title image' }).waitFor();
  await page.getByLabel('Screenshots', { exact: true }).setInputFiles([file, { ...file, name: 'second.png' }]);
  await page.getByRole('img', { name: 'Screenshot 2' }).waitFor();
  assert.deepEqual(await page.evaluate(() => (window as any).sceneToolboxes.state().media), [
    'Custom/map-title-1.png',
    ['Custom/map-screenshot-2.png', 'Custom/map-screenshot-3.png'],
  ]);
  await page.getByRole('button', { name: 'Remove screenshot 1' }).click();
  assert.deepEqual(await page.evaluate(() => (window as any).sceneToolboxes.state().media[1]), [
    'Custom/map-screenshot-3.png',
  ]);
  const dock = page.locator('#dock-right');
  await dock.evaluate(el => (el.style.width = '230px'));
  await page.mouse.move(880, 1080);
  const buttonColor = await page
    .getByRole('button', { name: 'Capture screenshot' })
    .evaluate(el => getComputedStyle(el).backgroundColor);
  assert.equal(buttonColor, 'rgb(28, 43, 58)', 'Capture screenshot uses the dark button background');
  assert.equal(
    await page
      .getByRole('button', { name: 'Remove screenshot 1' })
      .evaluate(el => getComputedStyle(el).backgroundColor),
    buttonColor,
  );
  for (const name of ['Title image', 'Screenshots']) {
    const picker = await page.getByLabel(name, { exact: true }).evaluate(el => {
      const field = el.closest('.sp-map-detail-field')!.getBoundingClientRect();
      const bounds = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const chooser = getComputedStyle(el, '::file-selector-button');
      const minimumHeight = [style, chooser].reduce(
        (height, styles) =>
          height +
          parseFloat(styles.paddingTop) +
          parseFloat(styles.paddingBottom) +
          parseFloat(styles.borderTopWidth) +
          parseFloat(styles.borderBottomWidth),
        parseFloat(chooser.fontSize),
      );
      return {
        fits: bounds.left >= field.left && bounds.right <= field.right && bounds.height >= minimumHeight,
        color: chooser.backgroundColor,
      };
    });
    assert(picker.fits, `${name} and its choose button fit inside the narrow sidebar`);
    assert.equal(picker.color, buttonColor);
  }
  mkdirSync(new URL('../../temp', import.meta.url), { recursive: true });
  await dock.screenshot({
    path: fileURLToPath(new URL('../../temp/scene-map-details.png', import.meta.url)),
    animations: 'disabled',
  });
  await dock.evaluate(el => (el.style.width = '370px'));
  for (const [name, common] of [
    ['Course', 'Overlays'],
    ['AI Paths', 'Display'],
    ['Sound', 'Shared sound'],
    ['Lighting', 'Preview'],
    ['Skybox', 'Preview'],
    ['God Rays', 'Preview'],
    ['Camera', 'View'],
  ]) {
    await page.locator('.sp-scene-categories .sp-out-row').filter({ hasText: name }).click();
    await beforeSwitch(`.sp-scene-card:visible:has(> .lil-title:text-is("${common}"))`);
    await choose('Reference');
    await beforeSwitch(`.sp-scene-card:visible:has(> .lil-title:text-is("${common}"))`);
  }
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(880, 1080);
  await page.screenshot({ path: fileURLToPath(new URL('../../temp/scene-toolboxes.png', import.meta.url)) });
  assert.deepEqual(errors, []);
  console.log('PASS: Map Details edits and the layout of all seven Mountain/Reference comparisons');
} finally {
  await browser.close();
}
