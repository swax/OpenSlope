import {
  DEFAULT_LINE_RATING,
  GATE_COUNT,
  GATE_SPACING,
  finishStation,
  seatGateOnTerrain,
  startFrame,
  startStation,
} from '../../core/doc/course';
import type { QuadMeshDoc, V3 } from '../../core/doc/types';
import { toRaw } from '../../core/export/level';
import { surfaceSamplesAt } from '../../core/mesh/surface-height';
import { sampleSpine, spineAt } from '../../core/math/spine';
import { add, mul, sub } from '../../core/math/vec';
import type { ExportFile } from '../../core/export/files';

/** A single skier's spawn can be beside a steep bank. For a generated
 * six-rider grid, slide at most half the row sideways to the nearest
 * part of the same deck with room for all six boards. */
export function downhillGrid(doc: QuadMeshDoc, frame = startFrame(doc.course), pitch = GATE_SPACING): V3 {
  const { pos, side } = frame;
  const step = pitch / 2;
  const radius = GATE_COUNT - 1;
  const middle = 2 * radius + 1;
  const row = Array.from({ length: 2 * middle + 1 }, (_, i) => add(pos, mul(side, (i - middle) * step)));
  const ground = surfaceSamplesAt(
    doc,
    row.map(([x, y, z]) => [x, z, y] as const),
  );
  const center = ground[middle];
  if (!center || Math.abs(center.height - pos[1]) > 0.5) return pos;
  // Prefer a gentle cross-slope. On a steep bank the priority is to
  // keep every rider on a supported deck, even when no flat row fits.
  for (const grade of [0.5, 1]) {
    for (let offset = 0; offset <= radius; offset++) {
      for (const i of offset ? [middle - offset, middle + offset] : [middle]) {
        // Include half a lane beyond the outer riders. Test the whole
        // cross-section so the row cannot straddle a wall or a missing deck.
        const section = ground.slice(i - radius - 1, i + radius + 2);
        if (section.some((p, j) => !p || (j && Math.abs(p.height - section[j - 1]!.height) > step * grade))) continue;
        return offset ? [row[i][0], ground[i]!.height, row[i][2]] : pos;
      }
    }
  }
  return pos;
}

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
  const origin = downhillGrid(doc, grid, pitch);
  const side = sub(origin, spineAt(samples, first).pos);
  const steps = Math.max(2, Math.ceil(length / 12));
  const lanes = Array.from({ length: GATE_COUNT }, (_, lane) => (lane - (GATE_COUNT - 1) / 2) * pitch);
  const seats = lanes.map(offset => add(origin, mul(grid.side, offset)));
  seatGateOnTerrain(doc, origin, seats);
  const paths = lanes.map((offset, lane) => {
    const shift = add(side, mul(grid.side, offset));
    const seat = seats[lane];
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
