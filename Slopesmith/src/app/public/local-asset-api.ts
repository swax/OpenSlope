import { configureWorkspace } from '../net/workspace';
import { clearAssetCatalogue } from '../net/asset-versions';
import { missingAssetUrl } from '../net/asset-cache';
import { mapSourceId } from '../../core/reference/map-source';
import { listLevelOrigins } from '../../shared/map-levels';
import { readAssetVersion } from '../../shared/map-asset-version';
import type { AssetSelection } from '../../shared/map-asset-manifest';
import type { PropsPayload } from '../../core/reference/props';
import { nativeArtSource, readMaterialTables, readPhysicsBodySpheres } from '../../shared/map-props';
import { readLevelGroups } from '../../shared/map-groups';
import type { lazyLocalMapData as localMapData } from './lazy-local-map-data';
import { readParticleTextureReference } from '../../shared/map-particle-texture';
import { createLocalAssetBank } from './local-asset-bank';

/** The public player resolves the same versioned dependencies, without starting editor/project writes. */
export function installLocalAssetApi(
  local: Awaited<ReturnType<typeof localMapData>>,
  courses: readonly string[],
  allowServer: boolean,
  map?: { projectId: string | null; importedProps: PropsPayload | null },
): void {
  clearAssetCatalogue();
  const versions = new Map<string, ReturnType<typeof readAssetVersion>>();
  const bank = createLocalAssetBank(local);
  configureWorkspace(
    false,
    async (input, init) => {
      const level = input.searchParams.get('level') ?? '';
      // A published revision may retain the author's server-qualified donor. Only
      // its matching device copy can supply that bank to a signed-out viewer.
      const deviceCopy = map && !allowServer && input.searchParams.get('mapSource') === 'server' && local.hasLevel(level);
      const url = deviceCopy ? new URL(input) : input;
      if (deviceCopy) url.searchParams.set('mapSource', 'local');
      const source = url.searchParams.get('mapSource');
      // Playback reads the preview's matched catalogue. A guest has no active editor project.
      if (map && (!init?.method || init.method === 'GET')) {
        const path = url.pathname;
        if (path === '/api/custom-props' && map.importedProps) return Response.json(map.importedProps);
        if (!allowServer) {
          // Only the active publication's own files can go to the network. The server
          // also checks the publication and project on every request. Local bundles use blob URLs.
          if (map.projectId && url.searchParams.get('project') === map.projectId &&
              (path === '/api/texture' && level.toLowerCase() === 'custom' ||
               !level && ['/api/custom-sound', '/api/custom-music-file', '/api/skypano', '/api/skyground'].includes(path)))
            return null;
          if (path === '/api/skybox' || path.startsWith('/api/skybox/')) {
            const { courseSky } = await import('./course-sky');
            return courseSky(local.source, courses, url);
          }
          if (path === '/api/props/native-art') return Response.json(await nativeArtSource(local.source));
          if (path === '/api/props/materials' && (level.toLowerCase() === 'custom' || (!source && local.hasLevel(level))))
            return Response.json({ tables: Object.fromEntries(await readMaterialTables(local.source, [level])) });
          if (path === '/api/sound-banks') {
            if (!level) return Response.json({ levels: courses });
            const soundIndex = await local.source.readJsonOr(`${level}/Audio/SoundIndex.json`, null);
            return Response.json({ soundIndex });
          }
        }
      }
      if (source === 'local' && level && !local.hasLevel(level))
        return Response.json({ error: 'This local map is not available on this device.' }, { status: 404 });
      if (url.pathname === '/api/particle-texture' && url.searchParams.get('reference') === '1') {
        if (allowServer && source !== 'local' && (!level || source === 'server')) return null;
        const texture = source !== 'server'
          ? await readParticleTextureReference(local.source, url.searchParams.get('name') ?? 'fog0.png', level ? [level] : courses)
          : undefined;
        return texture ? Response.json({ texture }) : Response.json({ error: 'The original particle sprite is unavailable.' }, { status: 404 });
      }
      if (url.pathname === '/api/levels') {
        const localMaps = (await listLevelOrigins(local.source)).map(map => ({
          ...map,
          name: mapSourceId(
            'local',
            courses.find(course => course.toLowerCase() === map.name.toLowerCase()) ?? map.name,
          ),
          source: 'local',
        }));
        const response = allowServer ? await fetch(url, init).catch(() => null) : null;
        const server = response?.ok
          ? ((await response.json()) as { maps?: { name: string }[]; levels?: string[] })
          : {};
        const serverMaps = (server.maps ?? server.levels?.map(name => ({ name })) ?? []).map(map => ({
          ...map,
          name: mapSourceId('server', map.name),
          source: 'server',
        }));
        const maps = [...localMaps, ...serverMaps];
        return Response.json({ levels: maps.map(map => map.name), maps });
      }
      if (source !== 'local') {
        if (allowServer && !level && url.pathname === '/api/particle-texture') return null;
        if (source !== 'server' && (local.hasLevel(level) || (!level && courses.length))) {
          const resolved = await local.resolveRequest(url.href);
          if (resolved !== url.href && !missingAssetUrl(resolved)) return fetch(resolved);
        }
        return allowServer
          ? null
          : Response.json({ error: 'Load the matching disc assets on this device.' }, { status: 404 });
      }
      if (url.pathname === '/api/map-asset-version') {
        let value = versions.get(level);
        if (!value) {
          value = readAssetVersion(local.source, level);
          versions.set(level, value);
          void value.catch(() => { if (versions.get(level) === value) versions.delete(level); });
        }
        return Response.json(await value);
      }
      if (url.pathname === '/api/map-asset-manifest') {
        const selection = url.searchParams.get('select');
        return Response.json(await bank.manifest(level, selection ? JSON.parse(selection) as AssetSelection : undefined));
      }
      if (url.pathname === '/api/props') {
        return Response.json(await bank.props(level, url.searchParams.get('asset') ?? undefined));
      }
      if (url.pathname === '/api/physics-body')
        return Response.json({
          spheres: await readPhysicsBodySpheres(local.source, level, Number(url.searchParams.get('idx'))),
        });
      if (url.pathname === '/api/groups') return Response.json(await readLevelGroups(local.source, level));
      if (url.pathname === '/api/props/materials')
        return Response.json({ tables: Object.fromEntries(await readMaterialTables(local.source, level ? [level] : undefined)) });
      const resolved = await local.resolveRequest(url.href);
      return resolved !== url.href && !missingAssetUrl(resolved)
        ? fetch(resolved)
        : Response.json({ error: 'The matching local asset is unavailable.' }, { status: 404 });
    },
    allowServer ? undefined : 'device',
  );
}
