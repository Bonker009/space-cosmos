/**
 * Cosmic wind: a stream of faint streaks drifting past the graph, so the cluster
 * reads as sitting *in* something rather than hanging in a vacuum.
 *
 * Streaks rather than points, because a point drifting slowly is just a moving
 * dot — the elongation along the flow is what makes it read as wind. Each streak
 * is one line segment, so the whole field is a single draw call.
 *
 * Every distance is in graph radii and scaled to world at draw time, matching
 * the nebula and starfield, so the wind holds its proportions at any node count.
 */

import * as THREE from "three";
import { nearSkyFade } from "./galactic";

/** Streaks in flight. One LineSegments draw call regardless. */
const COUNT = 550;
/** Half-extent of the volume the wind occupies, in graph radii. */
const BOUND = 2.4;
/** Graph radii per second, before each streak's own multiplier. */
const SPEED = 0.16;
const SPEED_MIN = 0.55;
const SPEED_MAX = 1.7;
/** Streak length in graph radii, scaled by each streak's speed. */
const STREAK = 0.042;
/** Radians per second the flow direction swings, so the wind never feels fixed. */
const TURN = 0.045;

export interface Wind {
  objects: THREE.Object3D[];
  /** Advance the field. `dt` is in seconds. */
  sync(dt: number, camera: THREE.Camera, graphRadius: number): void;
  dispose(): void;
}

export function createWind(): Wind {
  // Positions are held in graph-radius units; world scale is applied by the
  // parent Object3D so the whole field rescales with one number.
  const pos = new Float32Array(COUNT * 3);
  const speed = new Float32Array(COUNT);

  /** Random point in the ball of the given radius, written into `pos`. */
  const place = (i: number) => {
    const u = Math.random() * 2 - 1;
    const th = Math.random() * Math.PI * 2;
    const rr = Math.sqrt(Math.max(0, 1 - u * u));
    const d = BOUND * Math.cbrt(Math.random());
    pos[i * 3] = rr * Math.cos(th) * d;
    pos[i * 3 + 1] = u * d;
    pos[i * 3 + 2] = rr * Math.sin(th) * d;
  };

  for (let i = 0; i < COUNT; i++) {
    place(i);
    speed[i] = SPEED_MIN + Math.random() * (SPEED_MAX - SPEED_MIN);
  }

  const vertices = new Float32Array(COUNT * 2 * 3);
  const colors = new Float32Array(COUNT * 2 * 3);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(vertices, 3).setUsage(THREE.DynamicDrawUsage),
  );
  geometry.setAttribute(
    "color",
    new THREE.BufferAttribute(colors, 3).setUsage(THREE.DynamicDrawUsage),
  );
  const material = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
    // Fog would eat the far half of the field; the streaks carry their own
    // fade from head to tail instead.
    fog: false,
  });
  const mesh = new THREE.LineSegments(geometry, material);
  mesh.frustumCulled = false;
  // Behind the graph and the nebula clouds, in front of the stars.
  mesh.renderOrder = -1;

  const flow = new THREE.Vector3(1, 0.12, 0.35).normalize();
  const swing = new THREE.Vector3(0.2, 1, -0.4).normalize();
  const p = new THREE.Vector3();
  const perpA = new THREE.Vector3();
  const perpB = new THREE.Vector3();
  let elapsed = 0;

  /** Drop a streak back to the upstream face, at a fresh offset across the flow. */
  const recycle = (i: number, along: number) => {
    // Rebuild a frame across the flow so the re-entry point is spread over the
    // whole upstream face rather than reappearing on the same track.
    perpA.set(-flow.y, flow.x, 0);
    if (perpA.lengthSq() < 1e-6) perpA.set(0, -flow.z, flow.y);
    perpA.normalize();
    perpB.crossVectors(flow, perpA);

    const th = Math.random() * Math.PI * 2;
    const r = BOUND * Math.sqrt(Math.random());
    const a = Math.cos(th) * r;
    const b = Math.sin(th) * r;
    const back = along > 0 ? -BOUND : BOUND;

    pos[i * 3] = flow.x * back + perpA.x * a + perpB.x * b;
    pos[i * 3 + 1] = flow.y * back + perpA.y * a + perpB.y * b;
    pos[i * 3 + 2] = flow.z * back + perpA.z * a + perpB.z * b;
  };

  const sync = (dt: number, camera: THREE.Camera, graphRadius: number) => {
    elapsed += dt;

    // Swing the flow direction slowly around a fixed axis.
    const angle = TURN * elapsed;
    flow.set(1, 0.12, 0.35).normalize().applyAxisAngle(swing, angle);

    // The wind belongs to the graph rather than to the sky -- it is the medium
    // this cluster sits in, so it stays the size of the cluster instead of
    // chasing the camera the way the nebula and the belt do. What it must not
    // do is hang there as a bright knot around the origin once the viewer has
    // left, so it dissolves on the way out on the same curve the near sky uses.
    mesh.scale.setScalar(Math.max(graphRadius, 1));
    material.opacity = nearSkyFade(camera, graphRadius);

    for (let i = 0; i < COUNT; i++) {
      const step = SPEED * speed[i] * dt;
      pos[i * 3] += flow.x * step;
      pos[i * 3 + 1] += flow.y * step;
      pos[i * 3 + 2] += flow.z * step;

      p.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
      const along = p.dot(flow);
      if (Math.abs(along) > BOUND) {
        recycle(i, along);
        p.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
      }

      // Tail trails behind the head along the flow, longer for faster streaks.
      const tail = STREAK * speed[i];
      const o = i * 6;
      vertices[o] = p.x;
      vertices[o + 1] = p.y;
      vertices[o + 2] = p.z;
      vertices[o + 3] = p.x - flow.x * tail;
      vertices[o + 4] = p.y - flow.y * tail;
      vertices[o + 5] = p.z - flow.z * tail;

      // Fade out toward the edges of the volume so nothing pops in or out, and
      // from head to tail so the direction of travel is legible.
      const edge = 1 - Math.min(1, (p.length() / BOUND) ** 3);
      // Deliberately faint. At anything like full strength this stops reading as
      // a medium the graph sits in and starts reading as falling rain.
      const head = 0.15 * edge * (0.4 + speed[i] * 0.35);
      colors[o] = head * 0.5;
      colors[o + 1] = head * 0.72;
      colors[o + 2] = head;
      colors[o + 3] = 0;
      colors[o + 4] = 0;
      colors[o + 5] = 0;
    }

    geometry.getAttribute("position").needsUpdate = true;
    geometry.getAttribute("color").needsUpdate = true;
  };

  return {
    objects: [mesh],
    sync,
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
