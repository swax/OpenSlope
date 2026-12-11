import type { PublicCourse } from '../../core/session/public-courses';
import { toast } from '../ui/components/toast';
import { element } from './dom';
import { publicGlyph } from './presentation';
import { reviseServerReference } from '../reference/server-revision';

function revisionButton(label: string, title: string, revise: () => Promise<void>) {
  const button = element('button', '', label);
  button.type = 'button';
  button.prepend(publicGlyph('editor'));
  button.title = title;
  button.onclick = async () => {
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = 'Creating revision…';
    try {
      await revise();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'err', 8000);
    } finally {
      button.replaceChildren(publicGlyph('editor'), label);
      button.disabled = false;
    }
  };
  return button;
}

export function localRevButton(getCourse: () => PublicCourse | null) {
  return revisionButton('Create Local Rev', 'Create an editable revision in this browser', async () => {
    const course = getCourse();
    if (course?.kind !== 'reference') return;
    const { reviseMap } = await import('./revise-map');
    location.assign(await reviseMap(course));
  });
}

export function serverRevButton(getReference: () => { id: string; name: string } | null) {
  return revisionButton('Create Rev on Server', 'Create an editable revision on the server', async () => {
    const reference = getReference();
    if (reference) await reviseServerReference(reference.id, reference.name);
  });
}
