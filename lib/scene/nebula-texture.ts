/**
 * Procedurally baked nebula sprites.
 *
 * Real nebulae are not one colour. Emission nebulae glow at the lines their
 * ionised gas emits — H-alpha, OIII, SII — and the ratio between those shifts
 * across the cloud, which is what gives the mottled reds and teals of the
 * Hubble palette. Reflection nebulae are blue almost regardless of their source
 * star, because the scattering is Rayleigh-like. A single smooth radial
 * gradient cannot read as either, so both the structure and the colour mix are
 * baked into the sprite here with fBm.
 *
 * Baked on the CPU into a canvas rather than raymarched per frame: this is a
 * graph view first, and the sky must not compete with it for frame time. The
 * whole cost is paid once at startup.
 *
 * Emission-line values and the emission-to-reflection brightness ratio follow
 * the catalogue in github.com/CK42BB/procedural-stars-threejs.
 */

import * as THREE from "three";

/** Sprites are stretched over most of the viewport, so detail beyond this is
 *  lost to the falloff anyway, and every pixel costs startup time. */
const SIZE = 192;

export interface NebulaSpec {
  /** Three emission or scattering colours, mixed across the cloud by noise. */
  colors: [number, number, number];
  /** Overall gain. Emission nebulae outshine reflection ones by about 1.75:1. */
  brightness: number;
  /** Noise frequency across the sprite; higher reads as finer filaments. */
  scale: number;
  /** Density below this is cut away, which is what carves the voids. */
  floor: number;
  seed: number;
}

export const NEBULA_SPECS: NebulaSpec[] = [
  // Emission: H-alpha dominant, OIII teal and SII amber threaded through it.
  { colors: [0xff2266, 0x22aaff, 0xffaa22], brightness: 1.4, scale: 1.7, floor: 0.38, seed: 11 },
  { colors: [0xff2266, 0x22aaff, 0xffaa22], brightness: 1.15, scale: 2.3, floor: 0.42, seed: 29 },
  // Reflection: blue whatever the star behind it is doing.
  { colors: [0x4488dd, 0x6699cc, 0xaabbdd], brightness: 0.8, scale: 1.4, floor: 0.34, seed: 47 },
  { colors: [0x4488dd, 0x6699cc, 0xaabbdd], brightness: 0.7, scale: 2.0, floor: 0.4, seed: 73 },
];

/** Integer hash. Deliberately not the sin-based GLSL idiom: this runs on the
 *  CPU for every pixel of every sprite, and Math.sin dominates that budget. */
function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 1013904223);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function valueNoise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi, seed);
  const b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed);
  const d = hash2(xi + 1, yi + 1, seed);
  const top = a + (b - a) * u;
  const bottom = c + (d - c) * u;
  return top + (bottom - top) * v;
}

/** Standard fBm, normalised by the amplitude it accumulated. */
function fbm(x: number, y: number, seed: number, octaves: number): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise(x, y, seed + i * 101) * amp;
    norm += amp;
    amp *= 0.5;
    x *= 2;
    y *= 2;
  }
  return sum / norm;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Channels are mixed as raw sRGB bytes rather than through THREE.Color, which
 * would decode them to linear working space on the way in and leave the canvas
 * double-converted once the texture is tagged sRGB.
 */
function channels(hex: number): [number, number, number] {
  return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
}

export function bakeNebulaTexture(spec: NebulaSpec): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext("2d");
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  if (!ctx) return texture;

  const image = ctx.createImageData(SIZE, SIZE);
  const px = image.data;
  const [a, b, c] = spec.colors.map(channels);

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const o = (y * SIZE + x) * 4;
      const nx = ((x + 0.5) / SIZE) * 2 - 1;
      const ny = ((y + 0.5) / SIZE) * 2 - 1;

      // Squared so the sprite fades well before its own square edge, which is
      // what stops the quads reading as quads where two of them overlap.
      const falloff = (1 - smoothstep(0.12, 1, Math.sqrt(nx * nx + ny * ny))) ** 2;
      if (falloff <= 0.001) {
        px[o + 3] = 0;
        continue;
      }

      const d = fbm(nx * spec.scale + 8.3, ny * spec.scale + 2.7, spec.seed, 4);
      const density = Math.max(0, (d - spec.floor) / (1 - spec.floor));

      // A second, finer field decides which line dominates here, so hue varies
      // within one cloud instead of only between clouds.
      const tone = fbm(nx * spec.scale * 2 + 31.7, ny * spec.scale * 2 + 17.1, spec.seed + 57, 3);
      const t1 = smoothstep(0.3, 0.6, tone);
      const t2 = smoothstep(0.55, 0.8, tone);

      for (let ch = 0; ch < 3; ch++) {
        const mixed = a[ch] + (b[ch] - a[ch]) * t1;
        const v = (mixed + (c[ch] - mixed) * t2) * spec.brightness;
        px[o + ch] = Math.min(255, Math.max(0, v));
      }
      px[o + 3] = Math.min(255, density * falloff * 255);
    }
  }

  ctx.putImageData(image, 0, 0);
  texture.needsUpdate = true;
  return texture;
}

/** Distant galaxies are small on screen, so detail beyond this is wasted. */
const GALAXY_SIZE = 128;

/** A deterministic stream of 0..1 values from one integer seed. */
function stream(seed: number) {
  let i = 0;
  return () => hash2(seed, (i += 1), 91);
}

/**
 * A face-on spiral, baked once per galaxy. Inclination is not baked in: the
 * sprite is squashed and tilted per instance instead, so a handful of textures
 * covers everything from a face-on disc to a near edge-on sliver.
 *
 * Everything that gives a spiral its character — how many arms it has, how
 * tightly they wind, how far the bulge dominates the disc — is drawn from the
 * seed rather than fixed. Only the phase used to vary, which meant every galaxy
 * in the sky was the same two-armed sprite at a different angle, and a sky of
 * one repeated sprite reads as wallpaper however you scatter and tint it.
 */
export function bakeGalaxyTexture(seed: number): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = GALAXY_SIZE;
  canvas.height = GALAXY_SIZE;
  const ctx = canvas.getContext("2d");
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  if (!ctx) return texture;

  const image = ctx.createImageData(GALAXY_SIZE, GALAXY_SIZE);
  const px = image.data;
  const rnd = stream(seed);
  const phase = rnd() * Math.PI * 2;
  // Two arms is the classic grand-design spiral; three and four are common
  // enough in real catalogues to be worth the variety.
  const arms = 2 + Math.floor(rnd() * 3);
  // How fast the arm angle advances with radius. Low is a loose, open spiral;
  // high winds it tight enough to read almost as a ring.
  const winding = 2.2 + rnd() * 2.6;
  // Concentration of the central bulge, and how fast the disc fades out.
  const bulgeTight = 7 + rnd() * 6;
  const diskFade = 2.5 + rnd() * 1.4;
  // Arm contrast: high leaves dark lanes between bright arms, low washes the
  // disc into a smooth ellipse.
  const armSharp = 1.2 + rnd() * 1.6;
  const armDepth = 0.45 + rnd() * 0.4;
  // Old, red stars crowd the bulge; the young blue ones live out in the arms.
  const core: [number, number, number] = [255, 228 + rnd() * 24, 186 + rnd() * 44];
  const arm: [number, number, number] = [118 + rnd() * 62, 172 + rnd() * 38, 255];

  for (let y = 0; y < GALAXY_SIZE; y++) {
    for (let x = 0; x < GALAXY_SIZE; x++) {
      const o = (y * GALAXY_SIZE + x) * 4;
      const nx = ((x + 0.5) / GALAXY_SIZE) * 2 - 1;
      const ny = ((y + 0.5) / GALAXY_SIZE) * 2 - 1;
      const r = Math.sqrt(nx * nx + ny * ny);
      if (r >= 1) {
        px[o + 3] = 0;
        continue;
      }

      // Winding the arm angle with radius is what makes it a spiral rather
      // than a pinwheel of straight spokes.
      const swirl = Math.sin(arms * (Math.atan2(ny, nx) + r * winding + phase)) * 0.5 + 0.5;
      const bulge = Math.exp(-r * bulgeTight);
      const disk = Math.exp(-r * diskFade) * (1 - armDepth + armDepth * swirl ** armSharp);
      const density = (bulge * 1.2 + disk * 0.55) * (1 - smoothstep(0.72, 1, r));

      const t = smoothstep(0.05, 0.45, r);
      for (let ch = 0; ch < 3; ch++) {
        px[o + ch] = core[ch] + (arm[ch] - core[ch]) * t;
      }
      px[o + 3] = Math.min(255, density * 255);
    }
  }

  ctx.putImageData(image, 0, 0);
  texture.needsUpdate = true;
  return texture;
}
