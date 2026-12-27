// tier: fast

/**
 * A model that moves one of its materials moves that one in the exported map too, and holds the rest still
 * (docs/032 · animation).
 *
 * The folder says how a surface moves twice, once for each kind of reader, so every case here is asked both ways:
 *
 * - Unity takes the rate off a draw's own material tag, `mat_<id>_scr<k>` in Props.obj.
 * - The disc tables have no such tag. There an instance scrolls whole, at whatever the always-on chain of its
 *   slot runs last, so a moving surface has to be an instance of its own [Trailmap: 170-materials].
 *
 * `unity` and `disc` below read the exported files the way those two do. Neither knows how the exporter names or
 * orders anything: a placement's instances are the ones standing where it stands.
 *
 * Run: tsx test/moving-material-export.test.ts
 */
import { isDeepStrictEqual } from 'node:util';
import type { EditDoc } from '../src/core/doc/doc-edit';
import { blankMountain } from '../src/core/doc/mountain';
import type { PlacedProp } from '../src/core/doc/types';
import {
  addEffectTemplate,
  addEffectTemplateToProp,
  attachEffectToProp,
  attachModelEffectsToProp,
  bindInstanceHop,
  bindRiderTeleport,
  createEmptyEffectsDocument,
  effectAttachments,
  effectNode,
} from '../src/core/effects/authoring';
import type { EffectGraph, EffectNode, EffectsDocument } from '../src/core/effects/document';
import { buildExportFolder, type ExportFolderOptions } from '../src/core/export/folder';
import { toRaw } from '../src/core/export/level';
import type { ExportProvider } from '../src/core/export/provider';
import { importedSpinAnimation, IMPORTED_PROP_LEVEL } from '../src/core/props/imported';
import { decodeProps, modelDeclaredScrolls, type PropsPayload } from '../src/core/reference/props';
import { check, failures } from './check';

const b64 = (view: ArrayBufferView) => Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString('base64');

// --- the models ----------------------------------------------------------------------------------------

/** One part of a model: a triangle wearing a material named after it. `rate` is the scroll that material declares,
 *  in texture lengths a tick. `turns` puts the part on the model's spinning object, and `rides` on one that hangs
 *  from it. `flips` gives the material a second picture. */
interface Part {
  rate?: number;
  turns?: boolean;
  rides?: boolean;
  flips?: boolean;
}
const catalogue: PropsPayload = { level: IMPORTED_PROP_LEVEL, models: [], instances: [], materials: [] };
function model(name: string, parts: Record<string, Part>, extra: Partial<PropsPayload['models'][number]> = {}): number {
  const id = catalogue.models.length,
    base = catalogue.materials.length,
    entries = Object.entries(parts);
  const spin = importedSpinAnimation([{ pivot: [0, 0, 0], axis: [0, 0, 1], revsPerSecond: 0.5 }])!;
  const [axle] = spin.objectOf,
    hung = spin.animation.objects.push({
      parent: axle,
      restPosition: [0, 0, 0],
      restRotation: [0, 0, 0, 1],
      restScale: [1, 1, 1],
    });
  const turning = entries.some(([, part]) => part.turns);
  catalogue.materials.push(
    ...entries.map(([part, { rate, flips }], own) => ({
      id: base + own,
      own,
      tex: `Custom/${part}.png`,
      ...(flips ? { frames: [`Custom/${part}.png`, `Custom/${part}2.png`] } : {}),
      ...(rate
        ? { scroll: { mode: 0, uPerTick: 0, vPerTick: rate, activeDuration: 1, pauseDuration: 0, lifetime: 0 } }
        : {}),
    })),
  );
  catalogue.models.push({
    id,
    name,
    tris: entries.length,
    subs: entries.map(([, part], k) => ({
      mat: base + k,
      pos: b64(new Float32Array([0, 0, 100 * k, 100, 0, 100 * k, 0, 100, 100 * k])),
      uv: b64(new Float32Array([0, 0, 1, 0, 0, 1])),
      idx: b64(new Uint32Array([0, 1, 2])),
      ...(turning ? { object: part.turns ? axle : part.rides ? hung - 1 : 0 } : {}),
    })),
    ...(turning ? { animation: spin.animation } : {}),
    ...extra,
  } as PropsPayload['models'][number]);
  return id;
}

const fountain = model('fountain', { stone: {}, water: { rate: 0.01 } });
const mill = model('mill', { wall: {}, race: { rate: 0.02 }, wheel: {}, spray: { rate: 0.05 } });
const falls = model('falls', { sheet: { rate: 0.02 }, foam: { rate: 0.05 } });
const river = model('river', { bed: { rate: 0.03 } });
const carousel = model('carousel', { moat: { rate: 0.01 }, base: {}, ring: { turns: true } });
const paddles = model('paddles', { frame: {}, blades: { rate: 0.04, turns: true }, trim: { rate: 0.03, rides: true } });
const sign = model('sign', { post: {}, neon: { rate: 0.01, flips: true } });
const steam = { fields: { U0: 1, U1: 2 } };
const geyser = model('geyser', { rock: {}, pool: { rate: 0.01 } }, { emitters: [steam, steam] as never });
const hull = { pos: b64(new Float32Array([0, 0, 0, 100, 0, 0, 0, 100, 100])), idx: b64(new Uint32Array([0, 1, 2])) };
const hulled = model('hulled', { stone: {}, water: { rate: 0.01 } }, { collision: hull });

const library = decodeProps(structuredClone(catalogue));

// --- a mountain that places them -------------------------------------------------------------------------

/** Every placement stands somewhere of its own, which is how its instances are found again. */
function mountain() {
  const doc = blankMountain('MOVING') as unknown as EditDoc;
  const effects = createEmptyEffectsDocument('MOVING');
  doc.props = [];
  doc.effects = effects;
  return {
    doc,
    effects,
    /** Put a model down as the editor does, with the effects it declares for itself. */
    place(number: number, extra: Partial<PlacedProp> = {}): PlacedProp {
      const at = doc.props!.length;
      const placed: PlacedProp = {
        id: `prop:${String(at).padStart(4, '0')}`,
        level: IMPORTED_PROP_LEVEL,
        model: number,
        name: library.models[number].name,
        pos: [10 * (at + 1), 2, 30],
        yaw: 0,
        scale: 1,
        ...extra,
      };
      doc.props!.push(placed);
      const source = library.models[number];
      attachModelEffectsToProp(effects, placed.id!, {
        emitters: source.emitters ?? [],
        scrolls: modelDeclaredScrolls(library, source),
        clip: !!source.animation?.objects.length,
      });
      return placed;
    },
    /** What a placement always runs. */
    always(pp: PlacedProp): EffectGraph {
      const { slot } = effectAttachments(effects).find(item => item.target.id === pp.id)!;
      const { persistent } = effects.slots.find(item => item.id === slot)!.circumstances;
      return effects.graphs.find(graph => graph.id === persistent)!;
    },
  };
}

// --- the exported folder, read back -----------------------------------------------------------------------

const provider = {
  groupDefs: async () => new Map(),
  modelGeometry: async () => () => null,
  materialTables: async () => new Map(),
  importedProps: async () => structuredClone(catalogue),
  soundIndex: async () => null,
  customSound: async () => new Uint8Array(),
  courseEffectSound: async () => new Uint8Array(),
  namedEffectSound: async () => new Uint8Array(),
  environmentEffectSound: async () => new Uint8Array(),
  skybox: async () => ({ files: [], log: [] }),
  stageRaceMusic: async () => ({ status: 'cleared', files: [], remove: [] }),
  discRecipePaths: async () => ({ exportDir: 'MOVING', levelData: 'DONOR', levelDataRelative: '../DONOR' }),
} as unknown as ExportProvider;

interface Row {
  InstanceName: string;
  ModelID: number;
  Location: number[];
  UVScroll: boolean;
  EffectSlotIndex: number;
  CollsionMode: number;
  CollsionModelPaths: string[];
  Sounds: { CollisonSound: number; ExternalSounds: unknown[] };
  [field: string]: unknown;
}
interface Model {
  AnimTime: number;
  ModelObjects: { MeshData: { MaterialID: number }[] }[];
}
type Rates = Record<string, number>;

async function exported(doc: EditDoc, options: ExportFolderOptions = {}) {
  const folder = await buildExportFolder(doc, provider, { lighting: false, ...options });
  const text = (name: string) => {
    const file = folder.files.find(entry => entry.path === name);
    return file ? new TextDecoder().decode(file.bytes) : null;
  };
  const json = (name: string) => JSON.parse(text(name) ?? 'null');
  const materials = json('Materials.json').Materials as { TexturePath: string }[];
  const picture = (id: number) => materials[id].TexturePath.replace(/^p_Custom_|\.png$/g, '');
  const instances = json('Instances.json').Instances as Row[];
  const models = json('Models.json').Models as Model[];
  const effects = json('Effects.json') as EffectsDocument;
  const standing = (pp: PlacedProp) => instances.filter(row => isDeepStrictEqual(row.Location, toRaw(pp.pos)));
  /** The lines of Props.obj that draw an instance. A folder made for a disc straight away has none. */
  const blocks = new Map(
    (text('Props.obj') ?? '').split(/^o /m).map(block => [Number(/^inst(\d+)_/.exec(block)?.[1] ?? -1), block]),
  );
  const drawn = (row: Row) => blocks.get(instances.indexOf(row)) ?? '';
  const pictures = (row: Row) =>
    models[row.ModelID].ModelObjects.flatMap(object => object.MeshData.map(mesh => picture(mesh.MaterialID)));
  const chain = (row: Row, when: 'persistent' | 'collision' = 'persistent'): EffectNode[] => {
    const slot = effects.slots[row.EffectSlotIndex];
    return effects.graphs.find(graph => graph.id === slot?.circumstances[when])?.nodes ?? [];
  };

  /** Which slot the packers give an instance. They do not read Instances.json for it: they follow an attachment's
   *  target to the group it baked as, and an instance holds one effect. */
  const ext = effects.extensions!.slopesmith as { bakedGroups: Record<string, string[]> };
  const packed = new Map<string, number>();
  for (const attachment of effectAttachments(effects).filter(item => item.enabled))
    for (const name of ext.bakedGroups[attachment.target.id] ?? []) {
      if (packed.has(name)) recordClash(name);
      packed.set(
        name,
        effects.slots.findIndex(slot => slot.id === attachment.slot),
      );
    }
  for (const row of instances)
    if ((packed.get(row.InstanceName) ?? -1) !== row.EffectSlotIndex) recordClash(row.InstanceName);

  return {
    text,
    standing,
    pictures,
    drawn,
    chain,
    models,
    effects,
    log: folder.log.join('\n'),
    /** The instance a picture of a placement is drawn by. */
    drawing: (pp: PlacedProp, name: string) => standing(pp).find(row => pictures(row).includes(name))!,
    unity(pp: PlacedProp): Rates {
      const speeds = json('Scroll.json')?.Speeds ?? [];
      const rates: Rates = {};
      for (const row of standing(pp))
        for (const [, id, k] of drawn(row).matchAll(/^usemtl mat_(\d+)(?:_scr(\d+))?/gm))
          rates[picture(Number(id))] = k === undefined ? 0 : speeds[Number(k)].V;
      return rates;
    },
    disc(pp: PlacedProp): Rates {
      const rates: Rates = {};
      for (const row of standing(pp)) {
        const running = chain(row).filter(node => node.mainType === 0);
        const scroll = (running.at(-1)?.payload.type0 as { UVScroll?: { U2: number } } | undefined)?.UVScroll;
        // Without the flag the renderer never looks at the offset, and with it and no scroll it reads a stale one.
        if (row.UVScroll !== !!scroll) recordClash(row.InstanceName);
        for (const name of pictures(row)) rates[name] = scroll?.U2 ?? 0;
      }
      return rates;
    },
  };
}
type Exported = Awaited<ReturnType<typeof exported>>;

const clashes: string[] = [];
const recordClash = (name: string) => clashes.push(name);
const same = (actual: unknown, expected: unknown, label: string) =>
  check(isDeepStrictEqual(actual, expected), label, JSON.stringify(actual));
/** Ask both readers how fast every part of a placement moves. */
function moves(map: Exported, pp: PlacedProp, expected: Rates, label: string) {
  same(map.unity(pp), expected, `${label} (Unity)`);
  same(map.disc(pp), expected, `${label} (disc)`);
}

const flowing = { stone: 0, water: 0.01 };

// --- the moving part moves, and only that ------------------------------------------------------------------
{
  const { doc, place } = mountain();
  const one = place(fountain),
    several = place(mill),
    all = place(falls),
    single = place(river);
  const before = structuredClone(doc);
  const map = await exported(doc);
  moves(map, one, flowing, 'a model moves the material it declared, and only that one');
  moves(map, several, { wall: 0, race: 0.02, wheel: 0, spray: 0.05 }, 'each moving material keeps its own rate');
  moves(map, all, { sheet: 0.02, foam: 0.05 }, 'also where no part of the model stands still');
  moves(map, single, { bed: 0.03 }, 'a model of one material moves whole');
  check(map.standing(single).length === 1, 'and stays the one instance it always was');
  check(isDeepStrictEqual(doc, before), 'exporting leaves the mountain itself alone');

  const packed = await exported(doc, { packedMeshes: true });
  same(packed.disc(one), flowing, 'the folder made for a disc straight away says the same');
}

// --- the parts are still one prop ----------------------------------------------------------------------------
{
  const { doc, place } = mountain();
  const placed = place(fountain, { yaw: 30, pitch: 10, scale: 2, modePresence: 'showoff' });
  const map = await exported(doc, { sourcePropLights: { [placed.id!]: { rgb: [10, 20, 30] } } });
  const [first, ...rest] = map.standing(placed);
  check(rest.length > 0, 'the moving part is an instance of its own', `${rest.length + 1} instance(s)`);
  for (const field of ['Rotation', 'Scale', 'AmbentLightColour', 'LightColour1', 'LTGState', 'Visable'])
    check(
      rest.every(row => isDeepStrictEqual(row[field], first[field])),
      `every part has the placement's own ${field}`,
    );
}
const contact = { mode: 1, playerCollision: true, responseMass: 1e30, playerBounce: true, bounceAmount: 0.5 } as const;
{
  const { doc, effects, place } = mountain();
  const placed = place(fountain, { nativeCollision: contact, surface: 12, collisionSound: 12, ambientSound: 7 }),
    older = place(fountain, { solid: true }),
    // A box goes around what is drawn, and has no use for a hull.
    boxed = place(hulled, { nativeCollision: { ...contact, mode: 2 } }),
    pad = place(fountain, { nativeCollision: { ...contact, responseMass: 0, playerBounce: false } });
  addEffectTemplateToProp(effects, pad.id!, 'speed-boost');
  const map = await exported(doc);
  // A disc looks for contact inside the box around what an instance draws, and nowhere else. So the water, which
  // stands clear of the stone here, has to be solid by itself.
  for (const [pp, mode, kind] of [
    [placed, 1, 'solid'],
    [older, 1, 'solid in an older mountain'],
    [boxed, 2, 'solid as a box'],
    [pad, 1, 'ridden through'],
  ] as const) {
    moves(map, pp, flowing, `a model that is ${kind} moves its water`);
    const rows = map.standing(pp);
    for (const field of ['PlayerCollision', 'PlayerBounce', 'PlayerBounceAmmount', 'U0', 'SurfaceType'])
      check(
        rows.every(row => row[field] === rows[0][field]),
        `every part that is ${kind} has the same ${field}`,
      );
    check(
      rows.every(row => row.PlayerCollision && row.CollsionMode === mode),
      `riders meet every part that is ${kind}`,
    );
    const faces = (row: Row) =>
      row.CollsionModelPaths.map(path => map.text(`Collision/${path}`)!.match(/^f /gm)!.length);
    same(
      rows.map(faces),
      rows.map(row => (mode === 1 ? [map.pictures(row).length] : [])),
      `and each part that is ${kind} is so in its own shape`,
    );
  }
  const sounds = map.standing(placed).map(row => row.Sounds);
  check(
    sounds.every(sound => sound.CollisonSound === 12),
    'a hit sounds the same on every part',
  );
  check(sounds.flatMap(sound => sound.ExternalSounds).length === 1, 'a loop the prop gives off plays once');
  check(
    map.standing(pad).every(row => map.chain(row, 'collision').some(node => node.semanticType === 'rider.boost')),
    'and a boost comes from whichever part the rider touches',
  );
}

// --- models that do something else as well ---------------------------------------------------------------------
{
  const { doc, effects, place, always } = mountain();
  const ride = place(carousel),
    dry = place(carousel),
    wheel = place(paddles),
    spring = place(geyser),
    parked = place(paddles),
    still = place(sign),
    flashing = place(sign),
    plain = place(fountain);
  for (const pp of [flashing, plain]) addEffectTemplateToProp(effects, pp.id!, 'texture-flip');
  // Someone set this one's water to stand still.
  for (const node of always(dry).nodes) {
    const type0 = node.payload.type0 as { UVScroll?: { U2: number } };
    if (type0.UVScroll) type0.UVScroll.U2 = 0;
  }
  // And took the spin off this one.
  always(parked).nodes = always(parked).nodes.filter(node => node.semanticType !== 'property.anim-object');
  const map = await exported(doc);
  const plays = (row: Row) => map.chain(row).map(node => node.semanticType);

  moves(map, ride, { base: 0, ring: 0, moat: 0.01 }, 'a model that turns and flows moves its water');
  const ring = map.drawing(ride, 'ring'),
    moat = map.drawing(ride, 'moat');
  same(plays(ring), ['property.anim-object'], 'its turning part keeps the clip');
  check(map.models[ring.ModelID].AnimTime > 0 && map.models[moat.ModelID].AnimTime === 0, 'and only that part has one');
  check(/_obj[1-9]/.test(map.drawn(ring)) && !/_obj/.test(map.drawn(moat)), 'or names an object of it');
  same(map.standing(dry).map(plays), [['property.anim-object']], 'a scroll set to nothing does not stop the turning');

  same(map.disc(wheel), { frame: 0, blades: 0, trim: 0 }, 'a part that would turn and flow at once only turns');
  same(map.standing(wheel).map(plays), [['property.anim-object']], 'because an instance runs one motion');
  check(/WARN.*paddles/.test(map.log), 'and the export says so');

  moves(map, parked, { frame: 0, blades: 0.04, trim: 0.03 }, 'it flows where nothing turns it');
  moves(map, still, { post: 0, neon: 0.01 }, 'a second picture that nothing shows is no motion');
  moves(map, plain, flowing, 'nor is an effect that shows one the model does not have');
  same(map.disc(flashing), { post: 0, neon: 0 }, 'a part that would change its picture and flow only does the first');
  same(map.standing(flashing).map(plays), [['property.texture-flip']], 'as the last effect of a chain does');
  check(/WARN.*sign/.test(map.log), 'and the export says that too');
  const { Materials: flips } = JSON.parse(map.text('Flip.json')!);
  check(flips.length === 1, 'and Unity goes on changing it', map.text('Flip.json')!);

  moves(map, spring, { rock: 0, pool: 0.01 }, 'a model with particles moves its water');
  const puffs = map.standing(spring).flatMap(plays);
  check(
    puffs.filter(type => type === 'property.uv-scroll').length === 1 && puffs.length === 3,
    'and gives off each of its particles once',
    puffs.join(', '),
  );
}

// --- effects that belong to the whole placement -------------------------------------------------------------------
{
  const { doc, effects, place, always } = mountain();
  // An effect that names no material is what a retail graph is, and it covers the model.
  const whole = place(fountain);
  for (const node of always(whole).nodes) delete node.extensions;
  // Beside one that names a material, it moves whatever that one leaves.
  const both = place(fountain);
  addEffectTemplateToProp(effects, both.id!, 'uv-scroll');
  const rest = always(both).nodes.at(-1)!;
  (rest.payload.type0 as { UVScroll: object }).UVScroll = { U0: 0, U1: 0, U2: 0.07, U3: 1, U4: 0, U5: 0 };
  // One that has no speed is a handle for another effect to shift the texture by.
  const shifted = place(fountain);
  addEffectTemplateToProp(effects, shifted.id!, 'uv-scroll');
  const handle = always(shifted).nodes.at(-1)!;
  (handle.payload.type0 as { UVScroll: object }).UVScroll = { U0: 0, U1: 0, U2: 0, U3: 1, U4: 0, U5: 0 };

  // These cannot be in two places. A crash bag flies off when it is hit, and its water cannot be left hanging in
  // the air. Another prop's effect runs on one instance, and a hull or a physics body is one shape.
  const loose = place(fountain, { name: 'loose fountain' }),
    called = place(fountain, { name: 'called fountain' }),
    shaped = place(hulled, { name: 'shaped fountain', nativeCollision: contact }),
    bodied = place(fountain, {
      name: 'bodied fountain',
      nativeCollision: { ...contact, mode: 3, physicsSource: { level: 'DONOR', body: 0 } },
    });
  addEffectTemplateToProp(effects, loose.id!, 'roller');
  const decor = place(hulled, { nativeCollision: { ...contact, playerCollision: false } });
  // The button used to act on another fountain. The row that named it is still there, and says nothing any more.
  const button = place(river),
    forgotten = place(fountain);
  const press = effectNode(effects, addEffectTemplateToProp(effects, button.id!, 'act-on-instance'))!;
  const { ownerId } = addEffectTemplate(effects, 'texture-flip');
  for (const pp of [forgotten, called]) bindInstanceHop(effects, press, pp.id!, ownerId);
  // A rider can be put down beside a prop however many instances it takes.
  const landing = place(fountain);
  const send = effectNode(effects, addEffectTemplateToProp(effects, button.id!, 'rider-teleport'))!;
  bindRiderTeleport(effects, send, landing.id!);

  const map = await exported(doc);
  moves(map, whole, { stone: 0.01, water: 0.01 }, 'an effect on the whole prop moves all of it');
  check(map.standing(whole).length === 1, 'as the one instance it always was');
  moves(map, both, { stone: 0.07, water: 0.01 }, 'and leaves a material that has an effect of its own to that');
  moves(map, shifted, flowing, 'a texture that is there to be shifted stands still until it is');
  check(map.chain(map.drawing(shifted, 'stone')).length === 1, 'and can still be');
  for (const pp of [loose, called, shaped, bodied]) {
    check(map.standing(pp).length === 1, `a ${pp.name} stays in one piece`);
    same(map.unity(pp), flowing, `a ${pp.name} still moves its water in Unity, which reads it off the material`);
    same(map.disc(pp), { stone: 0, water: 0 }, `on a disc a ${pp.name} stands still, rather than moving its stone too`);
    check(new RegExp(`WARN.*${pp.name}`).test(map.log), `and the export says so of a ${pp.name}`);
  }
  const thrown = map.standing(loose).flatMap(row => map.chain(row, 'collision').map(node => node.semanticType));
  check(thrown.includes('property.roller'), 'and it can still be thrown about', thrown.join(', '));
  moves(map, decor, flowing, 'a hull that nobody can touch keeps nothing together');
  moves(map, forgotten, flowing, 'nor does an effect that has moved on to another prop');
  moves(map, landing, flowing, 'nor one that sends riders there');
}

// --- mountains as people make them ------------------------------------------------------------------------------
{
  const { doc, effects, place, always } = mountain();
  const first = place(fountain);
  // Copying a placement on the same mountain shares its slot.
  const copy: PlacedProp = { ...first, id: 'prop:copy', pos: [500, 2, 30] };
  doc.props!.push(copy);
  attachEffectToProp(effects, copy.id!, effectAttachments(effects)[0].slot, 'persistent');
  const another = place(fountain);
  // A mountain saved before nodes named the model's own material holds a number from the whole library.
  const older = place(mill);
  const base = library.models[mill].subs[0].mat;
  for (const node of always(older).nodes) {
    const ext = node.extensions!.slopesmith as Record<string, number>;
    node.extensions = { slopesmith: { material: base + ext.modelMaterial } };
  }
  // Someone turned this one's effects off.
  const off = place(fountain);
  effectAttachments(effects).find(item => item.target.id === off.id)!.enabled = false;
  const map = await exported(doc);
  moves(map, first, flowing, 'a copied placement moves');
  moves(map, copy, flowing, 'and so does its copy');
  const slots = [first, copy, another].map(pp => map.drawing(pp, 'water').EffectSlotIndex);
  check(new Set(slots).size === 1, 'all placements of a model share one effect, as retail props do', slots.join(', '));
  moves(map, older, { wall: 0, race: 0.02, wheel: 0, spray: 0.05 }, 'an older mountain moves as it did');
  moves(map, off, { stone: 0, water: 0 }, 'effects that are switched off stay off');
  const played = new Set(map.standing(older).flatMap(row => map.chain(row)));
  check(
    [...played].every(node => !node.extensions),
    'and what plays covers its instance, and names no material',
  );
}

check(!clashes.length, 'every table gives an instance the same effect', clashes.join(', '));

process.exit(failures ? 1 : 0);
