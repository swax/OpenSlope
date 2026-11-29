import { clientFetch } from '../../net/client';
import GUI from 'lil-gui';
import { renderAnnouncerPanel } from './announcer-panel';
import { announcerIndex } from '../../audio/announcer';
import type { AnnouncerIndex } from '../../../core/audio/announcer';
import { createSceneCamera, type SceneCameraDeps } from './scene-camera';
import type { CourseKnot, CoursePath, V3 } from '../../../core/doc/types';
import type { EditDoc } from '../../../core/doc/doc-edit';
import { canonicalJson } from '../../../core/doc/canonical';
import { redrawCourse } from '../../../core/doc/course';
import type { CourseDrawHandlers } from '../../viewport/tools/course-draw';
import { clampKnotWidth, KNOT_WIDTH_LIMITS } from '../../../core/doc/run-shaping';
import {
  DEFAULT_LAPS,
  DEFAULT_SHOWOFF_SECONDS,
  MAX_CHECKPOINT_BONUS_SECONDS,
  MAX_LAPS,
  MAX_SHOWOFF_SECONDS,
  normalizeCheckpointBonus,
  normalizeLaps,
  normalizeShowoffSeconds,
} from '../../../core/doc/race';
import { clearGui, detail, note, tip } from '../components/gui';
import { tooltip } from '../components/tooltip';
import { segmented } from '../components/controls';
import { toast } from '../components/toast';
import {
  auditionBoardSound,
  auditionCustomMusic,
  auditionEnvironmentBed,
  boardSoundAuditionActive,
  boardSoundAuditionPlaying,
  onBoardSoundAuditionChange,
  stopAudition,
} from '../components/audition';
import { normalizeRaceMusicArrangement } from '../../../core/music/arrangement';
import {
  BOARD_AUDIO_GROUPS,
  BOARD_SOUND_EVENTS,
  boardAudioGroup,
  boardGlideSlot,
  normalizeBoardSound,
} from '../../../core/audio/board-sound';
import { DEFAULT_ENVIRONMENT_BED, normalizeEnvironmentBed } from '../../../core/audio/environment';
import {
  leavesSceneSound,
  sceneBackTarget,
  sceneBoundsVisibility,
  sceneFolderVisibility,
  type SceneSel,
  type SceneTarget,
} from './scene-navigation';
import { MODE_ICON } from '../components/icons';
import { fetchJson } from '../../net/fetch-json';
import type { RefAiPath } from '../../../core/reference/terrain';
import { createAiPathInspector } from './ai-path-inspector';
import { authoredAiDisplayPaths, deleteAiPathNode, insertAiPathNode } from '../../../core/doc/ai-paths';
import { DEFAULT_AI_SEED } from '../../../core/doc/course';
import { DEFAULT_MAP_VERSION } from '../../../core/doc/map-media';
import { createSceneMapMedia } from './scene-map-media';
export type { SceneSel } from './scene-navigation';

/**
 * The Scene-mode toolbox (right dock): a small category launcher above one focused comparison at a time.
 * Reference is the landing view. Map Details edits the authored map. Comparison sections switch between
 * Mountain and Reference below shared controls. Escape returns from any focused category to Reference, mirroring the
 * way a selected Edit detail returns to its launcher.
 * rebuildTools swaps this whole block in/out per mode, so there's one panel and no per-mode gating here.
 *
 * A mountain has exactly one run, and it can't be added or removed — the export rides it (CoursePath). It's a
 * LINE through the mountain, never a shape cut into it: it exports as the AIP path, stages the field at
 * knot 0, and seeds the test ride. The net is shaped in Edit / Sculpt, never by the run; a groomed path along
 * it is built with Edit ▸ Create Trail.
 *
 * The panel owns its own view state (which category is selected and whether the launcher is folded) and the
 * paired detail folders. The sun / reference / sky subsystems fill their existing
 * folder handles, so this panel only decides which Mountain + Reference pair is visible. The document
 * selection (the `selected` knot) lives in the host store and is read / written through the injected getter
 * + setter.
 */

export type ScenePanelDeps = {
  camera: SceneCameraDeps;
  getDoc: () => EditDoc;
  isWritable?: () => boolean;
  getSelected: () => number | null; // the selected knot on the run
  setSelected: (i: number | null) => void;
  getSelectedKnots: () => number[]; // Info marquee selection for bulk course-point deletion
  setSelectedKnots: (indices: number[]) => void;
  scheduleRebuild: () => void;
  requestCourseSeat: () => void; // re-land the run on the terrain at the next render (host-owned)
  surfaceOptions: Record<string, number>; // "<num> <label>" -> surface id, for the base ride-feel dropdown
  isSceneActive: () => boolean; // Scene's panel is the active editor mode (not merely retaining state)
  onSelectionChange: () => void; // synchronize category-scoped viewport previews
  showOwnBox: (on: boolean) => void; // frame the authored mountain on Scene's Reference landing view
  showRefBox: (on: boolean) => void; // frame the reference on Scene's Reference landing view
  hasReference: () => boolean; // a reference level is loaded (its lighting study exists)
  getReferenceName: () => string; // loaded comparison level name; empty before one is chosen
  getCourseVisible: () => boolean; // shared authored Course + reference SOP/AIP visibility
  setCourseVisible: (on: boolean) => void;
  getNormalsVisible: () => boolean; // pink back-face tint that exposes the surface-normal direction
  setNormalsVisible: (on: boolean) => void;
  getAiPathsVisible: () => boolean; // shared authored AI lines + reference AIP-network visibility
  setAiPathsVisible: (on: boolean) => void;
  getReferenceAiPaths: () => readonly RefAiPath[];
  highlightReferenceAiPath: (index: number | null) => void;
  highlightAuthoredAiPath?: (index: number | null, node?: number | null) => void;
  courseDraw: {
    // Course ▸ reset course: the new run clicked onto the terrain (viewport)
    begin: (handlers: CourseDrawHandlers) => void;
    end: () => void;
    active: () => boolean;
    points: () => readonly V3[];
    removeLast: () => void;
  };
};

export function createScenePanel(deps: ScenePanelDeps) {
  const {
    getDoc,
    getSelected,
    setSelected,
    getSelectedKnots,
    setSelectedKnots,
    scheduleRebuild,
    requestCourseSeat,
    surfaceOptions,
    isSceneActive,
    onSelectionChange,
    showOwnBox,
    showRefBox,
    hasReference,
    getReferenceName,
    getCourseVisible,
    setCourseVisible,
    getNormalsVisible,
    setNormalsVisible,
    getAiPathsVisible,
    setAiPathsVisible,
    courseDraw,
  } = deps;

  let sceneSel: SceneSel = 'info';
  const sceneTargets = new Map<SceneSel, SceneTarget>();
  const getSceneTarget = (): SceneTarget => sceneTargets.get(sceneSel) ?? 'authored';
  let sceneCollapsed = false; // the whole Scene content (tree + details) folds away from the SCENE header
  let selectionStamp = '';
  let authoredAiId: string | null = null;
  let authoredAiNode: number | null = null;
  const authoredPaths = () => {
    const doc = getDoc();
    return authoredAiDisplayPaths(doc.course, doc.aiSeed ?? DEFAULT_AI_SEED, doc.aiPaths, doc.autoAiPaths !== false);
  };

  const coursePath = (): CoursePath => getDoc().course;
  const mountainName = (): string => getDoc().name.trim() || 'Mountain';
  const referenceName = (): string => getReferenceName().trim() || 'Reference';
  const referenceHeader = (): string => {
    const name = getReferenceName().trim();
    return name ? `Reference: ${name}` : 'Reference: None';
  };

  const sceneHost = document.createElement('div'); // the Scene-mode toolbox: category launcher + paired detail gui
  // Match every other tool panel: size to the launcher + current detail, but shrink within the dock and let the
  // detail GUI scroll when a genuinely tall category (Lighting / Skybox) reaches the viewport bottom.
  sceneHost.style.cssText = 'display:none; flex-direction:column; min-height:0; max-height:100%; flex:0 1 auto;';
  document.getElementById('dock-right')!.appendChild(sceneHost); // appended before rightGui (created later) — order is moot, one shows at a time
  const outliner = document.createElement('div');
  outliner.className = 'sp-outliner';
  sceneHost.appendChild(outliner);
  // Title is blank: the root bar is just a slim break between the tree and the details (not a collapse
  // control - the whole panel collapses from the SCENE header, and the sub-folders are labels, not toggles).
  const sceneGui = new GUI({ autoPlace: false, title: '' });
  sceneGui.domElement.classList.add('sp-scene-gui'); // scopes the label-only-folders / blank-title styling to this gui
  sceneHost.appendChild(sceneGui.domElement);
  // Shared controls precede the one target switch; category-specific Mountain / Reference cards follow it.
  const coursePreviewFolder = sceneGui.addFolder('Overlays');
  const aiPreviewFolder = sceneGui.addFolder('Display');
  const lightingPreviewFolder = sceneGui.addFolder('Preview');
  const sharedSoundFolder = sceneGui.addFolder('Shared sound');
  const skyPreviewFolder = sceneGui.addFolder('Preview');
  const cameraPreviewFolder = sceneGui.addFolder('View');
  const targetRow = document.createElement('div');
  targetRow.className = 'sp-gui-custom sp-scene-target';
  const targets = segmented<SceneTarget>(
    [
      { value: 'authored', label: 'Mountain', title: () => mountainName() },
      { value: 'reference', label: 'Reference', title: referenceHeader },
    ],
    getSceneTarget,
    target => setSceneTarget(target),
  );
  targets.el.setAttribute('role', 'group');
  targets.el.setAttribute('aria-label', 'Scene toolbox mountain');
  targetRow.appendChild(targets.el);
  sceneGui.$children.appendChild(targetRow);
  const cameraFolder = sceneGui.addFolder(mountainName());
  cameraFolder.domElement.classList.add('sp-scene-card');
  const cameraPanel = createSceneCamera(cameraFolder.$children, deps.camera, {
    sharedHost: cameraPreviewFolder.$children,
    getSpace: getSceneTarget,
  });
  const mapDetailsFolder = sceneGui.addFolder(mountainName());
  const mapDetailInputs = (
    [
      ['title', 'Title'],
      ['author', 'Author'],
      ['mapVersion', 'Version'],
      ['description', 'Description'],
    ] as const
  ).map(([field, caption]) => {
    const label = document.createElement('label');
    label.className = 'sp-map-detail-field';
    const input = field === 'description' ? document.createElement('textarea') : document.createElement('input');
    if (field === 'description') input.setAttribute('rows', '3');
    label.append(caption, input);
    mapDetailsFolder.$children.appendChild(label);
    input.onchange = () => {
      if (deps.isWritable?.() === false) return;
      const doc = getDoc();
      const value = input.value.trim();
      input.value = value;
      if (value === (doc[field] ?? '')) return;
      if (value) doc[field] = value;
      else delete doc[field];
      scheduleRebuild();
    };
    return { field, input };
  });
  const refreshMapMedia = createSceneMapMedia(
    mapDetailsFolder.$children,
    getDoc,
    () => deps.isWritable?.() !== false,
    scheduleRebuild,
    deps.camera.capture,
  );
  function refreshMapDetails(before?: EditDoc) {
    const doc = getDoc();
    mapDetailsFolder.title(mountainName());
    for (const { field, input } of mapDetailInputs) {
      if (field === 'title') input.placeholder = doc.name;
      if (field === 'mapVersion') input.placeholder = DEFAULT_MAP_VERSION;
      input.disabled = deps.isWritable?.() === false;
      if (!before || before[field] !== doc[field]) input.value = doc[field] ?? '';
    }
    refreshMapMedia();
  }
  const refFolder = sceneGui.addFolder('Reference'); // landing view: read-only comparison picker
  const sunFolder = sceneGui.addFolder(mountainName()); // Lighting: authored sun
  const lightFolder = sceneGui.addFolder(referenceHeader()); // Lighting: recovered reference study
  const godRayFolder = sceneGui.addFolder(mountainName()); // God Rays: authored World.json controls
  const refGodRayFolder = sceneGui.addFolder(referenceHeader()); // God Rays: loaded World.json readout
  const soundFolder = sceneGui.addFolder(mountainName()); // Sound: authored race music
  const refSoundFolder = sceneGui.addFolder(referenceHeader()); // Sound: shared rider cue + reference PathFinder study
  const skyFolder = sceneGui.addFolder(mountainName()); // Skybox: authored backdrop
  const refSkyFolder = sceneGui.addFolder(referenceHeader()); // Skybox: loaded level's backdrop
  const courseFolder = sceneGui.addFolder(mountainName()); // Course: authored run + shared overlays
  const selFolder = sceneGui.addFolder('Selected knot'); // Course: selected authored course point(s)
  const refCourseFolder = sceneGui.addFolder(referenceHeader()); // Course: recovered line + borrow action
  const authoredAiFolder = sceneGui.addFolder(mountainName());
  const aiPathsFolder = sceneGui.addFolder('Reference AI paths');
  const aiPathInspector = createAiPathInspector(
    aiPathsFolder,
    {
      paths: deps.getReferenceAiPaths,
      visible: getAiPathsVisible,
      setVisible: setAiPathsVisible,
      highlight: deps.highlightReferenceAiPath,
    },
    aiPreviewFolder,
  );
  const authoredAiInspector = createAiPathInspector(
    authoredAiFolder,
    {
      paths: () =>
        authoredPaths().map((path, index) => ({
          ...path,
          originalIndex: index,
          start: false,
          startSlots: [],
          markers: [],
        })),
      visible: getAiPathsVisible,
      setVisible: setAiPathsVisible,
      highlight: index => deps.highlightAuthoredAiPath?.(index, authoredAiNode),
      authored: {
        // Recordings precede generated routes in both the display and the picker.
        editable: index => getDoc().aiPaths?.[index],
        selectedNode: () => authoredAiNode,
        editNodes: (index, node, action) => {
          const paths = getDoc().aiPaths;
          const path = paths?.[index];
          if (!path) return;
          const next =
            action === 'delete'
              ? deleteAiPathNode(path, node)
              : insertAiPathNode(path, action === 'before' ? node - 1 : node);
          if (next === path) return;
          paths![index] = next;
          scheduleRebuild();
          selectAuthoredAiPath(
            index,
            action === 'delete' ? Math.min(node, next.points.length - 1) : action === 'before' ? node : node + 1,
          );
        },
        changed: scheduleRebuild,
        remove: id => {
          getDoc().aiPaths = (getDoc().aiPaths ?? []).filter(path => path.id !== id);
          selectAuthoredAiPath(null);
          scheduleRebuild();
        },
        options: folder => {
          const state = {
            get automatic() {
              return getDoc().autoAiPaths !== false;
            },
            set automatic(on: boolean) {
              getDoc().autoAiPaths = on;
            },
          };
          tip(
            folder
              .add(state, 'automatic')
              .name('Use auto-generated paths')
              .listen()
              .onChange(() => {
                scheduleRebuild();
                buildAuthoredAiPaths();
              }),
            'Include course-generated paths in display, AI riding and exports. Off uses only your recorded paths.',
          );
        },
      },
    },
    null,
  );
  for (const folder of [
    coursePreviewFolder,
    aiPreviewFolder,
    lightingPreviewFolder,
    sharedSoundFolder,
    cameraPreviewFolder,
    mapDetailsFolder,
    refFolder,
    sunFolder,
    lightFolder,
    godRayFolder,
    refGodRayFolder,
    soundFolder,
    refSoundFolder,
    skyPreviewFolder,
    skyFolder,
    refSkyFolder,
    courseFolder,
    selFolder,
    refCourseFolder,
    aiPathsFolder,
    authoredAiFolder,
  ])
    folder.domElement.classList.add('sp-scene-card');
  for (const folder of [refFolder, lightFolder, refGodRayFolder, refSoundFolder, refSkyFolder, refCourseFolder])
    folder.domElement.classList.add('sp-scene-reference');

  const categories: Array<{
    value: SceneSel;
    label: string | (() => string);
    icon: string;
    title: string | (() => string);
  }> = [
    {
      value: 'mapDetails',
      label: 'Map Details',
      icon: '✎',
      title: 'Edit the credits, version and images used in map exports.',
    },
    {
      value: 'info',
      label: referenceHeader,
      icon: '◇',
      title: () => `Choose a read-only mountain to compare with ${mountainName()}.`,
    },
    {
      value: 'course',
      label: 'Course',
      icon: '⌁',
      title: () => `Switch between ${mountainName()} run controls and the recovered ${referenceName()} course.`,
    },
    {
      value: 'aiPaths',
      label: 'AI Paths',
      icon: '⌇',
      title: 'Inspect custom and reference AI routes, properties and events.',
    },
    {
      value: 'sound',
      label: 'Sound',
      icon: '♫',
      title: () => `${mountainName()} music, rider audio, announcer, and the ${referenceName()} music graph.`,
    },
    {
      value: 'lighting',
      label: 'Lighting',
      icon: '☀',
      title: () => `Switch between ${mountainName()} sun controls and the ${referenceName()} lighting study.`,
    },
    {
      value: 'skybox',
      label: 'Skybox',
      icon: '▣',
      title: () => `Switch between ${mountainName()} and ${referenceName()} skyboxes.`,
    },
    {
      value: 'godrays',
      label: 'God Rays',
      icon: '✺',
      title: () => `Switch between ${mountainName()} god rays and ${referenceName()}’s extracted settings.`,
    },
    {
      value: 'camera',
      label: 'Camera',
      icon: '◉',
      title: 'Inspect and set the camera, restore your opening view, or save a screenshot.',
    },
  ];

  /** Rebuild the collapsible Scene header and its small category launcher. */
  function rebuildOutliner() {
    outliner.replaceChildren();
    const hdr = document.createElement('button');
    hdr.className = 'sp-out-hdr';
    const caret = document.createElement('span');
    caret.className = 'sp-out-caret';
    caret.textContent = sceneCollapsed ? '▸' : '▾';
    const modeIcon = document.createElement('span');
    modeIcon.className = 'sp-mode-title-icon';
    modeIcon.setAttribute('aria-hidden', 'true');
    modeIcon.innerHTML = MODE_ICON.info;
    const lbl = document.createElement('span');
    lbl.textContent = 'Scene Mode';
    hdr.append(caret, modeIcon, lbl);
    hdr.onclick = () => {
      sceneCollapsed = !sceneCollapsed;
      if (sceneCollapsed && sceneSel === 'sound') stopAudition();
      applySceneCollapse();
    };
    outliner.appendChild(hdr);

    const list = document.createElement('div');
    list.className = 'sp-scene-categories';
    for (const category of categories) {
      const row = document.createElement('button');
      row.className = `sp-out-row${sceneSel === category.value ? ' on' : ''}`;
      row.setAttribute('aria-pressed', String(sceneSel === category.value));
      const icon = document.createElement('span');
      icon.className = 'sp-out-ico';
      icon.textContent = category.icon;
      const label = document.createElement('span');
      label.textContent = typeof category.label === 'function' ? category.label() : category.label;
      row.append(icon, label);
      tooltip(row, category.title);
      row.onclick = () => selectScene(category.value);
      list.appendChild(row);
    }
    outliner.appendChild(list);

    applySceneCollapse();
  }

  /** Fold the launcher + details away from the SCENE header, leaving just it. */
  function applySceneCollapse() {
    sceneGui.domElement.style.display = sceneCollapsed ? 'none' : '';
    cameraPanel.setActive(isSceneActive() && sceneSel === 'camera' && !sceneCollapsed);
    const list = outliner.querySelector<HTMLElement>('.sp-scene-categories');
    if (list) list.style.display = sceneCollapsed ? 'none' : '';
    const caret = outliner.querySelector<HTMLElement>('.sp-out-caret');
    if (caret) caret.textContent = sceneCollapsed ? '▸' : '▾';
  }

  /** Shared controls stay visible while the selected side owns the section's detail cards. */
  function applySceneSelection(refreshOutliner = true) {
    for (const folder of [lightFolder, refGodRayFolder, refSoundFolder, refSkyFolder, refCourseFolder])
      folder.title(referenceHeader());
    const visible = sceneFolderVisibility(sceneSel, getSelected() !== null || getSelectedKnots().length > 0);
    const mountain = getSceneTarget() === 'authored';
    const reference = !mountain;
    targetRow.hidden = visible.info || visible.mapDetails;
    targets.refresh();
    coursePreviewFolder.show(visible.course);
    aiPreviewFolder.show(visible.aiPaths);
    lightingPreviewFolder.show(visible.lighting);
    sharedSoundFolder.show(visible.sound);
    cameraPreviewFolder.show(visible.camera);
    cameraFolder.title(mountain ? mountainName() : referenceHeader());
    cameraFolder.show(visible.camera);
    mapDetailsFolder.show(visible.mapDetails);
    refFolder.show(visible.info);
    sunFolder.show(visible.lighting && mountain);
    lightFolder.show(visible.lighting && reference);
    godRayFolder.show(visible.godrays && mountain);
    refGodRayFolder.show(visible.godrays && reference);
    soundFolder.show(visible.sound && mountain);
    refSoundFolder.show(visible.sound && reference);
    // Preview target/layers are shared presentation state. Showing the same card in both categories makes a
    // glare comparison immediately visible without duplicating controls that could drift out of sync.
    skyPreviewFolder.show(visible.skybox || visible.godrays);
    skyFolder.show(visible.skybox && mountain);
    refSkyFolder.show(visible.skybox && reference);
    courseFolder.show(visible.course && mountain);
    selFolder.show(visible.selection && mountain);
    refCourseFolder.show(visible.course && reference);
    aiPathsFolder.show(visible.aiPaths && reference);
    authoredAiFolder.show(visible.aiPaths && mountain);
    cameraPanel.refresh();

    // A comparison category retains its Reference half even before a level is loaded. The empty card tells
    // the user where to establish that context instead of making the lower half mysteriously disappear.
    if (!hasReference()) {
      const empty = (folder: GUI, text: string) => {
        if (!folder.controllers.length && !folder.folders.length && folder.$children.childElementCount === 0)
          note(folder, text);
      };
      empty(lightFolder, 'Load a mountain in Reference to compare its lighting.');
      empty(refGodRayFolder, 'Load a mountain in Reference to compare its god-ray settings.');
      empty(refSoundFolder, 'Load a mountain in Reference to inspect its music.');
      empty(refSkyFolder, 'Load a mountain in Reference to inspect its skybox.');
    }

    const bounds = sceneBoundsVisibility(sceneSel, isSceneActive());
    showOwnBox(bounds.mountain);
    showRefBox(bounds.reference);
    onSelectionChange();
    if (refreshOutliner) rebuildOutliner();
  }

  function setSceneTarget(target: SceneTarget) {
    if (target === getSceneTarget()) return;
    if (sceneSel === 'sound') stopAudition();
    if (sceneSel === 'course' && target === 'reference') cancelCourseReset();
    if (sceneSel === 'aiPaths') {
      if (target === 'authored') aiPathInspector.select(null);
      else selectAuthoredAiPath(null);
    }
    sceneTargets.set(sceneSel, target);
    applySceneSelection();
  }

  /** Select a category; the Reference landing view frames both positionable worlds. */
  function selectScene(kind: SceneSel, target?: SceneTarget) {
    if (leavesSceneSound(sceneSel, kind)) stopAudition();
    if (target && sceneTargets.get(kind) !== target && sceneSel === 'sound') stopAudition();
    if (kind !== 'course') cancelCourseReset(); // a half-clicked course belongs to the Course card
    sceneSel = kind;
    if (target) sceneTargets.set(kind, target);
    if (kind !== 'aiPaths') {
      aiPathInspector.select(null);
      selectAuthoredAiPath(null);
    } else {
      if (!getAiPathsVisible()) setAiPathsVisible(true);
      aiPathInspector.rebuild();
      buildAuthoredAiPaths();
    }
    applySceneSelection(); // swap which detail folders are visible
  }

  /** Swap the whole Scene toolbox in or out with editor modes. A Sound preview belongs to the visible panel,
   *  so hiding Scene also tears down whichever shared audition that panel started. */
  function setSceneVisible(visible: boolean) {
    if (!visible && leavesSceneSound(sceneSel, null)) stopAudition();
    if (!visible) {
      aiPathInspector.select(null);
      selectAuthoredAiPath(null);
    }
    sceneHost.style.display = visible ? 'flex' : 'none';
    cameraPanel.setActive(visible && sceneSel === 'camera' && !sceneCollapsed);
  }

  /** Escape from a focused category returns to the default Reference launcher/detail. */
  function backToInfo(): boolean {
    const target = sceneBackTarget(sceneSel);
    if (!target) return false;
    selectScene(target);
    return true;
  }

  /** Rebuild every Scene detail folder + header (after New / Load / undo / course add-remove). */
  function rebuildScene() {
    for (const folder of [sunFolder, godRayFolder, soundFolder, skyFolder, courseFolder]) folder.title(mountainName());
    void buildSoundDetail();
    refreshMapDetails();
    buildCourseDetail();
    aiPathInspector.rebuild();
    buildAuthoredAiPaths();
    rebuildOutliner();
  }

  function buildAuthoredAiPaths() {
    authoredAiFolder.title(mountainName());
    const paths = authoredPaths();
    const index = paths.findIndex(path => path.id === authoredAiId);
    if (index < 0) {
      authoredAiId = null;
      authoredAiNode = null;
    }
    if (authoredAiNode !== null && !paths[index]?.points[authoredAiNode]) authoredAiNode = null;
    authoredAiInspector.select(index < 0 ? null : index);
    authoredAiInspector.rebuild();
  }

  function selectAuthoredAiPath(index: number | null, node: number | null = null) {
    const path = index === null ? undefined : authoredPaths()[index];
    authoredAiId = path?.id ?? null;
    authoredAiNode = path ? node : null;
    if (path) {
      setSelected(null);
      setSelectedKnots([]);
      aiPathInspector.select(null);
      selectScene('aiPaths', 'authored');
    }
    authoredAiInspector.select(path ? index : null);
    deps.highlightAuthoredAiPath?.(path ? index : null, authoredAiNode);
    authoredAiInspector.rebuild();
  }

  function selectReferenceAiPath(index: number | null) {
    if (index !== null) {
      const hadCourseSelection = getSelected() !== null || getSelectedKnots().length > 0;
      setSelected(null);
      setSelectedKnots([]);
      if (hadCourseSelection) {
        refreshSelection();
        scheduleRebuild();
      }
      selectScene('aiPaths', 'reference');
    }
    aiPathInspector.select(index);
  }

  /** A same-map replacement only refreshes the details it changed. Sound controls already resolve the live
   *  document on commit; Course controls do too, so untouched folders can keep focus and open subsections. */
  function refreshSceneAfterSync(before: EditDoc) {
    const doc = getDoc();
    const sound = (d: EditDoc) =>
      canonicalJson([
        d.name,
        d.baseSurface,
        d.raceMusic,
        d.raceMusicArrangement,
        d.boardSound,
        d.environmentBed,
        d.announcer,
      ]);
    const course = (d: EditDoc) => canonicalJson([d.name, d.baseSurface, d.laps, d.showoffSeconds]);
    if (before.name !== doc.name)
      for (const folder of [sunFolder, godRayFolder, soundFolder, skyFolder, courseFolder])
        folder.title(mountainName());
    if (sound(before) !== sound(doc)) void buildSoundDetail();
    refreshMapDetails(before);
    if (course(before) !== course(doc)) buildCourseDetail();
    if (canonicalJson([before.aiPaths, before.autoAiPaths]) !== canonicalJson([doc.aiPaths, doc.autoAiPaths]))
      buildAuthoredAiPaths();
    refreshSelection(true);
  }

  let soundRequest = 0;
  let unsubscribeBoardAudition = () => {};

  /** Mountain Sound panel: choose one author-owned source plus the small arrangement contract that controls
   * how Snowknife maps it into the target course's donor PathFinder slot. */
  async function buildSoundDetail() {
    const request = ++soundRequest;
    unsubscribeBoardAudition();
    unsubscribeBoardAudition = () => {};
    if (boardSoundAuditionActive()) stopAudition();
    clearGui(soundFolder);
    soundFolder.title(mountainName());
    soundFolder.open(); // outer Scene card is a label; only its Sound subsections start collapsed
    note(soundFolder, 'Loading this mountain’s music…');
    try {
      const [body, sounds, voices] = await Promise.all([
        fetchJson<{ tracks?: string[]; error?: string }>('/api/custom-music'),
        fetchJson<{ sounds?: string[] }>('/api/custom-sounds').catch(() => ({ sounds: [] })),
        announcerIndex(true),
      ]);
      if (body.error) throw new Error(body.error);
      if (request !== soundRequest) return;
      renderSoundDetail(body.tracks ?? [], sounds.sounds ?? [], voices);
    } catch (e) {
      if (request !== soundRequest) return;
      clearGui(soundFolder);
      note(soundFolder, `Music library unavailable: ${e instanceof Error ? e.message : e}`);
      soundFolder.add({ refresh: () => void buildSoundDetail() }, 'refresh').name('↻ retry');
    }
  }

  function renderSoundDetail(tracks: string[], sounds: string[], voices: AnnouncerIndex) {
    clearGui(soundFolder);
    const doc = getDoc();
    const environment = soundFolder.addFolder('Environment filler');
    const selectedEnvironment = normalizeEnvironmentBed(doc.environmentBed);
    const environmentState = {
      enabled: selectedEnvironment !== null,
      bank: selectedEnvironment?.bank ?? DEFAULT_ENVIRONMENT_BED.bank,
      volume: selectedEnvironment?.volume ?? DEFAULT_ENVIRONMENT_BED.volume,
    };
    const commitEnvironment = () => {
      stopAudition();
      getDoc().environmentBed = environmentState.enabled
        ? normalizeEnvironmentBed({ bank: environmentState.bank, volume: environmentState.volume })
        : null;
      scheduleRebuild();
    };
    tip(
      environment.add(environmentState, 'enabled').name('environment bed').onChange(commitEnvironment),
      'Use a quiet shared environment loop whenever the rider is off-board.',
    );
    tip(
      environment
        .add(environmentState, 'bank', { 'Wind 1': 'Wind1', 'Wind 2': 'Wind2' })
        .name('source')
        .onChange(commitEnvironment),
      'Which shared wind bank the bed plays.',
      'The selected AUDIO.BIG bank is written explicitly to Audio/Environment.json; neither consumer guesses ' +
        'from event 116/117.',
    );
    tip(
      environment.add(environmentState, 'volume', 0, 1, 0.01).name('volume').onChange(commitEnvironment),
      'Map-specific gain for the off-board filler.',
    );
    environment
      .add(
        {
          preview: () =>
            auditionEnvironmentBed('authored-environment', environmentState.bank, 0, environmentState.volume),
        },
        'preview',
      )
      .name('▶ preview environment');
    environment.add({ stop: stopAudition }, 'stop').name('■ stop preview');
    note(
      environment,
      'Fades out as race music fades in when the rider mounts.',
      'Export stages the selected loop and its Audio/Environment.json declaration.',
    );
    environment.close();
    const intro = soundFolder.addFolder('Intro / ambient music');
    detail(intro, 'target course stems', 'source');
    note(
      intro,
      'Owned by the target course chosen at pack time — not edited here.',
      'Load that course as Reference to inspect and preview its actual stems.',
    );
    intro.close();
    const current = typeof doc.raceMusic === 'string' ? doc.raceMusic : '';
    const options: Record<string, string> = { '(none — target music)': '' };
    for (const track of tracks) options[track] = track;
    if (current && !tracks.includes(current)) options[`⚠ missing — ${current}`] = current;
    const arrangement = normalizeRaceMusicArrangement(
      doc.raceMusicArrangement,
      current ? 'retail-graph' : 'linear-loop',
    );
    const state = {
      track: current,
      mode: arrangement.mode,
      bpm: arrangement.bpm,
      loopStart: arrangement.loopStartSeconds,
      loopEnd: arrangement.loopEndSeconds,
    };
    const commitArrangement = () => {
      getDoc().raceMusicArrangement = normalizeRaceMusicArrangement(
        {
          mode: state.mode,
          bpm: state.bpm,
          loopStartSeconds: state.loopStart,
          loopEndSeconds: state.loopEnd,
        },
        'linear-loop',
      );
      scheduleRebuild();
    };
    tip(
      soundFolder.add(state, 'track', options).name('race music'),
      `Choose a source stored with ${mountainName()}; None keeps the target course’s retail music.`,
      'Export converts it to PCM16 WAV; ISO repack installs it into the selected target course.',
    ).onChange((track: string) => {
      stopAudition();
      getDoc().raceMusic = track || null;
      if (track && !getDoc().raceMusicArrangement) commitArrangement();
      scheduleRebuild();
    });
    tip(
      soundFolder
        .add(state, 'mode', {
          'linear loop (MVP)': 'linear-loop',
          'retail adaptive graph': 'retail-graph',
        })
        .name('arrangement')
        .onChange(() => {
          commitArrangement();
          syncMode();
        }),
      'Linear loop rewires the donor graph into sample order so the source plays continuously. Retail adaptive keeps the original branches and event jumps.',
    );
    const bpmCtl = tip(
      soundFolder.add(state, 'bpm', 40, 300, 0.1).name('BPM').onChange(commitArrangement),
      'Song BPM written to MUSIC.INF — metadata only, not a bar slicer.',
    );
    const loopStartCtl = tip(
      soundFolder.add(state, 'loopStart', 0, 3600, 0.1).name('loop start s').onChange(commitArrangement),
      'The source plays from its beginning once; after reaching loop end it returns to this time.',
    );
    const loopEndCtl = tip(
      soundFolder.add(state, 'loopEnd', 0, 3600, 0.1).name('loop end s').onChange(commitArrangement),
      'Zero means the end of the source file. A positive value must be later than loop start.',
    );
    function syncMode() {
      const linear = state.mode === 'linear-loop';
      bpmCtl.show(linear);
      loopStartCtl.show(linear);
      loopEndCtl.show(linear);
    }
    syncMode();
    soundFolder
      .add(
        {
          add: () => {
            const picker = document.createElement('input');
            picker.type = 'file';
            picker.accept = '.wav,.mp3,.flac,.ogg,.m4a,.aac,audio/*';
            picker.onchange = () =>
              void (async () => {
                const file = picker.files?.[0];
                if (!file) return;
                try {
                  const saved = await fetchJson<{ name: string }>(
                    `/api/custom-music?name=${encodeURIComponent(file.name)}`,
                    { method: 'POST', body: file },
                  );
                  getDoc().raceMusic = saved.name;
                  getDoc().raceMusicArrangement ??= normalizeRaceMusicArrangement(undefined, 'linear-loop');
                  scheduleRebuild();
                  toast(`${mountainName()} music "${saved.name}" added.`, 'ok');
                  await buildSoundDetail();
                } catch (error) {
                  toast(`Music upload failed: ${error instanceof Error ? error.message : error}`, 'err');
                }
              })();
            picker.click();
          },
        },
        'add',
      )
      .name('⤒ add track…');
    note(
      soundFolder,
      tracks.length
        ? 'Linear loop plays the short donor streams in source order; retail adaptive preserves its original jumps.'
        : `Add a WAV, MP3, FLAC, OGG, M4A, or AAC to ${mountainName()}, then refresh.`,
    );
    soundFolder
      .add(
        {
          preview: () => {
            const track = getDoc().raceMusic;
            if (!track) {
              toast('Choose a music track first.', 'warn');
              return;
            }
            auditionCustomMusic(track);
          },
        },
        'preview',
      )
      .name('▶ preview source');
    soundFolder.add({ stop: stopAudition }, 'stop').name('■ stop preview');
    soundFolder.add({ refresh: () => void buildSoundDetail() }, 'refresh').name('↻ refresh library');
    renderBoardSoundDetail(soundRequest, sounds);
    renderAnnouncerPanel(soundFolder, getDoc, scheduleRebuild, () => void buildSoundDetail(), sounds, voices);
  }

  /** The board bed the test ride performs (docs/034): the mix over the shared zboard loops. The layer levels
   *  are performed by the ride itself from the surface and the ride signals [Trailmap: 420-audio-runtime], so
   *  what is authored here is the balance between them, not their loudness curve. */
  function renderBoardSoundDetail(request: number, sounds: string[]) {
    const board = soundFolder.addFolder('Board sound');
    const doc = getDoc();
    const mix = normalizeBoardSound(doc.boardSound);
    const commit = () => {
      getDoc().boardSound = { ...mix };
      scheduleRebuild();
    };
    tip(
      board.add(mix, 'enabled').name('board sound').onChange(commit),
      'Play the glide, carve, grind, and jump sounds while test riding.',
      'Use the shared board bank or assign sounds from this mountain’s library.',
    );
    tip(board.add(mix, 'volume', 0, 1, 0.01).name('volume').onChange(commit), 'Master level for every board layer.');
    tip(
      board.add(mix, 'glide', 0, 1, 0.01).name('glide').onChange(commit),
      'The slide under the board — opens with speed, and its clip follows the surface.',
    );
    tip(
      board.add(mix, 'carve', 0, 1, 0.01).name('carve').onChange(commit),
      'The edge bite — follows lean and sideways travel.',
    );
    tip(
      board.add(mix, 'transients', 0, 1, 0.01).name('transients').onChange(commit),
      'Jump, landing, braking and wipeout one-shots.',
    );
    // The game plays cue sounds from code on the pickup itself, not from a sound in the effect graph.
    tip(
      board.add(mix, 'cues', 0, 1, 0.01).name('cues').onChange(commit),
      'Pickups, countdown, score and other riding-event cues.',
    );
    const source = { custom: mix.clips !== undefined };
    board
      .add(source, 'custom')
      .name('course sound assignments')
      .onChange((on: boolean) => {
        if (on) mix.clips = {};
        else delete mix.clips;
        commit();
        void buildSoundDetail();
      });
    if (mix.clips) {
      const files = { Silent: '', ...Object.fromEntries(sounds.map(file => [file.replace(/\.wav$/i, ''), file])) };
      const assignments = board.addFolder('Riding events');
      for (const [event, label] of Object.entries(BOARD_SOUND_EVENTS)) {
        const key = event as keyof typeof BOARD_SOUND_EVENTS;
        const selection = { file: mix.clips[key] ?? '' };
        assignments
          .add(selection, 'file', files)
          .name(label)
          .onChange((file: string) => {
            if (file) mix.clips![key] = file;
            else delete mix.clips![key];
            commit();
          });
      }
      note(board, 'Unassigned events stay silent. Loop sounds follow riding speed and contact.');
      return;
    }
    const preview = { surface: doc.baseSurface };
    let surfaceGroups: number[] | null = null;
    let routingLoaded = false;
    const routingNote = note(board, 'Loading surface-audio routing…');
    const updateRoutingNote = () => {
      if (!routingLoaded) {
        routingNote.textContent = 'Loading surface-audio routing…';
        return;
      }
      const group = boardAudioGroup(preview.surface, surfaceGroups);
      const slot = boardGlideSlot(group);
      routingNote.textContent = surfaceGroups
        ? `Selected surface uses the ${BOARD_AUDIO_GROUPS[group]} glide loop (slot ${String(slot).padStart(3, '0')}).`
        : `No BoardSoundIndex.json extracted yet — the selected surface uses the neutral PACK fallback (slot 004).`;
    };
    let syncAuditionControl = () => {};
    tip(
      board
        .add(preview, 'surface', surfaceOptions)
        .name('surface type')
        .onChange(() => {
          if (boardSoundAuditionActive()) stopAudition();
          updateRoutingNote();
          syncAuditionControl();
        }),
      'Which surface’s glide loop to preview — audition-only, changes nothing.',
    );
    const auditionControl = board.add(
      {
        audition: () => {
          if (!routingLoaded) {
            toast('Surface-audio routing is still loading.', 'warn');
            return;
          }
          const slot = boardGlideSlot(boardAudioGroup(preview.surface, surfaceGroups));
          if (boardSoundAuditionPlaying(slot)) stopAudition();
          else auditionBoardSound(slot);
        },
      },
      'audition',
    );
    syncAuditionControl = () => {
      const slot = boardGlideSlot(boardAudioGroup(preview.surface, surfaceGroups));
      auditionControl.name(boardSoundAuditionPlaying(slot) ? '■ stop sound' : '▶ hear surface');
    };
    unsubscribeBoardAudition = onBoardSoundAuditionChange(syncAuditionControl);
    syncAuditionControl();
    // The bank and its routing both come off disk, so describe only what this machine actually extracted.
    void clientFetch('/api/board-audio')
      .then(response => response.json() as Promise<{ board?: string | null; surfaceGroups?: number[] | null }>)
      .then(body => {
        if (request !== soundRequest) return;
        surfaceGroups = Array.isArray(body.surfaceGroups) ? body.surfaceGroups : null;
        routingLoaded = true;
        updateRoutingNote();
        if (!body.board) note(board, 'No zboard bank extracted yet — a test ride stays silent until one is.');
      })
      .catch(() => {
        if (request !== soundRequest) return;
        routingLoaded = true;
        updateRoutingNote();
      });
    board.close();
  }

  /** Mountain's Course panel. There is exactly one run, it can't be removed and it needs no name —
   *  the export rides it. The run is a LINE, not a terrain op: it becomes the exported AIP path, stages the
   *  field at its head, and seeds the test ride. The net is shaped in Edit / Sculpt, and the line
   *  re-seats itself on whatever those leave behind. */
  function buildCourseDetail() {
    clearGui(courseFolder);
    courseFolder.title(mountainName());
    if (courseDraw.active()) {
      buildCourseDrawDetail();
      return;
    }
    const surface = {
      get baseSurface() {
        return getDoc().baseSurface;
      },
      set baseSurface(value: number) {
        getDoc().baseSurface = value;
      },
    };
    tip(
      courseFolder.add(surface, 'baseSurface', surfaceOptions).name('base ride feel'),
      'Physics of every cell with no painted tile on it.',
    ).onChange(scheduleRebuild);
    // Stored only above the single-pass default, so an ordinary mountain's document says nothing about laps.
    const race = {
      laps: getDoc().laps ?? DEFAULT_LAPS,
      showoff: getDoc().showoffSeconds ?? DEFAULT_SHOWOFF_SECONDS,
    };
    tip(
      courseFolder
        .add(race, 'laps', 1, MAX_LAPS, 1)
        .name('laps')
        .onChange((laps: number) => {
          getDoc().laps = normalizeLaps(laps);
          scheduleRebuild();
        }),
      'Passes from the start gate to the finish that make a race.',
      '1 is the classic single run; above 1 a finish crossing sends you round again on the same clock. ' +
        'A lap-gated boost volume reads the same countdown — how MEGAPLEX’s finish tube throws a rider back ' +
        'up the mountain on every lap but the last. Travels to the game through the export.',
    );
    tip(
      courseFolder
        .add(race, 'showoff', 0, MAX_SHOWOFF_SECONDS, 5)
        .name('showoff clock (s)')
        .onChange((seconds: number) => {
          getDoc().showoffSeconds = normalizeShowoffSeconds(seconds);
          scheduleRebuild();
        }),
      'Seconds a showoff run starts with; checkpoints add time. 0 = no clock.',
      'A trick run is a countdown, not a stopwatch: the game seeds this many seconds and ends the run at ' +
        'zero. Retail seeds it per course from its executable (Garibaldi 120, most courses 90, Alaska 135), ' +
        'so an untouched mountain inherits whatever disc slot it is packed onto; set it and your number ' +
        'travels with the map instead.',
    );
    // Seating is automatic: every drawn point is a terrain hit, a dragged knot or flag follows the ground, and
    // a sculpt stroke or Edit drag re-seats the whole line when it ends.
    tip(
      courseFolder.add({ reset: startCourseReset }, 'reset').name('⟲ reset course'),
      'Redraw the run: click the terrain at the start, then each point down to the finish.',
      'Every point lands on the snow, and the new run starts 30 m wide — the band the AI field weaves within. ' +
        'Widen a point in Selected knot; drag a START or FINISH flag to stage the race partway along the line, ' +
        'the way MEGAPLEX’s lap does. To build a groomed path along it, use Edit ▸ Create Trail.',
    );
  }

  function buildCoursePreview() {
    const view = {
      get course() {
        return getCourseVisible();
      },
      set course(on: boolean) {
        setCourseVisible(on);
      },
      get ai() {
        return getAiPathsVisible();
      },
      set ai(on: boolean) {
        setAiPathsVisible(on);
      },
      get normals() {
        return getNormalsVisible();
      },
      set normals(on: boolean) {
        setNormalsVisible(on);
      },
    };
    tip(
      coursePreviewFolder.add(view, 'course').name('show course').listen(),
      'Show the custom Course guide and the loaded reference mountain’s SOP/AIP path.',
    );
    tip(
      coursePreviewFolder.add(view, 'ai').name('show AI paths').listen(),
      'Show your mountain’s derived AI lines and the reference’s AI network, coloured by rating with event spans and symbols.',
    );
    tip(
      coursePreviewFolder.add(view, 'normals').name('show normals').listen(),
      'Show surface-normal direction by tinting each surface’s back, non-ridable side pink.',
    );
  }

  /** The Course panel while a reset is being clicked out: the count so far and the ways out of it. */
  function buildCourseDrawDetail() {
    const count = courseDraw.points().length;
    note(
      courseFolder,
      'Click the terrain at the start, then each point down to the finish. Click the last ' +
        'point again or press Enter to finish; Backspace removes a point, Esc cancels.',
    );
    detail(courseFolder, count === 0 ? 'none yet' : count === 1 ? '1 — the start' : `${count}`, 'points');
    const finish = courseFolder.add({ finish: finishCourseReset }, 'finish').name('✔ finish course');
    if (count < 2) finish.disable();
    const undo = courseFolder.add({ undo: undoCourseResetPoint }, 'undo').name('↶ remove last point');
    if (!count) undo.disable();
    courseFolder.add({ cancel: cancelCourseReset }, 'cancel').name('✕ cancel — keep the current course');
  }

  /** Start redrawing the run. The old line stays on screen until the new one is finished. */
  function startCourseReset() {
    setSelected(null);
    setSelectedKnots([]);
    if (!getCourseVisible()) setCourseVisible(true);
    courseDraw.begin({ changed: buildCourseDetail, finish: finishCourseReset });
    refreshSelection();
    buildCourseDetail();
    scheduleRebuild();
    toast('Click the start of the new course, then each point down to the finish.', 'ok', 5000);
  }

  /** Commit the clicked points as the run (core/doc/course redrawCourse) — one undoable course edit. */
  function finishCourseReset() {
    if (!courseDraw.active()) return;
    const points = courseDraw.points();
    if (points.length < 2) {
      toast('Click at least two points — a start and a finish.', 'warn');
      return;
    }
    redrawCourse(coursePath(), points);
    courseDraw.end();
    refreshSelection();
    buildCourseDetail();
    scheduleRebuild();
    toast(`Course reset — ${points.length} points from start to finish.`, 'ok');
  }

  /** Put the reset down and keep the course as it was. */
  function cancelCourseReset() {
    if (!courseDraw.active()) return;
    courseDraw.end();
    buildCourseDetail();
  }

  function undoCourseResetPoint() {
    courseDraw.removeLast();
  }

  /** Rebuild the Selection inspector for the currently selected run knot. */
  function refreshSelection(onlyChanged = false) {
    const sel = getSelected();
    const many = getSelectedKnots();
    const indices = many.length ? many : sel === null ? [] : [sel];
    const stamp = canonicalJson([sceneSel, sel, many, indices.map(i => coursePath().knots[i])]);
    if (onlyChanged && stamp === selectionStamp) return;
    selectionStamp = stamp;
    clearGui(selFolder);
    selFolder.show(sceneSel === 'course' && getSceneTarget() === 'authored' && (sel !== null || many.length > 0));
    selFolder.title(many.length ? `${many.length} selected points` : sel === null ? 'Selected knot' : `Knot ${sel}`);
    if (many.length) {
      note(selFolder, 'An edit writes every selected point; Delete removes the set.');
      addKnotControls(many);
      selFolder.add({ del: deleteKnot }, 'del').name(`x delete ${many.length} points`);
      return;
    }
    if (sel === null) {
      note(selFolder, 'Click a course point to edit it, or drag a box around several.');
      return;
    }
    note(selFolder, 'Drag the selected point with the 3D move gizmo.');
    addKnotControls([sel]);
    selFolder.add({ add: addKnotAfter }, 'add').name('+ add point after');
    selFolder.add({ del: deleteKnot }, 'del').name('x delete point');
  }

  /**
   * What a course point still carries: its floor width — the band the AI field weaves within — and an optional
   * checkpoint bonus. (The wall / bank / shoulder a knot also stores no longer reach the terrain; a groomed path
   * is Edit ▸ Create Trail's job, so they have no controls.)
   *
   * The width slider's top end follows the value it finds, so an older mountain's 400 m generated corridor is
   * draggable at a useful resolution without capping a run that was authored wider by hand.
   */
  function addKnotControls(indices: number[]) {
    const knots = coursePath().knots;
    const first = knots[indices[0]];
    if (!first) return;
    const state = { width: first.width };
    const widthMax = Math.max(600, Math.ceil(state.width / 50) * 50);
    tip(
      selFolder
        .add(state, 'width', KNOT_WIDTH_LIMITS.min, widthMax, KNOT_WIDTH_LIMITS.step)
        .name('floor width (m)')
        .onChange((value: number) => {
          for (const i of indices) {
            const knot: CourseKnot | undefined = coursePath().knots[i];
            if (knot) knot.width = clampKnotWidth(value);
          }
          scheduleRebuild();
        }),
      'How wide the run is here — the AI field weaves within half of it.',
      'A new run starts at 30 m; a narrow run keeps opponents on the snow as well as you.',
    );
    const checkpoint = { bonus: first.checkpointBonus ?? 0 };
    tip(
      selFolder
        .add(checkpoint, 'bonus', 0, MAX_CHECKPOINT_BONUS_SECONDS, 5)
        .name('checkpoint bonus (s)')
        .onChange((value: number) => {
          const bonus = normalizeCheckpointBonus(value);
          for (const i of indices) {
            const knot = coursePath().knots[i];
            if (!knot) continue;
            if (bonus === undefined) delete knot.checkpointBonus;
            else knot.checkpointBonus = bonus;
          }
          scheduleRebuild();
        })
        .onFinishChange(() => refreshSelection()),
      'Time awarded when the rider crosses this course-progress station; 0 makes it an ordinary knot.',
      'This exports as a type-11 event on the AIP/SOP race line and the SOP value is the number of seconds. ' +
        'It is not a collision volume and is not attached to a checkpoint sign: place or animate a sign beside ' +
        'the course separately if you want the retail visual. Add a course point first when the checkpoint belongs ' +
        'between the existing points.',
    );
  }

  function addKnotAfter() {
    const sel = getSelected();
    if (sel === null) return;
    const i = sel;
    const line = coursePath();
    const a = line.knots[i];
    const b = line.knots[i + 1];
    const pos: V3 = b
      ? [(a.pos[0] + b.pos[0]) / 2, (a.pos[1] + b.pos[1]) / 2, (a.pos[2] + b.pos[2]) / 2]
      : [a.pos[0] + 80, a.pos[1] - 10, a.pos[2]]; // extend downhill (+X)
    const inserted: CourseKnot = { ...a, pos: [...pos] as V3 };
    // Profile values interpolate naturally into a new point; a checkpoint is a discrete station and must not
    // silently duplicate when an author inserts a point after it.
    delete inserted.checkpointBonus;
    line.knots.splice(i + 1, 0, inserted);
    requestCourseSeat(); // a chord midpoint (or the downhill extension) lands on the hill, like every knot
    setSelectedKnots([]);
    setSelected(i + 1);
    refreshSelection();
    scheduleRebuild();
  }

  function deleteKnot() {
    const sel = getSelected();
    const selected = getSelectedKnots();
    const requested = selected.length ? selected : sel === null ? [] : [sel];
    if (!requested.length) return;
    const line = coursePath();
    const limit = Math.max(0, line.knots.length - 2); // a spine and export both require two points
    const targets = [...new Set(requested)]
      .filter(i => i >= 0 && i < line.knots.length)
      .sort((a, b) => a - b)
      .slice(0, limit);
    if (!targets.length) {
      toast('A course needs at least two points.', 'warn');
      return;
    }
    for (const i of [...targets].sort((a, b) => b - a)) line.knots.splice(i, 1);
    setSelectedKnots([]);
    setSelected(null);
    refreshSelection();
    scheduleRebuild();
    const kept = requested.length - targets.length;
    toast(
      `Deleted ${targets.length} course point${targets.length === 1 ? '' : 's'}${kept ? '; kept two required points' : ''}.`,
      'ok',
    );
  }

  buildCoursePreview();
  return {
    sceneHost,
    sunFolder,
    godRayFolder,
    refGodRayFolder,
    skyPreviewFolder,
    skyFolder,
    refFolder,
    lightFolder,
    refSoundFolder,
    sharedSoundFolder,
    lightingPreviewFolder,
    refSkyFolder,
    refCourseFolder,
    selectReferenceAiPath,
    selectAuthoredAiPath,
    refreshAuthoredAiPath: buildAuthoredAiPaths,
    refreshReferenceAiPaths: aiPathInspector.reset,
    getSceneSel: () => sceneSel,
    getSceneTarget,
    setSceneTarget,
    setSceneSel: (s: SceneSel) => {
      cameraPanel.setActive(false);
      if (leavesSceneSound(sceneSel, s)) stopAudition();
      if (s !== 'course' && courseDraw.active()) courseDraw.end();
      sceneSel = s;
      if (s !== 'aiPaths') {
        aiPathInspector.select(null);
        selectAuthoredAiPath(null);
      }
    }, // host resets state, then rebuilds the panel itself
    setSceneVisible,
    rebuildScene,
    refreshSceneAfterSync,
    rebuildOutliner,
    selectScene,
    backToInfo,
    applySceneSelection,
    refreshSelection,
    deleteKnot,
    finishCourseReset,
    cancelCourseReset,
    undoCourseResetPoint,
  };
}

export type ScenePanel = ReturnType<typeof createScenePanel>;
