/**
 * A comet on a long slow pass, with the two tails a real comet has:
 *
 *  - an ion tail, straight and blue, blown directly away from the sun by the
 *    solar wind regardless of where the comet is heading;
 *  - a dust tail, warmer and broader, which lags behind along the orbit because
 *    the grains carry the comet's own momentum and curve away slowly.
 *
 * Drawing both, pointing different ways, is what makes it read as a comet rather
 * than a bright dot with a smear behind it.
 */

import * as THREE from "three";
import { skySpread } from "./galactic";
import { makeRadialTexture } from "./textures";

/** Particles per tail. */
const ION_COUNT = 220;
const DUST_COUNT = 260;
/**
 * Orbit radius and speed, in sky spreads and radians per second. Spreads
 * because the dolly is unbounded and a pass quoted against the layout alone
 * shrinks to a point at the origin the moment the viewer pulls back.
 */
const ORBIT = 3.2;
const ORBIT_SPEED = 0.045;
/** Tail lengths, in sky spreads, like the orbit they hang off. */
const ION_LENGTH = 3.2;
const DUST_LENGTH = 2.1;
/** How far the dust tail bends off the anti-sun line, in radians. */
const DUST_CURVE = 0.85;
const HEAD_SIZE = 0.075;

/** Where the light is coming from. Both tails are defined relative to it. */
const SUN = new THREE.Vector3(-0.55, 0.7, -0.45).normalize();

export interface Comet {
  objects: THREE.Object3D[];
  sync(dt: number, camera: THREE.Camera, graphRadius: number): void;
  dispose(): void;
}

export function createComet(): Comet {
  const group = new THREE.Group();

  const sprite = makeRadialTexture(
    [
      [0, "rgba(255,255,255,1)"],
      [0.35, "rgba(205,228,255,0.55)"],
      [1, "rgba(140,180,255,0)"],
    ],
    64,
  );

  const makeTail = (count: number, sizeRatio: number) => {
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      "position",
      new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage),
    );
    geometry.setAttribute(
      "color",
      new THREE.BufferAttribute(colors, 3).setUsage(THREE.DynamicDrawUsage),
    );
    const material = new THREE.PointsMaterial({
      map: sprite,
      size: sizeRatio,
      vertexColors: true,
      sizeAttenuation: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      fog: false,
    });
    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    group.add(points);
    return { positions, colors, geometry, material, points, sizeRatio };
  };

  const ion = makeTail(ION_COUNT, 0.05);
  const dust = makeTail(DUST_COUNT, 0.085);
  const head = makeTail(1, HEAD_SIZE);

  // Fixed scatter per particle, so the tails have body instead of being a line.
  const ionJitter = new Float32Array(ION_COUNT * 2);
  for (let i = 0; i < ION_COUNT * 2; i++) ionJitter[i] = (Math.random() - 0.5) * 2;
  const dustJitter = new Float32Array(DUST_COUNT * 2);
  for (let i = 0; i < DUST_COUNT * 2; i++) dustJitter[i] = (Math.random() - 0.5) * 2;

  const pos = new THREE.Vector3();
  const vel = new THREE.Vector3();
  const antiSun = new THREE.Vector3();
  const perpA = new THREE.Vector3();
  const perpB = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const at = new THREE.Vector3();
  const ionColor = new THREE.Color(0.45, 0.68, 1);
  const dustColor = new THREE.Color(1, 0.88, 0.66);

  let elapsed = Math.random() * 100;

  const sync = (dt: number, camera: THREE.Camera, graphRadius: number) => {
    elapsed += dt;
    const scale = skySpread(camera, graphRadius);
    // Point size is in world units and ignores object scale — set it directly.
    for (const t of [ion, dust, head]) t.material.size = t.sizeRatio * scale;
    const a = elapsed * ORBIT_SPEED;

    // A tilted circular pass, so it crosses the view rather than orbiting flat.
    pos.set(Math.cos(a) * ORBIT, Math.sin(a * 0.6) * ORBIT * 0.45, Math.sin(a) * ORBIT);
    vel.set(-Math.sin(a), Math.cos(a * 0.6) * 0.27, Math.cos(a)).normalize();

    antiSun.copy(SUN).negate();
    // Frame across the anti-sun line, for scattering the tail particles.
    perpA.copy(vel).addScaledVector(antiSun, -vel.dot(antiSun));
    if (perpA.lengthSq() < 1e-6) perpA.set(-antiSun.y, antiSun.x, 0);
    perpA.normalize();
    perpB.crossVectors(antiSun, perpA);

    head.positions[0] = pos.x * scale;
    head.positions[1] = pos.y * scale;
    head.positions[2] = pos.z * scale;
    head.colors[0] = 1;
    head.colors[1] = 1;
    head.colors[2] = 1;
    head.geometry.getAttribute("position").needsUpdate = true;
    head.geometry.getAttribute("color").needsUpdate = true;

    // Ion tail: straight down the anti-sun line, tight and blue.
    for (let i = 0; i < ION_COUNT; i++) {
      const t = i / ION_COUNT;
      const spread = t * 0.12;
      at.copy(pos)
        .addScaledVector(antiSun, t * ION_LENGTH)
        .addScaledVector(perpA, ionJitter[i * 2] * spread)
        .addScaledVector(perpB, ionJitter[i * 2 + 1] * spread);
      const o = i * 3;
      ion.positions[o] = at.x * scale;
      ion.positions[o + 1] = at.y * scale;
      ion.positions[o + 2] = at.z * scale;
      const s = (1 - t) ** 1.5 * 0.9;
      ion.colors[o] = ionColor.r * s;
      ion.colors[o + 1] = ionColor.g * s;
      ion.colors[o + 2] = ionColor.b * s;
    }

    // Dust tail: bends back toward the orbit it came from, and spreads wider.
    for (let i = 0; i < DUST_COUNT; i++) {
      const t = i / DUST_COUNT;
      // Lag grows with distance from the head, which is what curves the tail.
      dir.copy(antiSun).addScaledVector(vel, -DUST_CURVE * t).normalize();
      const spread = t * 0.3;
      at.copy(pos)
        .addScaledVector(dir, t * DUST_LENGTH)
        .addScaledVector(perpA, dustJitter[i * 2] * spread)
        .addScaledVector(perpB, dustJitter[i * 2 + 1] * spread);
      const o = i * 3;
      dust.positions[o] = at.x * scale;
      dust.positions[o + 1] = at.y * scale;
      dust.positions[o + 2] = at.z * scale;
      const s = (1 - t) ** 1.8 * 0.55;
      dust.colors[o] = dustColor.r * s;
      dust.colors[o + 1] = dustColor.g * s;
      dust.colors[o + 2] = dustColor.b * s;
    }

    for (const tail of [ion, dust]) {
      tail.geometry.getAttribute("position").needsUpdate = true;
      tail.geometry.getAttribute("color").needsUpdate = true;
    }
  };

  return {
    objects: [group],
    sync,
    dispose() {
      for (const tail of [ion, dust, head]) {
        tail.geometry.dispose();
        tail.material.dispose();
      }
      sprite.dispose();
    },
  };
}
