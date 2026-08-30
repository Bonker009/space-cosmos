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

/** Combined transmission through every lane at a given latitude, 0..1. */
export function laneTransmission(lanes: DustLane[], lat: number): number {
  let t = 1;
  for (const lane of lanes) {
    t *= 1 - lane.depth * Math.exp(-(((lat - lane.lat) / lane.width) ** 2));
  }
  return t;
}
