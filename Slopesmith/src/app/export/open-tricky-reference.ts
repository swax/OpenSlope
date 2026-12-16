import { textFile, type ExportFile } from '../../core/export/files';
import type { PropsPayload } from '../../core/reference/props';

/** A revised course normally keeps its disc props. A Snowknife remodel can own
 * an additional, named page and replacement geometry. Send only these static
 * models and their associated collision meshes to the local converter. */
export async function referenceFiles(
  props: PropsPayload,
  texture: (name: string) => Promise<Uint8Array>,
): Promise<ExportFile[]> {
  const lights = props.instances.map(({ i, m, n, la, lk }) => ({ i, m, n, la, lk }));
  const files = [textFile('ReferenceLighting.json', JSON.stringify(lights))];
  const pages = props.materials.filter(
    m =>
      m.tex &&
      !m.frames?.length &&
      !/^\d{4}\.png$/i.test(m.tex) &&
      /^[a-z0-9_][a-z0-9_-]*\.png$/i.test(m.tex) &&
      Number.isSafeInteger(m.id) &&
      m.id >= 0,
  );
  const ids = new Set(pages.map(page => page.id));
  const models = props.models.filter(
    model =>
      !model.rotation &&
      !model.animation &&
      model.subs.some(s => ids.has(s.mat)) &&
      model.subs.every(s => s.nor && s.piece === undefined && s.object === undefined),
  );
  if (!models.length) return files;
  const used = new Set(models.flatMap(model => model.subs.map(s => s.mat)));
  const materials = [];
  for (const page of pages) {
    if (!used.has(page.id)) continue;
    const path = 'reference/' + page.id + '.png';
    const bytes = await texture(page.tex!);
    // Textures can be backed by the editor's asset cache. Don't detach it.
    files.push({ path: 'Textures/' + path, bytes: bytes.slice() });
    materials.push({ id: page.id, path, mode: page.alphaMode ?? (page.blend ? 'blend' : 'opaque') });
  }
  const mids = new Set(models.map(model => model.id));
  const placements = props.instances.filter(row => mids.has(row.m)).map(({ i, n, m, cp }) => ({ i, n, m, cp }));
  const shapes = new Set(placements.flatMap(row => row.cp ?? []));
  const collision = props.collisionMeshes?.filter(mesh => shapes.has(mesh.id)) ?? [];
  files.push(textFile('ReferenceModels.json', JSON.stringify({ models, materials, placements, collision })));
  return files;
}
