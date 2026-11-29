import GUI from 'lil-gui';
import { defaultMountain } from '../src/core/doc/mountain';
import { createStore } from '../src/app/state/store';
import { configureWorkspace } from '../src/app/net/workspace';
import { assetVersion } from '../src/core/reference/asset-version';
import { referenceAssetId } from '../src/core/reference/asset-manifest';
import { createPropOps } from '../src/app/props/operations';
import { createViewportCallbacks } from '../src/app/viewport-callbacks';
import { createTrickTools } from '../src/app/tricks/operations';
import { buildTrickTools } from '../src/app/ui/tool-panels/tricks';
import { buildSpecialPropTools } from '../src/app/ui/tool-panels/special';
import type { GemModel, GemToolSettings } from '../src/core/props/gem';
import type { ToolsContext } from '../src/app/ui/tool-panels/widgets';
import type { LevelProps } from '../src/core/reference/props';

const bank = assetVersion('ssx-tricky', 'TRICKY_ALASKA', 'a'.repeat(64));
const prop = referenceAssetId(bank.game, bank.map, 'prop', '203', '3'.repeat(64));
const ssx3 = assetVersion('ssx-3', 'SSX3_ASS1', 'b'.repeat(64));
const black = referenceAssetId(ssx3.game, ssx3.map, 'prop', '10', 'b'.repeat(64));
const texture = referenceAssetId(bank.game, bank.map, 'texture', 'rail.png', '4'.repeat(64));
const store = createStore({ mdoc: defaultMountain(), currentMode: 'props', storedUi: {} });
const library: LevelProps = {
  level: bank.id,
  models: [
    {
      id: 203,
      name: 'Gem_TrickMultiplier_OrangeX3',
      gemTier: 3,
      subs: [
        {
          mat: -1,
          positions: new Float32Array([0, 0, 0, 100, 0, 0, 0, 100, 0]),
          uvs: new Float32Array(),
          indices: new Uint32Array([0, 1, 2]),
        },
      ],
    },
  ],
  materials: new Map(),
  instances: [],
  crowdFrames: [],
};
configureWorkspace(true, async url => {
  if (url.pathname === '/api/levels') return Response.json({ levels: ['local:ALASKA', 'server:SSX3_ASS1'] });
  if (url.searchParams.get('level') === ssx3.map) {
    if (url.pathname === '/api/map-asset-version') return Response.json(ssx3);
    if (url.pathname === '/api/map-asset-manifest')
      return Response.json({
        schema: 'openslope-assets/v1',
        ...ssx3,
        assets: [{ id: black, kind: 'prop', key: '10', hash: 'b'.repeat(64), files: {} }],
      });
    if (url.pathname === '/api/props/gem-art') return Response.json([{ tier: 10, model: 10 }]);
  }
  if (url.pathname === '/api/map-asset-version') return Response.json(bank);
  if (url.pathname === '/api/map-asset-manifest')
    return Response.json({
      schema: 'openslope-assets/v1',
      game: bank.game,
      map: bank.map,
      assets: [
        { id: prop, kind: 'prop', key: '203', hash: '3'.repeat(64), files: {} },
        { id: texture, kind: 'texture', key: 'rail.png', hash: '4'.repeat(64), files: {} },
      ],
    });
  if (url.pathname === '/api/props/gem-art') return Response.json([{ tier: 3, model: 203 }]);
  if (url.pathname === '/api/props/native-art')
    return Response.json({
      gemLevel: 'ALASKA',
      gemTiers: [
        {
          tier: 3,
          model: 203,
          effect: {
            key: 'gem:ALASKA:3',
            circumstances: {
              collision: [
                {
                  mainType: 14,
                  semanticType: 'score.multiplier',
                  payload: { MultiplierScore: 3 },
                  references: {},
                },
              ],
            },
          },
        },
      ],
      railSkins: {},
    });
  return new Response('', { status: 404 });
});
const viewport = {
  terrainVersion: 'fixture',
  terrainBelow: (_x: number, y: number) => (y >= 25 ? 25 : y >= 20 ? 20 : null),
  terrainNearestAt: () => 20,
  railSkins: {},
  registerPropModels() {},
  setRailSkins() {},
  setGemModels() {},
  setPropArmed() {},
  setLightArmed() {},
  setRailArmed() {},
  setGemArmed() {},
  setLineDrawing() {},
  snapPoint: (pos: number[]) => pos,
};
const propLevels = new Map([
  ['ALASKA', library],
  [bank.id, library],
  [prop, { ...library, level: prop }],
  [
    black,
    { ...library, level: black, models: [{ ...library.models[0], id: 10, name: 'mdl_ASS1_multid_1001', gemTier: 10 }] },
  ],
  ['@import', { ...library, level: '@import', models: [{ id: 1, name: 'Crate', subs: library.models[0].subs }] }],
]);
const ops = createPropOps({
  store,
  viewport,
  groupDefIdx: new Map(),
  propLevels,
} as unknown as Parameters<typeof createPropOps>[0]);
const gemTool: GemToolSettings = { height: 2, value: 3, artwork: 'tricky-orange' };
const header = document.createElement('div');
document.body.append(header);
let gui: GUI | undefined;
let opened: string | undefined;
const context = {
  store,
  viewport,
  gemTool,
  propLevels,
  propPreview: { hide() {} },
  scheduleRebuild() {},
  rebuildTools: render,
  cancelPlacement() {},
  deleteSelectedProp() {},
  selectSpecialProp(id: string) {
    store.selectedGem = null;
    store.selectedProp = store.mdoc.props!.findIndex(prop => prop.id === id);
    store.gemArmed = false;
    store.specialPropView = undefined;
    render();
  },
  goToEffects() {
    opened = 'effects';
  },
} as unknown as ToolsContext;
function render() {
  gui?.destroy();
  gui = new GUI();
  context.gui = gui;
  context.editSection = (_id, title) => gui!.addFolder(title);
  if (store.gemArmed || store.selectedGem !== null) buildTrickTools(context);
  else if (store.selectedProp !== null) buildSpecialPropTools(context);
}
let libraryPick: ((model: GemModel) => void) | undefined;
const tools = createTrickTools({
  store,
  viewport,
  gemTool,
  propLibToggle: header,
  ensurePropLevel: ops.ensurePropLevel,
  prepareGem: ops.prepareGem,
  editableGem: ops.editableGem,
  selectSpecialProp: context.selectSpecialProp,
  modelName: (level: string, id: number) => propLevels.get(level)?.models.find(model => model.id === id)?.name,
  chooseModel(choose: (model: GemModel) => void) {
    libraryPick = choose;
  },
  toggleTricks() {
    store.tricksVisible = true;
  },
  setMode() {},
  scheduleRebuild() {},
  rebuildTools: render,
  log() {},
} as unknown as Parameters<typeof createTrickTools>[0]);
Object.assign(context, {
  deleteSelectedGem: tools.deleteSelectedGem,
  changeGemArtwork: tools.changeGemArtwork,
  changeLegacyGemValue: tools.changeLegacyGemValue,
  pickGemModel: tools.pickGemModel,
  refreshGemGhost: tools.refreshGemGhost,
});
const callbacks = createViewportCallbacks({
  store,
  edit: { viewportCallbacks: {}, resetGizmoMode() {} },
  viewport: () => viewport,
  propOps: () => ops,
  gemTool,
  placementArtwork: tools.placementArtwork,
  scheduleRebuild() {},
  rebuildTools: render,
} as unknown as Parameters<typeof createViewportCallbacks>[0]);
const drop = document.createElement('button');
drop.textContent = 'Drop gem';
drop.onclick = () => {
  void callbacks.onPlaceGem!([10, 20 + gemTool.height, 30]);
};
document.body.append(drop);
(window as unknown as { gemPlacement: unknown }).gemPlacement = {
  state: () => ({ document: store.mdoc, advanced: store.specialPropView, opened }),
  armRail: (texture: string) => tools.armRail({ texture }),
  chooseCrate: () => libraryPick!({ level: '@import', model: 1, name: 'Crate' }),
  selectLegacyGem: () => {
    store.mdoc.gems = [{ id: 'gem:legacy', pos: [0, 2, 1], value: 3 }];
    callbacks.onSelectGem!('gem:legacy');
  },
  selectGem: (index: number) => callbacks.onSelectProp!(index),
};
