// tier: fast

/**
 * A model that says one of its materials moves keeps moving that material, whatever happens to the library
 * around it (docs/032 · animation).
 *
 * Placing such a model writes a UV-scroll node that names the material it drives, and the mountain keeps that
 * node while models come and go, while the model itself is replaced, and when the course is copied with only the
 * models it carries. Every case here goes through the editor's own path — the stored catalogue, the client's
 * loader, the stamp, the props layer — and asks which parts of the placed model are drawn moving, and how fast.
 *
 * Run: tsx test/moving-material.test.ts
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import * as THREE from 'three';
import { bundleProps } from '../src/app/public/bundle-assets';
import { publicBundle } from '../src/app/public/public-bundle';
import { configureWorkspace } from '../src/app/net/workspace';
import { createStore } from '../src/app/state/store';
import { createPropAssets } from '../src/app/viewport/scene/prop-assets';
import { createPropsLayer } from '../src/app/viewport/scene/props';
import { blankMountain } from '../src/core/doc/mountain';
import type { QuadMeshDoc } from '../src/core/doc/types';
import { nodeMaterialScope } from '../src/core/effects/world-effects';
import { recordFromReferenceProp } from '../src/core/props/adopt';
import { IMPORTED_PROP_LEVEL, type ImportedPropRecord } from '../src/core/props/imported';
import { decodeProps, type PropsPayload } from '../src/core/reference/props';
import {
  deleteImportedProp,
  importedPropsPayload,
  renameImportedProp,
  replaceImportedProp,
  saveImportedProp,
} from '../src/server/routes/imported-props';
import { check, failures } from './check';

const root = mkdtempSync(join(tmpdir(), 'slopesmith-moving-material-'));
process.env.SLOPESMITH_PROJECT_ASSETS_ROOT = root;
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: { getElementById: () => ({ textContent: '', className: '' }) },
});
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: { setTimeout: () => 0, setInterval: () => 0 },
});
const { createPropOps } = await import('../src/app/props/operations');

/** What the client is told the catalogue holds: the stored one, or a copied course's own. */
let catalogue: () => Promise<PropsPayload> = importedPropsPayload;
configureWorkspace(true, async url =>
  url.pathname === '/api/custom-props' ? Response.json(await catalogue()) : new Response('', { status: 404 }),
);

const b64 = (view: ArrayBufferView) => Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString('base64');

/** A model of one-triangle parts, each wearing a material of its own named after it. `rate` is the scroll that
 *  material declares, in texture lengths a tick; a part without one stands still. */
type Part = readonly [name: string, rate?: number];
const model = (name: string, ...parts: Part[]): Omit<ImportedPropRecord, 'id'> => ({
  name,
  tris: parts.length,
  subs: parts.map((_, mat) => ({
    mat,
    pos: b64(new Float32Array([0, 0, 0, 100, 0, 0, 0, 100, 0])),
    uv: b64(new Float32Array([0, 0, 1, 0, 0, 1])),
    idx: b64(new Uint32Array([0, 1, 2])),
  })),
  materials: parts.map(([part, rate], id) => ({
    id,
    tex: `Custom/${part}.png`,
    ...(rate
      ? { scroll: { mode: 0, uPerTick: 0, vPerTick: rate, activeDuration: 1, pauseDuration: 0, lifetime: 0 } }
      : {}),
  })),
});
const store = async (name: string, ...parts: Part[]) => (await saveImportedProp(name, model(name, ...parts))).record.id;

/** An editor on `mdoc`, holding the catalogue as it was when it opened — what a page load gives you. */
async function open(mdoc: QuadMeshDoc) {
  const stage = {
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(),
    worldRoot: new THREE.Group(),
    refRoot: new THREE.Group(),
    cb: {},
    gizmo: { dragging: false },
    gizmoKind: null,
    attachGizmo() {},
    detachGizmo() {},
  };
  const assets = createPropAssets();
  let drawn: [part: string, rate: number][] = [];
  assets.propTex.texture = () => new THREE.Texture(); // no picture ever arrives, and none is needed
  assets.propTex.material = (_level, file, effect) => {
    drawn.push([(file ?? '').replace('.png', ''), effect?.uvScroll?.vPerTick ?? 0]);
    return new THREE.MeshLambertMaterial();
  };
  const layer = createPropsLayer(stage as never, assets, {
    authoredLights: [],
    authoredLightsVisible: false,
    authoredRigData: null,
  } as never);
  const ops = createPropOps({
    store: createStore({ mdoc, currentMode: 'props', storedUi: {} }),
    propLevels: new Map(),
    groupDefIdx: new Map(),
    viewport: { registerPropModels: assets.registerPropModels, syncLiveModels: assets.syncLiveModels },
    propLib: { highlight() {} },
    setMode() {},
    scheduleRebuild() {},
    rebuildTools() {},
    updateCmdSheet() {},
  } as unknown as Parameters<typeof createPropOps>[0]);
  await ops.ensurePropLevel(IMPORTED_PROP_LEVEL);
  return {
    /** Put one placement of a model down, and answer its id. */
    place(number: number): string {
      const props = (mdoc.props ??= []);
      const id = `prop:${String(props.length).padStart(4, '0')}`;
      props.push({
        id,
        level: IMPORTED_PROP_LEVEL,
        model: number,
        name: `model ${number}`,
        pos: [0, 0, 0],
        yaw: 0,
        scale: 1,
      });
      ops.stampHeldEffects(id, { level: IMPORTED_PROP_LEVEL, model: number, name: `model ${number}` });
      return id;
    },
    /** What the Library does after an import, a rename, a replace or a delete. */
    reload: () => ops.reloadImportedProps(),
    /** Every part of a placement, with the rate it is drawn moving at. */
    parts(id: string): Record<string, number> {
      drawn = [];
      layer.setPlacedProps(
        mdoc.props!.filter(prop => prop.id === id),
        null,
        [],
        mdoc.effects,
      );
      return Object.fromEntries(drawn);
    },
  };
}

const flowing = { stone: 0, water: 0.01 };
const moves = (actual: Record<string, number>, expected: Record<string, number>, label: string) =>
  check(isDeepStrictEqual(actual, expected), label, JSON.stringify(actual));

try {
  const fountain = await store('fountain', ['stone'], ['water', 0.01]);
  const mdoc = blankMountain('MOVING');
  const editor = await open(mdoc);
  const first = editor.place(fountain);
  moves(editor.parts(first), flowing, 'a placed model moves the material it declared, and only that one');

  // --- the library changes around it -----------------------------------------------------------------
  // Every model is numbered after the ones before it, so each of these changes gives the fountain's materials
  // other numbers than the ones they had when it was placed.
  const arch = await store('arch', ['brick']);
  moves((await open(mdoc)).parts(first), flowing, 'a new model earlier in the library changes nothing');

  await editor.reload();
  const second = editor.place(fountain);
  moves(editor.parts(second), flowing, 'a copy placed after the change moves too, without a page load');
  moves(editor.parts(first), flowing, 'and the first one still does');
  moves((await open(mdoc)).parts(second), flowing, 'the same copy after a page load');

  await store('bench', ['wood'], ['iron']);
  moves((await open(mdoc)).parts(first), flowing, 'a new model with several materials changes nothing');

  await renameImportedProp(arch, 'zebra arch');
  moves((await open(mdoc)).parts(second), flowing, 'renaming another model changes nothing');

  await deleteImportedProp(arch);
  moves((await open(mdoc)).parts(first), flowing, 'deleting another model changes nothing');
  moves((await open(mdoc)).parts(second), flowing, 'whenever the copy was placed');

  // --- a model with more than one moving material -----------------------------------------------------
  const mill = await store('mill', ['wall'], ['race', 0.02], ['wheel'], ['spray', 0.05]);
  const turning = { wall: 0, race: 0.02, wheel: 0, spray: 0.05 };
  const placedMill = (await open(mdoc)).place(mill);
  await store('anvil', ['iron'], ['wood'], ['soot']);
  moves((await open(mdoc)).parts(placedMill), turning, 'each moving material keeps its own rate');

  // The author stops the spray in the Effects editor, so the graph drives fewer materials than the model declares.
  const dry = structuredClone(mdoc);
  const stopSpray = (doc: QuadMeshDoc) => {
    for (const graph of doc.effects!.graphs) if (graph.nodes.length > 1) graph.nodes.pop();
  };
  stopSpray(dry);
  await store('axle', ['steel']);
  moves((await open(dry)).parts(placedMill), { ...turning, spray: 0 }, 'a deleted scroll leaves the others in place');

  // A group draws several models under one placement, and its effect is written for the first of them.
  const group = { id: 'yard', name: 'Yard', level: IMPORTED_PROP_LEVEL, occurrences: 1, lights: [] };
  const member = { relPos: [0, 0, 0] as [number, number, number], relYaw: 0, level: IMPORTED_PROP_LEVEL };
  const yard = structuredClone(mdoc);
  Object.assign(
    yard.props!.find(prop => prop.id === first)!,
    {
      group: group.id,
      groupDefinition: {
        ...group,
        props: [
          { ...member, model: fountain, name: 'fountain' },
          { ...member, model: mill, name: 'mill' },
        ],
      },
    },
  );
  moves(
    (await open(yard)).parts(first),
    { ...flowing, wall: 0, race: 0, wheel: 0, spray: 0 },
    'a group moves the material of the model that declared it, not one of the model beside it',
  );

  // --- a revised copy ---------------------------------------------------------------------------------
  // Revise stores a copy of the model as a record of its own, and the placement keeps its effects.
  const library = decodeProps(await importedPropsPayload());
  const { record } = recordFromReferenceProp(
    library,
    library.models.find(entry => entry.id === mill)!,
    'a mill v2',
  );
  const revised = structuredClone(mdoc);
  revised.props!.find(prop => prop.id === placedMill)!.model = (await saveImportedProp(record.name, record)).record.id;
  moves((await open(revised)).parts(placedMill), turning, 'a revised model moves what the one it was copied from did');

  // --- a mountain saved before nodes named the model's own material -----------------------------------
  // Those hold the id the whole catalogue had for it that day, which nothing kept in step.
  const older = blankMountain('OLDER');
  const olderMill = (await open(older)).place(mill);
  const base = (await importedPropsPayload()).models.find(entry => entry.id === mill)!.subs[0].mat;
  for (const node of older.effects!.graphs.flatMap(graph => graph.nodes))
    node.extensions = { slopesmith: { material: base + nodeMaterialScope(node)! } };
  const olderDry = structuredClone(older);
  stopSpray(olderDry);
  moves((await open(older)).parts(olderMill), turning, 'an older mountain plays as it did');
  moves((await open(olderDry)).parts(olderMill), { ...turning, spray: 0 }, 'also with one of its scrolls deleted');
  await store('awning', ['cloth']);
  moves((await open(older)).parts(olderMill), turning, 'and it still does once the library has changed under it');

  // --- a copy of the course ---------------------------------------------------------------------------
  const course = { id: 'moving', kind: 'project', name: 'MOVING', isoCourses: [], retailData: false } as const;
  const bundle = await publicBundle(
    { ...course, isoCourses: [] },
    {
      origin: 'https://moving.test',
      fetch: (async input => {
        const url = new URL(String(input), 'https://moving.test');
        if (url.pathname === '/api/public/project') return Response.json({ document: mdoc });
        if (url.pathname === '/api/custom-props') return Response.json(await importedPropsPayload());
        return new Response(null, { status: 404 });
      }) satisfies typeof fetch,
    },
  );
  // A copy need not list its models in the library's order: a browser keeps them in the order they arrived.
  bundle.assets.push(bundle.assets.shift()!);
  catalogue = async () => bundleProps(bundle);
  const copied = bundle.document as QuadMeshDoc;
  moves((await open(copied)).parts(first), flowing, 'a copied course moves what the original does');
  moves((await open(copied)).parts(placedMill), turning, 'each at its own rate');
  stopSpray(copied);
  moves((await open(copied)).parts(placedMill), { ...turning, spray: 0 }, 'also with one of its scrolls deleted');
  catalogue = importedPropsPayload;

  // --- the model itself is replaced ---------------------------------------------------------------------
  // The file an author exports next may list its materials in another order, or gain some.
  await replaceImportedProp(fountain, model('fountain', ['bucket'], ['water', 0.03], ['stone']));
  moves(
    (await open(mdoc)).parts(first),
    { bucket: 0, water: 0.01, stone: 0 },
    'after a Replace the declared material moves, at the rate the placement was given',
  );
  await replaceImportedProp(fountain, model('fountain', ['bucket'], ['stone'], ['water', 0.03]));
  moves(
    (await open(mdoc)).parts(first),
    { bucket: 0, stone: 0, water: 0.01 },
    'wherever the new file lists that material',
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}

process.exit(failures ? 1 : 0);
