/**
 * The galactic plane, drawn once per scene and shared by everything that leans
 * on it.
 *
 * The bright belt in milkyway.ts and the crowded faint band in nebula.ts are
 * two layers of the same galaxy, but they were tilted independently — 0.9 apart
 * on the Y axis — so they read as two galaxies crossing, which is the one thing
 * a night sky never does. Handing both the same frame also means they brighten
 * toward the same core and break on the same dust lanes.
 *
 * Every value is drawn per scene rather than fixed, so no two loads get the
 * same sky, and passed explicitly rather than kept as a module singleton so a
 * remount genuinely gets a new one.
 */

import * as THREE from "three";

export interface DustLane {
  /** Latitude of the lane within the belt, in radians. */
  lat: number;
  /** Gaussian half-width, in radians. */
  width: number;
  /** How much of the light it takes out at its centre, 0..1. */
  depth: number;
}

export interface GalacticFrame {
  /** Orientation of the plane. Both bands are built around XZ, then rotated. */
  tilt: THREE.Euler;
  /** Where along the belt the core sits, in radians. */
  coreLon: number;
  /** Angular half-thickness of the belt, in radians. */
  thickness: number;
  lanes: DustLane[];
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function createGalacticFrame(): GalacticFrame {
  // Inclination is bounded well away from zero on purpose. A band lying in the
  // world XZ plane stays horizontal on screen however the camera orbits, and it
  // then reads as a rendering seam rather than as a galaxy seen edge-on.
  const inclination = lerp(0.42, 1.15, Math.random());
  const azimuth = Math.random() * Math.PI * 2;
  // Roll only shifts where the core lands, which coreLon already controls, so
  // it is kept small — just enough to break the symmetry of the other two.
  const roll = (Math.random() - 0.5) * 0.6;

  const thickness = lerp(0.2, 0.32, Math.random());

  // Two to four lanes rather than the single centred one the belt used to have.
  // One symmetric lane splits the band into two even halves, which is the least
  // galaxy-like arrangement available; several off-centre lanes of different
  // depths give it structure to read.
  const laneCount = 2 + Math.floor(Math.random() * 3);
  const lanes = Array.from({ length: laneCount }, () => ({
    lat: (Math.random() * 2 - 1) * thickness * 0.8,
    width: thickness * lerp(0.12, 0.3, Math.random()),
    depth: lerp(0.4, 0.85, Math.random()),
  }));

  return {
    tilt: new THREE.Euler(inclination, azimuth, roll),
    coreLon: Math.random() * Math.PI * 2,
    thickness,
    lanes,
  };
}

const skyCam = new THREE.Vector3();

/**
 * Ceiling on how far the near sky will chase the camera, in graph radii.
 *
 * Uncapped it would swallow the deep field: the belt sits at 18 spreads, so a
 * spread that kept growing would push it straight out through the clusters.
 * Capped, the near sky tops out with its belt at 54 radii and the web beyond
 * starts at 80, leaving a clean gap between the two.
 *
 * Past the cap the viewer does leave the near sky behind — which is the point.
 * It dissolves on the way out rather than hanging there as a ball of sprites;
 * see nearSkyFade.
 */
const SKY_MAX_GROWTH = 3;

/** Camera distance from the origin, in graph radii. */
export function viewRadii(camera: THREE.Camera, graphRadius: number): number {
  camera.getWorldPosition(skyCam);
  return skyCam.length() / Math.max(graphRadius, 1);
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Near sky fades out as the viewer leaves it, so its outer edge is never seen
 *  as an edge. Floored rather than taken to zero: the galaxy you came from
 *  should still be back there, just faint. */
const NEAR_FADE = [14, 45] as const;
const NEAR_FADE_FLOOR = 0.12;

export function nearSkyFade(camera: THREE.Camera, graphRadius: number): number {
  const t = smoothstep(NEAR_FADE[0], NEAR_FADE[1], viewRadii(camera, graphRadius));
  return 1 - (1 - NEAR_FADE_FLOOR) * t;
}

/**
 * How far out to place the sky, in world units. Every shell is quoted as a
 * multiple of this — the innermost stars at 8, the Milky Way belt at 18.
 *
 * Feeding it the graph radius alone was right while the dolly was clamped
 * inside 7 radii. The camera is unbounded now, so pulling back far enough put
 * the viewer outside their own sky, looking at it as a finite ball of sprites
 * with a hard circular edge. Growing the spread with the camera's own distance
 * pushes the shells out ahead of it, so the inside is the only place there is.
 *
 * The divisor leaves the innermost shell comfortably beyond the camera: at 8
 * spreads it sits at 1.33x the viewer's distance from the origin. Below that
 * crossover — which covers all normal viewing, the rig framing the graph from
 * about 2.55 radii — the graph radius still wins and nothing moves.
 */
export function skySpread(camera: THREE.Camera, graphRadius: number): number {
  camera.getWorldPosition(skyCam);
  const radius = Math.max(graphRadius, 1);
  return Math.min(Math.max(radius, skyCam.length() / 6), radius * SKY_MAX_GROWTH);
}

/** Combined transmission through every lane at a given latitude, 0..1. */
export function laneTransmission(lanes: DustLane[], lat: number): number {
  let t = 1;
  for (const lane of lanes) {
    t *= 1 - lane.depth * Math.exp(-(((lat - lane.lat) / lane.width) ** 2));
  }
  return t;
}
