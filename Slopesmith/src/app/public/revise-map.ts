import type { PublicCourse } from '../../core/session/public-courses';
import { mapSourceId } from '../../core/reference/map-source';
import { revisionDiscSlot } from '../../core/export/disc';
import { reviseReference, type RevisionTerrain } from '../../core/reference/revise';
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
    const response = await fetch('/api/level?name=' + encodeURIComponent(course.id));
    if (!response.ok) throw new Error(`Could not read ${course.name} from the server (${response.status}).`);
    terrain = (await response.json()) as RevisionTerrain;
    const instances = await fetch(
      '/api/map-files?' + new URLSearchParams({ level: course.id, path: 'Instances.json' }),
    );
    if (instances.ok) terrain.instances = (await instances.json()).Instances;
    else if (instances.status !== 404)
      throw new Error(`Could not read placements for ${course.name} (${instances.status}).`);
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
