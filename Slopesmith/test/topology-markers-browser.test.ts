import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { createServer } from 'vite';
import { appendMeshIds } from '../src/core/doc/ids';
import { blankMountain } from '../src/core/doc/mountain';
import type { V3 } from '../src/core/doc/types';
import { startApiService } from '../src/server/main';
import { decodePng } from '../src/server/routes/png';
import { forgetWorkspaceConfig } from '../src/server/workspace-config';
import { chromiumExecutable } from './browser-test-support';

const root = mkdtempSync(join(tmpdir(), 'slopesmith-markers-'));
process.env.SLOPESMITH_WORKSPACE_ROOT = root;
process.env.SLOPESMITH_MAPS_ROOT = root;
forgetWorkspaceConfig();
const api = await startApiService({ host: '127.0.0.1', port: 0 });
const vite = await createServer({
  root: process.cwd(),
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, proxy: { '/api': { target: api.url, ws: true } } },
});
let browser: Browser | undefined;
try {
  const doc = blankMountain('MARKERS');
  function edge(start: V3, end: V3): [number, number] {
    const from = doc.vertices.length / 3;
    doc.vertices.push(...start, ...end);
    const ids: [number, number] = [from, from + 1];
    doc.freeEdges!.push(ids);
    return ids;
  }
  edge([-5, 0, 0], [5, 0, 0]);
  edge([0, 0, -5], [0, 0, 5]); // crossing
  edge([-5, 0, 12], [5, 0, 12]);
  edge([-5, 0.1, 12], [5, 0.1, 12]); // near-overlap
  edge([7, 0, -6], [12, 0, -6]);
  edge([12, 0, -6], [17, 0, -6]); // coincident endpoints
  const host = edge([-17, 0, -6], [-7, 0, -6]);
  const [vertex] = edge([-12, 0, -6], [-12, 0, -12]);
  doc.tJunctions = [{ vertex, edge: host, t: 0.5 }];
  Object.assign(doc, appendMeshIds(doc, doc.vertices.length / 3, 0));
  const created = await fetch(api.url + '/api/projects', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ document: doc }),
  });
  assert(created.ok);
  await vite.listen();
  browser = await chromium.launch({
    executablePath: chromiumExecutable(),
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({ viewport: { width: 1680, height: 800 } });
  await page.addInitScript(() => {
    localStorage.setItem(
      'slopesmith-view-v1',
      JSON.stringify({
        pos: [0, 100, 0],
        target: [0, 0, 0],
        up: [0, 0, -1],
        ortho: true,
        zoom: 1,
        orthoHalfH: 30,
      }),
    );
  });
  await page.goto(vite.resolvedUrls!.local[0] + 'editor/MARKERS');
  const toggle = page.getByRole('button', { name: 'Topology markers', exact: true });
  const modes = page.locator('#dock-top [data-xr-edit="mode"]');
  const canvas = page.locator('#viewport > canvas').first();
  async function visibleMarkers() {
    const rect = (await canvas.boundingBox())!;
    const radius = Math.round(rect.height / 3);
    const clip = {
      x: Math.round(rect.x + rect.width / 2) - radius,
      y: Math.round(rect.y + rect.height / 2) - radius,
      width: radius * 2,
      height: radius * 2,
    };
    const { data } = decodePng(await page.screenshot({ clip }));
    const counts = new Map<number, number>();
    for (let i = 0; i < data.length; i += 4) {
      const rgb = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
      counts.set(rgb, (counts.get(rgb) ?? 0) + 1);
    }
    const colors = { crossing: 0xff3030, overlap: 0xffb020, junction: 0xff2424, coincident: 0xff4fd8 };
    return Object.entries(colors)
      .filter(([, rgb]) => (counts.get(rgb) ?? 0) > 30)
      .map(([kind]) => kind);
  }
  const all = ['crossing', 'overlap', 'junction', 'coincident'];
  await toggle.waitFor();
  await page.locator('#load-status').waitFor({ state: 'hidden' });
  assert.equal(await toggle.evaluate(b => b.nextElementSibling?.getAttribute('aria-label')), 'Orientation');
  await modes.getByRole('button', { name: 'Edit', exact: true }).click();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(await visibleMarkers(), [], 'all markers are hidden even in Edit by default');
  await toggle.click();
  for (const mode of ['Edit', 'Sculpt', 'Paint', 'Props', 'Effects', 'Test', 'Scene']) {
    await modes.getByRole('button', { name: mode, exact: true }).click();
    assert.deepEqual(await visibleMarkers(), all, mode + ' draws all four markers');
  }
  await page.reload();
  await toggle.waitFor();
  await page.locator('#load-status').waitFor({ state: 'hidden' });
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  // The loaded mesh appears before its deferred whole-mesh diagnostics.
  const deadline = Date.now() + 10_000;
  let restored = await visibleMarkers();
  while (restored.length !== all.length && Date.now() < deadline) restored = await visibleMarkers();
  assert.deepEqual(restored, all, 'the saved overlay returns after loading in Scene');
  await toggle.click();
  assert.deepEqual(await visibleMarkers(), [], 'switching off hides the markers immediately');
  console.log('TOPOLOGY MARKERS BROWSER PASS');
} finally {
  await browser?.close();
  await vite.close();
  await api.close();
}
