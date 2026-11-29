import type { EditDoc } from '../../../core/doc/doc-edit';
import { MAP_IMAGE_MAX_EDGE } from '../../../core/doc/map-media';
import { makeTexRef } from '../../../core/paint/textures';
import { textureRefUrl } from '../../net/asset-paths';
import { clientProjectId } from '../../net/client';
import { fetchJson } from '../../net/fetch-json';
import { imageFileToPng } from '../../net/image-file';
import { toast } from '../components/toast';

export function createSceneMapMedia(
  host: HTMLElement,
  getDoc: () => EditDoc,
  isWritable: () => boolean,
  scheduleRebuild: () => void,
  capture: () => Promise<Blob>,
) {
  let busy = false;
  let rendered = '';
  function picker(caption: string, multiple: boolean) {
    const row = document.createElement('div');
    row.className = 'sp-map-detail-field';
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.multiple = multiple;
    label.append(caption, input);
    const list = document.createElement('div');
    list.className = 'sp-map-media-list';
    row.append(label, list);
    host.append(row);
    return { row, input, list };
  }
  const title = picker('Title image', false);
  const shots = picker('Screenshots', true);
  const captureButton = document.createElement('button');
  captureButton.type = 'button';
  captureButton.textContent = 'Capture screenshot';
  shots.row.append(captureButton);
  const status = document.createElement('output');
  status.className = 'sp-map-detail-field';
  status.hidden = true;
  host.append(status);

  function refresh() {
    const doc = getDoc();
    const disabled = busy || !isWritable();
    title.input.disabled = shots.input.disabled = captureButton.disabled = disabled;
    const refs = [doc.titleImage ? [doc.titleImage] : [], doc.screenshots ?? []];
    const key = JSON.stringify([clientProjectId(), disabled, refs]);
    if (key === rendered) return;
    rendered = key;
    for (const [group, media] of [title, shots].entries()) {
      media.list.replaceChildren();
      refs[group].forEach((ref, index) => {
        const card = document.createElement('div');
        const image = document.createElement('img');
        const caption = group === 0 ? 'Title image' : `Screenshot ${index + 1}`;
        image.alt = caption;
        image.src = textureRefUrl(ref);
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = 'Remove';
        remove.setAttribute('aria-label', `Remove ${caption.toLowerCase()}`);
        remove.disabled = disabled;
        remove.onclick = () => {
          if (busy || !isWritable()) return;
          const doc = getDoc();
          if (group === 0) delete doc.titleImage;
          else {
            const remaining = (doc.screenshots ?? []).filter(value => value !== ref);
            if (remaining.length) doc.screenshots = remaining;
            else delete doc.screenshots;
          }
          scheduleRebuild();
          refresh();
        };
        card.append(image, remove);
        media.list.append(card);
      });
    }
  }

  async function upload(field: 'titleImage' | 'screenshots', images: () => Promise<Blob[]>) {
    if (busy || !isWritable()) return;
    const projectId = clientProjectId();
    const sameProject = () => projectId === clientProjectId() && isWritable();
    busy = true;
    status.textContent = 'Adding images…';
    status.hidden = false;
    refresh();
    try {
      for (const image of await images()) {
        const body = await imageFileToPng(image, MAP_IMAGE_MAX_EDGE);
        if (!sameProject()) break;
        const query = new URLSearchParams({
          name: field === 'titleImage' ? 'map-title' : 'map-screenshot',
          purpose: 'map-media',
          ...(projectId && { project: projectId }),
        });
        const { name } = await fetchJson<{ name: string }>(
          `/api/texture-upload?${query}`,
          { method: 'POST', body },
          true,
        );
        if (!sameProject()) break;
        const doc = getDoc();
        const ref = makeTexRef('Custom', name);
        if (field === 'titleImage') doc.titleImage = ref;
        else doc.screenshots = [...(doc.screenshots ?? []), ref];
        scheduleRebuild();
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'err', 6000);
    } finally {
      busy = false;
      status.hidden = true;
      refresh();
    }
  }

  function pick(field: 'titleImage' | 'screenshots', input: HTMLInputElement) {
    const images = [...(input.files ?? [])];
    input.value = '';
    if (images.length) void upload(field, async () => images);
  }
  title.input.onchange = () => pick('titleImage', title.input);
  shots.input.onchange = () => pick('screenshots', shots.input);
  captureButton.onclick = () => void upload('screenshots', async () => [await capture()]);
  return refresh;
}
