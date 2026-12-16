import { element } from './dom';
import { publicGlyph } from './presentation';
import type { RideControlHelp } from '../ride/control-help';
import type { PublicCourse, PublicCourseKind } from '../../core/session/public-courses';
import { localRevButton, serverRevButton } from './rev-button';
import { createActionMenu } from './game-actions';

/** Keep launch choices and movement help on the mountain while previewing the map. */
export function publicMapControls(deps: {
  play: () => void;
  openTricky?: () => void;
  vr: () => void;
  inspect: () => void;
  course: () => PublicCourse | null;
  resetStart: () => void;
  canReviseOnServer: boolean;
}) {
  const el = element('div', 'public-map-overlays'); el.hidden = true;
  let customStart = false, playing = false;
  const legend = element('section', 'public-view-controls');
  legend.setAttribute('aria-label', 'Mouse controls');
  const title = element('h2', '', 'Move around');
  const controls = element('dl', '');
  for (const [gesture, action] of [['Click map', 'Set start'], ['Right drag', 'Orbit'], ['Middle drag', 'Pan'], ['Scroll', 'Zoom'],
    ['Hold Alt + WASD', 'Move']]) {
    const pair = element('div', ''); pair.append(element('dt', '', gesture), element('dd', '', action)); controls.append(pair);
  }
  const touch = element('p', 'public-touch-controls', 'Tap to set start · Two fingers to pan or zoom');
  legend.append(title, controls, touch);
  const choices = element('div', 'public-map-choices');
  const launch = element('div', 'public-launch-controls');
  choices.setAttribute('role', 'group'); choices.setAttribute('aria-label', 'Play options');
  const error = element('p', 'public-player-error'); error.hidden = true; error.setAttribute('role', 'alert');
  const reset = element('button', 'public-reset-start', 'Reset start'); reset.type = 'button'; reset.hidden = true;
  reset.title = 'Restore the map’s default start point'; reset.onclick = deps.resetStart;
  const rideLegend = element('details', 'public-ride-controls'); rideLegend.hidden = true;
  rideLegend.setAttribute('role', 'region'); rideLegend.setAttribute('aria-label', 'Ride controls');
  const rideSummary = element('summary', '', 'Ride controls');
  const rideContent = element('div', 'public-ride-controls-content');
  const rideTitle = element('h2', '');
  const rideKeys = element('dl', '');
  rideContent.append(rideTitle, rideKeys); rideLegend.append(rideSummary, rideContent);
  const roomy = matchMedia('(min-width: 1100px)');
  rideLegend.open = roomy.matches;
  roomy.addEventListener('change', () => { rideLegend.open = roomy.matches; });
  const play = element('button', 'public-primary', 'Play'); play.type = 'button'; play.prepend(publicGlyph('play'));
  const vr = element('button', '', 'Play in VR'); vr.type = 'button'; vr.prepend(publicGlyph('vr'));
  const inspect = element('button', '', 'Inspect map'); inspect.type = 'button'; inspect.prepend(publicGlyph('editor'));
  inspect.onclick = deps.inspect;
  play.onclick = () => { error.hidden = true; deps.play(); };
  vr.onclick = () => { error.hidden = true; deps.vr(); };
  // Keep the primary action a single click, including on touch and in builds without the web player.
  let modes: ReturnType<typeof createActionMenu> | undefined;
  if (deps.openTricky) {
    const split = element('div', 'public-play-split');
    const race = element('button', '', 'Play in OpenTricky');
    race.type = 'button';
    race.prepend(publicGlyph('disc'));
    race.title = 'Single-player race with your SSX Tricky Xbox disc';
    race.onclick = () => { error.hidden = true; deps.openTricky?.(); };
    modes = createActionMenu([race], {
      label: '▾', name: 'More play options', className: 'public-play-menu', iconOnly: true,
    });
    split.append(play, modes.el);
    choices.append(split);
  } else choices.append(play);
  const serverRev = serverRevButton(deps.course);
  const menu = createActionMenu([localRevButton(deps.course), serverRev], {
    label: '⋯', name: 'Map actions', className: 'library-map-actions', iconOnly: true,
  });
  choices.append(vr, inspect, menu.el); launch.append(reset, choices, error); el.append(legend, launch, rideLegend);
  return {
    el,
    setMapType(kind: PublicCourseKind) {
      menu.close();
      modes?.close();
      if (modes) {
        // A retail reference is readable from the ISO cache after the preview loads.
        modes.el.hidden = kind === 'reference' && !deps.course()?.retailData;
        play.title = modes.el.hidden ? '' : 'Play in Slopesmith';
      }
      menu.el.hidden = kind !== 'reference';
      serverRev.hidden = !deps.canReviseOnServer || deps.course()?.source === 'iso';
      inspect.replaceChildren(publicGlyph(kind === 'project' ? 'editor' : 'view'),
        document.createTextNode(kind === 'project' ? 'Edit map' : 'Inspect map'));
    },
    setPlaying(active: boolean) {
      playing = active;
      if (playing) { menu.close(); modes?.close(); }
      el.hidden = false; choices.hidden = playing; reset.hidden = playing || !customStart;
      legend.hidden = playing; error.hidden = rideLegend.hidden = true;
    },
    setCustomStart(custom: boolean) {
      customStart = custom; reset.hidden = playing || !custom;
    },
    setRideControls(help: RideControlHelp | null) {
      rideLegend.hidden = !help;
      if (!help) return;
      rideTitle.textContent = help.title.replace('Test Mode — ', '');
      rideKeys.replaceChildren();
      // Pause and editor UI shortcuts belong to the editor shell; this player uses the ride's own bindings.
      for (const [key, description] of help.groups.flat().filter(([key]) => !['P', 'Alt+Enter', 'M / F8'].includes(key))) {
        const pair = element('div', ''); pair.append(element('dt', '', key), element('dd', '', description)); rideKeys.append(pair);
      }
    },
    error(message: string) { error.textContent = message; error.hidden = false; },
  };
}
