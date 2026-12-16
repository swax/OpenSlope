/** The render setting only changes the host framebuffer. The game itself
 * receives the Xbox display mode before it sets up the race camera. */
type Shape = 'wide' | 'classic';
const widths = { wide: [960, 1280, 1600, 1920], classic: [640, 960, 1280] };
let shape: Shape = 'wide';
const choice = { wide: 'auto', classic: 'auto' };
const height = (width: number) => (shape === 'wide' ? (width * 9) / 16 : (width * 3) / 4);

export function displaySettings() {
  const root = document.createElement('div');
  root.className = 'sp-ot-display';
  const mode = document.createElement('div');
  mode.setAttribute('role', 'group');
  mode.setAttribute('aria-label', 'Aspect ratio');
  const label = document.createElement('label');
  label.className = 'sp-ot-field';
  const quality = document.createElement('select');
  quality.setAttribute('aria-label', 'Render resolution');
  label.append('Render resolution', quality);
  const hint = document.createElement('span');
  hint.className = 'sp-ot-hint';
  const refresh = () => {
    choice[shape] = quality.value;
    hint.textContent =
      quality.value === 'auto'
        ? 'Adjusts to the window and frame rate. HD scenery stays on.'
        : 'Fixed resolution. HD scenery stays on.';
  };
  const pick = (value: Shape, title: string) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = title;
    button.dataset.shape = value;
    button.onclick = () => {
      shape = value;
      render();
    };
    mode.append(button);
    return button;
  };
  const buttons = [pick('wide', 'Widescreen 16:9'), pick('classic', 'Classic 4:3')];
  function render() {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.shape === shape));
    quality.replaceChildren(
      new Option('Auto', 'auto'),
      ...widths[shape].map(width => new Option(width + ' × ' + height(width), String(width))),
    );
    quality.value = choice[shape];
    refresh();
  }
  quality.onchange = refresh;
  render();
  root.append(mode, label, hint);
  return {
    root,
    attach(canvas: HTMLCanvasElement, worker: Worker, signal: AbortSignal) {
      const dynamic = quality.value === 'auto';
      canvas.width = dynamic ? widths[shape].at(-1)! : Number(quality.value);
      canvas.height = height(canvas.width);
      if (dynamic) {
        const update = () => {
          if (signal.aborted) return;
          const pixels = document.hidden
            ? 0
            : Math.round(canvas.getBoundingClientRect().width * window.devicePixelRatio);
          worker.postMessage({ type: 'display', pixels });
        };
        // The game canvas starts hidden. Wait for layout and adapt again when
        // switching monitors, resizing the editor or returning from another tab.
        const observer = new ResizeObserver(update);
        observer.observe(canvas);
        signal.addEventListener('abort', () => observer.disconnect(), { once: true });
        document.addEventListener('visibilitychange', update, { signal });
        window.addEventListener('resize', update, { signal });
      }
      return { dynamic, wide: shape === 'wide' };
    },
  };
}
