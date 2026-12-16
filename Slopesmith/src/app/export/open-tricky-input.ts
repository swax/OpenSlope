/** Words 1–5 of the web host state. Original Xbox analog buttons, followed by signed stick pairs. */
const byte = (value: number) => Math.round(Math.max(0, Math.min(1, value)) * 255);
function stick(value: number) {
  if (Math.abs(value) < 0.13) return 0;
  return Math.round(Math.min(1, Math.max(-1, value)) * 32767) & 0xffff;
}

export function xboxPad(held: ReadonlySet<string>, pad?: Pick<Gamepad, 'axes' | 'buttons'>): number[] {
  const key = (...codes: string[]) => codes.some(code => held.has(code));
  const button = (n: number, ...keys: string[]) => (key(...keys) ? 255 : byte(pad?.buttons[n]?.value ?? 0));
  const axis = (n: number, a: string[], b: string[], sign = 1) =>
    stick(Number(key(...b)) - Number(key(...a)) || sign * (pad?.axes[n] ?? 0));
  const digital = [
    button(12, 'ArrowUp'),
    button(13, 'ArrowDown'),
    button(14, 'ArrowLeft'),
    button(15, 'ArrowRight'),
    button(9, 'Enter'),
    button(8, 'Backspace'),
    button(10, 'ControlLeft'),
    button(11, 'ControlRight'),
  ];
  return [
    digital.reduce((mask, value, i) => mask | (value > 127 ? 1 << i : 0), 0),
    button(0, 'Space') |
      (button(1, 'KeyC') << 8) |
      (button(2, 'ShiftLeft', 'ShiftRight') << 16) |
      (button(3, 'KeyV') << 24),
    button(5, 'KeyE') | (button(4, 'KeyQ') << 8) | (button(6, 'KeyZ') << 16) | (button(7, 'KeyX') << 24),
    axis(0, ['KeyA'], ['KeyD']) | (axis(1, ['KeyS'], ['KeyW'], -1) << 16),
    axis(2, ['KeyJ'], ['KeyL']) | (axis(3, ['KeyK'], ['KeyI'], -1) << 16),
  ];
}

export function bindXboxPad(send: (values: number[]) => void, signal: AbortSignal) {
  const keys = new Set<string>();
  let previous: number[] = [];
  let request = 0;
  function reset() {
    keys.clear();
    previous = [0, 0, 0, 0, 0];
    send(previous);
  }
  function frame() {
    if (signal.aborted) return;
    if (document.hasFocus() && !document.hidden) {
      const pad = Array.from(navigator.getGamepads?.() ?? []).find(p => p?.connected && p.mapping === 'standard');
      const values = xboxPad(keys, pad ?? undefined);
      if (values.some((value, i) => value !== previous[i])) {
        send(values);
        previous = values;
      }
    }
    request = requestAnimationFrame(frame);
  }
  const handle = (event: KeyboardEvent) => {
    // Releasing a key while tabbing or holding a modifier must never leave it pressed.
    if (event.type === 'keyup') keys.delete(event.code);
    if (event.code === 'Escape' || event.metaKey || event.altKey || event.code === 'Tab') return;
    if (event.target instanceof HTMLButtonElement && ['Enter', 'Space'].includes(event.code)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === 'keydown') keys.add(event.code);
  };
  window.addEventListener('keydown', handle, { capture: true, signal });
  window.addEventListener('keyup', handle, { capture: true, signal });
  window.addEventListener('blur', reset, { signal });
  signal.addEventListener('abort', () => cancelAnimationFrame(request), { once: true });
  frame();
}
