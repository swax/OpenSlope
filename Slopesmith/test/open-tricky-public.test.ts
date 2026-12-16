// tier: fast
// environment: dom
import assert from 'node:assert/strict';
import { installTestDom } from './dom-test-support';
import { loadDomFixture } from './dom-fixture-support';

const cleanup = installTestDom('https://public.test/play/TEST');
const original = globalThis.fetch;
let dispose: (() => Promise<void>) | undefined;
try {
  dispose = await loadDomFixture(new URL('../src/app/public/map-controls.ts', import.meta.url));
  const { publicMapControls } = await import('../src/app/public/map-controls');
  const calls: string[] = [];
  const controls = {
    play: () => calls.push('ride'),
    vr: () => calls.push('vr'),
    inspect: () => calls.push('inspect'),
    course: () => null,
    resetStart: () => calls.push('reset'),
    canReviseOnServer: false,
  };
  const ordinary = publicMapControls(controls);
  ordinary.setMapType('project');
  assert.equal(ordinary.el.querySelector('.public-play-menu'), null, 'no dead dropdown without the web player');
  const map = publicMapControls({ ...controls, openTricky: () => calls.push('race') });
  document.body.append(map.el);
  map.setMapType('project');
  map.setPlaying(false);
  const menu = map.el.querySelector<HTMLDetailsElement>('.public-play-menu')!;
  const trigger = menu.querySelector('summary')!;
  const race = menu.querySelector('button')!;
  assert(!menu.hidden);
  assert.equal(trigger.getAttribute('aria-label'), 'More play options');
  assert.equal(race.textContent?.trim(), 'Play in OpenTricky');
  map.el.querySelector<HTMLButtonElement>('.public-primary')!.click();
  assert.deepEqual(calls, ['ride']);
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  assert(menu.open);
  assert.equal(document.activeElement, race);
  race.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert(!menu.open);
  assert.equal(document.activeElement, trigger);
  trigger.click();
  race.click();
  assert(!menu.open);
  assert.deepEqual(calls, ['ride', 'race']);
  trigger.click();
  map.setPlaying(true);
  assert(!menu.open);
  map.setPlaying(false);
  map.setMapType('reference');
  assert(menu.hidden, 'a raw reference cannot launch the authored course exporter');
  map.setMapType('project');
  assert(!menu.hidden);

  const { playInOpenTricky } = await import('../src/app/export/open-tricky');
  const { defaultMountain } = await import('../src/core/doc/mountain');
  const playback: boolean[] = [];
  playInOpenTricky(defaultMountain(), active => playback.push(active), [1, 2, 3], {
    missingSources: ['Elysium Alps'],
    assetsUrl: '/?view=games&map=TEST',
  });
  const dialog = document.querySelector<HTMLDialogElement>('.sp-ot')!;
  assert.match(dialog.textContent ?? '', /Missing map assets from Elysium Alps/);
  assert.equal(dialog.querySelector('a')?.getAttribute('href'), '/?view=games&map=TEST');
  assert(!dialog.querySelector<HTMLElement>('.sp-ot-practice')!.hidden);
  window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }));
  assert(!dialog.isConnected);
  assert.deepEqual(playback, [false]);

  const { installLocalAssetApi } = await import('../src/app/public/local-asset-api');
  const { lazyLocalMapData } = await import('../src/app/public/lazy-local-map-data');
  const { workspaceFetch } = await import('../src/app/net/workspace');
  const { setClientProjectId } = await import('../src/app/net/client');
  const { browserExportProvider } = await import('../src/app/export/provider');
  const urls: URL[] = [];
  globalThis.fetch = async input => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
    urls.push(url);
    return new Response(new Uint8Array([4, 2]));
  };
  const local = await lazyLocalMapData([]);
  const imported = { level: '@import', models: [], materials: [], instances: [] };
  const assets = { projectId: 'published', importedProps: imported };
  installLocalAssetApi(local, [], false, assets);
  setClientProjectId(assets.projectId);
  const provider = browserExportProvider({ folderName: 'TEST', existingFile: async () => false });
  assert.deepEqual(await provider.importedProps(), imported);
  assert.deepEqual((await provider.nativeArt()).gemTiers, []);
  assert.deepEqual((await provider.materialTables(['Custom'])).get('Custom'), []);
  assert.equal(await provider.soundIndex(), null);
  assert.deepEqual(await provider.referenceTexture('Custom', 'a.png'), new Uint8Array([4, 2]));
  assert.deepEqual(await provider.customSound('bells.wav'), new Uint8Array([4, 2]));
  assert((await workspaceFetch('/api/custom-music-file?name=m.wav&project=published')).ok);
  assert((await workspaceFetch('/api/skypano?sky=night&project=published')).ok);
  const restricted = [
    '/api/projects',
    '/api/custom-music-file?name=m.wav&project=other',
    '/api/texture?level=GARI&name=a.png&project=published',
    '/api/custom-sound?name=bells.wav',
    '/api/texture?level=Custom&name=a.png&project=other',
  ];
  for (const path of restricted) assert.equal((await workspaceFetch(path)).status, 404, path);
  assert.equal((await workspaceFetch('/api/custom-sound?project=published', { method: 'POST' })).status, 404);
  assert.deepEqual(
    urls.map(url => url.pathname),
    ['/api/texture', '/api/custom-sound', '/api/custom-music-file', '/api/skypano'],
  );
  assert(urls.every(url => url.searchParams.get('project') === 'published'));
  installLocalAssetApi(local, [], false, { ...assets, projectId: null });
  assert.equal((await workspaceFetch('/api/custom-music-file?name=m.wav&project=published')).status, 404);
  assert.equal(urls.length, 4, 'a local project does not issue server asset requests');
  local.dispose();

  // The authored alias came from a server workspace. Only the imported device copy is available to a visitor.
  const { cacheTransaction, openIsoCache } = await import('../src/app/public/iso-cache');
  const db = await openIsoCache();
  const course = 'TRICKY_ELYSIUM';
  const obj = (top: number, bottom: number) =>
    `v 1 0 ${top}\nv 0 -1 ${top}\nv 1 0 ${bottom}\nvt 0 0\nvt 1 0\nvt 0 1\nf 1/1 2/2 3/3`;
  const { measureSkyRing } = await import('../src/app/public/course-sky');
  const { encodePng } = await import('../src/server/routes/png');
  const page = encodePng({ w: 2, h: 1, data: new Uint8Array(8) });
  const sky = Array.from({ length: 25 }, (_, i) => (i < 8 ? obj(2, 1) : i < 24 ? obj(1, 0) : obj(0, 0))).flatMap(
    (mesh, i) => [
      { path: `Skybox/Meshes/${i}.obj`, bytes: new TextEncoder().encode(mesh) },
      { path: `Skybox/Textures/${String(i).padStart(4, '0')}.png`, bytes: page },
    ],
  );
  const ring = measureSkyRing(sky)!;
  assert.equal(ring.groundIndex, 24);
  assert.equal(ring.panels.filter(p => p.band === 'upper').length, 8);
  assert.equal(ring.panels.filter(p => p.band === 'lower').length, 16);
  assert.deepEqual(ring.panels[8], { index: 8, band: 'lower', azFrom: 0, azTo: -90 });
  assert.deepEqual(ring.tiles[0], { w: 2, h: 1 });
  assert.equal(measureSkyRing(sky.slice(0, -1)), null, 'incomplete disc sky');
  const broken = [...sky];
  broken[0] = { ...sky[0], bytes: new TextEncoder().encode(obj(2, 0)) };
  assert.equal(measureSkyRing(broken), null, 'do not slice a dome that has no seam between wall bands');
  const files = {
    'Materials.json': JSON.stringify({ Materials: [{ TexturePath: '0000.png' }, { TexturePath: '0001.png' }] }),
    'Models.json': JSON.stringify({
      Models: [
        {
          ModelName: 'Tower',
          ModelObjects: [
            {
              MeshData: [
                { MeshPath: '0.obj', MaterialID: 0 },
                { MeshPath: '1.obj', MaterialID: 1 },
              ],
            },
          ],
        },
      ],
    }),
    'Instances.json': JSON.stringify({
      Instances: [{ ModelID: 0, InstanceName: 'Tower', Location: [0, 0, 0], Rotation: [0, 0, 0, 1], Scale: [1, 1, 1] }],
    }),
    'Meshes/0.obj': obj(2, 1),
    'Meshes/1.obj': obj(1, 0),
    'Textures/0000.png': 'device',
    'Audio/SoundIndex.json': JSON.stringify({ Banks: { 2: 'Elysium' } }),
  };
  await cacheTransaction(db, 'files', 'readwrite', store => {
    for (const [path, value] of Object.entries(files))
      store.put({ key: course + '/' + path.toLowerCase(), course, path, blob: new Blob([value]) });
  });
  db.close();
  const importedData = await lazyLocalMapData([course]);
  installLocalAssetApi(importedData, [course], false, assets);
  const material = await provider.materialTables(['server:ELYSIUM']);
  assert.equal([...material.values()][0][0].TexturePath, '0000.png');
  assert.equal((await provider.soundIndex(course))?.Banks['2'], 'Elysium');
  assert.equal(urls.length, 4, 'guest donor reads never go to the server');
  const { devicePropTextures } = await import('../src/app/public/course-assets');
  const revision = {
    referenceRevision: {
      retailData: true,
      level: 'server:ELYSIUM',
      placements: [{ original: { id: 'tower', model: 0 } }],
    },
    props: [{ id: 'tower', level: '@import', model: 12 }],
  } as unknown as Parameters<typeof devicePropTextures>[0];
  const painted = {
    ...imported,
    models: [{ id: 12, name: 'Tower', subs: [{ mat: 0 }, { mat: 1 }] }],
    materials: [
      { id: 0, tex: 'server:ELYSIUM/repaint.png' },
      { id: 1, tex: 'server:ELYSIUM/0001.png' },
    ],
  } as unknown as Parameters<typeof devicePropTextures>[1];
  const matched = await devicePropTextures(revision, painted, importedData.source);
  assert.equal(matched.materials[0].tex, 'local:ELYSIUM/0000.png');
  assert.equal(painted.materials[0].tex, 'server:ELYSIUM/repaint.png', 'original project stays unchanged');
  painted.materials[1].tex = 'server:ELYSIUM/0002.png';
  assert.equal(
    await devicePropTextures(revision, painted, importedData.source),
    painted,
    'never guess if sibling slots differ',
  );
  importedData.dispose();
  console.log('OpenTricky guest menu, keyboard controls, public assets and private request boundaries OK');
} finally {
  globalThis.fetch = original;
  await dispose?.();
  await cleanup();
}
