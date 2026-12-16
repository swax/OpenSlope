import { buildExportFolder, exportFolderName } from '../../core/export/folder';
import { CourseCache, CourseInputs, fingerprint, type CourseKey, type PreparedCourse } from './open-tricky-cache';
import { assetWorkspaceGeneration } from '../net/workspace';
import { displaySettings } from './open-tricky-display';
import { practiceStart } from './open-tricky-start';
import { circuitDescent, downhillSections } from './open-tricky-route';
import { readNativeSky } from '../../shared/map-sky';
import { discSkyFiles } from './open-tricky-sky';
import {
  discRaceDocument,
  discRaceLightmaps,
  discRaceMusic,
  referenceFiles,
  type DiscReference,
} from './open-tricky-reference';
import type { V3 } from '../../core/doc/types';
import type { EditDoc } from '../../core/doc/doc-edit';
import type { ExportFile } from '../../core/export/files';
import { normalizeRaceMusicArrangement } from '../../core/music/arrangement';
import { clientProjectId } from '../net/client';
import { browserExportProvider } from './provider';
import { bindXboxPad } from './open-tricky-input';
import '../styles/open-tricky.css';

const base = '/__opentricky/web/';
const courses = new CourseCache();
// A File is a read-only browser reference. Never persist a disc or its pathname.
let recentDisc: File | undefined;
const clientBuild = import.meta.env?.OPENTRICKY_SETUP === true;

type Reply =
  | { type: 'disc' | 'cold' }
  | {
      type: 'program';
      module: WebAssembly.Module;
      cache: 'hit' | 'built' | 'temporary';
      stats?: unknown;
      courseVersion?: string;
    }
  | { type: 'race'; courseMusic: boolean }
  | { type: 'audio'; buffer: SharedArrayBuffer; offset: number }
  | { type: 'error' | 'progress'; message: string }
  | { type: 'course'; archive: Blob; detail: Blob; grids?: Blob }
  | { type: 'stats'; fps: number; race: number; width?: number; height?: number };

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

/** Present on /play. Guest asset links never lead through an editor workspace. */
export interface PlayMap {
  missingSources: string[];
  assetsUrl: string;
}

export function playInOpenTricky(
  source: EditDoc | DiscReference,
  setPlayback: (active: boolean) => void,
  marker?: V3,
  map?: PlayMap,
) {
  if (document.querySelector('.sp-ot')) return;
  const dialog = element('dialog', 'sp-modal sp-export-modal sp-ot');
  dialog.setAttribute('aria-label', 'Play in OpenTricky');
  const header = element('div', 'sp-ot-head');
  const title = element('h3', '', 'Play in OpenTricky');
  const doc = 'quads' in source ? source : undefined;
  const courseTitle = doc?.title?.trim() || source.name;
  const course = element('span', 'sp-ot-course', courseTitle);
  header.append(title, course);
  const setup = element('div', 'sp-ot-setup');
  const info = element(
    'p',
    'sp-ot-info',
    clientBuild
      ? 'The first run builds OpenTricky from your disc and saves the build in this browser. Allow several minutes. Your ISO stays on this device.'
      : 'Start a single-player race on this mountain with HD scenery. Your Xbox ISO stays in this tab. Large courses can take a few minutes to prepare.',
  );
  setup.append(info);
  const downhill = 'downhill' in source && source.downhill;
  const sprint = 'circuit' in source && source.circuit ? circuitDescent(source.circuit) : undefined;
  const sections = downhill ? downhillSections(downhill.patchCount) : 1;
  if (!doc)
    setup.append(
      element(
        'p',
        'sp-ot-info',
        sprint
          ? 'This circuit has steep climbs. The sprint follows a downhill stretch of the track. A custom start uses the original route.'
          : sections > 1
            ? 'This map is too large for one race. Choose a section of the temporary downhill route. A custom start selects its section automatically.'
            : downhill
              ? 'This map has a start gate but no race line. OpenTricky will use a temporary downhill route. No project is created.'
              : 'Your map is already loaded. Choose the Xbox disc to run it with Tricky rules. No project is created.',
      ),
    );
  if (map?.missingSources.length) {
    const missing = element('p', 'sp-ot-missing');
    const link = element('a', '', 'Load map assets');
    link.href = map.assetsUrl;
    missing.append(`Missing map assets from ${map.missingSources.join(', ')}. `, link);
    setup.append(missing);
  }
  const label = element('div', 'sp-ot-field', 'SSX Tricky (USA) · Xbox disc');
  const file = element('input');
  file.type = 'file';
  file.accept = '.iso,.xiso';
  const selected = element('span', 'sp-ot-disc');
  file.hidden = true;
  selected.setAttribute('role', 'status');
  const choose = button('Choose ISO', () => file.click());
  const forget = button('Forget', () => {
    courses.clear();
    file.value = '';
    disc = recentDisc = undefined;
    update();
    choose.focus();
  });
  forget.title = 'Remove the disc selection from this tab';
  const picker = element('div', 'sp-ot-picker');
  picker.append(choose, selected, forget);
  label.append(file, picker);
  const display = displaySettings();
  const saved = element('div', 'sp-ot-picker sp-ot-saved');
  saved.hidden = true;
  const savedText = element('span', 'sp-ot-disc', 'Game build saved in this browser');
  const cache = async (): Promise<{ clearBuild(): Promise<void>; hasBuild(): Promise<boolean> }> => {
    // Use an absolute URL so Vite leaves this external worker module alone.
    const path = new URL(base + 'build-cache.mjs', location.href).href;
    return import(/* @vite-ignore */ path);
  };
  const clear = button('Clear build', () => {
    courses.clear();
    clear.disabled = true;
    void cache()
      .then(api => api.clearBuild())
      .then(() => {
        saved.hidden = true;
        choose.focus();
      })
      .catch(() => {
        savedText.textContent = 'Could not remove the saved build';
      })
      .finally(() => {
        clear.disabled = false;
      });
  });
  saved.append(savedText, clear);
  const refreshCache = () => {
    if (clientBuild)
      void cache()
        .then(api => api.hasBuild())
        .then(has => {
          saved.hidden = !has;
        })
        .catch(() => {});
  };
  refreshCache();
  const practice = element('input');
  practice.type = 'checkbox';
  const practiceLabel = element('label', 'sp-ot-practice');
  practiceLabel.hidden = !marker;
  practiceLabel.append(practice, 'Practice from custom start');
  practiceLabel.title = 'Move the starting grid to the selected point for this run. The saved course stays unchanged.';
  setup.append(label);
  const section = element('select');
  if (sprint || sections > 1) {
    const field = element('label', 'sp-ot-field', sprint ? 'Course route' : 'Downhill section');
    if (sprint) {
      section.append(
        element('option', '', sprint.reverse ? 'Downhill sprint (reverse)' : 'Downhill sprint'),
        element('option', '', 'Original circuit'),
      );
    } else {
      for (let i = 0; i < sections; i++) {
        const where = i === 0 ? ' (top)' : i === sections - 1 ? ' (bottom)' : '';
        section.append(element('option', '', `${i + 1} of ${sections}${where}`));
      }
    }
    practice.addEventListener('change', () => {
      section.disabled = practice.checked;
    });
    field.append(section);
    setup.append(field);
  }
  setup.append(display.root, practiceLabel, saved);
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
  let mutedMusic = false;
  let mutedGame = false;
  const audio = button('Mute music', () => {
    if (gain) {
      mutedMusic = !mutedMusic;
      gain.gain.value = mutedMusic ? 0 : 0.5;
      audio.textContent = gain.gain.value ? 'Mute music' : 'Play music';
      canvas.focus();
    }
  });
  audio.hidden = true;
  const fx = button('Mute game', () => {
    if (gameGain) {
      mutedGame = !mutedGame;
      gameGain.gain.value = mutedGame ? 0 : 0.7;
      fx.textContent = gameGain.gain.value ? 'Mute game' : 'Play game sound';
      canvas.focus();
    }
  });
  fx.hidden = true;
  const restart = button('Restart race', () => start(true));
  restart.title = 'Return to the start gate using this race’s prepared course';
  restart.hidden = true;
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
  actions.append(fps, fx, audio, restart, quit, go);
  dialog.append(header, setup, stat, panel, keys, actions);
  document.body.append(dialog);
  const listeners = new AbortController();
  let session: AbortController | undefined;
  let worker: Worker | undefined;
  let nestedWorkers = false;
  let program: WebAssembly.Module | undefined;
  let prepared: PreparedCourse | undefined;
  let pending: CourseKey | undefined;
  let track: Blob | undefined;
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
    courses.clear();
    disc = file.files?.[0];
    if (stat.classList.contains('error')) stat.hidden = true;
    update();
  };
  function stop(restarting = false) {
    if (!restarting) {
      setPlayback(false);
      prepared = undefined;
      pending = undefined;
      track = undefined;
      program = undefined;
      music = undefined;
    }
    fps.textContent = '';
    delete fps.dataset.resolution;
    audio.hidden = restart.hidden = true;
    panel.hidden = true;
    dialog.classList.remove('running');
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
    if (active && nestedWorkers) {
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
    nestedWorkers = false;
    if (context) void context.close().catch(() => {});
    context = undefined;
    gain = undefined;
    clearInterval(interval);
  }
  function close() {
    stop();
    listeners.abort();
    dialog.close();
    dialog.remove();
  }
  function fail(message: string) {
    courses.clear();
    stop();
    setup.hidden = go.hidden = stat.hidden = false;
    stat.classList.add('error');
    phase.textContent = 'Could not start the race';
    quit.textContent = 'Close';
    elapsed.textContent = '';
    detail.textContent = message;
    go.textContent = 'Try again';
    refreshCache();
    update();
  }
  function report(message: string) {
    detail.textContent = message;
    const match = /\(([\d,]+)\/([\d,]+)\)$/.exec(message);
    if (match) {
      progress.max = Number(match[2].replaceAll(',', ''));
      progress.value = Number(match[1].replaceAll(',', ''));
    } else progress.removeAttribute('value');
  }
  function launchCourse(prepared: PreparedCourse, signal: AbortSignal) {
    phase.textContent = 'Starting the game';
    report('Loading the local browser runtime');
    const game = runWorker('play', signal);
    canvas = element('canvas');
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', 'OpenTricky race');
    panel.replaceChildren(canvas);
    const { dynamic, wide } = display.attach(canvas, game, signal);
    dialog.classList.toggle('sp-ot-wide', wide);
    const surface = canvas.transferControlToOffscreen();
    game.postMessage(
      {
        type: 'play',
        iso: disc,
        program,
        title: courseTitle,
        archive: prepared.archive,
        detail: prepared.detail,
        canvas: surface,
        dynamic,
        courseMusic: !!music,
      },
      [surface],
    );
  }
  function runWorker(name: string, signal: AbortSignal) {
    worker?.terminate();
    const current = new Worker(base + name + '.worker.mjs', { type: 'module', name: 'OpenTricky ' + name });
    nestedWorkers = name === 'play' || name === 'setup';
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
            report(msg.message);
            break;
          case 'cold':
            phase.textContent = 'Building OpenTricky on this device';
            break;
          case 'program':
            program = msg.module;
            console.info('OpenTricky local build', msg.cache, msg.stats ?? '');
            beginCourse(signal, msg.courseVersion);
            break;
          case 'disc':
            recentDisc = disc;
            if (!clientBuild) beginCourse(signal);
            break;
          case 'course':
            prepared = { archive: msg.archive, detail: msg.detail, grids: msg.grids, track };
            launchCourse(prepared, signal);
            break;
          case 'audio':
            void connectSound(msg, signal);
            break;
          case 'race':
            if (pending && prepared) courses.remember({ ...pending, course: prepared });
            pending = undefined;
            clearInterval(interval);
            if (gameGain) {
              gameGain.gain.value = mutedGame ? 0 : 0.7;
              fx.hidden = false;
            }
            dialog.classList.add('running');
            restart.hidden = false;
            panel.hidden = false;
            stat.hidden = true;
            quit.textContent = map ? 'Exit to map' : 'Exit to editor';
            canvas.focus();
            bindXboxPad(values => current.postMessage({ type: 'pad', values }), signal);
            if (msg.courseMusic && music) playMusic(music);
            break;
          case 'stats':
            fps.textContent = msg.fps + ' fps';
            if (msg.width && msg.height) fps.dataset.resolution = msg.width + ' × ' + msg.height;
            break;
        }
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      }
    };
    return current;
  }
  function beginCourse(signal: AbortSignal, version?: string) {
    phase.textContent = 'Preparing the mountain';
    report('Checking the course and its assets');
    void exportCourse(signal, version).catch(e => {
      if (!signal.aborted) fail(e instanceof Error ? e.message : String(e));
    });
  }

  async function decodeMusic(wav: Blob | undefined) {
    if (!context || !wav) return null;
    return context.decodeAudioData(await wav.arrayBuffer()).catch(() => null);
  }

  async function exportCourse(signal: AbortSignal, version?: string) {
    if (!disc) throw new Error('Choose your Xbox disc first.');
    if (!doc) report('Reading the imported course on this device');
    const startAt = marker && practice.checked ? structuredClone(marker) : undefined;
    const {
      doc: snapshot,
      patches,
      cutouts,
      read,
    } = 'quads' in source
      ? { doc: structuredClone(source), patches: undefined, cutouts: undefined, read: undefined }
      : await discRaceDocument(
          source,
          signal,
          startAt ?? Math.max(0, section.selectedIndex),
          !startAt && section.selectedIndex === 0 ? sprint?.points : undefined,
        );
    const projectId = doc ? clientProjectId() : undefined;
    const scope = version && JSON.stringify([version, assetWorkspaceGeneration(), projectId]);
    const key = scope && (await fingerprint([scope, startAt, snapshot, cutouts && [...cutouts]]));
    const grids = courses.grids(disc, scope);
    signal.throwIfAborted();
    const previous = await courses.lookup(disc, key, signal);
    signal.throwIfAborted();
    if (previous) {
      const decoded = await decodeMusic(previous.course.track);
      signal.throwIfAborted();
      console.info('OpenTricky course reused');
      music = decoded;
      prepared = previous.course;
      pending = previous;
      launchCourse(prepared, signal);
      return;
    }

    const sources = new CourseInputs();
    if (key && scope) pending = { key, scope, disc, sources };
    if (clientBuild) runWorker('convert', signal).postMessage({ type: 'init', iso: disc });
    const gates = startAt ? practiceStart(snapshot, startAt) : undefined;
    const provider = browserExportProvider({
      folderName: exportFolderName(snapshot),
      existingFile: async () => false,
      observe: key ? sources.observe : undefined,
    });
    if (!('quads' in source) && snapshot.skybox && !snapshot.referenceRevision?.slot) {
      // Imported skies can use a different scale, layering and draw order.
      // Include the full source payload in the same checks as the terrain.
      const readSky = () => readNativeSky(source.source, source.id);
      provider.skybox = async () => {
        const sky = await (key ? sources.observe(readSky) : readSky());
        if (!sky) throw new Error('Missing imported sky.');
        return { files: await discSkyFiles(sky, signal), log: [] };
      };
    }
    const localFile = read && ((path: string) => (key ? sources.observe(() => read(path)) : read(path)));
    const sourceLightmaps = patches && localFile ? await discRaceLightmaps(patches, localFile, signal) : undefined;
    const folder = await buildExportFolder(snapshot, provider, {
      projectId,
      sourceLightmaps,
      sourceCutouts: cutouts,
      lighting: true,
      aiPaths: true,
      packedMeshes: true,
      stageSharedMedia: false,
      signal,
      onProgress: message => {
        if (!signal.aborted) report(message);
      },
    });
    if (signal.aborted) return;
    const errors = folder.log.filter(s => s.startsWith('ERROR:'));
    if (errors.length) throw new Error(errors.join('\n'));
    const audioBytes =
      folder.files.find(f => f.path === 'Music/track.wav')?.bytes ??
      (localFile && context && !snapshot.referenceRevision?.slot
        ? await discRaceMusic(localFile, signal).catch(() => undefined)
        : undefined);
    signal.throwIfAborted();
    if (audioBytes) {
      track = new Blob([audioBytes as Uint8Array<ArrayBuffer>]);
      const decoded = await decodeMusic(track);
      if (signal.aborted) return;
      music = decoded;
    }
    phase.textContent = 'Converting for Xbox';
    detail.textContent = 'Preparing HD models and textures';
    const files = playFiles(folder.files);
    if (gates) files.push(gates);
    if (snapshot.referenceRevision && files.some(f => f.path === 'ReferenceRevision.json')) {
      // Optional for older workspaces and revisions without a local source.
      // Keep the disc's own brightness if that reference is unavailable.
      const level = snapshot.referenceRevision.level;
      const source = await provider.referenceProps(level).catch(() => null);
      if (signal.aborted) return;
      if (source) files.push(...(await referenceFiles(source, name => provider.referenceTexture(level, name))));
      if (signal.aborted) return;
    }
    worker?.postMessage(
      { type: 'build', files, grids },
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
      fx.hidden = !dialog.classList.contains('running');
      gameGain.gain.value = fx.hidden || mutedGame ? 0 : 0.7;
      fx.textContent = mutedGame ? 'Play game sound' : 'Mute game';
      output.connect(gameGain).connect(ctx.destination);
    } catch (e) {
      if (!signal.aborted) console.warn('Game sound unavailable', e);
    }
  }
  function playMusic(buffer: AudioBuffer) {
    if (!context) return;
    gain = context.createGain();
    gain.gain.value = mutedMusic ? 0 : 0.5;
    gain.connect(context.destination);
    const track = context.createBufferSource();
    track.buffer = buffer;
    track.loop = true;
    const loop = normalizeRaceMusicArrangement(doc?.raceMusicArrangement);
    track.loopStart = Math.min(loop.loopStartSeconds, Math.max(0, buffer.duration - 0.01));
    track.loopEnd = Math.min(loop.loopEndSeconds || buffer.duration, buffer.duration);
    if (track.loopEnd <= track.loopStart) track.loopEnd = buffer.duration;
    track.connect(gain);
    track.start();
    audio.textContent = mutedMusic ? 'Play music' : 'Mute music';
    audio.hidden = false;
  }
  function start(restarting = false) {
    if (!disc || (restarting && !prepared)) return;
    if (restarting) stop(true);
    if (doc && !doc.quads.length) {
      fail(map ? 'This map has no terrain to race on.' : 'Add terrain before starting a race.');
      return;
    }
    if (!window.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
      fail('OpenTricky needs a secure, cross-origin isolated page. Open the map directly in a recent desktop browser.');
      return;
    }
    if (typeof HTMLCanvasElement.prototype.transferControlToOffscreen !== 'function') {
      fail('This browser cannot render the game off the main thread. Use a recent desktop browser.');
      return;
    }
    session = new AbortController();
    if (!restarting) setPlayback(true);
    stat.classList.remove('error');
    setup.hidden = go.hidden = true;
    stat.hidden = false;
    phase.textContent = 'Checking your Xbox disc';
    report('Reading the local disc directory');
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
      if (restarting && prepared) launchCourse(prepared, session.signal);
      else runWorker(clientBuild ? 'setup' : 'convert', session.signal).postMessage({ type: 'init', iso: disc });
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
