import type { Store } from '../../state/store';
import { rideControlHelp } from '../../ride/control-help';
import { SCULPT_TOOL_KEYS, oppositeBrushOp } from '../../sculpt-shortcuts';
import { foldHeader, foldOnClick, refold } from '../components/fold-panel';

const helpRow = ([key, description]: [string, string]) => `<div class="ll-row"><b>${key}</b> ${description}</div>`;
/** A help panel under a folding header. Its fold is remembered per mode — the title before any " — " — so folding
 *  "Edit Mode" keeps every Edit-mode help folded, whatever it is about, and leaves Props mode's open. */
const helpPanel = (title: string, ...groups: [string, string][][]) =>
  foldHeader(title, `help:${title.split(' — ')[0]}`) +
  '<div class="ll-body">' +
  groups
    .filter(group => group.length)
    .map(group => group.map(helpRow).join(''))
    .join('<div class="ll-sep"></div>') +
  '</div>';

export type CommandSheetDeps = {
  store: Store;
  cageActive: () => boolean;
  pastePlacing: () => boolean;
  surfaceGuidePlacing?: () => boolean;
  surfaceCornerEditing?: () => boolean;
  surfaceCornerPicking?: () => boolean;
  /** Props mode is holding a paste (docs/012). */
  propPastePlacing: () => boolean;
  isReplacingProp: () => boolean;
  /** A group waiting for a light to join it (docs/015). */
  lightJoinWaitsFor: () => 'light' | null;
  /** Scene ▸ Course ▸ reset course is clicking out a new run. */
  courseDrawing: () => boolean;
  canRotateSelection: () => boolean;
  editSelection: () => {
    kind: 'control points' | 'edges' | 'patches' | 'props' | 'light' | 'mixed selection';
    readOnly: boolean;
  } | null;
  selectedControlCagesVisible: () => boolean;
  canEditCurvature: () => boolean;
  edgeExtrusionStaged: () => boolean;
  edgeExtrusionPathMode?: () => boolean;
  edgeExtrusionSideFlippable: () => boolean;
  paletteSurfaceView: () => boolean;
  desktopRiding: () => boolean;
  rideWalking: () => boolean;
  rideFirstPerson: () => boolean;
  recordingAiRun?: () => boolean;
};

/** Bottom keyboard/mouse help overlays. Kept outside the tools builder because this is a mode projection, not
 * lil-gui construction, and it is refreshed independently by viewport selection/tool changes. */
export function createCommandSheet(deps: CommandSheetDeps) {
  const {
    store,
    cageActive,
    pastePlacing,
    propPastePlacing,
    courseDrawing,
    canRotateSelection,
    editSelection,
    selectedControlCagesVisible,
    canEditCurvature,
    edgeExtrusionStaged,
    edgeExtrusionSideFlippable,
    paletteSurfaceView,
    desktopRiding,
    rideWalking,
    rideFirstPerson,
  } = deps;
  const cmdSheet = document.getElementById('cmdsheet')!;
  const paintControls = document.getElementById('paintctl')!;
  const lowerLeft = document.getElementById('lowerleft')!;
  const toolHelp = document.getElementById('toolhelp')!;
  const lowerRight = document.getElementById('lowerright')!;
  for (const panel of [cmdSheet, paintControls, toolHelp]) foldOnClick(panel);

  function editSelectionHelp() {
    if (store.duplicatePending)
      return helpPanel('Edit Mode — duplicate', [
        ['drag gizmo', 'move the copy; release to create it'],
        ['no movement', 'discard the copy'],
        ['Esc', 'cancel'],
      ]);
    if (deps.surfaceGuidePlacing?.())
      return helpPanel('Edit Mode — place guide', [
        ['move pointer', 'preview on the existing surface'],
        ['LMB', 'set guide location'],
        ['Esc', 'cancel'],
      ]);
    const selection = editSelection();
    if (!selection) {
      const clickKinds = [
        store.editPickKinds.point ? 'point' : '',
        store.editPickKinds.edge ? 'edge' : '',
        store.editPickKinds.patch ? 'patch' : '',
        store.editPickKinds.prop ? 'prop' : '',
      ]
        .filter(Boolean)
        .join(' / ');
      const dragKinds = [
        store.editPickKinds.point ? 'points' : '',
        store.editPickKinds.edge ? 'edges' : '',
        store.editPickKinds.patch ? 'patches' : '',
        store.editPickKinds.prop ? 'props' : '',
      ]
        .filter(Boolean)
        .join(' / ');
      const loopKinds = [store.editPickKinds.edge ? 'edge' : '', store.editPickKinds.patch ? 'patch' : '']
        .filter(Boolean)
        .join(' / ');
      return helpPanel(
        'Edit Mode',
        [
          ['LMB', `select ${clickKinds}`],
          ...(loopKinds ? [['double-click', `select ${loopKinds} loop`] as [string, string]] : []),
          ['drag', `box-select ${dragKinds}`],
        ],
        [
          ['⇧LMB', 'extend range / block'],
          ['Ctrl+LMB', 'toggle item'],
          ['⇧ drag', 'add boxed items'],
          ['Ctrl drag', 'remove boxed items'],
          ['Ctrl+R', 'loop cut'],
          ...(store.hiddenVertices.length ||
          store.hiddenEdges.length ||
          store.hiddenQuads.length ||
          store.refHiddenQuads.length
            ? [['Alt+H', 'show all hidden'] as [string, string]]
            : []),
        ],
      );
    }
    if (selection.kind === 'mixed selection') {
      return helpPanel(
        'Edit Mode — mixed selection',
        selection.readOnly ? [] : [['W / E', 'move / rotate all selected types together']],
        [
          ['Ctrl+LMB', 'toggle any enabled type'],
          ['Tools count', 'keep one selected type'],
          ['Esc', 'deselect all'],
        ],
      );
    }
    if (selection.kind === 'light') {
      return helpPanel(
        'Edit Mode — light',
        [['W', 'move']],
        [
          ['Props mode', 'full light settings'],
          ['Esc', 'deselect'],
        ],
      );
    }
    if (selection.kind === 'props') {
      return helpPanel(
        'Edit Mode — props',
        [
          ['W / E / R', 'move / rotate / scale'],
          ['Ctrl+LMB', 'toggle selection'],
        ],
        [
          ['Props mode', 'full prop / group settings'],
          ['Esc', 'deselect'],
        ],
      );
    }
    return helpPanel(
      `Edit Mode — ${selection.kind}`,
      [
        ['Ctrl+LMB', 'toggle selection'],
        ['⇧LMB', 'extend range / block'],
        ...(store.edgeSel.length
          ? [['double-click', 'select whole edge loop / control curve'] as [string, string]]
          : []),
        ['drag', 'box-select control points'],
      ],
      [
        ['⇧ drag', 'add boxed points'],
        ['Ctrl drag', 'remove boxed points'],
      ],
      selection.readOnly
        ? [
            ...(store.refCellSel.length ? [['H', 'hide reference patch selection'] as [string, string]] : []),
            ...(store.refEdgeSel.length || store.refCellSel.length
              ? [['G', `${selectedControlCagesVisible() ? 'hide' : 'show'} control cage`] as [string, string]]
              : []),
            ...(store.hiddenVertices.length ||
            store.hiddenEdges.length ||
            store.hiddenQuads.length ||
            store.refHiddenQuads.length
              ? [['Alt+H', 'show all hidden'] as [string, string]]
              : []),
          ]
        : [
            ...(canRotateSelection() ? [['W / E / R', 'move / rotate / scale'] as [string, string]] : []),
            ['Alt drag', 'move alone (allows creases)'],
            ['Ctrl+A', 'select connected'],
            ['Ctrl+D', 'duplicate, then drag to create'],
            ['H', 'hide selection'],
            ...((store.edgeSel.length || store.cellSel.length) && canEditCurvature()
              ? [['G', `${selectedControlCagesVisible() ? 'hide' : 'show'} control cage`] as [string, string]]
              : []),
            ['Alt+H', 'show all hidden'],
            ['D', 'dissolve when topology permits'],
            ['Delete', 'delete selected points / curves and reshape'],
            ...(store.cellSel.length ? [['I', 'split selected patch strip'] as [string, string]] : []),
            ...(store.cellSel.length ? [['N', 'flip ridable side'] as [string, string]] : []),
          ],
    );
  }

  function railSelectionHelp() {
    return store.railDrawing
      ? helpPanel('Props Mode — laying a rail', [
          ['LMB', 'add point'],
          ['Enter / Esc', 'finish'],
        ])
      : helpPanel('Props Mode — rail points', [
          ['LMB point', 'select one point'],
          ['⇧LMB point', 'add / remove point'],
          ['double-click rail', 'select all points'],
          ['drag gizmo', 'move selected points together'],
          ['Del', 'delete selected points'],
          ['Esc', 'deselect'],
        ]);
  }

  return function updateCommandSheet() {
    const rideHelp = desktopRiding()
      ? rideControlHelp(rideWalking(), rideFirstPerson(), deps.recordingAiRun?.())
      : null;
    cmdSheet.innerHTML = rideHelp
      ? helpPanel(rideHelp.title, ...rideHelp.groups)
      : helpPanel('View', [
          ['RMB', 'orbit'],
          ['Alt+WASD/QE', 'fly'],
          ['Alt+RMB', 'fly look'],
          ['MMB', 'pan'],
          ['wheel', 'zoom'],
          ['F', 'frame'],
          ['1–7', 'switch main view'],
        ]);
    cmdSheet.style.display = cmdSheet.innerHTML ? '' : 'none';
    paintControls.innerHTML = rideHelp
      ? ''
      : store.currentMode === 'info'
        ? courseDrawing()
          ? helpPanel('Scene Mode — drawing the course', [
              ['LMB', 'add a point'],
              ['LMB last point / Enter', 'finish'],
              ['Backspace', 'remove last point'],
              ['Esc', 'cancel'],
            ])
          : helpPanel('Scene Mode — course', [
              ['LMB point', 'select + move'],
              ['drag', 'box-select points'],
              ['⇧ drag', 'add boxed points'],
              ['Del', 'delete selected points'],
              ['Esc', 'deselect'],
            ])
        : store.currentMode === 'play'
          ? store.placingStart
            ? helpPanel('Test Mode — set start', [
                ['LMB', 'place the ride start'],
                ['Esc', 'cancel'],
              ])
            : helpPanel('Test Mode', [
                ['LMB', 'drop an AI rider'],
                ['▶ Play', 'ride it yourself'],
                ['👁 Watch', 'watch the AI field'],
              ])
          : store.currentMode === 'paint'
            ? store.paintBrush
              ? helpPanel('Paint Mode — placing', [
                  ['LMB', 'place tile'],
                  ['MMB', 'select + arm texture'],
                  ['← →', 'turn brush'],
                  ['⇧← →', 'mirror'],
                  ['Esc', 'put down'],
                ])
              : helpPanel('Paint Mode — select', [
                  ['LMB', 'select / inspect'],
                  ['MMB', 'select + arm texture'],
                  ['⇧LMB', 'select range'],
                  ['← →', 'turn tile'],
                  ['⇧← →', 'mirror'],
                  ['Del', 'clear tiles'],
                  ['Esc', 'deselect'],
                ])
            : store.currentMode === 'effects'
              ? helpPanel('Effects Mode — select', [
                  ['LMB', 'select'],
                  ['Ctrl/Cmd+LMB', 'select many'],
                  ['gizmo', 'move / resize'],
                  ['Del', 'remove custom'],
                  ['Esc', 'deselect'],
                ])
              : store.currentMode === 'props'
                ? deps.isReplacingProp()
                  ? helpPanel('Props Mode — replace', [
                      ['LMB prop', 'use as replacement'],
                      ['Library', 'choose replacement'],
                      ['Esc', 'cancel replacement'],
                    ])
                  : deps.lightJoinWaitsFor() === 'light'
                    ? helpPanel('Props Mode — add a light', [
                        ['LMB light', 'add it to the group'],
                        ['Esc', 'cancel'],
                      ])
                    : store.selectedRail !== null
                      ? railSelectionHelp()
                      : store.lineDrawing
                        ? helpPanel('Props Mode — laying a path', [
                            ['LMB', 'add a point'],
                            ['Enter / Esc', 'finish'],
                          ])
                        : store.selectedLine !== null
                          ? (() => {
                              // a line and a sheet (docs/070 / 071) share the path gestures; only the noun differs
                              const noun = store.mdoc.propLines?.find(line => line.id === store.selectedLine)?.sheet
                                ? 'sheet'
                                : 'line';
                              return helpPanel(`Props Mode — ${noun}`, [
                                ['LMB point', 'select + move'],
                                [`LMB ${noun === 'sheet' ? 'piece' : 'copy'}`, `select the ${noun}`],
                                ['Del', store.selectedLineNode !== null ? 'delete point' : `delete ${noun}`],
                                ['Esc', 'deselect'],
                              ]);
                            })()
                          : store.armedProp
                            ? helpPanel('Props Mode — placing', [
                                ['LMB', 'place'],
                                ['Alt+scroll / ← →', 'turn'],
                                ['⇧scroll', 'resize'],
                                ['MMB', 'select + arm prop'],
                                ['Esc', 'put down'],
                              ])
                            : propPastePlacing()
                              ? helpPanel('Props Mode — paste', [
                                  ['LMB', 'place'],
                                  ['Alt+scroll / ← →', 'turn'],
                                  ['⇧scroll', 'resize'],
                                  ['Esc', 'cancel'],
                                ])
                              : helpPanel('Props Mode — select', [
                                  ['LMB', 'select'],
                                  ['Ctrl+LMB', 'add / drop a prop or light'],
                                  ['drag', 'box-select many'],
                                  ['⇧ drag', 'add boxed props'],
                                  ['Ctrl+drag', 'remove boxed props'],
                                  ['MMB', 'select + arm prop'],
                                  ...(canRotateSelection()
                                    ? [['W / E / R', 'move / rotate / scale'] as [string, string]]
                                    : []),
                                  ...(store.selectedRefProp
                                    ? [['Ctrl+C / V', 'copy / paste on your map'] as [string, string]]
                                    : ([
                                        ['Ctrl+C / X / V', 'copy / cut / paste'],
                                        ['Del', 'remove'],
                                      ] as [string, string][])),
                                  ['Esc', 'deselect'],
                                ])
                : store.currentMode === 'edit' && edgeExtrusionStaged()
                  ? deps.edgeExtrusionPathMode?.()
                    ? helpPanel('Edit Mode — extrude along path', [
                        ['LMB', 'select path edge'],
                        ['Ctrl-click', 'add / remove path edge'],
                        ['Shift-click', 'extend path selection'],
                        ['Enter', 'commit extrusion'],
                        ['Esc', 'cancel extrusion'],
                      ])
                    : helpPanel('Edit Mode — extrude', [
                        ['drag gizmo', 'set extrusion direction and distance'],
                        ['W / E / R', 'move / rotate / scale'],
                        ...(edgeExtrusionSideFlippable() ? [['F', 'flip interior side'] as [string, string]] : []),
                        ['Enter', 'commit extrusion'],
                        ['Esc', 'cancel extrusion'],
                      ])
                  : store.currentMode === 'edit' && pastePlacing()
                    ? helpPanel('Edit Mode — paste', [
                        ['move', 'position on terrain or space'],
                        ['LMB', 'place'],
                      ])
                    : store.currentMode === 'edit' && store.bridgeRails !== null
                      ? helpPanel('Edit Mode — loft surface', [
                          ['LMB / double-click', 'select candidate profile'],
                          ['⇧LMB', 'extend candidate'],
                        ])
                      : store.currentMode === 'edit' && store.createEdgeTool
                        ? helpPanel('Edit Mode — create edge', [
                            ['LMB', 'start on a vertex, edge or surface'],
                            [
                              'LMB',
                              'next point: snaps to a vertex, free edge or a patch edge it can cut to, else at the chain depth',
                            ],
                            ['Ctrl+LMB', 'stick to any surface edge or the surface'],
                            ['⇧LMB', 'axis-lock free edge'],
                            ['Esc', 'new strand (again to finish)'],
                            ['Enter', 'finish'],
                          ])
                        : store.currentMode === 'edit' && (store.surgeryTool === 'tube' || store.surgeryTool === 'bend')
                          ? store.surgeryTool === 'bend'
                            ? helpPanel('Edit Mode — bend cage', [
                                ['Angle / rise', 'bend or coil through multiple turns'],
                                ['LMB', 'select a cage section or point'],
                                ['W / E / R', 'move / rotate / scale section'],
                                ['RMB / MMB', 'orbit / pan'],
                                ['Enter', 'apply bend'],
                                ['Esc', 'cancel preview'],
                              ])
                            : helpPanel('Edit Mode — create tube', [
                                ['LMB', 'place axis endpoint'],
                                ['Ctrl+LMB', 'second end on the surface'],
                                ['⇧LMB', 'lock world axis'],
                                ['Enter', 'create + select patches'],
                                ['Esc', 'cancel'],
                              ])
                          : store.currentMode === 'edit' &&
                              (store.surgeryTool === 'grid' || store.surgeryTool === 'box')
                            ? helpPanel(`Edit Mode — create ${store.surgeryTool}`, [
                                ['LMB', 'first side’s two ends, then the width'],
                                ...(store.surgeryTool === 'grid'
                                  ? [['LMB on points', 'attach along their edge'] as [string, string]]
                                  : [
                                      ['Move after base', 'pull up / down for height'] as [string, string],
                                      ['Fourth click', 'fix height'] as [string, string],
                                    ]),
                                ['Ctrl+LMB', 'corner on the surface'],
                                ['⇧LMB', 'lock world axis'],
                                ...(canRotateSelection()
                                  ? [['W / E / R', 'move / rotate / scale'] as [string, string]]
                                  : []),
                                ['Enter', 'create + select patches'],
                                ['Esc', 'cancel'],
                              ])
                            : store.currentMode === 'edit' && store.surgeryTool === 'surface'
                              ? deps.surfaceCornerPicking?.()
                                ? helpPanel('Edit Mode — pick corners', [
                                    ['LMB boundary point', 'pick four corners; first is A'],
                                    ['Backspace', 'undo last corner pick'],
                                    ['Esc', 'cancel picking; keep previous corners'],
                                  ])
                                : deps.surfaceCornerEditing?.()
                                  ? helpPanel('Edit Mode — edit corners', [
                                      ['Pick corners', 'click four boundary points to set A–D'],
                                      ['Enter', 'apply corners'],
                                      ['Esc', 'cancel preview'],
                                    ])
                                  : helpPanel('Edit Mode — create surface', [
                                      ['LMB', 'place boundary point'],
                                      ['first point', 'close loop for editing'],
                                      ['LMB boundary point', 'select point to move with gizmo'],
                                      ['Pick corners', 'click four boundary points to set A–D'],
                                      ['Enter', 'create surface'],
                                      ['Ctrl+LMB', 'point on terrain'],
                                      ['⇧LMB', 'lock world axis'],
                                      ['Backspace', 'undo last boundary point'],
                                      ['Esc', 'cancel'],
                                    ])
                              : store.currentMode === 'edit' && store.surgeryTool === 'trail'
                                ? helpPanel('Edit Mode — create trail', [
                                    ['LMB', 'add spline knot'],
                                    ['LMB knot', 'pick it up to move'],
                                    ['⇧LMB', 'lock world axis'],
                                    ['Backspace', 'remove selected / last knot'],
                                    ['Enter / Esc', 'finish'],
                                  ])
                                : store.currentMode === 'edit' && cageActive()
                                  ? store.surgeryTool === 'patch'
                                    ? helpPanel('Edit Mode — create patch', [
                                        ['LMB', 'place next corner'],
                                        ['Ctrl+LMB', 'corner on the surface'],
                                        ['repeat corner', 'close three corners as triangle'],
                                        ['⇧LMB', 'lock world axis'],
                                        ['Enter', 'finish + select created'],
                                        ['Esc', 'finish · keep unselected'],
                                      ])
                                    : store.surgeryTool === 'loopcut'
                                      ? helpPanel('Edit Mode — loop cut', [
                                          ['hover', 'an edge'],
                                          ['Alt+scroll', 'slide the cut'],
                                          ['LMB', 'cut'],
                                          ['Esc', 'finish'],
                                        ])
                                      : store.weldTool === 'edge-weld'
                                        ? helpPanel('Edit Mode — weld edges', [
                                            ['LMB / ⇧LMB', 'select target edges'],
                                            ['double-click', 'select target loop'],
                                            ['Enter', 'commit'],
                                            ['Esc', 'cancel'],
                                          ])
                                        : store.weldTool === 'weld'
                                          ? helpPanel('Edit Mode — weld points', [
                                              ['LMB / ⇧LMB', 'select target points'],
                                              ['drag', 'box-select targets'],
                                              ['Enter', 'commit'],
                                            ])
                                          : editSelectionHelp()
                                  : '';
    paintControls.style.display = paintControls.innerHTML ? '' : 'none';

    if (store.currentMode === 'paint') {
      toolHelp.innerHTML = paletteSurfaceView()
        ? helpPanel('Palette', [
            ['＋ paint', 'arm preview'],
            ['click cell', 'use as brush'],
            ['R-click', 'set ride feel'],
            ['drag', 'reorder'],
            ['⇧drag', 'copy'],
            ['✕', 'clear cell'],
          ])
        : helpPanel('Palette', [
            ['＋ paint', 'arm preview'],
            ['click cell', 'use as brush'],
            ['← →', 'turn active tile'],
            ['⇧← →', 'mirror'],
            ['drag', 'reorder'],
            ['⇧drag', 'copy'],
            ['✕', 'clear cell'],
            ['orange', 'edges don’t align'],
          ]);
    } else if (store.currentMode === 'sculpt') {
      // Two tool keys per row (R / P, S / ⇧F, G / N), then the Ctrl chords that reach the opposites.
      const toolKeys: [string, string][] = [];
      for (let i = 0; i < SCULPT_TOOL_KEYS.length; i += 2) {
        const a = SCULPT_TOOL_KEYS[i],
          b = SCULPT_TOOL_KEYS[i + 1];
        toolKeys.push([`${a.label} / ${b.label}`, `${a.op} / ${b.op}`]);
      }
      const invertible = SCULPT_TOOL_KEYS.filter(t => oppositeBrushOp(t.op));
      toolKeys.push([
        `Ctrl+${invertible.map(t => t.label).join(' / ')}`,
        invertible.map(t => oppositeBrushOp(t.op)).join(' / '),
      ]);
      toolHelp.innerHTML = helpPanel(
        'Sculpt',
        [
          ['LMB', 'sculpt with the active tool'],
          ['Ctrl+LMB', 'invert: raise ↔ lower, pull ↔ push'],
          ['⇧LMB', 'smooth'],
        ],
        toolKeys,
        [['[ ] / ⇧scroll', 'brush size']],
      );
    } else if (store.currentMode === 'props' && store.propLibWanted) {
      toolHelp.innerHTML = helpPanel('Prop Library', [
        ['click', 'pick a prop'],
        ['search', 'filter by name'],
        ['Game → Map', 'choose a source'],
      ]);
    } else {
      toolHelp.innerHTML = '';
    }
    lowerRight.classList.toggle('on', !!toolHelp.innerHTML);
    for (const panel of [cmdSheet, paintControls, toolHelp]) refold(panel);

    const panel = document.querySelector<HTMLElement>(store.currentMode === 'props' ? '.pl-pal' : '.sp-pal');
    const overPanel =
      (store.currentMode === 'paint' || store.currentMode === 'props') && panel && panel.style.display !== 'none';
    const bottom = overPanel ? `${panel!.offsetHeight + 8}px` : '8px';
    lowerLeft.style.bottom = bottom;
    lowerRight.style.bottom = bottom;
  };
}
