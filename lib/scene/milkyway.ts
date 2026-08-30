/**
 * A Milky Way band: a dense belt of faint stars around one great circle, with a
 * diffuse glow along it and dust lanes cutting across it.
 *
 * Technique follows the same shape as CK42BB/procedural-stars-threejs (MIT) —
 * a band concentrated around a plane, brightened toward a core, broken up by
 * dust lanes — but built against our WebGL sprite stack rather than its WebGPU
 * compute path, and quoted in graph radii like every other sky layer here.
 *
 * The plane, the core longitude and the lanes all come in from the shared
 * galactic frame, so this belt and the fainter one in nebula.ts describe the
 * same galaxy instead of two.
 */

import * as THREE from "three";
import { laneTransmission, nearSkyFade, skySpread, type GalacticFrame } from "./galactic";
import { makeBillboardLayer, makeRadialTexture, type BillboardLayer } from "./textures";

/** Stars in the belt. They are individually dim; the density is the effect. */
const STAR_COUNT = [4600, 6400] as const;
/**
 * A sparser tier drawn noticeably larger. PointsMaterial.size is a uniform, so
 * a single layer can only ever give every star the same size — and a belt of
 * 5000 identical specks reads as film grain. The foreground handful is what
 * makes it read as stars at different distances.
 */
const BRIGHT_COUNT = [180, 320] as const;
/** Shell the band sits on, in graph radii. Outside every other sky layer. */
const RADIUS = 18;
/**
 * Soft sprites strung along the band to give it a glow rather than grain.
 * They have to overlap to read as one band: the sprite's alpha peaks at 0.22
 * and is gone by its own edge, so its visible core is well under half the quad.
 * At the old count and scale the visible cores did not touch, and the belt read
 * as a necklace of evenly spaced beads rather than as a galaxy.
 */
const GLOW_COUNT = [34, 56] as const;
/** Quad size, in the group's local units against a belt radius of 18. */
const GLOW_SCALE = [12, 30] as const;
const STAR_SIZE_RATIO = 0.03;
const BRIGHT_SIZE_RATIO = 0.085;

/** Roughly normal, via the central limit theorem. Cheaper than Box-Muller. */
function gaussian() {
  return (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const randIn = ([lo, hi]: readonly [number, number]) =>
  Math.round(lerp(lo, hi, Math.random()));

export interface MilkyWay {
  objects: THREE.Object3D[];
  sync(camera: THREE.Camera, graphRadius: number): void;
  dispose(): void;
}

interface StarTier {
  geometry: THREE.BufferGeometry;
  material: THREE.PointsMaterial;
  points: THREE.Points;
  sizeRatio: number;
}

export function createMilkyWay(frame: GalacticFrame): MilkyWay {
  const group = new THREE.Group();
  group.setRotationFromEuler(frame.tilt);

  const starTexture = makeRadialTexture(
    [
      [0, "rgba(255,255,255,1)"],
      [0.45, "rgba(220,232,255,0.5)"],
      [1, "rgba(190,210,255,0)"],
    ],
    64,
  );

  /**
   * One tier of the belt. `lightGain` biases the tier's brightness ramp and
   * `spread` its thickness: the bright stars sit slightly wider than the haze,
   * because a foreground star is nearer than the far side of the band.
   */
  const makeTier = (count: number, sizeRatio: number, lightGain: number, spread: number) => {
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const c = new THREE.Color();

    for (let i = 0; i < count; i++) {
      const lon = Math.random() * Math.PI * 2;
      // Latitude clusters on the galactic plane instead of spreading over the
      // sphere: that concentration is the whole reason it reads as a band.
      const lat = gaussian() * frame.thickness * spread;
      const cosLat = Math.cos(lat);
      positions[i * 3] = Math.cos(lon) * cosLat * RADIUS;
      positions[i * 3 + 1] = Math.sin(lat) * RADIUS;
      positions[i * 3 + 2] = Math.sin(lon) * cosLat * RADIUS;

      // Brighten toward the core, wherever the frame put it.
      const core = 0.55 + 0.45 * Math.max(0, Math.cos(lon - frame.coreLon));
      const lane = laneTransmission(frame.lanes, lat);
      const light = Math.min(1, (0.3 + 0.7 * Math.random() ** 2 * core * lane) * lightGain);
      const warm = Math.random() < 0.12;
      c.setHSL(warm ? 0.09 : 0.58 + Math.random() * 0.08, warm ? 0.45 : 0.3, light);
      c.toArray(colors, i * 3);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const material = new THREE.PointsMaterial({
      map: starTexture,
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
    return { geometry, material, points, sizeRatio } satisfies StarTier;
  };

  const tiers: StarTier[] = [
    makeTier(randIn(STAR_COUNT), STAR_SIZE_RATIO, 1, 1),
    makeTier(randIn(BRIGHT_COUNT), BRIGHT_SIZE_RATIO, 1.35, 1.4),
  ];

  // --- diffuse glow along the belt ---------------------------------------

  const glowCount = randIn(GLOW_COUNT);
  const glowTexture = makeRadialTexture(
    [
      [0, "rgba(214, 226, 255, 0.22)"],
      [0.3, "rgba(170, 190, 245, 0.12)"],
      [0.65, "rgba(120, 140, 210, 0.04)"],
      [1, "rgba(90, 110, 180, 0)"],
    ],
    256,
  );
  // Lowered with the size and count above: these overlap heavily now, and
  // additive blending turns overlap straight into brightness.
  const GLOW_OPACITY = 0.5;
  const glow: BillboardLayer = makeBillboardLayer(glowTexture, glowCount, GLOW_OPACITY);
  glow.mesh.renderOrder = -3;
  group.add(glow.mesh);

  const glowSeeds = Array.from({ length: glowCount }, (_, i) => {
    // Stratified, but jittered across the whole of its own sector rather than
    // by a token 0.2 radians. Even spacing is what made them read as beads;
    // fully random longitudes would clump and leave gaps instead, so each
    // sprite gets one sector and lands anywhere in it.
    const lon = ((i + Math.random()) / glowCount) * Math.PI * 2;
    const lat = gaussian() * frame.thickness * 0.5;
    const cosLat = Math.cos(lat);
    return {
      x: Math.cos(lon) * cosLat * RADIUS,
      y: Math.sin(lat) * RADIUS,
      z: Math.sin(lon) * cosLat * RADIUS,
      // Bigger and brighter toward the core end of the belt, and thinned where
      // a lane crosses so the glow does not fill in the gaps the stars leave.
      scale:
        lerp(GLOW_SCALE[0], GLOW_SCALE[1], Math.random()) *
        (0.6 + 0.6 * Math.max(0, Math.cos(lon - frame.coreLon))) *
        lerp(0.45, 1, laneTransmission(frame.lanes, lat)),
      spin: Math.random() * Math.PI * 2,
    };
  });

  const dummy = new THREE.Object3D();
  const camQuat = new THREE.Quaternion();
  const groupQuat = new THREE.Quaternion();

  const sync = (camera: THREE.Camera, graphRadius: number) => {
    // Tracks the camera as well as the layout, so the belt stays outside the
    // viewer however far back the dolly goes.
    const spread = skySpread(camera, graphRadius);
    group.scale.setScalar(spread);
    // PointsMaterial.size is in world units and ignores object scale, so it has
    // to be scaled by hand or the belt is sub-pixel and simply never appears.
    // Dissolves as the viewer leaves it, so the belt is never seen from outside
    // as a hard-edged hoop of sprites.
    const fade = nearSkyFade(camera, graphRadius);
    for (const tier of tiers) {
      tier.material.size = tier.sizeRatio * spread;
      tier.material.opacity = fade;
    }
    glow.material.opacity = GLOW_OPACITY * fade;

    // The glow quads live inside a rotated group, so the camera's orientation
    // has to be brought into that local space or they billboard sideways.
    camera.getWorldQuaternion(camQuat);
    group.getWorldQuaternion(groupQuat);
    camQuat.premultiply(groupQuat.invert());

    for (let i = 0; i < glowCount; i++) {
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
      for (const tier of tiers) {
        tier.geometry.dispose();
        tier.material.dispose();
      }
      starTexture.dispose();
      glow.dispose();
      glowTexture.dispose();
    },
  };
}
