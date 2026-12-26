import { groundUrl } from '../../core/sky/ground';
import type { PublicCourse } from '../../core/session/public-courses';
import { beforeAppUpdate } from '../offline';
import { defaultMountain } from '../../core/doc/mountain';
import { authoredModelLevelProps } from '../../core/doc/models';
import { decodeProps, type PropsPayload } from '../../core/reference/props';
import { reportImportedAssetReplacements, resolvePropCrowdFrames } from '../net/asset-versions';
import { decodeReferenceEffects } from '../../core/reference/effects';
import { buildReferenceMeshProgressive } from '../../core/reference/terrain';
import { Viewport } from '../viewport/viewport';
import type { ViewportCallbacks } from '../viewport/types';
import { createStore } from '../state/store';
import { createPlay } from '../ride/play';
import { rideControlHelp, type RideControlHelp } from '../ride/control-help';
import { customSkyUrl, customSoundUrl, setAssetUrlResolver, textureUrl } from '../net/asset-paths';
import { sharedAudioBuffer } from '../audio/runtime';
import { setClientProjectId } from '../net/client';
import type { SessionChannel } from '../net/session-channel';
import type { PeerMarks } from '../viewport/scene/peers';
import { lazyLocalMapData as localMapData } from './lazy-local-map-data';
import * as levels from '../../shared/map-levels';
import { readReferenceEffects } from '../../shared/map-effects';
import { buildLevelPropsUncached, nativeArtSource } from '../../shared/map-props';
import type { EditDoc } from '../../core/doc/doc-edit';
import { IMPORTED_PROP_LEVEL } from '../../core/props/imported';
import { DEFAULT_CHARACTER_MODEL_ID } from '../../core/characters/builtins';
import { downhillPatchCount, snowGaps } from '../export/open-tricky-route';
import { lightPublicMountain, lightPublicReference } from './lighting';
import { installLocalSky, installServerSky } from './sky';
import { cachedIsoCourses } from './iso-cache';
import { requiredIsoState, requiredSourceMapState } from './course-list';
import { isoManagementUrl } from './links';
import { devicePropTextures, publicMountainDocument, publicPropPayload } from './course-assets';
import { DEFAULT_SUN, type V3 } from '../../core/doc/types';
import { applyViewportSun } from '../viewport/sun-lighting';
import { readLocalProject } from '../state/local-projects';
import { bundleAssets, bundleProps } from './bundle-assets';
import { installLocalAssetApi } from './local-asset-api';
import { parseAssetVersion } from '../../core/reference/asset-version';
import { toast } from '../ui/components/toast';
import { fetchJson } from '../net/fetch-json';
import { findMapChoice, mapSourceId, splitMapSource } from '../../core/reference/map-source';
import { discContainsCourse } from '../../core/reference/disc-courses';
import { beginPropLoad } from '../state/asset-loads';
import { mapLimit } from '../../shared/map-data';
import { matchImportedAssets } from './imported-assets';
import { revisionAnimationProps } from './revision-animations';

const yieldFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
async function json<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Course data could not be loaded (${response.status}).`);
  return response.json() as Promise<T>;
}

/** Public play composes the existing viewport and ride controller without starting the editor or autosave. */
export async function preparePublicPlayer(
  course: PublicCourse,
  container: HTMLElement,
  session: SessionChannel,
  ui: {
    progress: (text: string) => void;
    onPlaying: (playing: boolean) => void;
    onRideControls: (help: RideControlHelp | null) => void;
    onStartChanged: (custom: boolean) => void;
    /** The character to ride as; `setAvatar` changes it later. */
    avatar?: string;
  },
) {
  const { progress, onPlaying, onRideControls, onStartChanged } = ui;
  progress('Preparing the mountain…');
  const bundle = course.localProjectId ? await readLocalProject(course.localProjectId) : null;
  if (course.localProjectId && !bundle) throw new Error('This mountain is no longer saved on this device.');
  const privateSnapshot = course.private
    ? await json<{ document: EditDoc }>(`/api/projects/${encodeURIComponent(course.id)}`)
    : null;
  const privateLevels = course.private
    ? await json<{ maps?: { name: string; course?: string }[] }>('/api/levels')
    : null;
  const custom = bundle && bundleAssets(bundle);
  const aliases = {
    ...course.isoAliases,
    ...bundle?.isoAliases,
    ...Object.fromEntries((privateLevels?.maps ?? []).filter(map => map.course).map(map => [map.name, map.course!])),
    ...(course.kind === 'reference' && course.isoCourses[0] ? { [course.id]: course.isoCourses[0] } : {}),
  };
  const cached = await cachedIsoCourses().catch(() => [] as string[]);
  const availableCourses =
    bundle || course.private || course.kind === 'project'
      ? cached
      : cached.filter(slot => discContainsCourse(course.isoCourses, slot));
  const localLevels = [
    ...availableCourses,
    ...Object.keys(aliases).filter(level => discContainsCourse(availableCourses, aliases[level])),
  ];
  // Private maps can use the same authenticated server library as their editor.
  // Public maps continue to obtain retail art exclusively from this device's ISO cache.
  const serverLevels = (privateLevels?.maps ?? []).map(map => map.name);
  const copies = [
    ...localLevels.map(name => ({ name: mapSourceId('local', name), source: 'local' as const })),
    ...serverLevels.map(name => ({ name: mapSourceId('server', name), source: 'server' as const })),
  ];
  const serverOnlyLevel = (level: string) => findMapChoice(copies, level)?.source === 'server';
  const availableLevels = copies.map(map => map.name);
  const local = await localMapData(availableCourses, aliases, cached);
  const serverReference = course.kind === 'reference' && !course.retailData;
  const projectId = course.kind === 'project' && !bundle ? course.id : null;
  const mapAssets = import.meta.env?.OPENTRICKY_WEB && !serverReference
    ? { projectId, importedProps: null as PropsPayload | null }
    : undefined;
  installLocalAssetApi(local, availableCourses, !!course.private || serverReference, mapAssets);
  setAssetUrlResolver(path => {
    const resolved = custom?.resolve(path) ?? path;
    if (resolved !== path) return resolved;
    if (serverReference) return path;
    const url = new URL(path, location.origin);
    const level = url.searchParams.get('level');
    // Unqualified shared sprites use the private map's server library, like the editor.
    if (course.private && !level && url.pathname === '/api/particle-texture' && !url.searchParams.has('mapSource'))
      return path;
    if (level && !course.private && splitMapSource(level).source === 'server') return 'data:image/png;base64,';
    if (level && serverOnlyLevel(level)) return path;
    const asset = local.resolveAsset(path);
    if (asset !== path) return asset;
    const customTexture = url.pathname === '/api/texture' && level?.toLowerCase() === 'custom';
    if (
      !course.private &&
      !customTexture &&
      url.origin === location.origin &&
      ['/api/texture', '/api/lightmap', '/api/particle-texture'].includes(url.pathname)
    )
      return 'data:image/png;base64,';
    return path;
  });
  setClientProjectId(projectId);
  const store = createStore({ mdoc: defaultMountain(), currentMode: 'play', storedUi: {} });
  const noop = () => {};
  let updateRideControls = noop;
  let setStart: (world: V3) => void = noop;
  const callbacks: ViewportCallbacks = {
    onSelectKnot: noop,
    onMoveKnot: noop,
    onPaintCell: noop,
    onPick: noop,
    onSculpt: noop,
    onBeginSculpt: noop,
    onEndSculpt: noop,
    onBeginSculptGrab: noop,
    onSculptGrab: noop,
    onEndSculptGrab: noop,
    onStepBrushRadius: () => 1,
    isGrabBrush: () => false,
    onSelectCorner: noop,
    onMoveCorner: noop,
    onMoveHandle: noop,
    onSelectCorners: noop,
    onRideEvent: event => session.rideEvent(event),
    onRideControlContextChange: () => updateRideControls(),
    onPlayClick: world => setStart(world),
  };
  const viewport = new Viewport(container, callbacks, store);
  // Our own rider wears this; other players learn it from the pose published below.
  let avatar = ui.avatar ?? DEFAULT_CHARACTER_MODEL_ID;
  viewport.riderModel = avatar;
  updateRideControls = () =>
    onRideControls(
      viewport.riding && !viewport.xrPlaying ? rideControlHelp(viewport.rideWalking, viewport.rideFirstPerson) : null,
    );
  viewport.mode = 'play';
  viewport.setReferenceOffset([0, 0, 0]);
  viewport.shadeMode = 'textured';
  viewport.cage = false;
  viewport.showOwnBox(false);
  viewport.showRefBox(false);
  // Public play already fills the available screen; there is no editor chrome to expand past.
  viewport.setRideFullscreenControl(false);
  // The editor's optional Effects view starts off; public riding always presents the live course.
  store.worldEffectsVisible = true;
  viewport.showWorldEffects(true);
  store.playAiMax = 0;
  store.playCountdownOn = false;
  viewport.setRideSnow(0.25);
  const target = course.kind === 'reference' ? 'reference' : 'authored';
  let localSky: Awaited<ReturnType<typeof installLocalSky>>;
  let hasRaceLine = false;
  let circuit: V3[] | undefined;
  let gaps: boolean[] | undefined;
  let downhill: { start: V3[]; patchCount: number } | undefined;
  if (course.kind === 'reference') {
    applyViewportSun(viewport, DEFAULT_SUN);
    const level = course.id;
    const installAtmosphere = (atmosphere: Awaited<ReturnType<typeof levels.readLevelWorld>>) => {
      viewport.setReferenceFog(atmosphere.fog ?? null);
      if (atmosphere.world?.enabled && atmosphere.flareTexture)
        viewport.setGodRays(atmosphere.world, textureUrl(level, atmosphere.flareTexture));
    };
    if (course.retailData) {
      const patches = await levels.readLevelPatches(local.source, level);
      const [mesh, path, splines, aiPaths, laps, seconds, atmosphere] = await Promise.all([
        buildReferenceMeshProgressive(patches.patches, { yieldControl: yieldFrame }),
        levels.readLevelCourse(local.source, level),
        levels.readLevelSplines(local.source, level),
        levels.readLevelAiPaths(local.source, level),
        levels.readLevelLaps(local.source, level),
        levels.readLevelShowoffSeconds(local.source, level),
        levels.readLevelWorld(local.source, level),
      ]);
      await lightPublicReference(mesh, patches.patches, id =>
        local.fileUrl(`${level}/Lightmaps/${String(id).padStart(4, '0')}.png`),
      );
      viewport.setReference(mesh, level);
      if (mesh.lightColor) viewport.setReferenceLighting(mesh.lightColor);
      hasRaceLine = !!path && path.points.length >= 2;
      if (level.startsWith('SLEDSTORM_') && path) {
        circuit = path.points;
        gaps = snowGaps(circuit, patches.patches);
      }
      if (!hasRaceLine && /^(AVALANCHE_|MADTRIX_)/i.test(level)) {
        const start = aiPaths?.find(p => p.start && p.points.length >= 2)?.points;
        if (start) downhill = { start, patchCount: downhillPatchCount(patches.patches.filter(p => p.Visable !== false)) };
      }
      viewport.setReferenceCourse(path?.points ?? null, path);
      viewport.setReferenceSplines(splines);
      viewport.setReferenceAiPaths(aiPaths);
      viewport.setReferenceLaps(laps);
      viewport.setReferenceShowoffSeconds(seconds);
      installAtmosphere(atmosphere);
      progress('Preparing scenery and collision…');
      const props = decodeProps(await buildLevelPropsUncached(local.source, level));
      viewport.registerPropModels(props);
      await viewport.setReferencePropsProgressive(props, yieldFrame);
      const effects = await readReferenceEffects(local.source, level).catch(() => null);
      if (effects) viewport.setReferenceEffects(decodeReferenceEffects(effects));
      localSky = await installLocalSky(viewport, local.source, level, local.fileUrl);
    } else {
      const data = await json<
        Awaited<ReturnType<typeof levels.readLevelPatches>> & Awaited<ReturnType<typeof levels.readLevelWorld>> & {
          course: Awaited<ReturnType<typeof levels.readLevelCourse>>;
          splines: Awaited<ReturnType<typeof levels.readLevelSplines>>;
          aiPaths: Awaited<ReturnType<typeof levels.readLevelAiPaths>>;
          laps: number;
          showoffSeconds: number;
        }
      >(`/api/level?name=${encodeURIComponent(level)}`);
      const mesh = await buildReferenceMeshProgressive(data.patches, { yieldControl: yieldFrame });
      await lightPublicReference(mesh, data.patches, id => `/api/lightmap?level=${encodeURIComponent(level)}&id=${id}`);
      viewport.setReference(mesh, level);
      if (mesh.lightColor) viewport.setReferenceLighting(mesh.lightColor);
      viewport.setReferenceCourse(data.course?.points ?? null, data.course);
      viewport.setReferenceSplines(data.splines);
      viewport.setReferenceAiPaths(data.aiPaths);
      viewport.setReferenceLaps(data.laps);
      viewport.setReferenceShowoffSeconds(data.showoffSeconds);
      installAtmosphere(data);
      const props = decodeProps(
        await resolvePropCrowdFrames(await json<PropsPayload>(`/api/props?level=${encodeURIComponent(level)}`)),
      );
      viewport.registerPropModels(props);
      viewport.setReferenceProps(props);
      await installServerSky(viewport, level);
    }
    viewport.showReferenceProps(true);
    viewport.showReferenceTricks(true);
    session.reference(level);
  } else {
    const snapshot =
      bundle ??
      privateSnapshot ??
      (await json<{ document: EditDoc }>(`/api/public/project?id=${encodeURIComponent(course.id)}`));
    let document = publicMountainDocument(snapshot.document, availableLevels, true);
    let importedProps = document.props?.some(prop => prop.level === IMPORTED_PROP_LEVEL)
      ? bundle ? bundleProps(bundle) : await json<PropsPayload>(`/api/custom-props?project=${encodeURIComponent(course.id)}`)
      : null;
    if (new URL(location.href).searchParams.get('compatible') !== '0') {
      progress('Matching imported assets…');
      const matched = await matchImportedAssets({ document, importedProps });
      document = matched.document.document;
      importedProps = matched.document.importedProps;
      if (mapAssets && !course.private && importedProps && document.referenceRevision &&
          local.hasLevel(document.referenceRevision.level)) {
        importedProps = await devicePropTextures(document, importedProps, local.source);
      }
      reportImportedAssetReplacements(matched.replacements);
    }
    // Keep the exact compatible models shown in the preview available for an in-memory race.
    if (mapAssets) mapAssets.importedProps = importedProps;
    // Decode owned cues while the terrain loads, before the first riding event can fire.
    const courseSounds = Promise.all(
      Object.values(document.boardSound?.clips ?? {})
        .filter((file): file is string => !!file)
        .map(file => sharedAudioBuffer(customSoundUrl(file))),
    );
    store.mdoc = document;
    applyViewportSun(viewport, { ...DEFAULT_SUN, ...document.sun });
    await viewport.setMountainProgressive(document, null, [], noop, yieldFrame);
    viewport.syncLiveModels(authoredModelLevelProps(document));
    const donors = new Set(
      (document.props ?? [])
        .flatMap(prop => [
          prop.level,
          ...(prop.nativeCollision?.physicsSource?.level ? [prop.nativeCollision.physicsSource.level] : []),
          ...(prop.nativeCollision?.instanceSource?.level ? [prop.nativeCollision.instanceSource.level] : []),
        ])
        .filter(level => !!parseAssetVersion(level) || (!level.startsWith('@') && !!findMapChoice(copies, level))),
    );
    const installed = new Set<string>();
    const installDonor = async (level: string) => {
      if (installed.has(level)) return;
      const payload =
        parseAssetVersion(level) || serverOnlyLevel(level)
          ? await fetchJson<PropsPayload>(`/api/props?level=${encodeURIComponent(level)}`)
          : await buildLevelPropsUncached(local.source, splitMapSource(level).name);
      payload.level = level;
      await resolvePropCrowdFrames(payload);
      viewport.registerPropModels(decodeProps(payload));
      installed.add(level);
    };
    const missing = new Set<string>();
    for (const prop of document.props ?? []) {
      if (!prop.level.startsWith('@') && !donors.has(prop.level)) {
        beginPropLoad(prop.level)();
        missing.add(prop.level);
      }
    }
    await mapLimit([...donors], 4, async level => {
      const failed = beginPropLoad(level);
      try {
        await installDonor(level);
      } catch {
        failed();
        missing.add(level);
      }
    });
    if (missing.size) {
      toast('Some referenced assets are unavailable. Open Assets to see the missing sources or versions.', 'warn', 8000);
    }
    if (importedProps) viewport.syncLiveModels(decodeProps(publicPropPayload(importedProps, availableLevels, true)));
    if (availableCourses.length && (document.rails?.length || document.gems?.length)) {
      const art = await nativeArtSource(local.source);
      for (const donor of new Set([art.gemLevel].filter(Boolean))) {
        await installDonor(donor);
      }
      viewport.setRailSkins(art.railSkins);
      viewport.setGemModels(new Map(art.gemTiers.map(tier => [tier.tier, { level: art.gemLevel, model: tier.model }])));
    }
    lightPublicMountain(viewport, document);
    const playback = document.referenceRevision && local.hasLevel(document.referenceRevision.level)
      ? await revisionAnimationProps(document, importedProps, local.source).catch(error => {
          console.warn('Unable to load reference animation triggers', error);
          return document;
        })
      : document;
    viewport.setPlacedProps(playback.props ?? [], null, [], playback.effects);
    viewport.setRails(document.rails ?? [], null, null);
    await courseSounds;
    viewport.setGems(document.gems ?? [], null);
    viewport.setFreeLights(document.lights ?? [], null);
    viewport.setParticleVolumes(document.particleVolumes ?? []);
    viewport.setScreens(document.screens ?? [], document.props, null);
    if (document.skybox?.source.kind === 'level') {
      const level = document.skybox.source.level;
      if (serverOnlyLevel(level)) {
        await installServerSky(viewport, level, document.skybox.topColor);
      } else {
        localSky = await installLocalSky(viewport, local.source, splitMapSource(level).name, local.fileUrl);
      }
    } else if (document.skybox?.source.kind === 'custom') {
      const name = document.skybox.source.name;
      viewport.setSky({
        panorama: customSkyUrl(name, 'panorama'),
        ground: groundUrl(document.skybox.groundPng) ?? customSkyUrl(name, 'ground'),
        topColor: document.skybox.topColor,
      });
    }
    viewport.focusMountain(document);
  }
  const play = createPlay({
    store,
    viewport,
    persistUi: noop,
    rebuildTools: noop,
    updateCmdSheet: noop,
    syncSkyVisibility: () => {
      const playing = viewport.riding || viewport.xrPlaying;
      viewport.showSky(playing);
      localSky?.setVisible(playing);
    },
    prepareReference: async () => {},
    onPlayingChanged: playing => {
      session.setPlaying(playing);
      onPlaying(!!playing);
      updateRideControls();
    },
  });
  play.enterPlaySetup(target);
  setStart = world => {
    if (viewport.riding || viewport.xrPlaying) return;
    play.setPlaySpawn(world);
    onStartChanged(true);
  };
  const publish = window.setInterval(() => {
    if (session.isOpen())
      session.aware({
        player: viewport.playerPose(avatar, session.serverNow()),
        vertices: [],
        quads: [],
        dragging: [],
      });
  }, 100);
  const stopUpdateGuard = beforeAppUpdate(() => {
    if (viewport.riding || viewport.xrPlaying) throw new Error('Exit play before reloading to update.');
  });
  return {
    play: () => play.startPlay(),
    openTricky: async () => {
      if (course.kind === 'reference' && !hasRaceLine && !downhill)
        throw new Error('This map has no racing line. Use Revise to add a course before racing it in OpenTricky.');
      const sources = course.private ? [] : [
        ...requiredIsoState(course.isoCourses, cached),
        ...requiredSourceMapState(course, cached),
      ];
      const reference = course.kind === 'reference' && course.retailData && local.hasLevel(course.id)
        ? { id: course.id, name: course.name, source: local.source, downhill, circuit, gaps }
        : undefined;
      return play.openTricky({
        missingSources: sources.filter(source => !source.loaded).map(source => source.name),
        assetsUrl: isoManagementUrl(course),
      }, reference);
    },
    vr: () => play.startVr(),
    stop: () => {
      if (viewport.xrPlaying) play.stopVr();
      else play.exitRide();
    },
    resetStart() {
      const spawn = play.defaultPlaySpawn();
      if (!spawn) return;
      play.setPlaySpawn(spawn.pos);
      onStartChanged(false);
    },
    /** Swap our rider's character, mid-run included. */
    setAvatar(id: string) {
      avatar = id;
      viewport.riderModel = id;
    },
    peers(peers: PeerMarks[]) {
      viewport.setPeers(peers, session.serverNow());
    },
    canGoToPlayer(userId: string) {
      return !viewport.xrPlaying && viewport.activeMapPlayers().some(player => player.userId === userId);
    },
    goToPlayer(userId: string) {
      const player = viewport.activeMapPlayers().find(player => player.userId === userId);
      return !!player && viewport.goToMapPlayer(player.sessionId);
    },
    rideEvent: viewport.applyRideEvent.bind(viewport),
    dispose() {
      viewport.stopAssetWatching();
      stopUpdateGuard();
      clearInterval(publish);
      local.dispose();
      custom?.dispose();
    },
  };
}
export type PublicPlayer = Awaited<ReturnType<typeof preparePublicPlayer>>;
