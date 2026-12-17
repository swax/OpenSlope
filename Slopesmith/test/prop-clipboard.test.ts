// tier: fast

import * as THREE from 'three';
import type { AuthoredLight, PlacedProp, QuadMeshDoc, Screen, V3 } from '../src/core/doc/types';
import { meshFromNet, starterCourse } from '../src/core/doc/mountain';
import { assetVersion } from '../src/core/reference/asset-version';
import { referenceAssetId } from '../src/core/reference/asset-manifest';
import { decodeProps, type LevelProps } from '../src/core/reference/props';
import { configureAssetTransport } from '../src/app/net/asset-versions';
import { placementQuat } from '../src/core/props/pose';
import { AUTHORED_MODEL_LEVEL } from '../src/core/doc/models';
import { attachEffectToProp, createEmptyEffectsDocument, effectAttachments } from '../src/core/effects/authoring';
import { EFFECT_TRIGGER_LEVEL } from '../src/core/effects/trigger-volume';
import { copyPlacements, pasteGhost, pastePlacements } from '../src/core/props/clipboard';
import { createStore, selectedSetLights, setSelectedSet } from '../src/app/state/store';
import { vertexName } from '../src/app/state/mesh-names';
import type { EditViewportPort } from '../src/app/edit/viewport-port';
import type { PropArm } from '../src/app/viewport/scene/props';
import { check, failures } from './check';

/**
 * Props copy / paste (docs/012): the core snapshot — what a copy carries, the anchor a set is carried by, and
 * where a paste lands turned and scaled about it — and the Props / Edit session over it: Ctrl+C / X on a
 * selection, Ctrl+V holding the set as a ghost on the cursor, a click dropping it selected, Esc putting it down.
 */

// The session shares the browser toast helper; give it the one DOM node it captures before importing it.
const toasts: string[] = [];
const toastEl = {
  set textContent(text: string) {
    toasts.push(text);
  },
  className: '',
};
Object.defineProperty(globalThis, 'document', { configurable: true, value: { getElementById: () => toastEl } });
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: { setTimeout: () => 0, setInterval: () => 0, clearTimeout: () => {} },
});
const { createPropClipboard } = await import('../src/app/props/clipboard');
const { createMeshClipboardSession } = await import('../src/app/edit/clipboard');
const { installShortcuts } = await import('../src/app/shortcuts');

type Doc = Pick<QuadMeshDoc, 'name' | 'props' | 'lights' | 'screens' | 'effects' | 'models'>;
const prop = (id: string, extra: Partial<PlacedProp> = {}): PlacedProp => ({
  id,
  level: 'GARI',
  model: 7,
  name: 'Mdl_Sign_1',
  pos: [1, 2, 3],
  yaw: 30,
  scale: 1,
  ...extra,
});
const near = (a: readonly number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]) < 1e-9);
const light = (id: string): AuthoredLight => ({
  id,
  name: 'Blue spotlight',
  kind: 'spot',
  pos: [5, 8, 7],
  dir: [1, 0, 0],
  color: '#4488ff',
  intensity: 2.5,
  reach: 30,
  cone: 25,
  glint: 32,
});

function sourceDoc(): Doc {
  const effects = createEmptyEffectsDocument('SOURCE');
  effects.slots.push({
    id: 'slot:0000',
    name: 'sign flash',
    circumstances: { persistent: null, collision: null, trigger: null },
  } as never);
  attachEffectToProp(effects, 'prop:0000', 'slot:0000', 'collision');
  const screen: Screen = { id: 'screen:0000', prop: 'prop:0000', pos: [0, 1, 0], yaw: 0, width: 4, height: 2 };
  return {
    name: 'SOURCE',
    effects,
    screens: [screen],
    props: [
      prop('prop:0000', { labels: ['label:0000'], solid: true }),
      prop('prop:0001', { line: 'line:0000', pos: [5, 0, 5] }),
      { ...prop('prop:0002'), level: EFFECT_TRIGGER_LEVEL, effectTrigger: { size: [2, 2, 2] } },
    ],
  };
}

// ================= core: what a copy carries =================
{
  const doc = sourceDoc();
  const clip = copyPlacements(doc, [2, 1, 0, 0]);
  check(!!clip && clip.entries.length === 2, 'a trigger volume is not copied, and a repeated index copies once');
  const [sign, member] = clip!.entries;
  check(!('id' in sign.prop) && !('line' in member.prop), 'a copy carries no identity: no id, no line membership');
  check(sign.prop.solid === true && sign.prop.labels?.[0] === 'label:0000', 'but every other field comes along');
  check(
    sign.effect?.slot === 'slot:0000' && sign.effect.circumstance === 'collision',
    'the effect slot it carries is recorded',
  );
  check(
    sign.screens.length === 1 && !('id' in sign.screens[0]) && !('prop' in sign.screens[0]),
    'its attached screen comes too, minus the screen id and the prop it named',
  );
  check(copyPlacements(doc, [2]) === null, 'a selection of nothing copyable copies nothing');
  check(
    near(clip!.anchor, [3, 0, 4]),
    'with no ground to ask, the anchor is the centroid at the lowest origin',
    clip!.anchor.join(),
  );
  const grounded = copyPlacements(doc, [0, 1], (x, z) => (x === 3 && z === 4 ? -1 : null));
  check(near(grounded!.anchor, [3, -1, 4]), 'with ground, it is the centroid on the ground beneath it');

  // Pasting in place, into the mountain it came from.
  const first = pastePlacements(doc, clip!);
  check(first.indices.join() === '3,4' && first.skipped === 0, 'paste appends one placement per entry');
  const [a, b] = first.indices.map(i => doc.props![i]);
  check(a.id === 'prop:0003' && b.id === 'prop:0004', 'each paste mints a fresh id');
  check(a.pos.join() === '1,2,3' && a.yaw === 30, 'with no destination it lands in place, at the source pose');
  check(b.line === undefined, 'a pasted line member is an ordinary prop');
  check(
    effectAttachments(doc.effects!).some(x => x.target.id === a.id && x.slot === 'slot:0000'),
    'the paste SHARES the source effect slot, as ＋ place does',
  );
  const pastedScreen = doc.screens!.find(s => s.prop === a.id);
  check(!!pastedScreen && pastedScreen.id === 'screen:0001', 'its screen is re-attached under a new id');
  a.pos[0] = 99;
  check(doc.props![0].pos[0] === 1 && clip!.entries[0].prop.pos[0] === 1, 'the paste is a deep copy');
  const second = pastePlacements(doc, clip!);
  check(
    second.indices.length === 2 && new Set(doc.props!.map(p => p.id)).size === doc.props!.length,
    'pasting again makes another set, still with unique ids',
  );

  // Into a different mountain.
  const other: Doc = { name: 'OTHER', effects: createEmptyEffectsDocument('OTHER'), models: [] };
  other.effects!.slots.push({
    id: 'slot:0000',
    name: 'unrelated',
    circumstances: { persistent: null, collision: null, trigger: null },
  } as never);
  const own = copyPlacements(
    { ...sourceDoc(), props: [prop('prop:0000', { level: AUTHORED_MODEL_LEVEL, model: 3 }), prop('prop:0001')] },
    [0, 1],
  )!;
  check(pasteGhost(other, own).length === 1, 'the ghost leaves out an authored model that belongs to another mountain');
  const across = pastePlacements(other, own);
  check(across.indices.length === 1 && across.skipped === 1, 'and so does the paste');
  check(
    effectAttachments(other.effects!).length === 0,
    'a slot id is not trusted across mountains: no effect is attached',
  );
}

// A light selected on its own is a complete clipboard selection, even without a props table.
{
  const doc: Doc = { name: 'LIGHTS', lights: [light('light:0000')] };
  const clip = copyPlacements(doc, [], () => 2, ['light:0000']);
  check(!!clip, 'a standalone light copies without any selected props');
  if (clip) {
    check(clip.entries.length === 0 && clip.lights?.length === 1, 'the clipboard contains only the selected light');
    check(near(clip.anchor, [5, 2, 7]), 'a light is carried above the ground beneath its origin');
    const pasted = pastePlacements(doc, clip, { pos: [20, 3, 40], yaw: 90, scale: 2 });
    const copy = doc.lights![1];
    check(pasted.indices.length === 0 && pasted.lights[0] === copy.id, 'a light-only paste returns its new light id');
    check(
      copy.id !== doc.lights![0].id && near(copy.pos, [20, 15, 40]),
      'a light pastes with a fresh id at the carried pose',
    );
    check(
      near(copy.dir!, [0, 0, -1]) && copy.reach === 60,
      'turning and resizing also carries its direction and reach',
    );
    check(
      copy.name === 'Blue spotlight' &&
        copy.color === '#4488ff' &&
        copy.intensity === 2.5 &&
        copy.cone === 25 &&
        copy.glint === 32,
      'the pasted light keeps its name, colour, brightness, cone, and glint',
    );
    copy.pos[0] = 100;
    copy.dir![0] = 1;
    check(
      doc.lights![0].pos[0] === 5 &&
        doc.lights![0].dir![2] === 0 &&
        clip.lights![0].pos[0] === 5 &&
        clip.lights![0].dir![2] === 0,
      'pasting never edits the source or clipboard',
    );
    check(copyPlacements(doc, [], undefined, ['missing']) === null, 'a stale light selection copies nothing');
    const grouped = copyPlacements(
      { ...doc, lights: [{ ...light('light:0000'), assembly: 'group:0000' }] },
      [],
      undefined,
      ['light:0000'],
    )!;
    const other: Doc = { name: 'OTHER' };
    pastePlacements(other, grouped);
    check(
      !other.lights![0].assembly && other.lights![0].name === 'Blue spotlight',
      'a light copied by itself pastes ungrouped across mountains',
    );
    const point: AuthoredLight = {
      id: 'light:0000',
      kind: 'point',
      pos: [1, 4, 3],
      color: '#ffaa44',
      intensity: 1,
      reach: 20,
    };
    const pointDoc: Doc = { name: 'POINT', lights: [point] };
    pastePlacements(
      pointDoc,
      copyPlacements(pointDoc, [], () => 0, [point.id!])!,
      { pos: [10, 0, 20], yaw: 90, scale: 1 },
    );
    check(
      pointDoc.lights![1].kind === 'point' &&
        pointDoc.lights![1].dir === undefined &&
        pointDoc.lights![1].cone === undefined,
      'a default point light also copies without acquiring spotlight fields',
    );
  }
}

// ================= core: where a carried set lands =================
{
  // Two props a metre either side of the anchor along +X; one tilted, one at double size.
  const doc: Doc = {
    name: 'M',
    props: [
      prop('prop:0000', { pos: [9, 1, 0], yaw: 0, scale: 2 }),
      prop('prop:0001', { pos: [11, 0.5, 0], yaw: 10, pitch: 20, roll: 5 }),
    ],
  };
  const clip = copyPlacements(doc, [0, 1], () => 0)!;
  check(near(clip.anchor, [10, 0, 0]), 'the anchor is the centroid on the ground');
  const ghost = pasteGhost(doc, clip);
  check(
    near(ghost[0].pos, [-1, 1, 0]) && near(ghost[1].pos, [1, 0.5, 0]),
    'the ghost poses each placement relative to the anchor, keeping its clearance above the ground',
  );
  check(ghost[1].pitch === 20 && ghost[1].roll === 5 && ghost[0].scale === 2, 'with its own tilt and size');

  const { indices } = pastePlacements(doc, clip, { pos: [100, 7, 50], yaw: 90, scale: 2 });
  const [left, right] = indices.map(i => doc.props![i]);
  // A +90° turn takes +X to −Z (core/props/pose rotateY); offsets double with the scale.
  check(
    near(left.pos, [100, 9, 52]) && near(right.pos, [100, 8, 48]),
    'a drop moves the anchor to the click, turning and scaling the offsets about it',
    `${left.pos.join()} | ${right.pos.join()}`,
  );
  check(left.yaw === 90 && right.yaw === 100, 'the turn adds to each placement’s own');
  check(right.pitch === 20 && right.roll === 5, 'and tilt survives it: the turn composes ahead of the YXZ angles');
  check(left.scale === 4 && right.scale === 2, 'sizes multiply by the drop’s scale');

  // The viewport draws the ghost as the drop pose (pos, turn, size) over each ghost placement's own pose — the
  // props layer's placementPose, twice. A click must land every copy exactly where that drew it.
  const pose = (p: { pos: V3; yaw: number; pitch?: number; roll?: number; scale: number }) =>
    new THREE.Matrix4().compose(
      new THREE.Vector3(...p.pos),
      new THREE.Quaternion(...placementQuat(p)),
      new THREE.Vector3(p.scale, p.scale, p.scale),
    );
  const drop = pose({ pos: [100, 7, 50], yaw: 90, scale: 2 });
  check(
    ghost.every((g, i) => {
      const drawn = drop.clone().multiply(pose(g)).elements,
        landed = pose(doc.props![indices[i]]).elements;
      return drawn.every((v, k) => Math.abs(v - landed[k]) < 1e-9);
    }),
    'every copy lands exactly where the ghost drew it, tilted ones included',
  );
}

// ================= app: the Props / Edit session =================
{
  const doc = {
    ...meshFromNet(
      { rows: 2, cols: 2, spacing: 10, corners: [0, 0, 0, 10, 0, 0, 0, 0, 10, 10, 0, 10], paint: {} },
      { name: 'SOURCE', course: starterCourse(), baseSurface: 1 },
    ),
    ...sourceDoc(),
  };
  const store = createStore({ mdoc: doc, currentMode: 'props', storedUi: {} });
  let mixed = false;
  const calls: string[] = [];
  const view = { arm: null as PropArm | null }; // what the viewport is holding
  const propLevels = new Map<string, LevelProps>();
  const session = createPropClipboard({
    store,
    propLevels,
    edit: { mixedEditSelection: () => mixed },
    setMode: mode => {
      store.currentMode = mode;
      calls.push(`mode:${mode}`);
    },
    viewport: {
      setLightArmed: () => calls.push('light-down'),
      setPropArmed: (next: PropArm | null) => {
        view.arm = next;
      },
      get propPastePlacing() {
        return !!view.arm?.paste;
      },
      groundHeightAt: (x, z, y, source) => (source === 'reference' && x === 3 && z === 4 && y === 5 ? 2 : 0),
    },
    propOps: {
      disarmProp: () => calls.push('disarm'),
      deselectPropOrLight: () => {
        store.selectedProp = null;
        store.multiSel = [];
        store.selectedLight = null;
        store.selectedRefProp = null;
      },
      deleteSelectedProp: () => {
        doc.props!.splice(store.selectedProp!, 1);
        store.selectedProp = null;
      },
      deleteMultiSelProps: () => {
        const ids = new Set(selectedSetLights(store));
        store.mdoc.lights = store.mdoc.lights?.filter(light => !ids.has(light.id!));
        for (const i of [...store.multiSel].sort((x, y) => y - x)) doc.props!.splice(i, 1);
        store.multiSel = [];
      },
      shortPropName: (name: string) => name.replace(/^Mdl_/, '').replace(/_\d+$/, ''),
      ensurePropLevel: async () => {
        calls.push('load');
        return null as never;
      },
      ensureGroupDefs: async () => [],
      prepareReferences: async value => structuredClone(value),
      reloadImportedProps: async () => {
        throw new Error('No custom models expected');
      },
      stampHeldEffects: id => calls.push(`stamp:${id}`),
    },
    deleteSelectedLight: () => {
      store.mdoc.lights = store.mdoc.lights?.filter(light => light.id !== store.selectedLight);
      store.selectedLight = null;
    },
    resetGizmoMode: () => calls.push('move-gizmo'),
    scheduleRebuild: () => {},
    rebuildTools: () => {},
    updateCmdSheet: () => {},
  });

  check(!session.canCopy() && !session.canPaste(), 'nothing selected, nothing copied: neither key acts');
  store.selectedProp = 0;
  store.currentMode = 'edit';
  check(session.canCopy(), 'a placed prop selected in Edit can be copied');
  mixed = true;
  check(!session.canCopy(), 'a mixed Edit selection must be narrowed to props before copying');
  mixed = false;
  store.modelEditId = 'model:0000';
  check(!session.canCopy(), 'editing a model’s geometry does not copy its placement');
  store.modelEditId = null;
  store.currentMode = 'props';
  session.copy();
  check(
    session.count() === 1 && toasts.at(-1)?.startsWith('copied Sign') === true,
    'Ctrl+C copies the selected prop by name',
  );

  await session.paste();
  check(
    session.placing() && view.arm?.paste?.length === 1 && view.arm.baseOffset === 0,
    'Ctrl+V holds the copy on the cursor as a paste ghost',
  );
  check(
    near(view.arm!.paste![0].pos, [0, 2, 0]),
    'hung off the anchor, which a single prop sits on: its own origin, on the ground',
  );
  check(doc.props!.length === 3 && store.selectedProp === null, 'nothing is placed yet, and the selection gives way');
  check(
    calls.includes('load') && calls.includes('disarm') && calls.includes('light-down'),
    'its geometry is loaded and whatever was held is put down',
  );

  session.cancel();
  check(!session.placing() && view.arm === null && doc.props!.length === 3, 'Esc puts the paste down, placing nothing');

  await session.paste();
  session.place([20, 1, 20], 0, 1);
  check(
    doc.props!.length === 4 && near(doc.props![3].pos, [20, 3, 20]),
    'a click drops it where the ghost stood, keeping its clearance above the ground',
  );
  check(store.selectedProp === 3 && calls.includes('move-gizmo'), 'and selects it under the move gizmo');
  check(!session.placing() && view.arm === null, 'one click, one copy: the paste is put down');

  await session.paste();
  view.arm = { level: 'GARI', model: 9, baseOffset: 0 }; // a prop picked from the Library takes the cursor
  check(!session.placing(), 'anything else taking the cursor puts the paste down with it');

  store.selectedProp = null;
  store.multiSel = [0, 1, 2];
  session.cut();
  check(doc.props!.length === 2 && session.count() === 2, 'Ctrl+X copies the set and deletes it');
  check(
    doc.props!.some(p => p.effectTrigger),
    'except a trigger volume in the set, which the clipboard could not take',
  );
  await session.paste();
  session.place([0, 0, 0], 0, 1);
  check(
    doc.props!.length === 4 && store.multiSel.join() === '2,3' && store.selectedProp === null,
    'a dropped set is selected as one set',
  );

  store.railDrawing = true;
  check(!session.canPaste(), 'not while a rail is being drawn: that tool owns the click');
  store.railDrawing = false;

  // Drive the real keyboard router and both clipboard sessions: an earlier mesh copy must not steal Ctrl+V
  // after copying (or cutting) a prop set in Edit, including copies made through the Tools button.
  const noop = () => {};
  const meshClipboard = createMeshClipboardSession({
    store,
    viewport: () =>
      ({
        referenceCopyVertexCount: () => 0,
        setPasteTool: () => calls.push('mesh-paste'),
      }) as unknown as EditViewportPort,
    cageActive: () => true,
    selectedAuthoredVertices: () => store.regionSel,
    editMoveSet: () => [],
    seatMoveGizmo: noop,
    resetGizmoMode: noop,
    refreshHandles: noop,
    deselectEdit: () => {
      store.regionSel = [];
      store.multiSel = [];
      store.selectedProp = null;
    },
    scheduleRebuild: noop,
    rebuildTools: noop,
    updateCmdSheet: noop,
    deleteSelectedMesh: noop,
  });
  let handler: ((event: KeyboardEvent) => void) | null = null;
  let selectedText = '';
  Object.assign(window, {
    addEventListener: (_name: string, listener: (event: KeyboardEvent) => void) => {
      handler = listener;
    },
    getSelection: () => ({ toString: () => selectedText }),
  });
  installShortcuts({
    store,
    viewport: { riding: false, pastePlacing: false, edgeExtrusionStaged: false },
    edit: { ...meshClipboard, mixedEditSelection: () => mixed },
    propClipboard: session,
    propOps: { isReplacingProp: () => false, lightJoinWaitsFor: () => null },
    propDeform: { active: false },
    cageActive: () => true,
    chatFocused: () => false,
  } as unknown as Parameters<typeof installShortcuts>[0]);
  const press = (key: string, extra: Partial<KeyboardEvent> = {}) => {
    let prevented = false;
    handler!({
      key,
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      target: null,
      preventDefault: () => {
        prevented = true;
      },
      ...extra,
    } as KeyboardEvent);
    return prevented;
  };
  const finishLoading = () => new Promise(resolve => setImmediate(resolve));

  {
    const level = 'server:TRICKY_GARI';
    const game = 'ssx-tricky',
      map = 'TRICKY_GARI',
      hash = 'c'.repeat(64);
    const bank = assetVersion(game, map, 'a'.repeat(64));
    const assets = (['prop', 'body'] as const).map(kind => {
      const key = kind === 'prop' ? '7' : '3';
      return { kind, key, hash, files: {}, game, map, id: referenceAssetId(game, map, kind, key, hash) };
    });
    configureAssetTransport(async input => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === '/api/levels') return Response.json({ levels: [level] });
      if (path === '/api/map-asset-version') return Response.json(bank);
      if (path === '/api/map-asset-manifest')
        return Response.json({ schema: 'openslope-assets/v1', game, map, assets });
      throw new Error(path);
    });
    const q = placementQuat({ yaw: 30, pitch: 10, roll: -15 });
    const bankProps = decodeProps({
      level,
      materials: [],
      models: [{ id: 7, name: 'Sign', subs: [] }],
      instances: [
        {
          i: 43,
          m: 7,
          p: [-100, -300, 400],
          q: [q[0], q[2], -q[1], q[3]],
          s: [2, 2, 2],
          n: 'First',
          hs: 42,
          cm: 3,
          px: 3,
        },
        { i: 99, m: 7, p: [-500, -500, 600], q: [0, 0, 0, 1], s: [1, 1, 1], n: 'Second', st: 8, ls: 2 },
      ],
    });
    propLevels.set(level, bankProps);
    store.selectedRefProp = { level, model: 7, name: 'First', sourceIndex: 43, sourceIndices: [43] };
    check(press('c') && session.count() === 1, 'a single reference prop is copyable');
    store.selectedRefProp.sourceIndices = [99, 43, 99];
    const before = structuredClone(doc.props);
    check(
      press('x') && session.count() === 1 && JSON.stringify(before) === JSON.stringify(doc.props),
      'Ctrl+X cannot cut reference props or disturb the previous clipboard',
    );
    check(press('c') && session.count() === 2, 'Ctrl+C copies distinct reference placements, not model or draw ids');
    bankProps.instances[0].loc[0] = -900;
    propLevels.delete(level);
    store.selectedRefProp = null;
    check(press('v'), 'Ctrl+V survives unloading the source');
    await finishLoading();
    const ghost = view.arm?.paste;
    check(
      ghost?.length === 2 && near(ghost[0].pos, [-2, 2, -1]) && near(ghost[1].pos, [2, 4, 1]),
      'the preview is anchored to the reference terrain and preserves relative heights',
    );
    session.cancel();
    check(JSON.stringify(before) === JSON.stringify(doc.props), 'cancel leaves the destination intact');
    await session.paste();
    await session.place([20, 10, 30], 90, 2);
    const [first, second] = doc.props!.slice(-2);
    check(
      first.level === assets[0].id &&
        second.level === first.level &&
        first.nativeCollision?.physicsSource?.level === assets[1].id &&
        first.nativeCollision.physicsSource.instance === 43,
      'pasted geometry and physics use independent pinned assets',
    );
    check(
      first.name === 'First' &&
        near(first.pos, [18, 14, 34]) &&
        near(second.pos, [22, 18, 26]) &&
        near([first.yaw, first.pitch!, first.roll!, first.scale], [120, 10, -15, 4]),
      'pasting turns and scales the set around its anchor while retaining tilt and instance names',
    );
    check(
      first.collisionSound === 42 &&
        second.surface === 8 &&
        second.modePresence === 'showoff' &&
        store.multiSel.length === 2 &&
        calls.includes(`stamp:${first.id}`),
      'instance settings are independent and the new props are selected',
    );
    doc.props = before;
    store.multiSel = [];
  }

  store.currentMode = 'edit';
  store.multiSel = [];
  store.regionSel = [vertexName(doc, 0)!];
  check(
    press('c') && meshClipboard.canPasteVertices() && !session.canPaste(),
    'Ctrl+C on mesh gives the mesh clipboard paste ownership',
  );
  store.regionSel = [];
  store.multiSel = [2, 3];
  check(
    press('c') && session.count() === 2 && !meshClipboard.canPasteVertices(),
    'Ctrl+C on multiple Edit props replaces the older mesh clipboard',
  );
  const originals = structuredClone(doc.props!.slice(2));
  check(press('v'), 'Ctrl+V handles the copied prop set in Edit');
  await finishLoading();
  check(
    String(store.currentMode) === 'props' && calls.includes('mode:props') && view.arm?.paste?.length === 2,
    'paste enters Props mode and previews every copied placement',
  );
  check(
    doc.props!.length === 4 && !calls.includes('mesh-paste'),
    'paste previews without inserting props or starting a mesh paste',
  );
  session.place([30, 0, 40], 0, 1);
  check(
    doc.props!.length === 6 && store.multiSel.join() === '4,5',
    'the click creates and selects both new placements',
  );
  check(
    near(
      doc.props![5].pos.map((v, axis) => v - doc.props![4].pos[axis]),
      originals[1].pos.map((v, axis) => v - originals[0].pos[axis]),
    ),
    'the pasted set keeps the original spacing',
  );
  check(
    doc
      .props!.slice(4)
      .every((p, i) => p.id !== originals[i].id && p.yaw === originals[i].yaw && p.scale === originals[i].scale),
    'both new placements keep their own transforms and receive fresh ids',
  );

  store.currentMode = 'edit';
  check(
    press('x', { ctrlKey: false, metaKey: true }) && doc.props!.length === 4 && store.multiSel.length === 0,
    'Cmd+X cuts the full Edit prop selection and clears it',
  );
  check(session.canPaste(), 'the prop clipboard remains pasteable after cutting clears the selection');
  press('v', { ctrlKey: false, metaKey: true });
  await finishLoading();
  check(view.arm?.paste?.length === 2, 'Cmd+V previews the cut set');
  press('Escape', { ctrlKey: false });
  check(!session.placing() && doc.props!.length === 4, 'Esc cancels the copied set without inserting it');

  store.currentMode = 'edit';
  store.regionSel = [vertexName(doc, 0)!];
  meshClipboard.copySelectedVertices(); // the Tools action, independent of the shortcut listener
  check(meshClipboard.canPasteVertices() && !session.canPaste(), 'a newer mesh copy takes paste ownership back');
  press('v');
  check(
    calls.includes('mesh-paste') && store.currentMode === 'edit',
    'Ctrl+V routes the newer mesh copy without switching modes',
  );
  store.multiSel = [2, 3];
  session.copy(); // the multi-prop panel's Copy action
  check(
    session.canPaste() && !meshClipboard.canPasteVertices(),
    'the panel’s prop Copy action also takes paste ownership',
  );

  // A prop-only Edit selection still uses the prop clipboard. Add a mesh point to exercise the mixed route.
  mixed = true;
  check(
    !press('c') && !press('x') && doc.props!.length === 4,
    'a mixed selection with no mesh component cannot copy or cut only its props',
  );
  store.regionSel = [vertexName(doc, 1)!];
  store.multiSel = [2, 3];
  check(
    press('c') && store.clipboardKind === 'mixed' && meshClipboard.canPasteVertices() && !session.canPaste(),
    'Ctrl+C on a mixed mesh and prop selection gives the combined clipboard paste ownership',
  );
  check(press('v') && calls.includes('mesh-paste'), 'Ctrl+V routes the mixed clipboard to one Edit placement');
  store.regionSel = [vertexName(doc, 1)!];
  store.multiSel = [2, 3];
  check(press('x'), 'Ctrl+X routes a mixed selection through the combined cut action');
  mixed = false;
  // Selection safety and async mode changes must not silently replace the clipboard or enter another mode.
  selectedText = 'prop:0000';
  check(!press('c') && !press('x'), 'selected panel text keeps native copy/cut');
  selectedText = '';
  const input = { matches: () => true } as unknown as EventTarget;
  check(
    !press('c', { target: input }) && !press('v', { target: input }),
    'typing fields retain native clipboard shortcuts',
  );
  store.modelEditId = 'model:0000';
  check(!session.canCopy() && !session.canPaste(), 'a model shape edit cannot copy or paste whole placements');
  store.modelEditId = null;
  store.bridgeRails = [];
  check(!session.canCopy() && !session.canPaste(), 'a bridge in progress retains the Edit tool');
  store.bridgeRails = null;
  const pending = session.paste();
  store.currentMode = 'props'; // a mode change while the geometry promise is pending cancels that request
  await pending;
  check(!session.placing(), 'switching modes during loading does not unexpectedly arm a paste');

  // The reported failure: Ctrl+C / V on one authored light used to fall through both clipboard handlers.
  store.regionSel = [];
  store.controlSel = [];
  store.multiSel = [];
  store.selectedProp = null;
  store.mdoc.lights = [light('light:0000')];
  store.selectedLight = 'light:0000';
  check(
    press('c') && session.count() === 1 && store.clipboardKind === 'props',
    'Ctrl+C handles a standalone light and replaces the previous clipboard',
  );
  if (session.count() === 1) {
    const before = store.mdoc.lights.length;
    const loads = calls.filter(call => call === 'load').length;
    check(press('v'), 'Ctrl+V handles the copied standalone light');
    await finishLoading();
    check(
      session.placing() &&
        view.arm?.paste?.length === 0 &&
        view.arm.pasteLights?.length === 1 &&
        calls.filter(call => call === 'load').length === loads &&
        store.mdoc.lights.length === before,
      'a light paste previews before it inserts anything, without loading a model',
    );
    session.cancel();
    check(!session.placing() && store.mdoc.lights.length === before, 'cancelling a light paste inserts nothing');
    press('v');
    await finishLoading();
    session.place([20, 0, 40], 0, 1);
    check(
      store.mdoc.lights.length === before + 1 && store.selectedLight === store.mdoc.lights.at(-1)!.id,
      'clicking pastes the light and selects the new copy',
    );
    check(near(store.mdoc.lights.at(-1)!.pos, [20, 8, 40]), 'the pasted light keeps its clearance above the ground');
    check(session.summary() === 'Blue spotlight', 'the clipboard describes its light instead of reporting zero props');
    check(
      press('x') && store.mdoc.lights.length === before && store.selectedLight === null,
      'Ctrl+X cuts the selected light',
    );
    store.currentMode = 'edit';
    check(press('v'), 'a cut light remains pasteable from Edit mode');
    await finishLoading();
    check(
      String(store.currentMode) === 'props' && session.placing(),
      'pasting a light from Edit enters Props placement',
    );
    session.place([30, 0, 50], 0, 1);
    check(
      store.mdoc.lights.length === before + 1 && near(store.mdoc.lights.at(-1)!.pos, [30, 8, 50]),
      'a cut light can be placed again',
    );
    store.selectedLight = null;
    setSelectedSet(
      store,
      [],
      store.mdoc.lights.map(light => light.id!),
    );
    check(press('c') && session.count() === 2, 'Ctrl+C captures every light in a light-only set');
    press('v');
    await finishLoading();
    session.place([0, 0, 0], 0, 1);
    check(
      store.mdoc.lights.length === 4 && selectedSetLights(store).length === 2,
      'pasting a light-only set retains the whole new selection',
    );
    check(press('x') && store.mdoc.lights.length === 2, 'Ctrl+X cuts every selected light without requiring a prop');
  }
}

if (failures) process.exitCode = 1;
else console.log('PROP CLIPBOARD PASS');
