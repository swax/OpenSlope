import { authoredSplineId, splineEffectUses } from '../../../core/effects/authoring';
import type { Rail } from '../../../core/doc/types';
import type { EffectNode } from '../../../core/effects/document';
import { GEM_PRESETS, type GemTarget } from '../../../core/props/gem';
import { mapGame } from '../../../core/reference/map-game';
import { mphText } from '../../../core/math/units';
import {
  isMotionPath,
  railHasTube,
  railMaterialLabel,
  railStyle,
  railTubeTexture,
  RAIL_MATERIAL_OPTIONS,
} from '../../../core/rails/rails';
import { textureRefUrl } from '../../net/asset-paths';
import { surfaceFor } from '../../ride/physics-math';
import { detail, note, texturePreview, tip, typedRange } from '../components/gui';
import { toast } from '../components/toast';
import { pathHandleActions, placementCancelButton, type ToolsContext } from './widgets';

const GEM_HEIGHT_SLIDER_MAX = 100;

/**
 * The Tricks toolbox (Props mode's rail / gem sub-tools): a selected gem's tier or the gem placement defaults,
 * and a grind rail's height / material / pipe / solid / supports / starts-off controls plus the draw /
 * resume / delete actions. Each ends in the shared cancel back to the launcher both tools are entered from.
 */

/** Hold the same ground surface while adjusting height, even if the slider carries the gem past another deck. */
function selectedGemHeight({ viewport }: ToolsContext, gem: GemTarget) {
  let ground = 0;
  let lastX: number, lastY: number, lastZ: number, lastTerrain: string;
  function groundAtGem() {
    const [x, y, z] = gem.pos;
    const terrain = viewport.terrainVersion;
    if (x !== lastX || y !== lastY || z !== lastZ || terrain !== lastTerrain) {
      ground = viewport.terrainBelow(x, y, z) ?? viewport.terrainNearestAt(x, z, y) ?? 0;
      [lastX, lastY, lastZ] = gem.pos;
      lastTerrain = terrain;
    }
    return ground;
  }
  return {
    get height() {
      return gem.pos[1] - groundAtGem();
    },
    set height(value: number) {
      if (!Number.isFinite(value)) return;
      gem.pos[1] = groundAtGem() + value;
      lastY = gem.pos[1];
    },
  };
}

/** Both sides of placement use the same controls, bound to the next drop or the selected pickup. */
export function gemSettings(ctx: ToolsContext, prop?: GemTarget, score?: EffectNode['payload']) {
  const gui = ctx.editSection('gem-settings', prop ? 'Selected gem' : 'Next gem');
  const artwork = prop ?? ctx.gemTool.artwork;
  const presets = Object.entries(GEM_PRESETS);
  const options: Record<string, string> = Object.fromEntries(presets.map(([id, preset]) => [preset.label, id]));
  let selected = typeof artwork === 'string' ? artwork : 'current';
  if (typeof artwork !== 'string') {
    if ('model' in artwork) {
      const model = ctx.propLevels.get(artwork.level)?.models.find(model => model.id === artwork.model);
      const game = mapGame({ name: artwork.level });
      const preset = presets.find(([, entry]) => entry.game === game && entry.tier === model?.gemTier);
      if (preset) selected = preset[0];
      else options[`Prop Library · ${model?.name ?? artwork.name}`] = 'current';
    } else options['Original gem model'] = 'current';
  }
  gui
    .add({ model: selected }, 'model', options)
    .name('Model')
    .onChange((id: keyof typeof GEM_PRESETS | 'current') => {
      if (id !== 'current') void ctx.changeGemArtwork(id, prop);
    });
  gui.add({ pick: () => ctx.pickGemModel(prop) }, 'pick').name('Choose from Prop Library…');
  const multiplier = (target: { value: number }) =>
    tip(
      gui.add(target, 'value', 1, 10, 1).name('score multiplier'),
      'The multiplier awarded to the rider’s next trick.',
    );
  if (!prop) multiplier(ctx.gemTool).onChange(ctx.scheduleRebuild);
  else if (!('model' in prop))
    multiplier({ value: prop.value ?? 2 }).onFinishChange((v: number) => void ctx.changeLegacyGemValue(prop, v));
  else if (score) {
    multiplier({ value: Number(score.MultiplierScore ?? 2) }).onChange((v: number) => {
      if (!Number.isFinite(v)) return;
      score.MultiplierScore = v;
      ctx.scheduleRebuild();
    });
  }
  if (prop) {
    tip(
      typedRange(gui.add(selectedGemHeight(ctx, prop), 'height', 0, GEM_HEIGHT_SLIDER_MAX, 0.1), {})
        .name('height above ground (m)')
        .listen()
        .onChange(ctx.scheduleRebuild),
      'Vertical distance from the terrain at this gem. Outside the terrain, height is measured from map zero.',
    );
  }
  return gui;
}

/**
 * The Tricks Tools: the controls for whichever trick object is actually in hand.
 *
 * There is no Rail | Gem selector any more. **Add rail pipe** and **Add gem** in the idle Prop Tools launcher
 * are the way into each tool, so a second chooser inside the panel offered a route the author had already taken —
 * and one that could disagree with the thing they had selected. The panel reports the tool it is in instead:
 * a gem selected or the Gem tool held shows the gem controls, and everything else here is a rail's.
 */
export function buildTrickTools(ctx: ToolsContext) {
  const { store } = ctx;
  if (store.selectedGem !== null || store.gemArmed) {
    buildGemTools(ctx);
    return;
  }
  buildRailTools(ctx);
}

/** The same artwork choices apply to new placements and to gems in older mountain documents. */
function buildGemTools(ctx: ToolsContext) {
  const { gui, store, propPreview, gemTool, deleteSelectedGem } = ctx;
  propPreview.hide();
  const gem = store.selectedGem === null ? undefined : store.mdoc.gems?.find(entry => entry.id === store.selectedGem);
  gemSettings(ctx, gem);
  if (gem) {
    gui.add({ props: () => ctx.goToGemToolbox(gem.id!, 'props') }, 'props').name('Prop settings');
    gui.add({ effects: () => ctx.goToGemToolbox(gem.id!, 'effects') }, 'effects').name('Effects');
    gui.add({ del: deleteSelectedGem }, 'del').name('Delete gem');
    gui.add({ done: ctx.cancelPlacement }, 'done').name('Deselect');
    return;
  }
  const placement = ctx.editSection('gem-placement', 'Placement');
  tip(
    typedRange(placement.add(gemTool, 'height', 0, GEM_HEIGHT_SLIDER_MAX, 0.1), { min: 0 })
      .name('height above ground (m)')
      .onChange(ctx.refreshGemGhost),
    'How high gems float above the ground.',
  );
  const prop = store.selectedProp === null ? undefined : store.mdoc.props?.[store.selectedProp];
  if (prop?.specialKind === 'gem' && prop.id) {
    const id = prop.id;
    const last = ctx.editSection('gem-last', 'Last placed gem');
    const select = () => ctx.selectSpecialProp(id);
    last.add({ select }, 'select').name('Edit gem');
    last
      .add(
        {
          open: () => {
            select();
            store.specialPropView = `prop:${id}`;
            ctx.rebuildTools();
          },
        },
        'open',
      )
      .name('Prop settings');
    last
      .add(
        {
          effects: () => {
            select();
            ctx.goToEffects();
          },
        },
        'effects',
      )
      .name('Effects');
  }
  placementCancelButton(ctx);
}

/** Tools for grind rails: while drawing, a hint + the height / material the next points land at; once a rail
 *  node is selected, its rail's height (re-floats every node) + material + delete-node / delete-rail. Height changes
 *  raise / lower the whole rail so it keeps its shape above the slope (docs/014). */
function buildRailTools(ctx: ToolsContext) {
  const {
    gui,
    store,
    propPreview,
    scheduleRebuild,
    rebuildTools,
    deleteSelectedRail,
    deleteSelectedRailNode,
    finishRail,
  } = ctx;
  propPreview.hide(); // no prop thumbnail for a rail
  const rail = store.selectedRail !== null ? store.mdoc.rails?.[store.selectedRail] : undefined;
  if (!rail) return; // no rail selected — the Add rail pipe button's tooltip explains laying one
  const motionPath = isMotionPath(rail);
  const tube = railHasTube(rail);
  const selected = store.selectedRailNodes;
  if (!store.railDrawing) {
    detail(
      gui,
      selected.length === 1
        ? `Point ${selected[0] + 1} of ${rail.nodes.length}`
        : `${selected.length} of ${rail.nodes.length} points selected`,
      'selection',
    );
    note(gui, 'Shift-click points to add or remove · double-click the rail to select all points');
  }
  // height re-floats every node by the delta, so the rail keeps its shape as it moves up / down the slope
  let lastH = rail.height;
  tip(
    typedRange(gui.add(rail, 'height', 0, 12, 0.1), {})
      .name('height (m)')
      .onChange((h: number) => {
        const dy = h - lastH;
        lastH = h;
        for (const n of rail.nodes) n[1] += dy;
        scheduleRebuild();
      }),
    motionPath
      ? 'Ground offset for newly laid path points; moves the complete path vertically.'
      : 'How high the rail floats above the ground — moves every point up / down together.',
  );
  if (!motionPath) {
    // Two controls, because they answer two independent questions. The material is the GRIND SURFACE — the
    // native SplineStyle, which decides how the board sounds and slides (ride/board-audio, ride/physics
    // surfaceFor) — and it means exactly as much on a curve with no pipe as on one with, which is why "wood"
    // and "no pipe" is not the contradiction it looks like: that pair is a log rail. It also picks the pipe's
    // default texture when there is one, but the ride feel is the point.
    tip(
      gui
        .add(rail, 'style', RAIL_MATERIAL_OPTIONS)
        .name('material')
        .onChange(() => {
          scheduleRebuild();
          rebuildTools();
        }),
      'What the board rides: ice is fastest and slipperiest, metal close behind, wood slower and draggy.',
    );
    // The pipe and the grind are separate records on disc (docs/014), so they are separable here: turn this
    // off and the curve ships alone, to be laid along a log, a handrail or a roof edge that is already there.
    const pipe = { pipe: tube };
    tip(
      gui
        .add(pipe, 'pipe')
        .name('build pipe')
        .onChange((on: boolean) => {
          rail.bare = on ? undefined : true;
          scheduleRebuild();
          rebuildTools();
        }),
      'Build this rail its own tube prop. Off: the grind curve ships alone, laid along existing shapes.',
    );
    // The material is not a paint choice: metal, wood and ice are three rows of the ride's own surface table
    // and they ride differently. Read off the contract rather than
    // written down here, so the numbers cannot drift from the table the test ride actually uses.
    const surface = surfaceFor(railStyle(rail));
    note(
      gui,
      `Rides surface ${surface.type} “${surface.name}” — settles near ${mphText(surface.target)}, ` +
        `drag ${surface.drag.toFixed(2)}.`,
    );
    // lil-gui binds to the property, so materialize the optional flags before offering the checkboxes
    if (tube) {
      tubeTexture(ctx, rail);
      rail.solid = rail.solid ?? false;
      rail.supports = rail.supports ?? false;
      tip(
        gui
          .add(rail, 'solid')
          .name('solid tube')
          .onChange(() => {
            scheduleRebuild();
          }), // rebuild = persist; the tube looks the same
        'The tube blocks and bumps riders. Off: riders pass through it and only the grind connects.',
      );
      tip(
        gui
          .add(rail, 'supports')
          .name('support posts')
          .onChange(() => {
            scheduleRebuild();
          }),
        'A post under each rail point, down to the ground it was laid on. Posts are always solid.',
      );
    }
    rail.startsOff = rail.startsOff ?? false;
    tip(
      gui
        .add(rail, 'startsOff')
        .name('starts off')
        .onChange(() => {
          scheduleRebuild();
        }),
      'Ship the rail off until a Rail on / off effect switches it in.',
      'Retail’s fallen trunk works this way — grindable only once the tree is down. ' +
        (tube
          ? 'The tube is still drawn and still bumps; the grind just cannot be caught until switched on.'
          : 'Whatever the curve follows is untouched; the grind just cannot be caught until switched on.'),
    );
    // A rail cannot own an effect, so nothing about it says an effect is watching. Deleting or re-laying one
    // that a toggle names breaks that effect silently, and this is the only place the author would find out.
    const uses = store.mdoc.effects ? splineEffectUses(store.mdoc.effects, authoredSplineId(rail)) : [];
    if (uses.length)
      note(
        gui,
        `${uses.length} effect node${uses.length === 1 ? '' : 's'} ` +
          `${uses.length === 1 ? 'names' : 'name'} this rail — Effects view lists them on the rail itself.`,
      );
    else if (rail.startsOff)
      note(
        gui,
        'Nothing switches this rail on, so nobody can grind it. ' +
          'Add a Rail on / off node in Effects view, or untick “starts off”.',
      );
  }
  if (store.railDrawing) {
    gui.add({ done: () => finishRail() }, 'done').name(motionPath ? '✔ finish path' : '✔ finish rail');
  } else {
    gui.add({ more: () => resumeRail(ctx) }, 'more').name('✚ add more points');
    if (selected.length)
      gui
        .add({ delN: () => deleteSelectedRailNode() }, 'delN')
        .name(selected.length === 1 ? '✕ delete this point' : '✕ delete selected points');
    if (rail.nodes.length >= 2 && store.selectedNode !== null) pathHandleActions(ctx, gui);
  }
  gui.add({ del: () => deleteSelectedRail() }, 'del').name(motionPath ? '✕ delete path' : '✕ delete rail');
  placementCancelButton(ctx);
}

/**
 * The tube's texture, shown as the tile it wears. The material decides the DEFAULT — each borrowed off a
 * shipped model (docs/014), metal's being the game's own red/white rail — and a pick here overrides it for this
 * rail alone, surviving a later material change. A look only: the ride stays the material's.
 */
function tubeTexture(ctx: ToolsContext, rail: Rail) {
  const { gui, store, viewport, library, scheduleRebuild, rebuildTools } = ctx;
  const material = railMaterialLabel(railStyle(rail)).toLowerCase();
  const worn = railTubeTexture(rail, viewport.railSkins);
  const own = rail.texture !== undefined;
  // Written through the rail's id at the moment of the pick: the picker answers later, by which time an undo
  // may have swapped the document (and this `rail` object) out from under it.
  const setTexture = (ref: string | undefined) => {
    const target = store.mdoc.rails?.find(r => r.id === rail.id);
    if (!target) return;
    if (ref === undefined) delete target.texture;
    else target.texture = ref;
    scheduleRebuild();
    rebuildTools();
  };
  texturePreview(gui, {
    label: 'tube texture',
    src: worn ? textureRefUrl(worn) : null,
    value: own
      ? (worn ?? 'No texture — untextured clay')
      : worn
        ? `${worn} — the ${material} default`
        : `No ${material} default — untextured clay`,
    hint: 'Click to choose a tile from the Texture Library, or clear it back to clay.',
    onOpen: () =>
      library.openPick({
        title: `Choose a tube texture — ${rail.name || 'rail'}`,
        current: worn,
        onPick: ref => setTexture(ref ?? ''),
      }),
  });
  if (own) {
    tip(
      gui.add({ reset: () => setTexture(undefined) }, 'reset').name(`↺ ${material} default`),
      `Wear the texture every ${material} rail gets by default.`,
    );
  }
}

/** Resume laying points onto the selected rail (the Tools "add more points" button). */
function resumeRail(ctx: ToolsContext) {
  const { store, viewport, scheduleRebuild, rebuildTools } = ctx;
  if (store.selectedRail === null) return;
  store.selectedNode = null;
  store.selectedRailNodes = [];
  store.railDrawing = true;
  viewport.setRailArmed(true);
  scheduleRebuild();
  rebuildTools();
  toast('click the mountain to add more points — Enter / Esc to finish', 'info');
}
