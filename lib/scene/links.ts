/**
 * Links are not straight wires. Each one is a quadratic arc that bows away from
 * the direct path, and lights travel along those arcs so the graph reads as a
 * network carrying something rather than a static mesh.
 *
 * WebGL clamps line width to 1px on effectively every platform, so weight is
 * carried by colour, by the arc's silhouette, and by where the traffic goes —
 * never by thickness.
 */

import * as THREE from "three";
import { palette, type GraphData, type GraphNode } from "@/lib/graph";
import { makeRadialTexture } from "./textures";
import { DIM } from "./nodes";
import { isHover, type Focus } from "./focus";

/** Segments per arc. Raised from 7 so the travelling ripple below resolves as a
 *  wave rather than a kink. This is the first lever to pull back if it's heavy. */
const SEGMENTS = 12;
/** Bow off the straight path, as a fraction of length. Varied per link, because
 *  a single constant made every arc bulge identically and read as a pattern. */
const BOW_MIN = 0.2;
const BOW_MAX = 0.58;
/** Overall link brightness, since additive colour carries it rather than alpha. */
const GAIN = 0.52;
/** World distance over which a link fades out; long cross-links recede. */
const FADE = 170;
/** Floor of the structural weighting, so a leaf twig is dim but never invisible. */
const TRUNK_FLOOR = 0.16;
/** Above 1, so the gap between a backbone run and a leaf twig widens. At a floor
 *  of 0.32 and a linear ramp the two sat within 2x of each other and the dense
 *  middle of the graph read as one undifferentiated mush. */
const TRUNK_CONTRAST = 1.25;

/** Lights in flight at any moment, recycled onto new arcs as they arrive. */
const PULSE_COUNT = 420;
/** Points per pulse. The tail is what makes direction of travel readable. */
const TRAIL = 4;
/** Spacing between trail points, in arc fraction. */
const TRAIL_GAP = 0.035;
/**
 * World units per second. Pulses used to advance at a constant *parametric*
 * rate, which meant a long cross-link fired its light across the graph far
 * faster than a short one — pace now reads the same everywhere.
 */
const PULSE_SPEED = 30;
const PULSE_SPEED_JITTER = 0.45;

/**
 * Motion of the arc itself. A link used to be a rigid curve whose only movement
 * came from its endpoints drifting, which read as a wire frame being shoved
 * around. Three slow, independent motions per link make the connection itself
 * feel alive without any of them being individually noticeable:
 *   - the bulge rotates around the link's own axis, so the arc swims
 *   - the bulge breathes in and out
 *   - a wave travels along the arc, pinned at both ends
 */
const SPIN_MIN = 0.08;
const SPIN_MAX = 0.42;
/** Fraction by which the bow depth swells and shrinks. */
const BREATH = 0.35;
const BREATH_RATE_MIN = 0.15;
const BREATH_RATE_MAX = 0.55;
/** Ripple depth, as a fraction of link length. Subtle on purpose. */
const RIPPLE = 0.055;
const RIPPLE_SPEED_MIN = 0.6;
const RIPPLE_SPEED_MAX = 1.9;
/** Wavelengths along the arc. Not a whole number, so the wave never looks tiled. */
const RIPPLE_WAVES = 1.5;

export interface LinkLayer {
  objects: THREE.Object3D[];
  /** Rebuild arcs and advance the pulses. `dt` is in seconds. */
  sync(focus: Focus, dt: number): void;
  dispose(): void;
}

export function createLinkLayer(data: GraphData, baseColors: THREE.Color[]): LinkLayer {
  const { links } = data;
  const linkCount = links.length;
  const vertsPerLink = SEGMENTS * 2;

  // --- per-link constants -------------------------------------------------

  /** Fixed bow direction and amount, so arcs hold their shape frame to frame. */
  const bowDirs = new Float32Array(linkCount * 3);
  const bowAmount = new Float32Array(linkCount);
  /** Independent phases and rates, so no two links move in step. */
  const bowPhase = new Float32Array(linkCount);
  const bowSpin = new Float32Array(linkCount);
  const breathPhase = new Float32Array(linkCount);
  const breathRate = new Float32Array(linkCount);
  const wavePhase = new Float32Array(linkCount);
  const waveSpeed = new Float32Array(linkCount);
  /**
   * How much of a trunk each link is: the weaker of its two endpoints. A link
   * is only as structural as its lesser end, so hub-to-hub runs read as the
   * backbone while the leaf twigs hanging off them stay quiet.
   */
  const trunk = new Float32Array(linkCount);
  /** Cumulative weights, so pulses follow the backbone instead of scattering. */
  const pickCdf = new Float32Array(linkCount);

  let acc = 0;
  for (let i = 0; i < linkCount; i++) {
    const u = Math.random() * 2 - 1;
    const th = Math.random() * Math.PI * 2;
    const rr = Math.sqrt(Math.max(0, 1 - u * u));
    bowDirs[i * 3] = rr * Math.cos(th);
    bowDirs[i * 3 + 1] = u;
    bowDirs[i * 3 + 2] = rr * Math.sin(th);
    bowAmount[i] = BOW_MIN + Math.random() * (BOW_MAX - BOW_MIN);
    bowPhase[i] = Math.random() * Math.PI * 2;
    bowSpin[i] =
      (SPIN_MIN + Math.random() * (SPIN_MAX - SPIN_MIN)) * (Math.random() < 0.5 ? -1 : 1);
    breathPhase[i] = Math.random() * Math.PI * 2;
    breathRate[i] = BREATH_RATE_MIN + Math.random() * (BREATH_RATE_MAX - BREATH_RATE_MIN);
    wavePhase[i] = Math.random() * Math.PI * 2;
    waveSpeed[i] =
      (RIPPLE_SPEED_MIN + Math.random() * (RIPPLE_SPEED_MAX - RIPPLE_SPEED_MIN)) *
      (Math.random() < 0.5 ? -1 : 1);

    const a = links[i].source as GraphNode;
    const b = links[i].target as GraphNode;
    trunk[i] = Math.min(a.weight, b.weight);

    acc += 0.12 + trunk[i] ** 1.5;
    pickCdf[i] = acc;
  }
  const pickTotal = acc;

  /** Weighted pick over pickCdf, so traffic prefers the structural links. */
  const pickLink = () => {
    const r = Math.random() * pickTotal;
    let lo = 0;
    let hi = linkCount - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pickCdf[mid] < r) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  // --- arcs ---------------------------------------------------------------

  const positions = new Float32Array(linkCount * vertsPerLink * 3);
  const colors = new Float32Array(linkCount * vertsPerLink * 3);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage),
  );
  geometry.setAttribute(
    "color",
    new THREE.BufferAttribute(colors, 3).setUsage(THREE.DynamicDrawUsage),
  );

  // Additive: on a dark ground, normally-blended dark lines read as scratches
  // scored into the image. Added light reads as a connection.
  const material = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const mesh = new THREE.LineSegments(geometry, material);
  mesh.frustumCulled = false;

  /**
   * Two control points per arc, refreshed each frame and reused by the pulses.
   * A single-control quadratic goes pointy at the apex as the bow deepens; a
   * cubic with both controls offset by 4/3 of the target height approximates a
   * circular arc, which is what actually reads as round.
   */
  const ctrlPoints = new Float32Array(linkCount * 6);
  /**
   * Ripple frame per link — direction xyz, amplitude, phase. The pulses have to
   * apply the same displacement as the arc geometry or the lights visibly float
   * off the wire they are supposed to be running along.
   */
  const rippleFrame = new Float32Array(linkCount * 5);

  /**
   * Per-vertex constants, hoisted out of the hot loop. The ripple needs
   * sin(waveAngle + phase); splitting that with the angle-sum identity means the
   * inner loop does multiplies instead of ~28k trig calls a frame.
   */
  const envTab = new Float32Array(SEGMENTS + 1);
  const waveSinTab = new Float32Array(SEGMENTS + 1);
  const waveCosTab = new Float32Array(SEGMENTS + 1);
  const tTab = new Float32Array(SEGMENTS + 1);
  const w0Tab = new Float32Array(SEGMENTS + 1);
  const w1Tab = new Float32Array(SEGMENTS + 1);
  const w2Tab = new Float32Array(SEGMENTS + 1);
  const w3Tab = new Float32Array(SEGMENTS + 1);
  for (let k = 0; k <= SEGMENTS; k++) {
    const t = k / SEGMENTS;
    const inv = 1 - t;
    tTab[k] = t;
    w0Tab[k] = inv * inv * inv;
    w1Tab[k] = 3 * inv * inv * t;
    w2Tab[k] = 3 * inv * t * t;
    w3Tab[k] = t * t * t;
    // Zero at both ends, so the wave never detaches the arc from its nodes.
    envTab[k] = Math.sin(t * Math.PI);
    const a = t * Math.PI * 2 * RIPPLE_WAVES;
    waveSinTab[k] = Math.sin(a);
    waveCosTab[k] = Math.cos(a);
  }
  let elapsed = 0;

  // --- pulses -------------------------------------------------------------

  const pulseTexture = makeRadialTexture(
    [
      [0, "rgba(255,255,255,1)"],
      [0.3, "rgba(200,225,255,0.6)"],
      [1, "rgba(120,170,255,0)"],
    ],
    64,
  );
  const trailPoints = PULSE_COUNT * TRAIL;
  const pulsePositions = new Float32Array(trailPoints * 3);
  const pulseColors = new Float32Array(trailPoints * 3);
  const pulseLink = new Int32Array(PULSE_COUNT);
  const pulseT = new Float32Array(PULSE_COUNT);
  const pulseSpeed = new Float32Array(PULSE_COUNT);

  const linkLength = (i: number) => {
    const a = links[i].source as GraphNode;
    const b = links[i].target as GraphNode;
    const dx = (b.x ?? 0) - (a.x ?? 0);
    const dy = (b.y ?? 0) - (a.y ?? 0);
    const dz = (b.z ?? 0) - (a.z ?? 0);
    return Math.max(Math.sqrt(dx * dx + dy * dy + dz * dz), 1);
  };

  const respawn = (i: number, t = 0) => {
    const li = pickLink();
    pulseLink[i] = li;
    pulseT[i] = t;
    // Parametric rate derived from world speed, so pace is length-independent.
    const jitter = 1 + (Math.random() - 0.5) * PULSE_SPEED_JITTER;
    pulseSpeed[i] = (PULSE_SPEED * jitter) / linkLength(li);
  };
  // Stagger the initial phase so they do not all set off together.
  for (let i = 0; i < PULSE_COUNT; i++) respawn(i, Math.random());

  const pulseGeometry = new THREE.BufferGeometry();
  pulseGeometry.setAttribute(
    "position",
    new THREE.BufferAttribute(pulsePositions, 3).setUsage(THREE.DynamicDrawUsage),
  );
  pulseGeometry.setAttribute(
    "color",
    new THREE.BufferAttribute(pulseColors, 3).setUsage(THREE.DynamicDrawUsage),
  );
  const pulseMaterial = new THREE.PointsMaterial({
    map: pulseTexture,
    size: 12,
    sizeAttenuation: true,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    fog: false,
  });
  const pulseMesh = new THREE.Points(pulseGeometry, pulseMaterial);
  pulseMesh.frustumCulled = false;
  pulseMesh.renderOrder = 3;

  // --- shared scratch -----------------------------------------------------

  const litColor = new THREE.Color(palette.linkLit);
  const WHITE = new THREE.Color(0xffffff);
  const ax = new THREE.Vector3();
  const bx = new THREE.Vector3();
  const mid = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const bow = new THREE.Vector3();
  const perp = new THREE.Vector3();
  const side = new THREE.Vector3();
  const colorA = new THREE.Color();
  const colorB = new THREE.Color();
  const colorT = new THREE.Color();

  const sync = (focus: Focus, dt: number) => {
    elapsed += dt;

    for (let i = 0; i < linkCount; i++) {
      const a = links[i].source as GraphNode;
      const b = links[i].target as GraphNode;
      ax.set(a.x ?? 0, a.y ?? 0, a.z ?? 0);
      bx.set(b.x ?? 0, b.y ?? 0, b.z ?? 0);

      const len = ax.distanceTo(bx);
      mid.addVectors(ax, bx).multiplyScalar(0.5);

      // Build an orthonormal frame around the link's own axis. The seed vector
      // is fixed per link and projected onto the perpendicular plane, so the
      // frame varies smoothly as the endpoints drift rather than snapping.
      dir.subVectors(bx, ax).normalize();
      bow.set(bowDirs[i * 3], bowDirs[i * 3 + 1], bowDirs[i * 3 + 2]);
      perp.copy(bow).addScaledVector(dir, -bow.dot(dir));
      if (perp.lengthSq() < 1e-6) perp.set(-dir.y, dir.x, 0);
      perp.normalize();
      // Second perpendicular, unit because dir and perp are unit and orthogonal.
      side.crossVectors(dir, perp);

      // Rotate the bulge around the axis and breathe its depth, so the arc
      // swims instead of holding one shape forever.
      const spin = bowPhase[i] + bowSpin[i] * elapsed;
      const cs = Math.cos(spin);
      const sn = Math.sin(spin);
      const bowX = perp.x * cs + side.x * sn;
      const bowY = perp.y * cs + side.y * sn;
      const bowZ = perp.z * cs + side.z * sn;
      // Perpendicular to the bulge, and to the axis: the ripple rides sideways
      // out of the arc's own plane, which is what makes the motion read as 3D.
      const ripX = -perp.x * sn + side.x * cs;
      const ripY = -perp.y * sn + side.y * cs;
      const ripZ = -perp.z * sn + side.z * cs;

      const breath = 1 + BREATH * Math.sin(breathPhase[i] + breathRate[i] * elapsed);
      // Bow depth is proportional to length, so without a ceiling the few long
      // cross-links sling enormous loops right across the graph. Clamping the
      // driving length at FADE keeps the short links — nearly all of them —
      // fully round while the long ones stay comparatively flat.
      const depth = Math.min(len, FADE) * bowAmount[i] * breath;
      // Offsetting both controls by 4/3 of the target height puts the apex at
      // exactly `depth` while keeping the flanks round rather than parabolic.
      const lift = depth * (4 / 3);
      const dx3 = (bx.x - ax.x) / 3;
      const dy3 = (bx.y - ax.y) / 3;
      const dz3 = (bx.z - ax.z) / 3;
      const c1x = ax.x + dx3 + bowX * lift;
      const c1y = ax.y + dy3 + bowY * lift;
      const c1z = ax.z + dz3 + bowZ * lift;
      const c2x = ax.x + dx3 * 2 + bowX * lift;
      const c2y = ax.y + dy3 * 2 + bowY * lift;
      const c2z = ax.z + dz3 * 2 + bowZ * lift;
      const cp = i * 6;
      ctrlPoints[cp] = c1x;
      ctrlPoints[cp + 1] = c1y;
      ctrlPoints[cp + 2] = c1z;
      ctrlPoints[cp + 3] = c2x;
      ctrlPoints[cp + 4] = c2y;
      ctrlPoints[cp + 5] = c2z;

      // Travelling wave, folded into the vertex loop below via the angle-sum
      // identity so the loop itself stays trig-free.
      const wp = wavePhase[i] + waveSpeed[i] * elapsed;
      const wpSin = Math.sin(wp);
      const wpCos = Math.cos(wp);
      const rippleAmp = len * RIPPLE;
      const rf = i * 5;
      rippleFrame[rf] = ripX;
      rippleFrame[rf + 1] = ripY;
      rippleFrame[rf + 2] = ripZ;
      rippleFrame[rf + 3] = rippleAmp;
      rippleFrame[rf + 4] = wp;

      const adjacent = isHover(focus) && (a.id === focus.primary || b.id === focus.primary);
      const nearness = Math.max(0.12, Math.min(1, 1 - len / FADE));
      // Length says how close two things are; trunk says how much of the
      // skeleton the link is. Both belong in how strongly it draws.
      const structural = TRUNK_FLOOR + (1 - TRUNK_FLOOR) * trunk[i] ** TRUNK_CONTRAST;
      const rest = GAIN * nearness * structural;
      let gain: number;
      if (focus.lit === null) gain = rest;
      else if (adjacent) gain = GAIN * 2.6;
      else gain = rest * DIM;

      // Each end takes its own node's colour, so a filament runs bright at a hub
      // and fades into the dim leaf it feeds.
      colorA.copy(adjacent ? litColor : baseColors[a.id]);
      colorB.copy(adjacent ? litColor : baseColors[b.id]);

      // Hot loop: ~20k vertices a frame across the whole graph, so this runs on
      // raw floats rather than Vector3/Color methods. Same maths, no call churn.
      const ax0 = ax.x;
      const ay0 = ax.y;
      const az0 = ax.z;
      const bx0 = bx.x;
      const by0 = bx.y;
      const bz0 = bx.z;
      const ar = colorA.r * gain;
      const ag = colorA.g * gain;
      const ab = colorA.b * gain;
      const br = colorB.r * gain;
      const bg = colorB.g * gain;
      const bb = colorB.b * gain;

      const base = i * vertsPerLink * 3;
      for (let sgm = 0; sgm < SEGMENTS; sgm++) {
        for (let end = 0; end < 2; end++) {
          const k = sgm + end;
          const t = tTab[k];
          const w0 = w0Tab[k];
          const w1 = w1Tab[k];
          const w2 = w2Tab[k];
          const w3 = w3Tab[k];
          const o = base + (sgm * 2 + end) * 3;
          // sin(waveAngle + phase) expanded, times an envelope that pins the
          // wave to zero at both nodes.
          const ripple =
            (waveSinTab[k] * wpCos + waveCosTab[k] * wpSin) * envTab[k] * rippleAmp;
          positions[o] = ax0 * w0 + c1x * w1 + c2x * w2 + bx0 * w3 + ripX * ripple;
          positions[o + 1] = ay0 * w0 + c1y * w1 + c2y * w2 + by0 * w3 + ripY * ripple;
          positions[o + 2] = az0 * w0 + c1z * w1 + c2z * w2 + bz0 * w3 + ripZ * ripple;
          colors[o] = ar + (br - ar) * t;
          colors[o + 1] = ag + (bg - ag) * t;
          colors[o + 2] = ab + (bb - ab) * t;
        }
      }
    }
    geometry.getAttribute("position").needsUpdate = true;
    geometry.getAttribute("color").needsUpdate = true;

    // Advance the travelling lights along the arcs just rebuilt.
    for (let i = 0; i < PULSE_COUNT; i++) {
      pulseT[i] += pulseSpeed[i] * dt;
      if (pulseT[i] >= 1) respawn(i);

      const li = pulseLink[i];
      const a = links[li].source as GraphNode;
      const b = links[li].target as GraphNode;
      const ax0 = a.x ?? 0;
      const ay0 = a.y ?? 0;
      const az0 = a.z ?? 0;
      const bx0 = b.x ?? 0;
      const by0 = b.y ?? 0;
      const bz0 = b.z ?? 0;
      const cp = li * 6;
      const c1x = ctrlPoints[cp];
      const c1y = ctrlPoints[cp + 1];
      const c1z = ctrlPoints[cp + 2];
      const c2x = ctrlPoints[cp + 3];
      const c2y = ctrlPoints[cp + 4];
      const c2z = ctrlPoints[cp + 5];
      const rf = li * 5;

      const adjacent = isHover(focus) && (a.id === focus.primary || b.id === focus.primary);
      const head = pulseT[i];
      // Head white, tail settling back to the link's own colour.
      colorT.copy(baseColors[a.id]).lerp(baseColors[b.id], head).lerp(WHITE, 0.55);

      for (let k = 0; k < TRAIL; k++) {
        const t = head - k * TRAIL_GAP;
        const o = (i * TRAIL + k) * 3;
        if (t <= 0) {
          // Park unborn tail points on the head; zero brightness hides them.
          pulseColors[o] = pulseColors[o + 1] = pulseColors[o + 2] = 0;
        }
        const tc = t <= 0 ? 0 : t;
        // Same cubic the arc geometry uses, or the light cuts the corner.
        const inv = 1 - tc;
        const inv2 = inv * inv;
        const tc2 = tc * tc;
        const w0 = inv2 * inv;
        const w1 = 3 * inv2 * tc;
        const w2 = 3 * inv * tc2;
        const w3 = tc2 * tc;
        // Same ripple the arc geometry got, so the light stays on its wire.
        const ripple =
          Math.sin(tc * Math.PI * 2 * RIPPLE_WAVES + rippleFrame[rf + 4]) *
          Math.sin(tc * Math.PI) *
          rippleFrame[rf + 3];
        pulsePositions[o] =
          ax0 * w0 + c1x * w1 + c2x * w2 + bx0 * w3 + rippleFrame[rf] * ripple;
        pulsePositions[o + 1] =
          ay0 * w0 + c1y * w1 + c2y * w2 + by0 * w3 + rippleFrame[rf + 1] * ripple;
        pulsePositions[o + 2] =
          az0 * w0 + c1z * w1 + c2z * w2 + bz0 * w3 + rippleFrame[rf + 2] * ripple;

        if (t <= 0) continue;
        // Fade in and out across the trip so nothing pops at either end, and
        // decay down the tail so the direction of travel is unmistakable.
        const along = Math.sin(tc * Math.PI);
        const decay = 1 - k / TRAIL;
        // Mirrors the arc rule above, so a light never travels a wire that is
        // dimmer than the light itself.
        const strength =
          (focus.lit === null ? along : adjacent ? along * 1.8 : along * DIM) *
          decay *
          decay;
        pulseColors[o] = colorT.r * strength;
        pulseColors[o + 1] = colorT.g * strength;
        pulseColors[o + 2] = colorT.b * strength;
      }
    }
    pulseGeometry.getAttribute("position").needsUpdate = true;
    pulseGeometry.getAttribute("color").needsUpdate = true;
  };

  return {
    objects: [mesh, pulseMesh],
    sync,
    dispose() {
      geometry.dispose();
      material.dispose();
      pulseGeometry.dispose();
      pulseMaterial.dispose();
      pulseTexture.dispose();
    },
  };
}
