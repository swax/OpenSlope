import type { QuadMeshDoc, Rail, V3 } from '../../core/doc/types';
import { cubicPoint, splitCubic } from '../../core/math/bezier';
import { len, sub } from '../../core/math/vec';
import { surfaceSamplesAt } from '../../core/mesh/surface-height';
import { railBezierSegments } from '../../core/rails/rails';

type Segment = [V3, V3, V3, V3];

/** Mad Trix marks the complete top of a pipe as grindable, even where it
 * dives under the snow. Tricky follows that curve right through the trail.
 * Only trim the temporary grind paths. The visible pipes stay intact. */
export function exposedGrinds(doc: QuadMeshDoc): Rail[] {
  const points: [number, number, number][] = [];
  const plans = (doc.rails ?? []).map(rail => {
    if (rail.kind === 'motion' || !rail.bare) return { rail };
    const spans = railBezierSegments(rail.nodes, rail.handles).map(curve => {
      const length = curve.slice(1).reduce((s, p, i) => s + len(sub(p, curve[i])), 0);
      const count = Math.min(128, Math.max(2, Math.ceil(length * 2)));
      const start = points.length;
      for (let i = 0; i <= count; i++) {
        const [x, y, z] = cubicPoint(...curve, i / count);
        points.push([x, z, y]);
      }
      return { curve, start, count };
    });
    return { rail, spans };
  });
  const ground = surfaceSamplesAt(doc, points);
  return plans.flatMap(({ rail, spans }) => {
    if (!spans?.length) return [rail];
    const runs: Segment[][] = [];
    let run: Segment[] | undefined;
    for (const { curve, start, count } of spans) {
      const exposed = (i: number) => {
        const surface = ground[start + i];
        return !surface || points[start + i][2] - surface.height >= 0.2;
      };
      let i = 0;
      while (i <= count) {
        if (!exposed(i)) {
          run = undefined;
          i++;
          continue;
        }
        const from = i;
        while (i < count && exposed(i + 1)) i++;
        if (i > from) {
          // Cut at the last supported sample and preserve the exact cubic,
          // including the tangents at both new ends.
          let part = i === count ? curve : splitCubic(...curve, i / count).left;
          if (from) part = splitCubic(...part, from / i).right;
          if (!run) {
            run = [];
            runs.push(run);
          }
          run.push(part);
        }
        i++;
      }
    }
    if (runs.length === 1 && runs[0].length === spans.length && runs[0].every((s, i) => s === spans[i].curve))
      return [rail];
    return runs.flatMap((pieces, index) => {
      const nodes = [pieces[0][0], ...pieces.map(p => p[3])];
      if (pieces.length === 1 && len(sub(nodes[0], nodes[1])) < 1) return [];
      return [
        {
          ...rail,
          ...(index && { id: rail.id + '-' + index, name: rail.name + ' ' + index }),
          nodes,
          handles: nodes.map((p, i) => ({
            ...(i > 0 && { in: sub(pieces[i - 1][2], p) }),
            ...(i < pieces.length && { out: sub(pieces[i][1], p) }),
          })),
        },
      ];
    });
  });
}
