import type { MapDataSource } from '../../shared/map-data';
import { readCachedAudio, readCachedCourse, readCachedCourseFile } from './iso-cache';
import type { CollisionSoundIndex } from '../../core/effects/collision-sound';
import type { ReferenceMusicGraph, ReferenceMusicIndex, ReferenceMusicSummary } from '../../core/reference/music';
import { BOARD_BANK, BOOST_BANK } from '../../core/audio/board-sound';
import { validEnvironmentDocument, type EnvironmentAudioDocument } from '../../core/audio/environment';
import { legacyTrickyMapName } from '../../core/reference/map-source';
import { mapSourceRequest } from '../net/map-source';
import { compareBoardAudioSources, missingSnowLoopSources } from '../../core/audio/board-sources';
import { normalizeMapGame } from '../../core/reference/map-game';
import { referenceParticleTexturePaths } from '../../core/effects/particle-textures';

/** Read the same portable map files as the server, with browser-local Blobs replacing filesystem reads. */
export async function localMapData(courses: string[], aliases: Record<string, string> = {}, audioDonors: string[] = [], mode: 'all' | 'audio' | 'riding' = 'all') {
  const all = new Map<string, Map<string, Blob>>();
  for (const course of courses) {
    const files = await (mode === 'all' ? readCachedCourse(course) : readCachedAudio(course, mode === 'riding'));
    if (mode !== 'all') for (const name of ['Origin.json', 'Import.json']) {
      const file = await readCachedCourseFile(course, name);
      if (file) files.set(name.toLowerCase(), file);
    }
    all.set(course.toLowerCase(), files);
  }
  const mapName = (name: string): string => {
    const key = name.toLowerCase();
    if (all.has(key)) return key;
    const fallback = legacyTrickyMapName(name)?.toLowerCase();
    return fallback && all.has(fallback) ? fallback : key;
  };
  const hasLevel = (name: string) => all.has(mapName(name));
  for (const [alias, course] of Object.entries(aliases)) {
    const files = all.get(mapName(course));
    if (files && !all.has(alias.toLowerCase())) all.set(alias.toLowerCase(), files);
  }
  const fallbackRequested = await Promise.all([...all.values()].map(async files => {
    const file = files.get('audio/soundindex.json');
    return file && (JSON.parse(await file.text()) as CollisionSoundIndex).RidingFallback === 'ssx-tricky';
  }));
  if (fallbackRequested.some(Boolean)) {
    for (const course of [...audioDonors].sort()) {
      if (all.has(course.toLowerCase())) continue;
      const files = await readCachedAudio(course, true);
      const file = files.get('audio/soundindex.json');
      const index = file && JSON.parse(await file.text()) as CollisionSoundIndex;
      if (index && (index.Banks['1']?.toLowerCase() === BOARD_BANK || index.Banks['0']?.toLowerCase() === BOOST_BANK)) {
        all.set(course.toLowerCase(), files);
        break;
      }
    }
  }
  const urls = new Map<string, string>();
  const soundIndexes = new Map<string, CollisionSoundIndex>();
  const musicIndexes = new Map<string, ReferenceMusicIndex>();
  const musicGraphs = new Map<string, ReferenceMusicGraph>();
  const boardGroups = new Map<string, number[]>();
  const audioGames = new Map<string, string>();
  const introFolders = new Map<string, string>();
  const ridingProfiles = new Map<string, unknown>();
  for (const [level, files] of all) {
    for (const path of ['audio/ridingimport.json', 'origin.json', 'import.json']) {
      const file = files.get(path);
      const game = file && normalizeMapGame((JSON.parse(await file.text()) as { Game?: unknown }).Game);
      if (game) { audioGames.set(level, game); break; }
    }
    const ridingFile = files.get('ridingeffects.json');
    if (ridingFile) ridingProfiles.set(level, JSON.parse(await ridingFile.text()));
    const index = files.get('audio/soundindex.json');
    if (index) soundIndexes.set(level, JSON.parse(await index.text()) as CollisionSoundIndex);
    const boardIndex = files.get('audio/boardsoundindex.json');
    if (boardIndex) {
      const groups: unknown = (JSON.parse(await boardIndex.text()) as { SurfaceGroups?: unknown }).SurfaceGroups;
      if (Array.isArray(groups) && groups.length <= 256 && groups.every(group => Number.isInteger(group) && group >= 0 && group <= 9))
        boardGroups.set(level, groups);
    }
    const playlist = files.get('audio/music/playlist.json');
    const songs: ReferenceMusicSummary[] = [];
    for (const id of playlist ? JSON.parse(await playlist.text()) as string[] : []) {
      const graphFile = files.get(`audio/music/${id.toLowerCase()}/graph.json`);
      if (!graphFile) continue;
      const graph = JSON.parse(await graphFile.text()) as ReferenceMusicGraph;
      musicGraphs.set(`${level}/${id.toLowerCase()}`, graph);
      const totalSeconds = graph.Samples.reduce((sum, sample) => sum + (sample.Seconds ?? sample.Meta / 1000), 0);
      songs.push({ id, title: graph.Song, short: graph.Short ?? id, bpm: graph.Bpm, tracks: graph.Tracks,
        sections: graph.Sections, events: graph.Events, routers: graph.Routers.length, nodes: graph.Nodes.length,
        samples: graph.Samples.length, totalSeconds, averageChunkSeconds: totalSeconds / Math.max(1, graph.Samples.length) });
    }
    let intro: ReferenceMusicIndex['intro'] = null;
    for (const folder of ['audio/intro/', 'audio/music/']) {
      const names = [...files.keys()].filter(path => path.startsWith(folder) && !path.slice(folder.length).includes('/'))
        .map(path => path.slice(folder.length));
      for (const tier of ['C', 'A', 'B'] as const) {
        const pattern = new RegExp(`-${tier}(\\d+)\\.wav$`, 'i');
        const stems = names.filter(name => pattern.test(name)).sort((a, b) =>
          Number(pattern.exec(a)![1]) - Number(pattern.exec(b)![1]) || a.localeCompare(b));
        if (stems.length) { intro = { tier, stems }; introFolders.set(level, folder); break; }
      }
      if (intro) break;
    }
    const environmentFile = files.get('audio/environment.json');
    const environment = environmentFile ? (JSON.parse(await environmentFile.text()) as EnvironmentAudioDocument) : null;
    musicIndexes.set(level, {
      level,
      songs,
      intro,
      environment: validEnvironmentDocument(environment) ? environment.Bed : null,
    });
  }
  const ridingBank = (course: string, bank: string) =>
    soundIndexes.get(course.toLowerCase())?.Banks[bank === BOARD_BANK ? '1' : '0'] ?? bank;
  const hasRidingBank = (course: string, bank: string) => {
    const prefix = `audio/sfx/${ridingBank(course, bank).toLowerCase()}/`;
    return [...(all.get(course.toLowerCase())?.keys() ?? [])].some(path => path.startsWith(prefix) && path.endsWith('.wav'));
  };
  const automaticRidingSources = new Map([BOARD_BANK, BOOST_BANK].map(bank => [bank, [...all.keys()]
    .filter(course => hasRidingBank(course, bank))
    .map(name => ({ name, game: audioGames.get(name), bank: ridingBank(name, bank) }))
    .sort(compareBoardAudioSources).slice(0, 1).map(source => source.name)]));
  const fallbackSprite = document.createElement('canvas'); fallbackSprite.width = fallbackSprite.height = 32;
  const context = fallbackSprite.getContext('2d')!;
  const gradient = context.createRadialGradient(16, 16, 0, 16, 16, 16);
  gradient.addColorStop(0, '#ffffff'); gradient.addColorStop(1, '#ffffff00');
  context.fillStyle = gradient; context.fillRect(0, 0, 32, 32);
  const fallbackUrl = fallbackSprite.toDataURL();
  const parts = (path: string) => path.replace(/\\/g, '/').toLowerCase().split('/').filter(Boolean);
  const blob = (path: string): Blob | undefined => {
    const [level, ...rest] = parts(path);
    return all.get(mapName(level))?.get(rest.join('/'));
  };
  const list = (path: string) => {
    const [level, ...rest] = parts(path);
    if (!level) return [...all.keys()];
    const prefix = rest.length ? `${rest.join('/')}/` : '';
    return [...new Set([...(all.get(mapName(level))?.keys() ?? [])].filter(key => key.startsWith(prefix))
      .map(key => key.slice(prefix.length).split('/')[0]))];
  };
  const source: MapDataSource = {
    root: '',
    async readJsonOr<T>(path: string, fallback: T) { const file = blob(path); return file ? JSON.parse(await file.text()) as T : fallback; },
    async readTextOrNull(path) { return await blob(path)?.text() ?? null; },
    async readBytesOrNull(path) { const file = blob(path); return file ? new Uint8Array(await file.arrayBuffer()) : null; },
    async listDir(path) { return list(path); },
    async listEntries(path) { return list(path).map(name => ({ name, isDirectory: !blob(`${path}/${name}`) })); },
    async pathExists(path) { return !!blob(path) || !!list(path).length; },
  };
  function fileUrl(path: string): string {
    const key = path.toLowerCase();
    const found = urls.get(key);
    if (found) return found;
    const file = blob(path) ?? (/\/audio\/music\/.*\.wav$/i.test(path) ? blob(path.replace(/\.wav$/i, '.opus')) : undefined);
    if (!file) return /\.png$/i.test(path) ? fallbackUrl : 'data:application/octet-stream;base64,';
    const url = URL.createObjectURL(file);
    urls.set(key, url);
    return url;
  }
  function resolveAsset(path: string): string {
    const { url, source: selectedSource } = mapSourceRequest(path), q = url.searchParams;
    if (selectedSource === 'server') return path;
    const level = mapName(q.get('level') || courses[0] || '');
    const data = (value: unknown) => `data:application/json,${encodeURIComponent(JSON.stringify(value))}`;
    const ridingSources = (bank = BOARD_BANK) => {
      if (!q.has('level')) return automaticRidingSources.get(bank) ?? [];
      const index = soundIndexes.get(level.toLowerCase());
      if (index?.RidingFallback !== 'ssx-tricky') return [level];
      const donors = [...soundIndexes].filter(([name, index]) => name !== level.toLowerCase()
        && (index.Banks['1']?.toLowerCase() === BOARD_BANK || index.Banks['0']?.toLowerCase() === BOOST_BANK))
        .map(([name]) => name).sort();
      return [level, ...donors];
    };
    if (url.pathname === '/api/board-audio') {
      const boardLevel = ridingSources(BOARD_BANK).find(course => hasRidingBank(course, BOARD_BANK));
      const boostLevel = ridingSources(BOOST_BANK).find(course => hasRidingBank(course, BOOST_BANK));
      return data({ board: boardLevel ? ridingBank(boardLevel, BOARD_BANK) : null,
        boost: boostLevel ? ridingBank(boostLevel, BOOST_BANK) : null,
        boardBank: boardLevel ? ridingBank(boardLevel, BOARD_BANK) : null,
        boostBank: boostLevel ? ridingBank(boostLevel, BOOST_BANK) : null,
        surfaceGroups: boardLevel ? boardGroups.get(boardLevel.toLowerCase()) ?? null : null });
    }
    if (url.pathname === '/api/announcer-audio') return data({});
    if (url.pathname === '/api/reference-music') {
      const song = q.get('song');
      return data(song ? musicGraphs.get(`${level.toLowerCase()}/${song.toLowerCase()}`) ?? {}
        : musicIndexes.get(level.toLowerCase()) ?? { level, songs: [], intro: null, environment: null });
    }
    if (url.pathname === '/api/reference-music-sample') {
      const song = q.get('song') ?? '', sample = Number(q.get('sample')) - 1;
      const name = musicGraphs.get(`${level.toLowerCase()}/${song.toLowerCase()}`)?.Samples[sample]?.Wav;
      return name ? fileUrl(`${level}/Audio/Music/${song}/${name}`) : 'data:audio/wav;base64,';
    }
    if (url.pathname === '/api/reference-intro-music') {
      const stem = q.get('stem')?.toLowerCase() ?? '';
      return musicIndexes.get(level.toLowerCase())?.intro?.stems.includes(stem)
        ? fileUrl(`${level}/${introFolders.get(level.toLowerCase())}${stem}`) : 'data:audio/wav;base64,';
    }
    if (level.toLowerCase() === 'custom' || q.has('project')) return path;
    if (url.pathname === '/api/texture') {
      const path = `${level}/Textures/${q.get('name')}`;
      return blob(path) ? fileUrl(path) : 'data:image/png;base64,';
    }
    if (url.pathname === '/api/lightmap') return fileUrl(`${level}/Lightmaps/${(q.get('id') ?? '0').padStart(4, '0')}.png`);
    if (url.pathname === '/api/particle-texture') {
      for (const course of level ? [level] : courses)
        for (const sprite of referenceParticleTexturePaths(q.get('name') ?? 'fog0.png', ridingProfiles.get(mapName(course)))) {
          const full = `${course}/Textures/${sprite}`;
          if (blob(full)) return fileUrl(full);
        }
      return 'data:image/png;base64,';
    }
    if (url.pathname === '/api/effect-sound') {
      const bank = q.get('bank') || 'course';
      const actualBank = bank === 'course' ? soundIndexes.get(level.toLowerCase())?.Banks['2']
        : bank === 'crowd' ? soundIndexes.get(level.toLowerCase())?.Banks['3'] : bank;
      if (!actualBank || !/^[a-z0-9_-]+$/i.test(actualBank)) return 'data:audio/wav;base64,';
      const slot = (q.get('slot') ?? '0').padStart(3, '0');
      if (!/^\d{3}$/.test(slot)) return 'data:audio/wav;base64,';
      const clip = `${level}/Audio/SFX/${actualBank}/${slot}`;
      if (q.get('loop') === '1' && blob(`${clip}.loop.wav`)) return fileUrl(`${clip}.loop.wav`);
      return blob(`${clip}.wav`) ? fileUrl(`${clip}.wav`) : 'data:audio/wav;base64,';
    }
    // Missing optional disc channels remain local too; a guest never falls back to server retail bytes.
    if (url.pathname === '/api/board-sound' || url.pathname === '/api/environment-sound') {
      const bank = q.get('bank')?.toLowerCase(), slot = (q.get('slot') ?? '0').padStart(3, '0');
      const selected = url.pathname === '/api/board-sound' ? ridingSources(bank) : courses;
      for (const course of selected) {
        const index = soundIndexes.get(course.toLowerCase());
        const actualBank = bank === BOARD_BANK ? index?.Banks['1'] ?? bank : bank === BOOST_BANK ? index?.Banks['0'] ?? bank : bank;
        const original = index?.NamedBanks?.BOARD;
        if (slot === '052' && q.get('loop') === '1' && actualBank?.toLowerCase() === 'openslope_board' &&
          original && /^[a-z0-9_-]+$/i.test(original)) {
          const sustain = `${course}/Audio/SFX/${original}/035.loop.wav`;
          if (blob(sustain)) return fileUrl(sustain);
        }
        const path = `${course}/Audio/SFX/${actualBank}/${slot}.wav`;
        const loop = `${course}/Audio/SFX/${actualBank}/${slot}.loop.wav`;
        if (q.get('loop') === '1' && blob(loop)) return fileUrl(loop);
        if (blob(path)) return fileUrl(path);
        if (q.get('loop') === '1')
          for (const fallback of missingSnowLoopSources(index, actualBank ?? '', Number(slot))) {
            const stem = String(fallback.slot).padStart(3, '0');
            for (const suffix of ['.loop.wav', '.wav']) {
              const candidate = `${course}/Audio/SFX/${fallback.bank}/${stem}${suffix}`;
              if (blob(candidate)) return fileUrl(candidate);
            }
          }
      }
      return 'data:audio/wav;base64,';
    }
    if (url.pathname === '/api/announcer-sound') return 'data:audio/wav;base64,';
    return path;
  }
  return { source, fileUrl, resolveAsset, hasLevel, dispose() { for (const url of urls.values()) URL.revokeObjectURL(url); } };
}
