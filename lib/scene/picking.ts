/**
 * Screen-space hit testing, the 3D analogue of a 2D nodeAt().
 *
 * Deliberately not a Raycaster against the InstancedMesh: that tests first
 * against a bounding sphere computed once at construction, which nodes moving
 * every tick invalidate immediately, and it offers no pixel slack for the small
 * nodes that make up most of the graph.
 */

import * as THREE from "three";
import type { GraphNode } from "@/lib/graph";

/** Screen-pixel forgiveness around a node, so small leaves stay grabbable. */
export const HIT_SLACK = 7;

const projected = new THREE.Vector3();

/** Index of the nearest node under the given canvas-space point, or -1. */
export function pickAt(
  nodes: GraphNode[],
  camera: THREE.PerspectiveCamera,
  px: number,
  py: number,
  viewW: number,
  viewH: number,
): number {
  camera.updateMatrixWorld();
  camera.matrixWorldInverse.copy(camera.matrixWorld).invert();

  const halfW = viewW / 2;
  const halfH = viewH / 2;
  const tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
  let best = -1;
  let bestDepth = Infinity;

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    projected.set(n.x ?? 0, n.y ?? 0, n.z ?? 0).applyMatrix4(camera.matrixWorldInverse);
    const depth = -projected.z;
    if (depth <= camera.near || depth >= bestDepth) continue;

    const sx = halfW + (projected.x / (depth * tanHalf * camera.aspect)) * halfW;
    const sy = halfH - (projected.y / (depth * tanHalf)) * halfH;
    const reach = (n.r / (depth * tanHalf)) * halfH + HIT_SLACK;
    const dx = sx - px;
    const dy = sy - py;
    if (dx * dx + dy * dy <= reach * reach) {
      best = i;
      bestDepth = depth;
    }
  }
  return best;
}
