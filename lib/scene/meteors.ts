/**
 * Shooting stars: a few bright streaks that flare across the sky and fade, then
 * wait before going again.
 *
 * The flare-and-fade lifecycle is the point — a streak at constant brightness
 * reads as a scratch, whereas one that brightens, peaks and dies reads as an
 * event. Deliberately sparse: this should be something you catch, not a shower.
 */

import * as THREE from "three";

/** Concurrent meteors. Small on purpose. */
const COUNT = 5;
/** Shell they travel on, in graph radii — inside the stars, outside the graph. */
const RADIUS = 4.2;
/** Seconds of flight. */
const LIFE_MIN = 0.9;
const LIFE_MAX = 1.9;
/** Seconds of dark between one meteor and its replacement. */
const WAIT_MIN = 1.5;
const WAIT_MAX = 9;
/** Arc travelled, in radians. */
const SWEEP_MIN = 0.22;
const SWEEP_MAX = 0.55;
/** Trail length as a fraction of the arc already flown. */
const TAIL = 0.34;
/** Points along each trail. More than a line, so the tail can curve and fade. */
const SEGMENTS = 12;

export interface Meteors {
  objects: THREE.Object3D[];
  sync(dt: number, graphRadius: number): void;
  dispose(): void;
}

interface Shot {
  /** Great-circle basis: start direction and the perpendicular it sweeps toward. */
  from: THREE.Vector3;
  to: THREE.Vector3;
  sweep: number;
  life: number;
  age: number;
  wait: number;
  hue: number;
}

export function createMeteors(): Meteors {
  const vertsPerShot = SEGMENTS * 2;
  const positions = new Float32Array(COUNT * vertsPerShot * 3);
  const colors = new Float32Array(COUNT * vertsPerShot * 3);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage),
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
    fog: false,
  });
  const mesh = new THREE.LineSegments(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;

  const randomDirection = (out: THREE.Vector3) => {
    const u = Math.random() * 2 - 1;
    const th = Math.random() * Math.PI * 2;
    const rr = Math.sqrt(Math.max(0, 1 - u * u));
    return out.set(rr * Math.cos(th), u, rr * Math.sin(th));
  };

  const scratch = new THREE.Vector3();

  const arm = (s: Shot) => {
    randomDirection(s.from);
    // A second direction made perpendicular to the first defines the plane the
    // meteor sweeps through, which is what keeps the path a clean great circle.
    randomDirection(scratch);
    scratch.addScaledVector(s.from, -scratch.dot(s.from));
    if (scratch.lengthSq() < 1e-6) scratch.set(-s.from.y, s.from.x, 0);
    s.to.copy(scratch).normalize();

    s.sweep = SWEEP_MIN + Math.random() * (SWEEP_MAX - SWEEP_MIN);
    s.life = LIFE_MIN + Math.random() * (LIFE_MAX - LIFE_MIN);
    s.age = 0;
    s.wait = WAIT_MIN + Math.random() * (WAIT_MAX - WAIT_MIN);
    s.hue = 0.55 + Math.random() * 0.12;
  };

  const shots: Shot[] = Array.from({ length: COUNT }, () => {
    const s: Shot = {
      from: new THREE.Vector3(),
      to: new THREE.Vector3(),
      sweep: 0,
      life: 1,
      age: 0,
      wait: 0,
      hue: 0.6,
    };
    arm(s);
    // Stagger the opening waits so they do not all fire at once on load.
    s.wait = Math.random() * WAIT_MAX;
    s.age = s.life;
    return s;
  });

  const point = new THREE.Vector3();
  const color = new THREE.Color();

  const sync = (dt: number, graphRadius: number) => {
    const scale = Math.max(graphRadius, 1) * RADIUS;

    for (let i = 0; i < COUNT; i++) {
      const s = shots[i];
      const base = i * vertsPerShot * 3;

      if (s.age >= s.life) {
        s.wait -= dt;
        if (s.wait <= 0) arm(s);
        // Collapse the trail to a point rather than leaving it hanging.
        for (let v = 0; v < vertsPerShot * 3; v++) {
          positions[base + v] = 0;
          colors[base + v] = 0;
        }
        continue;
      }

      s.age += dt;
      const t = Math.min(s.age / s.life, 1);
      // Flare then fade: fast rise, slower decay.
      const flare = Math.min(1, t / 0.15) * (1 - t) ** 1.6;

      for (let sgm = 0; sgm < SEGMENTS; sgm++) {
        for (let end = 0; end < 2; end++) {
          const k = sgm + end;
          // Position back along the arc already flown, so the tail lags the head.
          const back = (k / SEGMENTS) * TAIL;
          const at = Math.max(0, t - back) * s.sweep;
          const ca = Math.cos(at);
          const sa = Math.sin(at);
          point
            .copy(s.from)
            .multiplyScalar(ca)
            .addScaledVector(s.to, sa)
            .multiplyScalar(scale);

          const o = base + (sgm * 2 + end) * 3;
          positions[o] = point.x;
          positions[o + 1] = point.y;
          positions[o + 2] = point.z;

          const along = 1 - k / SEGMENTS;
          const strength = flare * along * along;
          color.setHSL(s.hue, 0.35, 0.5 + 0.5 * along);
          colors[o] = color.r * strength;
          colors[o + 1] = color.g * strength;
          colors[o + 2] = color.b * strength;
        }
      }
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
