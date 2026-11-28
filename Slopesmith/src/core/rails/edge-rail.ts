import type { PathHandles, Rail, V3 } from '../doc/types';
import { add } from '../math/vec';
import { orderEdgeChain } from '../mesh/ops/edge-chains';
import { readVertex } from '../mesh/primitives';
import type { EdgeHandle, MeshAdjacency } from '../mesh/topology';
import { RAIL_STYLE_METAL } from './rails';

/** Copy the edge cubics as a grind spline. Both formats store each tangent relative to its node. */
export function grindRailFromEdges(
  edges: readonly [number, number][],
  vertices: readonly number[],
  adjacency: MeshAdjacency,
  edgeHandle: EdgeHandle,
  sourceOffset: V3 = [0, 0, 0],
): Rail | null {
  const chain = orderEdgeChain(edges);
  if (!chain || edges.some(([a, b]) => !adjacency.neighbors[a]?.includes(b))) return null;
  const height = 0.1;
  const offset = add(sourceOffset, [0, height, 0]);
  const handles: PathHandles[] = chain.map(() => ({}));
  for (let i = 1; i < chain.length; i++) {
    const from = chain[i - 1],
      to = chain[i];
    handles[i - 1].out = [...edgeHandle(from, to)];
    handles[i].in = [...edgeHandle(to, from)];
  }
  return {
    kind: 'grind',
    bare: true,
    style: RAIL_STYLE_METAL,
    height,
    nodes: chain.map(vertex => add(readVertex(vertices, vertex), offset)),
    handles,
  };
}
