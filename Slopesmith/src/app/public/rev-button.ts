import type { PublicCourse } from '../../core/session/public-courses';
import { toast } from '../ui/components/toast';
import { element } from './dom';
import { publicGlyph } from './presentation';

export function revButton(getCourse: () => PublicCourse | null) {
  const button = element('button', '', 'Rev');
  button.type = 'button';
  button.prepend(publicGlyph('editor'));
  button.title = 'Create an editable local revision of this map';
  button.onclick = async () => {
    const course = getCourse();
    if (course?.kind !== 'reference' || button.disabled) return;
    button.disabled = true;
    button.textContent = 'Creating revision…';
    try {
      const { reviseMap } = await import('./revise-map');
      location.assign(await reviseMap(course));
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'err', 8000);
    } finally {
      button.replaceChildren(publicGlyph('editor'), 'Rev');
      button.disabled = false;
    }
  };
  return button;
}
