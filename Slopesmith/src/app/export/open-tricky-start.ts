import {
  DEFAULT_LINE_RATING,
  GATE_COUNT,
  GATE_SPACING,
  finishStation,
  startFrame,
  startStation,
} from '../../core/doc/course';
import type { QuadMeshDoc, V3 } from '../../core/doc/types';
import { toRaw } from '../../core/export/level';
import { sampleSpine, spineAt } from '../../core/math/spine';
import { surfaceSamplesAt } from '../../core/mesh/surface-height';
import { add, mul, sub } from '../../core/math/vec';
import type { ExportFile } from '../../core/export/files';

/** Temporary race entry lanes. Keep a lateral drop aimed downhill for the first
 * few metres, then ease the AI back towards the course. The race line, finish
 * and all the original AI paths stay where the author put them. */
export function practiceStart(doc: QuadMeshDoc, marker: V3): ExportFile {
  const { course } = doc;
  if (course.knots.length < 2 || !marker.every(Number.isFinite)) throw new Error('Set a valid start on the slope.');
  const run = { ...course, start: { pos: marker } };
  const grid = startFrame(run);
  const pitch = Math.min(GATE_SPACING, Math.max(0.3, (grid.width - 1) / (GATE_COUNT - 1)));
  const samples = sampleSpine(run.knots);
  const first = startStation(run);
  const length = Math.min(150, finishStation(run) - first);
  if (length < 5) throw new Error('Set the custom start at least five metres before the finish.');
  const side = sub(marker, spineAt(samples, first).pos);
  const steps = Math.max(2, Math.ceil(length / 12));
  const lanes = Array.from({ length: GATE_COUNT }, (_, lane) => (lane - (GATE_COUNT - 1) / 2) * pitch);
  const seats = lanes.map(offset => add(marker, mul(grid.side, offset)));
  // Follow the cross-slope under each rider. Query the deck nearest the
  // marker, and keep an elevated prop start clear of the snow below it.
  const [underMarker, ...ground] = surfaceSamplesAt(
    doc,
    [marker, ...seats].map(([x, y, z]) => [x, z, y] as const),
  );
  const onTrail = underMarker && Math.abs(underMarker.height - marker[1]) <= 0.5;
  const paths = lanes.map((offset, lane) => {
    const shift = add(side, mul(grid.side, offset));
    const seat = seats[lane];
    const surface = ground[lane];
    if (onTrail && surface && Math.abs(surface.height - marker[1]) <= Math.abs(offset) + 0.5) {
      seat[1] = surface.height;
    }
    const points = Array.from({ length: steps + 1 }, (_, i) => {
      if (!i) return toRaw(seat);
      const center = spineAt(samples, first + (length * i) / steps).pos;
      const t = Math.max(0, (i - 1) / (steps - 1));
      return toRaw(add(center, mul(shift, 1 - t * t * (3 - 2 * t))));
    });
    return {
      U3: DEFAULT_LINE_RATING,
      Respawnable: true,
      PathPos: points[0],
      PathPoints: points.slice(1).map((p, i) => sub(p, points[i])),
    };
  });
  return { path: 'PracticeStart.json', bytes: new TextEncoder().encode(JSON.stringify(paths)) };
}
