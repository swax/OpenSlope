import type { PublicCourse } from '../../core/session/public-courses';
import { mapSourceId } from '../../core/reference/map-source';
import { revisionDiscSlot } from '../../core/export/disc';
import { reviseReference, type RevisionTerrain } from '../../core/reference/revise';
import { particleVolumesFromNative } from '../../core/particles/volumes';
import { readReferenceRevisionTerrain } from '../../shared/map-levels';
import { localEditorUrl } from '../navigation';
import { openLocalProjects } from '../state/local-projects';
import { lazyLocalMapData } from './lazy-local-map-data';

export async function reviseMap(course: PublicCourse): Promise<string> {
  const device = course.source === 'iso';
  const level = mapSourceId(device ? 'local' : 'server', course.id);
  let terrain: RevisionTerrain;
  if (device) {
    const map = await lazyLocalMapData([course.id]);
    try {
      terrain = await readReferenceRevisionTerrain(map.source, course.id);
    } finally {
      map.dispose();
    }
  } else {
    async function mapFile<T>(path: string): Promise<T | undefined> {
      const response = await fetch('/api/map-files?' + new URLSearchParams({ level: course.id, path }));
      if (response.status === 404) return undefined;
      if (!response.ok) throw new Error(`Could not read ${path} for ${course.name} (${response.status}).`);
      return (await response.json()) as T;
    }
    const [response, instances, effects, particles, models] = await Promise.all([
      fetch('/api/level?name=' + encodeURIComponent(course.id)),
      mapFile<{ Instances?: RevisionTerrain['instances'] }>('Instances.json'),
      mapFile<RevisionTerrain['effects']>('Effects.json'),
      mapFile<{ Particles?: unknown }>('ParticleInstances.json'),
      mapFile<{ ParticlePrefabs?: unknown }>('ParticleModels.json'),
    ]);
    if (!response.ok) throw new Error(`Could not read ${course.name} from the server (${response.status}).`);
    terrain = (await response.json()) as RevisionTerrain;
    if (instances) terrain.instances = instances.Instances;
    if (Array.isArray(effects?.slots) && Array.isArray(effects.graphs)) terrain.effects = effects;
    const volumes = particleVolumesFromNative(particles?.Particles, models?.ParticlePrefabs);
    if (volumes.length) {
      const sprite = await fetch(
        '/api/particle-texture?' + new URLSearchParams({ level: course.id, name: 'fog0.png', reference: '1' }),
      );
      const { texture } = sprite.ok ? ((await sprite.json()) as { texture?: string }) : {};
      terrain.particleVolumes = volumes.map(volume => ({ ...volume, donor: course.id, ...(texture && { texture }) }));
    }
  }
  const doc = reviseReference(
    level,
    terrain,
    course.retailData,
    course.retailData ? revisionDiscSlot(course.id) : undefined,
  );
  const projects = await openLocalProjects({ restoreActive: false });
  try {
    const { project } = await projects.copyPublic(
      {
        kind: 'slopesmith-project',
        schema: 1,
        name: doc.name,
        revision: 0,
        takenAt: new Date().toISOString(),
        document: doc,
        assets: [],
      },
      `reference:${level}`,
      course.isoAliases,
    );
    return localEditorUrl(project.name, project.id);
  } finally {
    projects.close();
  }
}
