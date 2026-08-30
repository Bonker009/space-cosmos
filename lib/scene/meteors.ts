/**
 * Shooting stars: a few bright streaks that flare across the sky and fade, then
 * wait before going again — and, rarely, a shower, where dozens of them pour
 * out of one point over a quarter of a minute.
 *
 * The flare-and-fade lifecycle is the point — a streak at constant brightness
 * reads as a scratch, whereas one that brightens, peaks and dies reads as an
 * event. On an ordinary night this is deliberately sparse: something you catch,
 * not a downpour. The shower earns its drama by being the exception.
 *
 * Streaks are ribbons rather than lines. WebGL clamps line width to 1px on
 * effectively every platform, which left the one thing on screen that is meant
 * to be the brightest object in the scene also the thinnest thing in it. Each
 * streak is a camera-facing strip that comes to a point at the head, swells
 * just behind it and tapers away down the trail — so width carries the flare
 * alongside colour, the way it cannot for the arcs in links.ts.
 */

import * as THREE from "three";
import { skySpread } from "./galactic";

/** Concurrent meteors on an ordinary night. Small on purpose. */
const AMBIENT = 5;
/**
 * Slots in the pool. Everything past the ambient handful sits idle until a
 * shower calls it up, which costs a few hundred degenerate triangles parked at
 * the origin and keeps the whole layer to one draw call either way.
 */
const MAX_SHOTS = 34;
/**
 * Shell they travel on, in sky spreads — inside the stars, outside the graph.
 *
 * Spreads rather than graph radii, because the dolly is unbounded: quoted
 * against the layout alone, the whole shell collapsed into a knot around the
 * origin the moment the viewer pulled back, while the nebula and the belt
 * correctly grew away from it. A meteor is sky, so it tracks the sky.
 */
const RADIUS = 4.2;
/** Seconds of flight. */
const LIFE_MIN = 0.9;
const LIFE_MAX = 1.9;
/** Seconds of dark between one ambient meteor and its replacement. */
const WAIT_MIN = 1.5;
const WAIT_MAX = 9;
/** Arc travelled, in radians. */
const SWEEP_MIN = 0.22;
const SWEEP_MAX = 0.55;
/** Trail length as a fraction of the arc already flown. */
const TAIL = 0.34;
/** Ribs along each trail. More than a line, so the tail can curve and fade. */
const RIBS = 14;
/**
 * Half-width at the widest point, as a fraction of the shell radius. Sized so
 * the head lands at roughly four or five pixels at the distance the rig
 * ordinarily frames from, which is wide enough to read as a streak of light
 * rather than as a scratch in the emulsion.
 */
const WIDTH = 0.003;
/** Fraction of the trail over which the head opens from a point to full width. */
const TIP = 0.12;

/**
 * Seconds between showers. Rare enough to stay an event rather than becoming a
 * feature of the sky. The first one is scheduled far sooner than the rest — a
 * viewer who never sees the thing might as well not have it, and once they have
 * seen one the long cadence is what keeps the next one worth catching.
 */
const SHOWER_GAP_MIN = 150;
const SHOWER_GAP_MAX = 420;
const FIRST_SHOWER_MIN = 25;
const FIRST_SHOWER_MAX = 70;
/** Seconds a shower runs, ramping up to a peak and back down. */
const SHOWER_LIFE = 14;
/** Meteors armed per second at the height of one. */
const SHOWER_RATE = 11;
/**
 * How far off the radiant a shower meteor starts, in radians. Everything in a
 * real shower is on parallel tracks, so perspective makes them diverge from one
 * point on the sky: the ones that start near it are short and foreshortened,
 * and they lengthen the further out they begin. Reproducing that divergence is
 * what makes a burst of streaks read as a shower rather than as noise.
 */
const RADIANT_MIN = 0.05;
const RADIANT_MAX = 0.8;
/**
 * How far off the view direction the radiant is allowed to land, in radians.
 *
 * A radiant scattered anywhere on the sphere is the honest thing to do and it
 * does not work: the frustum covers something like an eighth of the sky, so
 * seven showers in eight happen behind the viewer and the eighth is watched
 * from the side. Even at the peak rate that leaves about one streak on screen
 * at a time, which is the ambient sky with extra steps.
 *
 * Putting the radiant in front of the viewer instead is the same cheat as
 * pointing a firework at the audience. The floor keeps it off dead centre,
 * where the divergence has no room to read and every streak is foreshortened.
 */
const RADIANT_AIM_MIN = 0.25;
const RADIANT_AIM_MAX = 0.7;

export interface Meteors {
  objects: THREE.Object3D[];
  sync(dt: number, camera: THREE.Camera, graphRadius: number): void;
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
  /** In flight. Idle slots collapse to a point and cost nothing to look at. */
  live: boolean;
  /** Ambient slots re-arm themselves forever; the rest only fly in a shower. */
  ambient: boolean;
}

const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

export function createMeteors(): Meteors {
  const vertsPerShot = RIBS * 2;
  const positions = new Float32Array(MAX_SHOTS * vertsPerShot * 3);
  const colors = new Float32Array(MAX_SHOTS * vertsPerShot * 3);

  // Two triangles per gap between ribs. The topology never changes, so the
  // index buffer is built once and only positions and colours move per frame.
  const indices = new Uint16Array(MAX_SHOTS * (RIBS - 1) * 6);
  for (let i = 0, w = 0; i < MAX_SHOTS; i++) {
    const base = i * vertsPerShot;
    for (let r = 0; r < RIBS - 1; r++) {
      const a = base + r * 2;
      indices[w++] = a;
      indices[w++] = a + 1;
      indices[w++] = a + 2;
      indices[w++] = a + 1;
      indices[w++] = a + 3;
      indices[w++] = a + 2;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage),
  );
  geometry.setAttribute(
    "color",
    new THREE.BufferAttribute(colors, 3).setUsage(THREE.DynamicDrawUsage),
  );
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));

  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
    fog: false,
    // The strip is built to face the camera, but it is built from the camera's
    // position at the top of the frame; double-siding costs nothing here and
    // removes any chance of a streak dropping out on a winding flip.
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;

  const randomDirection = (out: THREE.Vector3) => {
    const u = Math.random() * 2 - 1;
    const th = Math.random() * Math.PI * 2;
    const rr = Math.sqrt(Math.max(0, 1 - u * u));
    return out.set(rr * Math.cos(th), u, rr * Math.sin(th));
  };

  /** A random unit vector perpendicular to `axis`. */
  const randomPerpendicular = (axis: THREE.Vector3, out: THREE.Vector3) => {
    randomDirection(out);
    out.addScaledVector(axis, -out.dot(axis));
    if (out.lengthSq() < 1e-6) out.set(-axis.y, axis.x, 0);
    return out.normalize();
  };

  const scratch = new THREE.Vector3();

  const armAmbient = (s: Shot) => {
    randomDirection(s.from);
    // A second direction made perpendicular to the first defines the plane the
    // meteor sweeps through, which is what keeps the path a clean great circle.
    s.to.copy(randomPerpendicular(s.from, scratch));
    s.sweep = rand(SWEEP_MIN, SWEEP_MAX);
    s.life = rand(LIFE_MIN, LIFE_MAX);
    s.age = 0;
    s.live = true;
    s.hue = 0.55 + Math.random() * 0.12;
  };

  const shots: Shot[] = Array.from({ length: MAX_SHOTS }, (_, i): Shot => {
    const s: Shot = {
      from: new THREE.Vector3(),
      to: new THREE.Vector3(),
      sweep: 0,
      life: 1,
      age: 0,
      wait: 0,
      hue: 0.6,
      live: false,
      ambient: i < AMBIENT,
    };
    armAmbient(s);
    // Stagger the opening waits so they do not all fire at once on load.
    s.wait = Math.random() * WAIT_MAX;
    s.live = false;
    return s;
  });

  // ---- showers -----------------------------------------------------------

  const radiant = new THREE.Vector3();
  const radiantPerp = new THREE.Vector3();
  /** Seconds until the next shower opens. */
  let showerIn = rand(FIRST_SHOWER_MIN, FIRST_SHOWER_MAX);
  /** Seconds into the running shower, or -1 between them. */
  let showerAge = -1;
  /** Fractional meteors owed by the emission rate, carried across frames. */
  let emitDebt = 0;
  /**
   * Everything in one shower comes off the same parent body, so it burns the
   * same composition and the streaks share a colour. That common tint is a good
   * part of why a shower reads as one event rather than as the ambient rate
   * briefly going haywire.
   */
  let showerHue = 0.6;

  const armFromRadiant = (s: Shot) => {
    randomPerpendicular(radiant, radiantPerp);
    const a = rand(RADIANT_MIN, RADIANT_MAX);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    // Start at angle `a` off the radiant, and sweep straight on away from it.
    // radiant and radiantPerp are orthonormal, so both of these come out unit
    // and perpendicular to each other without a normalise.
    s.from.copy(radiant).multiplyScalar(ca).addScaledVector(radiantPerp, sa);
    s.to.copy(radiant).multiplyScalar(-sa).addScaledVector(radiantPerp, ca);
    // Streaks near the radiant are coming almost straight at the viewer, so
    // they are short; the ones out at the edge are seen broadside and run long.
    s.sweep = rand(SWEEP_MIN, SWEEP_MAX) * (0.35 + sa);
    s.life = rand(LIFE_MIN, LIFE_MAX) * 0.8;
    s.age = 0;
    s.live = true;
    s.hue = showerHue + (Math.random() - 0.5) * 0.05;
  };

  /**
   * Call up an idle shower slot, if there is one. A dropped meteor at the peak
   * of a downpour is not something anybody is going to count.
   */
  const emitShowerShot = () => {
    for (let i = AMBIENT; i < MAX_SHOTS; i++) {
      if (!shots[i].live) {
        armFromRadiant(shots[i]);
        return;
      }
    }
  };

  const forward = new THREE.Vector3();

  /** Open a shower on the sky in front of the viewer, a little off centre. */
  const aimRadiant = (camera: THREE.Camera) => {
    camera.getWorldDirection(forward);
    const off = rand(RADIANT_AIM_MIN, RADIANT_AIM_MAX);
    randomPerpendicular(forward, scratch);
    radiant
      .copy(forward)
      .multiplyScalar(Math.cos(off))
      .addScaledVector(scratch, Math.sin(off))
      .normalize();
  };

  const advanceShower = (dt: number, camera: THREE.Camera) => {
    if (showerAge < 0) {
      showerIn -= dt;
      if (showerIn > 0) return;
      showerAge = 0;
      emitDebt = 0;
      aimRadiant(camera);
      showerHue = 0.5 + Math.random() * 0.2;
      return;
    }

    showerAge += dt;
    if (showerAge >= SHOWER_LIFE) {
      showerAge = -1;
      showerIn = rand(SHOWER_GAP_MIN, SHOWER_GAP_MAX);
      return;
    }

    // Ramp in and back out, so it builds and subsides rather than switching on.
    const intensity = Math.sin(Math.PI * (showerAge / SHOWER_LIFE)) ** 1.5;
    emitDebt += SHOWER_RATE * intensity * dt;
    while (emitDebt >= 1) {
      emitDebt -= 1;
      emitShowerShot();
    }
  };

  // ---- drawing -----------------------------------------------------------

  const point = new THREE.Vector3();
  const tangent = new THREE.Vector3();
  const toCamera = new THREE.Vector3();
  const side = new THREE.Vector3();
  const camPos = new THREE.Vector3();
  const color = new THREE.Color();

  const clear = (base: number) => {
    for (let v = 0; v < vertsPerShot * 3; v++) {
      positions[base + v] = 0;
      colors[base + v] = 0;
    }
  };

  const sync = (dt: number, camera: THREE.Camera, graphRadius: number) => {
    const scale = skySpread(camera, graphRadius) * RADIUS;
    const halfWidth = WIDTH * scale;
    camera.getWorldPosition(camPos);
    advanceShower(dt, camera);

    for (let i = 0; i < MAX_SHOTS; i++) {
      const s = shots[i];
      const base = i * vertsPerShot * 3;

      if (!s.live) {
        // Only the ambient slots put themselves back in the air; the rest wait
        // to be called up, and collapse to a degenerate point until they are.
        if (s.ambient) {
          s.wait -= dt;
          if (s.wait <= 0) armAmbient(s);
        }
        clear(base);
        continue;
      }

      s.age += dt;
      if (s.age >= s.life) {
        s.live = false;
        if (s.ambient) s.wait = rand(WAIT_MIN, WAIT_MAX);
        clear(base);
        continue;
      }

      const t = s.age / s.life;
      // Flare then fade: fast rise, slower decay.
      const flare = Math.min(1, t / 0.15) * (1 - t) ** 1.6;

      for (let r = 0; r < RIBS; r++) {
        const u = r / (RIBS - 1);
        // Position back along the arc already flown, so the tail lags the head.
        const at = Math.max(0, t - u * TAIL) * s.sweep;
        const ca = Math.cos(at);
        const sa = Math.sin(at);
        point.copy(s.from).multiplyScalar(ca).addScaledVector(s.to, sa);
        // Derivative of that same arc, so the strip runs along the path instead
        // of across it however far round the great circle the head has got.
        tangent.copy(s.from).multiplyScalar(-sa).addScaledVector(s.to, ca);
        point.multiplyScalar(scale);

        // Perpendicular to both the direction of travel and the view, which is
        // what keeps a flat strip facing the camera from any angle.
        toCamera.subVectors(camPos, point);
        side.crossVectors(tangent, toCamera);
        const len = side.length();
        if (len > 1e-6) side.multiplyScalar(1 / len);
        else side.set(0, 0, 0);

        // A point at the head, widest just behind it, tapering out down the
        // trail. A strip of even width reads as a ribbon; this reads as a flare.
        const along = 1 - u;
        const w = halfWidth * along ** 0.8 * Math.min(1, u / TIP);

        const strength = flare * along * along;
        color.setHSL(s.hue, 0.35, 0.5 + 0.5 * along);

        for (let end = 0; end < 2; end++) {
          const o = base + (r * 2 + end) * 3;
          const dir = end === 0 ? w : -w;
          positions[o] = point.x + side.x * dir;
          positions[o + 1] = point.y + side.y * dir;
          positions[o + 2] = point.z + side.z * dir;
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
