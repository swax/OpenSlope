import { buildExportFolder, exportFolderName } from '../../core/export/folder';
import type { EditDoc } from '../../core/doc/doc-edit';
import type { ExportFile } from '../../core/export/files';
import { normalizeRaceMusicArrangement } from '../../core/music/arrangement';
import { clientProjectId } from '../net/client';
import { browserExportProvider } from './provider';
import { bindXboxPad } from './open-tricky-input';
import '../styles/open-tricky.css';

const base = '/__opentricky/web/';
// A File is a read-only browser reference. Never persist a disc or its pathname.
let recentDisc: File | undefined;
let recentWidth = '960';

type Reply =
  | { type: 'disc' }
  | { type: 'race'; courseMusic: boolean }
  | { type: 'audio'; buffer: SharedArrayBuffer; offset: number }
  | { type: 'error' | 'progress'; message: string }
  | { type: 'course'; archive: Blob; detail: Blob }
  | { type: 'stats'; fps: number; race: number };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(text: string, handler: () => void) {
  const b = element('button', 'sp-btn', text);
  b.type = 'button';
  b.onclick = handler;
  return b;
}

/** Only these inputs go to the converter. The source arrays can belong to an
 * editor asset cache, so transfer private copies and never detach the originals. */
export function playFiles(files: ExportFile[]): ExportFile[] {
  return files
    .filter(file => /^(?:(?:Meshes|Collision|Skybox|Textures|Lightmaps)\/|[^/]+\.json$)/.test(file.path))
    .map(file => ({ path: file.path, bytes: file.bytes.slice() }));
}

export function playInOpenTricky(doc: EditDoc, setPlayback?: (active: boolean) => void) {
  if (document.querySelector('.sp-ot')) return;
  const dialog = element('dialog', 'sp-modal sp-export-modal sp-ot');
  dialog.setAttribute('aria-label', 'Play in OpenTricky');
  const header = element('div', 'sp-ot-head');
  const title = element('h3', '', 'Play in OpenTricky');
  const course = element('span', 'sp-ot-course', doc.name);
  header.append(title, course);
  const setup = element('div', 'sp-ot-setup');
  const info = element(
    'p',
    'sp-ot-info',
    'Start a single-player race on this mountain with HD scenery. Your Xbox ISO stays in this tab. Large courses can take a few minutes to prepare.',
  );
  const label = element('div', 'sp-ot-field', 'SSX Tricky (USA) · Xbox disc');
  const file = element('input');
  file.type = 'file';
  file.accept = '.iso,.xiso';
  const selected = element('span', 'sp-ot-disc');
  file.hidden = true;
  selected.setAttribute('role', 'status');
  const choose = button('Choose ISO', () => file.click());
  const forget = button('Forget', () => {
    file.value = '';
    disc = recentDisc = undefined;
    update();
    choose.focus();
  });
  forget.title = 'Remove the disc selection from this tab';
  const picker = element('div', 'sp-ot-picker');
  picker.append(choose, selected, forget);
  label.append(file, picker);
  const quality = element('select');
  quality.setAttribute('aria-label', 'Render resolution');
  quality.append(new Option('640 × 480', '640'), new Option('960 × 720', '960'), new Option('1280 × 960', '1280'));
  quality.value = recentWidth;
  const qualityLabel = element('label', 'sp-ot-field', 'Render resolution');
  qualityLabel.append(quality);
  setup.append(info, label, qualityLabel);
  const stat = element('div', 'sp-ot-progress');
  stat.setAttribute('role', 'status');
  const phase = element('div', 'sp-ot-phase');
  const line = element('div', 'sp-ot-line');
  const elapsed = element('span');
  const progress = element('progress');
  const detail = element('div', 'sp-ot-message');
  line.append(phase, elapsed);
  stat.append(line, progress, detail);
  stat.hidden = true;
  const panel = element('div', 'sp-ot-screen');
  let canvas = element('canvas');
  panel.hidden = true;
  const actions = element('div', 'sp-modal-actions');
  const fps = element('span', 'sp-ot-fps');
  const audio = button('Mute music', () => {
    if (gain) {
      gain.gain.value = gain.gain.value ? 0 : 0.5;
      audio.textContent = gain.gain.value ? 'Mute music' : 'Play music';
      canvas.focus();
    }
  });
  audio.hidden = true;
  const fx = button('Mute game', () => {
    if (gameGain) {
      gameGain.gain.value = gameGain.gain.value ? 0 : 0.7;
      fx.textContent = gameGain.gain.value ? 'Mute game' : 'Play game sound';
      canvas.focus();
    }
  });
  fx.hidden = true;
  const quit = button('Cancel', () => close());
  const go = button('Start race', () => start());
  go.classList.add('accent');
  const keys = element('div', 'sp-ot-keys');
  for (const [key, name] of [
    ['WASD', 'Steer'],
    ['Arrows', 'Spin / flip'],
    ['Space', 'Jump'],
    ['Shift', 'Boost'],
    ['Q E Z X', 'Grabs'],
    ['Enter', 'Pause'],
    ['Esc', 'Exit'],
  ]) {
    const item = element('span');
    item.append(element('kbd', '', key), ' ' + name);
    keys.append(item);
  }
  actions.append(fps, fx, audio, quit, go);
  dialog.append(header, setup, stat, panel, keys, actions);
  document.body.append(dialog);
  const listeners = new AbortController();
  let session: AbortController | undefined;
  let worker: Worker | undefined;
  let gameWorker = false;
  let context: AudioContext | undefined;
  let gain: GainNode | undefined;
  let gameGain: GainNode | undefined;
  let output: AudioWorkletNode | undefined;
  let music: AudioBuffer | null | undefined;
  let interval = 0;
  let disc = recentDisc;
  const update = () => {
    selected.textContent = disc?.name || 'Select a local ISO or XISO';
    choose.textContent = disc ? 'Change ISO' : 'Choose ISO';
    forget.hidden = !disc;
    go.disabled = !disc;
  };
  file.onchange = () => {
    disc = file.files?.[0];
    if (stat.classList.contains('error')) stat.hidden = true;
    update();
  };
  function stop() {
    setPlayback?.(false);
    session?.abort();
    output?.port.postMessage('stop');
    output?.disconnect();
    gameGain?.disconnect();
    gain?.disconnect();
    output = undefined;
    panel.replaceChildren();
    gameGain = undefined;
    fx.hidden = true;
    const active = worker;
    worker = undefined;
    if (active && gameWorker) {
      // Give the host a turn to release its nested pthreads and graphics
      // context. A broken module or blocked worker can still be cancelled.
      const timer = window.setTimeout(() => active.terminate(), 1000);
      const finish = () => {
        clearTimeout(timer);
        active.terminate();
      };
      active.onerror = active.onmessageerror = finish;
      active.onmessage = e => {
        if (e.data?.type === 'stopped') finish();
      };
      active.postMessage({ type: 'stop' });
    } else active?.terminate();
    gameWorker = false;
    if (context) void context.close().catch(() => {});
    context = undefined;
    gain = undefined;
    music = undefined;
    clearInterval(interval);
  }
  function close() {
    stop();
    listeners.abort();
    dialog.close();
    dialog.remove();
  }
  function fail(message: string) {
    stop();
    audio.hidden = true;
    fps.textContent = '';
    setup.hidden = go.hidden = stat.hidden = false;
    panel.hidden = true;
    dialog.classList.remove('running');
    stat.classList.add('error');
    phase.textContent = 'Could not start the race';
    quit.textContent = 'Close';
    elapsed.textContent = '';
    detail.textContent = message;
    go.textContent = 'Try again';
    update();
  }
  function runWorker(name: string, signal: AbortSignal) {
    worker?.terminate();
    const current = new Worker(base + name + '.worker.mjs', { type: 'module', name: 'OpenTricky ' + name });
    gameWorker = name === 'play';
    worker = current;
    current.onmessageerror = () => {
      if (!signal.aborted && current === worker) fail('The browser could not transfer the map to OpenTricky.');
    };
    current.onerror = e => {
      if (!signal.aborted && current === worker)
        fail(e.message || 'The game worker failed to start. Check the local web runtime.');
    };
    current.onmessage = (event: MessageEvent<Reply>) => {
      if (signal.aborted || current !== worker) return;
      const msg = event.data;
      try {
        switch (msg.type) {
          case 'error':
            fail(msg.message);
            break;
          case 'progress':
            detail.textContent = msg.message;
            break;
          case 'disc':
            recentDisc = disc;
            phase.textContent = 'Preparing the mountain';
            detail.textContent = 'Baking terrain, lights and prop placements';
            void exportCourse(signal).catch(e => {
              if (!signal.aborted) fail(String(e));
            });
            break;
          case 'course': {
            phase.textContent = 'Starting the game';
            detail.textContent = 'Loading the local browser runtime';
            const game = runWorker('play', signal);
            canvas = element('canvas');
            canvas.tabIndex = 0;
            canvas.setAttribute('aria-label', 'OpenTricky race');
            panel.replaceChildren(canvas);
            canvas.width = Number(quality.value);
            canvas.height = (canvas.width * 3) / 4;
            const surface = canvas.transferControlToOffscreen();
            game.postMessage(
              {
                type: 'play',
                iso: disc,
                archive: msg.archive,
                detail: msg.detail,
                canvas: surface,
                courseMusic: !!music,
              },
              [surface],
            );
            break;
          }
          case 'audio':
            void connectSound(msg, signal);
            break;
          case 'race':
            clearInterval(interval);
            if (gameGain) {
              gameGain.gain.value = 0.7;
              fx.hidden = false;
            }
            dialog.classList.add('running');
            panel.hidden = false;
            stat.hidden = true;
            quit.textContent = 'Exit to editor';
            canvas.focus();
            bindXboxPad(values => current.postMessage({ type: 'pad', values }), signal);
            if (msg.courseMusic && music) playMusic(music);
            break;
          case 'stats':
            fps.textContent = msg.fps + ' fps';
            break;
        }
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      }
    };
    return current;
  }
  async function exportCourse(signal: AbortSignal) {
    const provider = browserExportProvider({ folderName: exportFolderName(doc), existingFile: async () => false });
    const folder = await buildExportFolder(structuredClone(doc), provider, {
      projectId: clientProjectId(),
      lighting: true,
      aiPaths: true,
      packedMeshes: true,
      signal,
      onProgress: message => {
        detail.textContent = message;
      },
    });
    if (signal.aborted) return;
    const errors = folder.log.filter(s => s.startsWith('ERROR:'));
    if (errors.length) throw new Error(errors.join('\n'));
    const wav = folder.files.find(f => f.path === 'Music/track.wav');
    if (wav && context) {
      const decoded = await context.decodeAudioData(wav.bytes.slice().buffer).catch(() => null);
      if (signal.aborted) return;
      music = decoded;
    }
    phase.textContent = 'Converting for Xbox';
    detail.textContent = 'Preparing HD models and textures';
    const files = playFiles(folder.files);
    worker?.postMessage(
      { type: 'build', files },
      files.map(f => f.bytes.buffer as ArrayBuffer),
    );
  }
  async function connectSound(msg: Extract<Reply, { type: 'audio' }>, signal: AbortSignal) {
    const ctx = context;
    if (!ctx?.audioWorklet) return;
    try {
      await ctx.audioWorklet.addModule(base + 'audio.worklet.mjs');
      if (signal.aborted) return;
      output = new AudioWorkletNode(ctx, 'opentricky-audio', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { buffer: msg.buffer, offset: msg.offset },
      });
      gameGain = ctx.createGain();
      gameGain.gain.value = dialog.classList.contains('running') ? 0.7 : 0;
      fx.hidden = !gameGain.gain.value;
      fx.textContent = 'Mute game';
      output.connect(gameGain).connect(ctx.destination);
    } catch (e) {
      if (!signal.aborted) console.warn('Game sound unavailable', e);
    }
  }
  function playMusic(buffer: AudioBuffer) {
    if (!context) return;
    gain = context.createGain();
    gain.gain.value = 0.5;
    gain.connect(context.destination);
    const track = context.createBufferSource();
    track.buffer = buffer;
    track.loop = true;
    const loop = normalizeRaceMusicArrangement(doc.raceMusicArrangement);
    track.loopStart = Math.min(loop.loopStartSeconds, Math.max(0, buffer.duration - 0.01));
    track.loopEnd = Math.min(loop.loopEndSeconds || buffer.duration, buffer.duration);
    if (track.loopEnd <= track.loopStart) track.loopEnd = buffer.duration;
    track.connect(gain);
    track.start();
    audio.textContent = 'Mute music';
    audio.hidden = false;
  }
  function start() {
    if (!disc) return;
    if (!doc.quads.length) {
      fail('Add terrain before starting a race.');
      return;
    }
    if (!window.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
      fail(
        'OpenTricky needs an isolated browser tab. Restart the local Slopesmith server with the web runtime installed and reload.',
      );
      return;
    }
    if (typeof HTMLCanvasElement.prototype.transferControlToOffscreen !== 'function') {
      fail('This browser cannot render the game off the main thread. Use a recent desktop browser.');
      return;
    }
    recentWidth = quality.value;
    session = new AbortController();
    setPlayback?.(true);
    stat.classList.remove('error');
    setup.hidden = go.hidden = true;
    stat.hidden = false;
    phase.textContent = 'Checking your Xbox disc';
    detail.textContent = 'Reading the local disc directory';
    quit.textContent = 'Cancel';
    quit.focus();
    elapsed.textContent = '0s';
    const at = performance.now();
    interval = window.setInterval(() => {
      elapsed.textContent = Math.floor((performance.now() - at) / 1000) + 's';
    }, 1000);
    try {
      if (typeof AudioContext !== 'undefined') {
        try {
          context = new AudioContext({ sampleRate: 48000 });
          void context.resume().catch(() => {});
        } catch (e) {
          console.warn('Game sound unavailable', e);
        }
      }
      runWorker('convert', session.signal).postMessage({ type: 'init', iso: disc });
    } catch (e) {
      fail(String(e));
    }
  }
  dialog.oncancel = e => {
    e.preventDefault();
    close();
  };
  window.addEventListener('pagehide', close, { signal: listeners.signal });
  window.addEventListener(
    'keydown',
    e => {
      if (e.code === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
      }
    },
    { capture: true, signal: listeners.signal },
  );
  update();
  dialog.showModal();
  if (disc) go.focus();
}
