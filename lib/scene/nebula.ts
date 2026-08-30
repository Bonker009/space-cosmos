/**
 * The space the graph sits in: nebula billboards scaled to the layout, and a
 * three-layer starfield far enough out that orbiting gives parallax for free.
 *
 * Deliberately sprite-based rather than volumetric raymarching, which would cost
 * more per frame than the graph it is meant to sit behind. The sprites are not
 * gradients though — each is a procedurally baked cloud carrying its own
 * emission-line colour mix, so the sky has structure a gradient cannot fake.
 *
 * Every distance here is a multiple of the live graph radius rather than a world
 * unit, so the sky holds its proportions at any node count. Fixed shells only
 * looked right at one size: raise the node count and the camera, which frames
 * the graph from 2.55 radii out, ends up parked among the stars.
 */

import * as THREE from "three";
import { nearSkyFade, skySpread, type GalacticFrame } from "./galactic";
import { makeBillboardLayer, makeRadialTexture, type BillboardLayer } from "./textures";
import { bakeGalaxyTexture, bakeNebulaTexture, NEBULA_SPECS } from "./nebula-texture";

/** Drawn per scene, like everything else out here, so the sky is never twice
 *  the same. Baking is the cost that scales with it, and it is paid once. */
const CLOUD_COUNT = [56, 84] as const;
/** Low, because the sprites are additive and routinely overlap each other — and
 *  lowered again with the count, or the extra layers just wash the middle out. */
const CLOUD_OPACITY = 0.17;

interface CloudSeed {
  x: number;
  y: number;
  z: number;
  scale: number;
  spin: number;
  spinRate: number;
}

/** Distant galaxies, scattered out past the star shells. */
const GALAXY_COUNT = [11, 18] as const;
/**
 * Distinct spirals baked for them. A material carries one map, so each variant
 * costs a draw call — the galaxies are dealt round-robin across these the same
 * way the nebula clouds are dealt across their specs.
 */
const GALAXY_VARIANTS = 4;
const GALAXY_OPACITY = 0.9;

interface GalaxySeed {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  quaternion: THREE.Quaternion;
}

interface StarSpec {
  n: number;
  /** Shell bounds, in graph radii. Beyond the camera's furthest zoom-out. */
  near: number;
  far: number;
  /** Point size as a fraction of the graph radius, so apparent size is fixed. */
  sizeRatio: number;
  /** Hue range, and the share of stars drawn warm instead. */
  hue: [number, number];
  warmShare: number;
  light: [number, number];
  /**
   * Squashes the layer toward a plane, giving a Milky Way band. 0 is an even
   * shell. A banded layer is rotated onto the shared galactic plane rather than
   * carrying a tilt of its own, so it lines up with the bright belt in
   * milkyway.ts instead of crossing it.
   */
  band?: number;
}

const STAR_LAYERS: StarSpec[] = [
  { n: 1800, near: 8, far: 11, sizeRatio: 0.036, hue: [0.56, 0.66], warmShare: 0.1, light: [0.6, 1] },
  { n: 1100, near: 11, far: 14, sizeRatio: 0.052, hue: [0.58, 0.68], warmShare: 0.14, light: [0.45, 0.8] },
  // Dust: numerous, small and dim. Reads as depth rather than as stars.
  { n: 2400, near: 8.5, far: 13.5, sizeRatio: 0.018, hue: [0.54, 0.7], warmShare: 0.06, light: [0.3, 0.55] },
  // The band: dense, tiny and mostly faint, crowded toward one plane. This is
  // what stops the sky reading as uniform noise in every direction.
  {
    n: 3200,
    near: 9,
    far: 13,
    sizeRatio: 0.013,
    hue: [0.55, 0.68],
    warmShare: 0.2,
    light: [0.25, 0.7],
    band: 0.34,
  },
];

export interface Nebula {
  objects: THREE.Object3D[];
  /** Rescale the clouds and sky to the live graph and face them at the camera. */
  sync(camera: THREE.Camera, graphRadius: number): void;
  dispose(): void;
}

/** Even distribution on a unit sphere, scaled by `radius`. `band` pulls the
 *  points toward the equator; cubing keeps the falloff away from it smooth. */
function scatter(out: Float32Array, i: number, radius: number, band = 0) {
  const raw = Math.random() * 2 - 1;
  const u = band > 0 ? raw ** 3 * band : raw;
  const th = Math.random() * Math.PI * 2;
  const rr = Math.sqrt(Math.max(0, 1 - u * u));
  out[i * 3] = rr * Math.cos(th) * radius;
  out[i * 3 + 1] = u * radius;
  out[i * 3 + 2] = rr * Math.sin(th) * radius;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const randIn = ([lo, hi]: readonly [number, number]) =>
  Math.round(lerp(lo, hi, Math.random()));

export function createNebula(frame: GalacticFrame): Nebula {
  // Unit-sphere placements; the layer is scaled to the graph each frame.
  const seeds = Array.from({ length: randIn(CLOUD_COUNT) }, (): CloudSeed => {
    const u = Math.random() * 2 - 1;
    const th = Math.random() * Math.PI * 2;
    const rr = Math.sqrt(Math.max(0, 1 - u * u));
    // Pushed out from 0.55 so the clouds read as surrounding the graph rather
    // than sitting inside it, where additive blending just washes the middle.
    const dist = 0.7 + Math.random() * 1.95;
    return {
      x: rr * Math.cos(th) * dist,
      y: u * dist * 0.7,
      z: rr * Math.sin(th) * dist,
      scale: 0.75 + Math.random() ** 1.6 * 2.6,
      spin: Math.random() * Math.PI * 2,
      spinRate: (Math.random() - 0.5) * 0.02,
    };
  });

  // A material carries one map, so each nebula type needs its own layer for
  // emission and reflection clouds to share a sky. Dealt round-robin so the
  // types are spread across it rather than clumped.
  const buckets: CloudSeed[][] = NEBULA_SPECS.map(() => []);
  seeds.forEach((seed, i) => buckets[i % buckets.length].push(seed));

  const tint = new THREE.Color();
  const clouds = NEBULA_SPECS.map((spec, vi) => {
    const bucket = buckets[vi];
    const texture = bakeNebulaTexture(spec);
    const layer: BillboardLayer = makeBillboardLayer(texture, bucket.length, CLOUD_OPACITY);
    layer.mesh.renderOrder = -2;

    // Hue lives in the baked sprite now, so the instance only varies brightness
    // — and that has to ride in the colour, because additive blending has no
    // per-instance opacity.
    layer.mesh.instanceColor = new THREE.InstancedBufferAttribute(
      new Float32Array(bucket.length * 3),
      3,
    );
    for (let i = 0; i < bucket.length; i++) {
      const gain = lerp(0.55, 1.3, Math.random());
      tint.setRGB(gain, gain, gain);
      layer.mesh.setColorAt(i, tint);
    }
    layer.mesh.instanceColor.needsUpdate = true;

    return { texture, layer, seeds: bucket };
  });

  const starTexture = makeRadialTexture(
    [
      [0, "rgba(255,255,255,1)"],
      [0.4, "rgba(230,238,255,0.55)"],
      [1, "rgba(200,215,255,0)"],
    ],
    64,
  );

  const stars = STAR_LAYERS.map((spec) => {
    const positions = new Float32Array(spec.n * 3);
    const colors = new Float32Array(spec.n * 3);
    const c = new THREE.Color();
    for (let i = 0; i < spec.n; i++) {
      // Positions are laid out in graph radii and scaled to world in sync().
      scatter(positions, i, lerp(spec.near, spec.far, Math.random()), spec.band ?? 0);
      const warm = Math.random() < spec.warmShare;
      const hue = warm
        ? lerp(0.06, 0.12, Math.random())
        : lerp(spec.hue[0], spec.hue[1], Math.random());
      // Squared so most stars sit at the dim end and a few genuinely stand out.
      const light = lerp(spec.light[0], spec.light[1], Math.random() ** 2);
      c.setHSL(hue, warm ? 0.5 : lerp(0.15, 0.55, Math.random()), light);
      c.toArray(colors, i * 3);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const material = new THREE.PointsMaterial({
      map: starTexture,
      size: spec.sizeRatio,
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
    if (spec.band) points.setRotationFromEuler(frame.tilt);
    return { geometry, material, points, spec };
  });

  // Galaxies keep a fixed orientation instead of facing the camera: a disc
  // that swung to follow the viewer would read as a sticker, where a fixed
  // inclination reads as something genuinely far away.
  const galaxySeeds = Array.from({ length: randIn(GALAXY_COUNT) }, (): GalaxySeed => {
    const u = Math.random() * 2 - 1;
    const th = Math.random() * Math.PI * 2;
    const rr = Math.sqrt(Math.max(0, 1 - u * u));
    const dist = lerp(9, 13.5, Math.random());
    // Squashing one axis is the inclination: near 1 is face-on, near 0 edge-on.
    // Floored well above zero: a disc taken to near edge-on collapses into a
    // bright hairline that reads as a rendering artefact, not as a galaxy.
    const incline = lerp(0.3, 1, Math.random() ** 1.4);
    const size = lerp(0.26, 0.9, Math.random() ** 1.6);
    return {
      x: rr * Math.cos(th) * dist,
      y: u * dist,
      z: rr * Math.sin(th) * dist,
      sx: size,
      sy: size * incline,
      quaternion: new THREE.Quaternion().setFromEuler(
        new THREE.Euler(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI),
      ),
    };
  });

  const galaxyBuckets: GalaxySeed[][] = Array.from({ length: GALAXY_VARIANTS }, () => []);
  galaxySeeds.forEach((seed, i) => galaxyBuckets[i % GALAXY_VARIANTS].push(seed));

  const galaxies = galaxyBuckets.map((bucket) => {
    const texture = bakeGalaxyTexture(Math.floor(Math.random() * 0x7fffffff));
    const layer: BillboardLayer = makeBillboardLayer(texture, bucket.length, GALAXY_OPACITY);
    layer.mesh.renderOrder = -3;
    layer.mesh.instanceColor = new THREE.InstancedBufferAttribute(
      new Float32Array(bucket.length * 3),
      3,
    );
    for (let i = 0; i < bucket.length; i++) {
      // Distant galaxies redshift; the colour spread also keeps the ones
      // sharing a sprite from reading as copies of each other.
      const gain = lerp(0.35, 0.9, Math.random());
      tint.setHSL(lerp(0.05, 0.62, Math.random()), 0.35, 0.6).multiplyScalar(gain);
      layer.mesh.setColorAt(i, tint);
    }
    layer.mesh.instanceColor.needsUpdate = true;
    return { texture, layer, seeds: bucket };
  });

  const dummy = new THREE.Object3D();

  const sync = (camera: THREE.Camera, graphRadius: number) => {
    // The clouds are mid-ground: they belong to the graph and keep its scale,
    // so their relationship to it does not shift as the viewer dollies.
    const spread = Math.max(graphRadius, 1);
    // The shells and the galaxies are sky, and grow ahead of the camera so it
    // can never end up outside them looking at a finite ball of sprites.
    const sky = skySpread(camera, graphRadius);
    // Everything out here dissolves as the viewer pulls away from it, so the
    // shells are never seen from outside as a finite ball with a hard edge.
    const fade = nearSkyFade(camera, graphRadius);
    for (const c of clouds) {
      c.layer.material.opacity = CLOUD_OPACITY * fade;
      for (let i = 0; i < c.seeds.length; i++) {
        const seed = c.seeds[i];
        seed.spin += seed.spinRate;
        dummy.position.set(seed.x * spread, seed.y * spread, seed.z * spread);
        dummy.quaternion.copy(camera.quaternion);
        dummy.rotateZ(seed.spin);
        dummy.scale.setScalar(seed.scale * spread);
        dummy.updateMatrix();
        c.layer.mesh.setMatrixAt(i, dummy.matrix);
      }
      c.layer.mesh.instanceMatrix.needsUpdate = true;
    }

    // Shell and point size grow together, so the sky looks identical at any
    // node count while the camera stays well inside it.
    for (const s of stars) {
      s.points.scale.setScalar(sky);
      s.material.size = s.spec.sizeRatio * sky;
      s.material.opacity = fade;
    }

    for (const g of galaxies) {
      g.layer.material.opacity = GALAXY_OPACITY * fade;
      for (let i = 0; i < g.seeds.length; i++) {
        const seed = g.seeds[i];
        dummy.position.set(seed.x * sky, seed.y * sky, seed.z * sky);
        dummy.quaternion.copy(seed.quaternion);
        dummy.scale.set(seed.sx * sky, seed.sy * sky, 1);
        dummy.updateMatrix();
        g.layer.mesh.setMatrixAt(i, dummy.matrix);
      }
      g.layer.mesh.instanceMatrix.needsUpdate = true;
    }
  };

  return {
    objects: [
      ...clouds.map((c) => c.layer.mesh),
      ...galaxies.map((g) => g.layer.mesh),
      ...stars.map((s) => s.points),
    ],
    sync,
    dispose() {
      for (const c of clouds) {
        c.layer.dispose();
        c.texture.dispose();
      }
      starTexture.dispose();
      for (const g of galaxies) {
        g.layer.dispose();
        g.texture.dispose();
      }
      for (const s of stars) {
        s.geometry.dispose();
        s.material.dispose();
      }
    },
  };
}
