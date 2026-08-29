/**
 * A Milky Way band: a dense belt of faint stars around one great circle, with a
 * diffuse glow along it and gaps standing in for dust lanes.
 *
 * Technique follows the same shape as CK42BB/procedural-stars-threejs (MIT) —
 * a band concentrated around a plane, brightened toward a core, broken up by
 * dust lanes — but built against our WebGL sprite stack rather than its WebGPU
 * compute path, and quoted in graph radii like every other sky layer here.
 */

import * as THREE from "three";
import { makeBillboardLayer, makeRadialTexture, type BillboardLayer } from "./textures";

/** Stars in the belt. They are individually dim; the density is the effect. */
const STAR_COUNT = 5200;
/** Shell the band sits on, in graph radii. Outside every other sky layer. */
const RADIUS = 18;
/** Angular half-thickness of the belt, in radians. */
const THICKNESS = 0.26;
/** Soft sprites strung along the band to give it a glow rather than grain. */
const GLOW_COUNT = 34;
const STAR_SIZE_RATIO = 0.02;

/** Tilt of the galactic plane, so the band cuts the view at an angle. */
const TILT = new THREE.Euler(0.42, 0.9, 0.28);

/** Roughly normal, via the central limit theorem. Cheaper than Box-Muller. */
function gaussian() {
  return (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
}

export interface MilkyWay {
  objects: THREE.Object3D[];
  sync(camera: THREE.Camera, graphRadius: number): void;
  dispose(): void;
}

export function createMilkyWay(): MilkyWay {
  const group = new THREE.Group();
  group.setRotationFromEuler(TILT);

  // --- the belt of stars --------------------------------------------------

  const positions = new Float32Array(STAR_COUNT * 3);
  const colors = new Float32Array(STAR_COUNT * 3);
  const c = new THREE.Color();

  for (let i = 0; i < STAR_COUNT; i++) {
    const lon = Math.random() * Math.PI * 2;
    // Latitude clusters on the galactic plane instead of spreading over the
    // sphere: that concentration is the whole reason it reads as a band.
    const lat = gaussian() * THICKNESS;
    const cosLat = Math.cos(lat);
    positions[i * 3] = Math.cos(lon) * cosLat * RADIUS;
    positions[i * 3 + 1] = Math.sin(lat) * RADIUS;
    positions[i * 3 + 2] = Math.sin(lon) * cosLat * RADIUS;

    // Brighten toward one point on the belt, standing in for the galactic core.
    const toCore = Math.cos(lon);
    const core = 0.55 + 0.45 * Math.max(0, toCore);
    // Dust lanes: narrow bands of near-nothing rather than an even wash.
    const lane = 1 - 0.75 * Math.exp(-((lat / (THICKNESS * 0.22)) ** 2));
    const light = 0.16 + 0.5 * Math.random() ** 2 * core * lane;
    const warm = Math.random() < 0.12;
    c.setHSL(warm ? 0.09 : 0.58 + Math.random() * 0.08, warm ? 0.45 : 0.3, light);
    c.toArray(colors, i * 3);
  }

  const starGeometry = new THREE.BufferGeometry();
  starGeometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  starGeometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));

  const starTexture = makeRadialTexture(
    [
      [0, "rgba(255,255,255,1)"],
      [0.45, "rgba(220,232,255,0.5)"],
      [1, "rgba(190,210,255,0)"],
    ],
    64,
  );
  const starMaterial = new THREE.PointsMaterial({
    map: starTexture,
    size: STAR_SIZE_RATIO,
    vertexColors: true,
    sizeAttenuation: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    fog: false,
  });
  const stars = new THREE.Points(starGeometry, starMaterial);
  stars.frustumCulled = false;
  group.add(stars);

  // --- diffuse glow along the belt ---------------------------------------

  const glowTexture = makeRadialTexture(
    [
      [0, "rgba(214, 226, 255, 0.22)"],
      [0.3, "rgba(170, 190, 245, 0.12)"],
      [0.65, "rgba(120, 140, 210, 0.04)"],
      [1, "rgba(90, 110, 180, 0)"],
    ],
    256,
  );
  const glow: BillboardLayer = makeBillboardLayer(glowTexture, GLOW_COUNT, 0.5);
  glow.mesh.renderOrder = -3;
  group.add(glow.mesh);

  const glowSeeds = Array.from({ length: GLOW_COUNT }, (_, i) => {
    const lon = (i / GLOW_COUNT) * Math.PI * 2 + Math.random() * 0.2;
    const lat = gaussian() * THICKNESS * 0.5;
    const cosLat = Math.cos(lat);
    return {
      x: Math.cos(lon) * cosLat * RADIUS,
      y: Math.sin(lat) * RADIUS,
      z: Math.sin(lon) * cosLat * RADIUS,
      // Bigger and brighter toward the core end of the belt.
      scale: (5 + Math.random() * 7) * (0.6 + 0.6 * Math.max(0, Math.cos(lon))),
      spin: Math.random() * Math.PI * 2,
    };
  });

  const dummy = new THREE.Object3D();
  const camLocal = new THREE.Vector3();
  const camQuat = new THREE.Quaternion();
  const groupQuat = new THREE.Quaternion();

  const sync = (camera: THREE.Camera, graphRadius: number) => {
    const spread = Math.max(graphRadius, 1);
    group.scale.setScalar(spread);
    // PointsMaterial.size is in world units and ignores object scale, so it has
    // to be scaled by hand or the belt is sub-pixel and simply never appears.
    starMaterial.size = STAR_SIZE_RATIO * spread;

    // The glow quads live inside a rotated group, so the camera's orientation
    // has to be brought into that local space or they billboard sideways.
    camera.getWorldQuaternion(camQuat);
    group.getWorldQuaternion(groupQuat);
    camLocal.set(0, 0, 0);
    camQuat.premultiply(groupQuat.invert());

    for (let i = 0; i < GLOW_COUNT; i++) {
      const seed = glowSeeds[i];
      dummy.position.set(seed.x, seed.y, seed.z);
      dummy.quaternion.copy(camQuat);
      dummy.rotateZ(seed.spin);
      dummy.scale.setScalar(seed.scale);
      dummy.updateMatrix();
      glow.mesh.setMatrixAt(i, dummy.matrix);
    }
    glow.mesh.instanceMatrix.needsUpdate = true;
  };

  return {
    objects: [group],
    sync,
    dispose() {
      starGeometry.dispose();
      starMaterial.dispose();
      starTexture.dispose();
      glow.dispose();
      glowTexture.dispose();
    },
  };
}
