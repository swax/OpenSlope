// browser: smoke
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { chromiumExecutable } from './browser-test-support';
import { editableReferenceFixture } from './editable-reference.fixture';
import { authoredPatches } from '../src/app/reference/authored';
import { startApiService } from '../src/server/main';
import { forgetWorkspaceConfig } from '../src/server/workspace-config';
import { createProject, openProject } from '../src/server/projects';
import { encodePng, decodePng } from '../src/server/routes/png';
import type { Viewport } from '../src/app/viewport/viewport';
import type { QuadMeshDoc, V3 } from '../src/core/doc/types';
import type { ProjectBundle } from '../src/core/project/transfer';
import { referenceAssetId } from '../src/core/reference/asset-manifest';

const root = mkdtempSync(join(tmpdir(), 'slopesmith-editable-reference-'));
const maps = join(root, 'Maps');
process.env.SLOPESMITH_WORKSPACE_ROOT = join(root, 'workspace');
process.env.SLOPESMITH_MAPS_ROOT = maps;
mkdirSync(maps);
forgetWorkspaceConfig();
const api = await startApiService({ host: '127.0.0.1', port: 0 });
const vite = await createServer({
  root: process.cwd(),
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, proxy: { '/api': { target: api.url, ws: true } } },
});
const source = editableReferenceFixture();
const active = editableReferenceFixture('ACTIVE_MOUNTAIN');
active.document.models![0].vertices[4] = 30;
source.document.props!.push({
  ...source.document.props![0],
  id: 'prop:0001',
  name: 'Second sign',
  pos: [40, 1, 45],
  yaw: 60,
});
const sourceProject = await createProject(source.document);
const activeProject = await createProject(active.document);
const green = encodePng({ w: 2, h: 2, data: new Uint8Array(Array.from({ length: 4 }, () => [0, 255, 0, 255]).flat()) });
for (const project of [sourceProject, activeProject]) {
  const folder = join(project.project.folder!, 'assets', 'textures');
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, 'shared.png'),
    project === sourceProject ? green : encodePng({ w: 1, h: 1, data: new Uint8Array([255, 0, 255, 255]) }),
  );
}
const originalFolder = join(maps, 'MAP_FOLDER');
mkdirSync(originalFolder);
writeFileSync(join(originalFolder, 'Patches.json'), JSON.stringify({ Patches: authoredPatches(source.document) }));
mkdirSync(join(originalFolder, 'Meshes'));
mkdirSync(join(originalFolder, 'Textures'));
writeFileSync(join(originalFolder, 'Textures', 'tile.png'), green);
writeFileSync(join(originalFolder, 'Meshes', 'marker.obj'), 'v -600 -600 0\nv 600 -600 0\nv 0 600 0\nf 1 2 3\n');
writeFileSync(
  join(originalFolder, 'Instances.json'),
  JSON.stringify({
    Instances: [
      [-2000, -2000, 200],
      [-4000, -4500, 200],
    ].map((Location, index) => ({
      InstanceName: `Marker ${index}`,
      ModelID: 0,
      Location,
      Rotation: [0, 0, 0, 1],
      Scale: [1, 1, 1],
      Visable: true,
    })),
  }),
);
writeFileSync(
  join(originalFolder, 'Models.json'),
  JSON.stringify({
    Models: [
      { ModelName: 'Marker', ModelObjects: [{ ParentID: -1, MeshData: [{ MeshPath: 'marker.obj', MaterialID: 0 }] }] },
    ],
  }),
);
writeFileSync(join(originalFolder, 'Materials.json'), '{"Materials":[{"TexturePath":"tile.png"}]}');
const filesBefore = readdirSync(maps, { recursive: true });
const localBundle = editableReferenceFixture();
const yellow = encodePng({ w: 1, h: 1, data: new Uint8Array([255, 255, 0, 255]) });
const hash = createHash('sha256').update(yellow).digest('hex');
localBundle.assets = [{ kind: 'texture', name: 'shared.png', hash, size: yellow.length }];
localBundle.blobs = { [hash]: yellow.toString('base64') };
localBundle.document.quadTex = {
  0: referenceAssetId('ssx-tricky', 'TRICKY_GARI', 'texture', 'tile.png', 'a'.repeat(64)),
};
localBundle.document.props!.push({
  id: 'prop:0001',
  level: referenceAssetId('ssx-tricky', 'TRICKY_GARI', 'prop', '0', 'b'.repeat(64)),
  model: 0,
  name: 'Tree',
  pos: [15, 0, 15],
  yaw: 0,
  scale: 1,
});
type Observation = {
  slopesmith: { doc(): QuadMeshDoc; errors(): unknown[]; settled(): Promise<unknown> };
  referenceState(): { level: string; draws: number; offset: V3; props: string[] };
  moveReference(offset: V3): void;
  frameReference(): number[];
  screenPoint(point: V3, reference: boolean): [number, number];
  pasting(): boolean;
};
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let page: Awaited<ReturnType<NonNullable<typeof browser>['newPage']>> | undefined;
try {
  await vite.listen();
  const base = vite.resolvedUrls!.local[0];
  browser = await chromium.launch({
    executablePath: chromiumExecutable(),
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript('globalThis.__name = value => value');
  await page.goto(base + 'maps');
  const localId = await page.evaluate(
    async ({ serialized, texture }) => {
      const cacheModule = '/src/app/public/iso-cache.ts';
      const { openIsoCache, cacheTransaction, isoCourseCacheVersion } = await import(/* @vite-ignore */ cacheModule);
      const course = 'TRICKY_GARI';
      const files = {
        'Import.json': new Blob([JSON.stringify({ Game: 'ssx-tricky' })]),
        'Patches.json': new Blob(['{"Patches":[]}']),
        'Materials.json': new Blob([JSON.stringify({ Materials: [{ TexturePath: 'tile.png' }] })]),
        'Models.json': new Blob([
          JSON.stringify({
            Models: [
              {
                ModelName: 'Tree',
                ModelObjects: [{ ParentID: -1, MeshData: [{ MeshPath: 'tree.obj', MaterialID: 0 }] }],
              },
            ],
          }),
        ]),
        'Instances.json': new Blob([
          JSON.stringify({
            Instances: [{ ModelID: 0, Location: [0, 0, 0], Rotation: [0, 0, 0, 1], Scale: [1, 1, 1] }],
          }),
        ]),
        'Meshes/tree.obj': new Blob(['v 0 0 0\nv 100 0 0\nv 0 100 0\nf 1 2 3\n']),
        'Textures/tile.png': new Blob([Uint8Array.from(atob(texture), char => char.charCodeAt(0))], {
          type: 'image/png',
        }),
      };
      const db = await openIsoCache();
      await cacheTransaction(db, 'files', 'readwrite', (store: IDBObjectStore) => {
        for (const [path, blob] of Object.entries(files))
          store.put({ key: `${course}/${path.toLowerCase()}`, course, path, blob });
      });
      await cacheTransaction(db, 'courses', 'readwrite', (store: IDBObjectStore) =>
        store.put({ course, files: Object.keys(files).length, version: isoCourseCacheVersion(course) }),
      );
      db.close();
      const moduleName = '/src/app/state/local-projects.ts';
      const { openLocalProjects } = (await import(moduleName)) as typeof import('../src/app/state/local-projects');
      const projects = await openLocalProjects({ restoreActive: false });
      try {
        return (await projects.restore(JSON.parse(serialized) as ProjectBundle, false)).project.id;
      } finally {
        projects.close();
      }
    },
    { serialized: JSON.stringify(localBundle), texture: yellow.toString('base64') },
  );
  const url = base + `editor/ACTIVE_MOUNTAIN?project=${activeProject.project.id}&agent=1`;
  const loaded = () =>
    page!.waitForFunction(
      () =>
        !!(window as unknown as Observation).slopesmith &&
        document.querySelector('#load-status')?.getAttribute('aria-busy') === 'false',
      undefined,
      { timeout: 90_000 },
    );
  const capture = async () => {
    await page!.evaluate(async () => {
      const moduleName = '/src/app/viewport/viewport.ts';
      const { Viewport: ViewportClass } = (await import(moduleName)) as { Viewport: { prototype: Viewport } };
      const prototype = ViewportClass.prototype;
      const mode = Object.getOwnPropertyDescriptor(prototype, 'mode')!;
      Object.defineProperty(prototype, 'mode', {
        ...mode,
        set(value) {
          Object.defineProperty(prototype, 'mode', mode);
          mode.set!.call(this, value);
          const viewport = this as Viewport;
          (window as unknown as Observation).referenceState = () => ({
            level: viewport.refLevelName,
            draws: viewport.refDecor.propDrawMeshes.length,
            props: viewport.refDecor.propDrawMeshes.flatMap(mesh =>
              ((mesh.userData.propSlots ?? []) as { name: string }[]).map(slot => slot.name),
            ),
            offset: viewport.referenceOffset(),
          });
          (window as unknown as Observation).moveReference = offset => {
            viewport.setReferenceOffset(offset);
            viewport.stage.cb.onMoveReference?.();
          };
          (window as unknown as Observation).pasting = () => viewport.propPastePlacing;
          (window as unknown as Observation).screenPoint = (pos, reference) => {
            const root = reference ? viewport.stage.refRoot : viewport.stage.worldRoot;
            const point = root
              .localToWorld(viewport.stage.camera.position.clone().fromArray(pos))
              .project(viewport.stage.camera);
            const rect = viewport.stage.renderer.domElement.getBoundingClientRect();
            return [rect.x + ((point.x + 1) * rect.width) / 2, rect.y + ((1 - point.y) * rect.height) / 2];
          };
          (window as unknown as Observation).frameReference = () => {
            viewport.applyView({
              pos: [100, 240, -30],
              target: [100, 0, -30],
              up: [0, 0, -1],
              ortho: true,
              zoom: 1,
              orthoHalfH: 140,
            });
            return (window as unknown as Observation).screenPoint([30, 0, 30], true);
          };
        },
      });
    });
    await page!.getByRole('button', { name: 'Edit', exact: true }).first().click();
    await page!.getByRole('button', { name: 'Scene', exact: true }).first().click();
  };
  await page.goto(url);
  await loaded();
  await capture();
  const before = await page.evaluate(() => (window as unknown as Observation).slopesmith.doc());
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() !== 'GET' && request.url().includes(sourceProject.project.id)) writes.push(request.url());
  });
  const choose = async (storage: string, id: string) => {
    await page!.getByLabel('Reference source', { exact: true }).selectOption(storage);
    await page!.getByLabel('Reference game', { exact: true }).selectOption({ label: 'Slopesmith' });
    await page!.getByLabel('Reference map', { exact: true }).selectOption(`${storage}:@project:${id}`);
    assert.equal(
      await page!.getByLabel('Reference map', { exact: true }).locator('option:checked').textContent(),
      sourceProject.project.name,
      'editable names appear without an editable suffix',
    );
    await page!.getByRole('button', { name: 'Load reference', exact: true }).click();
    await loaded();
    await page!.waitForFunction(
      id =>
        (window as unknown as Observation).referenceState().level.includes(id) &&
        (window as unknown as Observation).referenceState().draws > 0,
      id,
    );
  };
  const pixels = () =>
    page!.evaluate(async () => {
      const moduleName = '/src/app/net/workspace.ts';
      const { workspaceFetch } = (await import(moduleName)) as typeof import('../src/app/net/workspace');
      const id = (window as unknown as Observation).referenceState().level;
      const result = await workspaceFetch(`/api/level?name=${encodeURIComponent(id)}`);
      const level = await result.json();
      const response = await workspaceFetch(
        `/api/texture?level=${encodeURIComponent(id)}&name=${level.patches[0].TexturePath}`,
      );
      const bitmap = await createImageBitmap(await response.blob());
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0, 1, 1);
      bitmap.close();
      return [...context.getImageData(0, 0, 1, 1).data];
    });
  await choose('server', sourceProject.project.id);
  assert.deepEqual(
    await pixels(),
    [0, 255, 0, 255],
    'server reference art comes from the source map, not the active map',
  );
  assert.match(await page.getByLabel('Reference map', { exact: true }).inputValue(), /server:@project:/);
  await page.evaluate(() => (window as unknown as Observation).moveReference([140, 3, 7]));
  const point = await page.evaluate(() => (window as unknown as Observation).frameReference());
  await page.evaluate(
    () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
  const image = decodePng(await page.screenshot({ path: join(root, 'server-reference.png') }));
  const at = (Math.round(point[1]) * image.w + Math.round(point[0])) * 4;
  assert(
    image.data[at + 1] > image.data[at] * 1.5 && image.data[at + 1] > image.data[at + 2] * 1.5,
    'the WebGL reference terrain renders the source texture',
  );
  await page.reload();
  await loaded();
  await capture();
  assert.deepEqual(
    await page.evaluate(() => (window as unknown as Observation).referenceState().offset),
    [140, 3, 7],
    'reload restores the saved editable reference placement',
  );
  assert.deepEqual(await pixels(), [0, 255, 0, 255]);
  // Box-select two instances of one snapshot model on the translated reference, then unload the
  // reference. The clipboard must keep the source pixels and the placements independently of it.
  const propsMode = page.getByRole('button', { name: 'Props', exact: true }).first();
  await propsMode.click();
  await page.evaluate(() => (window as unknown as Observation).frameReference());
  const [start, end] = await page.evaluate(() => {
    const { screenPoint } = window as unknown as Observation;
    return [screenPoint([12, 0, 12], true), screenPoint([48, 0, 53], true)];
  });
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(...end, { steps: 5 });
  await page.mouse.up();
  await page.getByText('2 reference props selected', { exact: false }).first().waitFor({ timeout: 5000 });
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+v');
  await page.waitForFunction(() => (window as unknown as Observation).pasting());
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Scene', exact: true }).first().click();
  await choose('local', localId);
  assert.deepEqual(await pixels(), [255, 255, 0, 255], 'Local references decode compatible imported terrain art');
  assert.deepEqual(
    new Set(await page.evaluate(() => (window as unknown as Observation).referenceState().props)),
    new Set(['Authored sign', 'Tree']),
    'authored and compatible imported prop geometry both render',
  );
  assert.deepEqual(
    await page.evaluate(() => (window as unknown as Observation).slopesmith.doc()),
    before,
    'loading references does not replace or modify the active document',
  );
  assert.equal(new URL(page.url()).searchParams.get('project'), activeProject.project.id);
  assert.equal(writes.length, 0, 'reference loads never write or activate the source project');
  assert.deepEqual(
    JSON.parse(JSON.stringify((await openProject(sourceProject.project.id)).document)),
    JSON.parse(JSON.stringify(sourceProject.document)),
  );
  assert.deepEqual(
    readdirSync(maps, { recursive: true }),
    filesBefore,
    'no exported map folder or reference files are produced',
  );
  await page.getByLabel('Reference source', { exact: true }).selectOption('server');
  await page.getByLabel('Reference game', { exact: true }).selectOption({ label: 'Custom Ref' });
  await page.getByLabel('Reference map', { exact: true }).selectOption({ label: 'MAP_FOLDER' });
  await page.getByRole('button', { name: 'Load reference', exact: true }).click();
  await loaded();
  assert.equal(
    await page.evaluate(() => (window as unknown as Observation).referenceState().level),
    'server:MAP_FOLDER',
    'ordinary map-folder references keep loading',
  );
  await propsMode.click();
  await page.evaluate(() => (window as unknown as Observation).frameReference());
  await page.keyboard.press('Control+v');
  await page.waitForFunction(() => (window as unknown as Observation).pasting());
  const destination = await page.evaluate(() => (window as unknown as Observation).screenPoint([30, 0, 30], false));
  await page.mouse.click(...destination);
  await page.waitForFunction(() => (window as unknown as Observation).slopesmith.doc().props?.length === 3);
  const placed = await page.evaluate(() => (window as unknown as Observation).slopesmith.doc().props!.slice(1));
  assert.equal(placed[0].level, '@import', 'saved-map artwork is owned by the destination after placement');
  assert.equal(placed[1].level, '@import');
  assert.equal(placed[0].model, placed[1].model, 'instances of the same art share one imported model');
  assert.deepEqual(
    placed[1].pos.map((n, i) => Math.round(n - placed[0].pos[i])),
    [20, 1, 25],
  );
  assert(Math.abs(placed[0].pitch! - 10) < 1e-5 && Math.abs(placed[1].yaw - 60) < 1e-5);
  assert.equal(writes.length, 0, 'copy and paste never write to the source map');
  // The map folder uses versioned assets instead. Ctrl-click two separate instances of its one model.
  await page.keyboard.press('Escape');
  await page.evaluate(() => (window as unknown as Observation).slopesmith.settled());
  const [one, two] = await page.evaluate(() => {
    const view = window as unknown as Observation;
    view.moveReference([140, 3, 7]);
    view.frameReference();
    return [view.screenPoint([20, 2, 20], true), view.screenPoint([40, 2, 45], true)];
  });
  await page.evaluate(() => (window as unknown as Observation).slopesmith.settled());
  await page.mouse.click(...one);
  await page.locator('#dock-right').getByText('Marker 0', { exact: true }).first().waitFor({ timeout: 5000 });
  await page.keyboard.down('Control');
  await page.mouse.click(...two);
  await page.keyboard.up('Control');
  await page.getByText('2 reference props selected', { exact: false }).first().waitFor({ timeout: 5000 });
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+v');
  await page.waitForFunction(() => (window as unknown as Observation).pasting());
  await page.mouse.click(...destination);
  await page.waitForFunction(() => (window as unknown as Observation).slopesmith.doc().props?.length === 5);
  const markers = await page.evaluate(() => (window as unknown as Observation).slopesmith.doc().props!.slice(3));
  assert.deepEqual(
    markers.map(p => p.name),
    ['Marker 0', 'Marker 1'],
  );
  assert.match(markers[0].level, /^asset2:.*:prop:0:/);
  assert.equal(markers[0].level, markers[1].level);
  assert(Math.abs(markers[0].pos[1] - 2) < 1e-4, 'the reference offset never becomes clearance above the ground');
  assert.deepEqual(errors, []);
  assert.deepEqual(await page.evaluate(() => (window as unknown as Observation).slopesmith.errors()), []);
  console.log(
    `EDITABLE REFERENCE BROWSER: PASS (Local/Server full references, rendered props, source-scoped image decoding, reload/placement, read-only snapshots, folder compatibility). Artifacts: ${root}`,
  );
} catch (error) {
  if (page) {
    await page.screenshot({ path: join(root, 'failure.png') });
    console.error(await page.locator('#dock-right').innerText());
  }
  console.error(`Editable reference browser failure: ${root}`);
  throw error;
} finally {
  await browser?.close();
  await vite.close();
  await api.close();
}
