/**
 * Shadow Milk Cookie's eyes: spiked, glowing eyes that open out of the dark all
 * around the graph, watch for a while, blink, and fade back out.
 *
 * The sprites are baked in eye-texture.ts; this places them, in two bands that
 * share the baked frames and the instanced layers but nothing else.
 *
 * The near swarm crowds the volume the camera flies through -- many eyes, close,
 * bright, at every size. What makes it work is that they are never all present
 * at once: an eye that simply hangs there is scenery, whereas one that fades up,
 * holds a stare, blinks and fades out is watching. The dark gap at the end of
 * each cycle is also what lets an eye reappear somewhere new without ever being
 * seen to travel, so a modest pool covers the whole sky over time.
 *
 * The far band is the opposite of all of that, and is deliberately built by
 * inverting every dial rather than by shrinking the swarm. Distant watchers are
 * few, dim, cool, nearly motionless, and they hold their stare for the better
 * part of a minute. They also come in pairs, offset in the billboard plane so
 * they stay side by side however the camera orbits: a lone eye at that size
 * reads as one more spark in a sky already full of them, whereas two of them,
 * level with each other and blinking together, read as a face -- which is the
 * whole point of putting anything out there.
 */

import * as THREE from "three";
import { bakeEyeSprite, bakePupilSprite, EYE_SPECS, pupilPlacement } from "./eye-texture";
import { skySpread } from "./galactic";
import { makeBillboardLayer, type BillboardLayer } from "./textures";

/** Eyes in the near swarm. A crowd is the point, so this is deliberately high. */
const NEAR_COUNT = 56;
/**
 * Distant watchers, each drawn as a pair. Rarity sells these, but the count is
 * set by how little of that shell is ever on screen rather than by taste: the
 * frustum covers something like an eighth of a sphere at this distance, and the
 * dark half of the cycle takes another quarter off, so only about a tenth of
 * these are in view at any moment. Four of them -- which is what this looked
 * like it wanted -- puts a watcher on screen roughly a third of the time, which
 * is not a presence, it is a thing you never see. A dozen keeps about one out
 * there, dim enough to miss until you notice it.
 */
const WATCHERS = 12;
const TOTAL = NEAR_COUNT + WATCHERS * 2;

/**
 * Baked sprite resolution. Two frames per variant across eight variants is
 * sixteen textures, so this buys crispness on the near eyes against real
 * memory -- 384 keeps the whole set to about seven megabytes.
 */
const TEX = 384;

/** Near shell, in sky spreads -- outside the graph, inside the stars. */
const DIST_MIN = 2.1;
const DIST_MAX = 6.6;
/**
 * Far shell, in sky spreads, out among the star shells that begin at 8.
 *
 * The old ceiling here was a workaround rather than a choice: camera-rig and
 * graph-view each set camera.far and disagreed, so anything past about ten
 * popped in and out as the two fought. graph-view no longer touches the
 * frustum and the rig tracks it against the dolly, so this is a taste call
 * again -- the watchers sit just inside the innermost stars, which is where
 * they read as being among them rather than in front of them.
 */
const FAR_DIST_MIN = 8.5;
const FAR_DIST_MAX = 10.5;

/**
 * Near sprite size, in graph radii. The range is wide on purpose: paired with
 * the distance spread it gives a few close, looming eyes among many small
 * distant ones, which is what makes the swarm read as deep rather than as a
 * layer of decals at one remove.
 */
const SIZE_MIN = 0.22;
const SIZE_MAX = 1.15;
/**
 * Far sprite size. Chosen against the distance so a watcher lands at roughly
 * four to six percent of the screen -- small enough to read as remote, big
 * enough that the silhouette is still legibly an eye rather than a smudge.
 */
const FAR_SIZE_MIN = 0.45;
const FAR_SIZE_MAX = 0.85;

/**
 * Half the spacing of a watcher's two eyes, as a multiple of that variant's own
 * half-width rather than of the sprite box. The box is a constant, but the eye
 * inside it is not -- half-width runs from 0.29 to 0.42 across the set -- so a
 * fixed offset sets the narrow variants too far apart and collides the crowns
 * of the wide ones.
 */
const FAR_GAP_MIN = 1.22;
const FAR_GAP_MAX = 1.46;

/** Screen-space tilt. Bounded: past about a half turn an eye reads upside down. */
const ROLL = 0.9;
/** Watchers tilt far less -- a face at that distance should sit level. */
const FAR_ROLL = 0.3;

/** Seconds visible, seconds dark, and the fade at each end of the visible span. */
const DWELL_MIN = 9;
const DWELL_MAX = 24;
const DARK_MIN = 1.5;
const DARK_MAX = 7;
const FADE = 1.2;

/** A watcher arrives slowly and stays for the better part of a minute. */
const FAR_DWELL_MIN = 26;
const FAR_DWELL_MAX = 60;
const FAR_DARK_MIN = 7;
const FAR_DARK_MAX = 20;
const FAR_FADE = 3;

/** Seconds between blinks, and how long the shut frame is held. */
const BLINK_GAP_MIN = 2.2;
const BLINK_GAP_MAX = 7.5;
const BLINK_QUICK = 0.09;
const BLINK_SLOW = 0.22;
/** Chance a given blink is the slow, deliberate kind. */
const BLINK_SLOW_ODDS = 0.25;

/**
 * Watchers blink rarely and always slowly. A quick blink at that size is a
 * one-frame flicker that reads as a dropped frame; a long one reads as
 * something deciding whether to keep looking at you.
 */
const FAR_BLINK_GAP_MIN = 7;
const FAR_BLINK_GAP_MAX = 20;
const FAR_BLINK = 0.34;

/**
 * Gaze. The slit rides its own quad inside the lids, and where it points is what
 * turns a drawn eye into one that is looking at something.
 *
 * It moves in saccades, not sweeps. Real eyes snap between fixations in well
 * under a tenth of a second and then hold still, and easing the slit smoothly
 * from one side to the other instead reads as a doll's eye rolling -- the motion
 * has to be almost too fast to catch for the stillness on either side of it to
 * feel like attention.
 *
 * Because the sprites are billboarded, an eye is always square-on to the camera,
 * which makes the centre of its travel exactly the direction of the viewer. So
 * looking straight at you is free: it is the rest position. The eye spends most
 * of its time glancing elsewhere, and every so often settles dead centre and
 * holds, which is the beat that reads as being noticed. The pair of eyes making
 * up a distant watcher share one state, so both slits land together.
 */
const SACCADE_RATE = 24;
const GLANCE_MIN = 0.5;
const GLANCE_MAX = 2.2;
/** Odds a given fixation is straight down the lens, and how long that is held. */
const LOCK_ODDS = 0.35;
const LOCK_MIN = 1.6;
const LOCK_MAX = 4.5;

/** Drift around the shell, in radians per second. Barely perceptible by design. */
const DRIFT_MIN = 0.006;
const DRIFT_MAX = 0.028;
/** A watcher is all but nailed to the sky. */
const FAR_DRIFT_MIN = 0.0012;
const FAR_DRIFT_MAX = 0.005;

/** Peak brightness of an eye, before distance is taken out of it. */
const GAIN_MIN = 0.72;
const GAIN_MAX = 1.3;

/**
 * Aerial perspective, on the real distance from the camera rather than on which
 * band an eye belongs to.
 *
 * Brightness used to be a per-band constant, and that was wrong twice over: an
 * eye at the near shell's outer edge burned exactly as bright as one nearly
 * under the camera, so the swarm read flat, and then the level fell off a cliff
 * at the band boundary, so the two bands never sat in the same space. Ramping it
 * on distance fixes both at once, and makes the far band mostly a consequence of
 * being far rather than something asserted separately.
 *
 * The ramp is quadratic, which nods at how light actually falls off without the
 * brutality of true inverse-square -- that would take a watcher to a few percent
 * and lose it entirely. The floor is what stops the most distant eyes going to
 * literal black, since a shape that fades to nothing reads as a bug rather than
 * as distance.
 */
const HAZE_NEAR = 1.5;
const HAZE_FAR = 12;
const HAZE_FLOOR = 0.22;
/**
 * The colour distance leaves behind, reached at HAZE_FAR and lerped toward from
 * white. Pulling red down and leaving blue alone cools a far eye against the
 * warm-lit near ones, which buys depth for nothing -- the sprites are shared, so
 * the tint is the only channel left to say "further away" with.
 */
const HAZE_CAST = new THREE.Vector3(0.66, 0.84, 1);
const NO_CAST = new THREE.Vector3(1, 1, 1);

/**
 * The variants a watcher draws from. A dense crown of short spikes turns to
 * mush once the sprite is forty pixels across, so the far band sticks to the
 * cuts with few, long lashes, which keep a silhouette at any size.
 */
const FAR_VARIANTS = EYE_SPECS.reduce<number[]>((keep, spec, i) => {
  if (spec.crown <= 5 && spec.crownLen >= 0.19) keep.push(i);
  return keep;
}, []);

const TAU = Math.PI * 2;
const ROLL_AXIS = new THREE.Vector3(0, 0, 1);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = (min: number, max: number) => lerp(min, max, Math.random());

interface Eye {
  /** Spawn direction, and the axis it slowly turns about. */
  base: THREE.Vector3;
  axis: THREE.Vector3;
  drift: number;
  phase: number;
  dist: number;
  size: number;
  roll: number;
  variant: number;
  /** Peak brightness, and a slow flicker on top of it. */
  gain: number;
  flicker: number;
  flickerPhase: number;
  age: number;
  dwell: number;
  dark: number;
  /** Seconds until the next blink, and seconds left of the current one. */
  blinkIn: number;
  blinkLeft: number;
  /** Where the slit is and where it is heading, each in -1..1 of its travel. */
  gaze: THREE.Vector2;
  gazeTo: THREE.Vector2;
  /** Seconds left of the current fixation. */
  gazeHold: number;
  /** Far band: dim, cool, slow, and drawn as a pair. */
  far: boolean;
  /** Half the pair's spacing, in sprite widths. Zero for a lone eye. */
  gap: number;
  /** First instance slot this eye owns; a pair also owns the next one. */
  slot: number;
}

export interface Eyes {
  objects: THREE.Object3D[];
  sync(dt: number, camera: THREE.Camera, graphRadius: number): void;
  dispose(): void;
}

export function createEyes(): Eyes {
  // One layer pair per variant: open and shut are different textures, so they
  // cannot share a draw call. Sixteen calls of a few dozen quads each is far
  // cheaper than it sounds next to the graph itself, and it keeps the whole
  // thing on the plain instanced-billboard path the rest of the sky uses. Both
  // bands share these, so the far band costs no textures and no extra calls.
  const frames = EYE_SPECS.map((spec) => {
    const openTex = bakeEyeSprite(spec, false, TEX);
    const shutTex = bakeEyeSprite(spec, true, TEX);
    const build = (texture: THREE.CanvasTexture): BillboardLayer => {
      const layer = makeBillboardLayer(texture, TOTAL);
      // Behind the graph and its links, in front of the nebula and the stars.
      layer.mesh.renderOrder = -1;
      layer.mesh.instanceColor = new THREE.InstancedBufferAttribute(
        new Float32Array(TOTAL * 3),
        3,
      );
      layer.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      return layer;
    };
    return { open: build(openTex), shut: build(shutTex), textures: [openTex, shutTex] };
  });

  const layers = frames.flatMap((f) => [f.open, f.shut]);

  // One slit sprite serves all eight variants: the differences between their
  // slits are pure proportion, and proportion is a non-uniform scale on the
  // quad. So the whole gaze system costs exactly one texture and one draw call.
  const pupilTex = bakePupilSprite(256);
  const pupils = makeBillboardLayer(pupilTex, TOTAL);
  pupils.mesh.renderOrder = -1;
  pupils.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(TOTAL * 3), 3);
  pupils.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);

  /** Shell layers plus the slit layer -- everything that needs clearing each frame. */
  const drawn = [...layers, pupils];
  const placements = EYE_SPECS.map(pupilPlacement);

  const randomDirection = (out: THREE.Vector3) => {
    const u = Math.random() * 2 - 1;
    const th = Math.random() * TAU;
    const rr = Math.sqrt(Math.max(0, 1 - u * u));
    return out.set(rr * Math.cos(th), u, rr * Math.sin(th));
  };

  const respawn = (e: Eye) => {
    randomDirection(e.base);
    randomDirection(e.axis);
    e.phase = 0;
    e.flickerPhase = Math.random() * TAU;
    e.age = 0;
    e.blinkLeft = 0;

    if (e.far) {
      e.drift = pick(FAR_DRIFT_MIN, FAR_DRIFT_MAX) * (Math.random() < 0.5 ? -1 : 1);
      e.dist = pick(FAR_DIST_MIN, FAR_DIST_MAX);
      e.size = pick(FAR_SIZE_MIN, FAR_SIZE_MAX);
      e.roll = (Math.random() * 2 - 1) * FAR_ROLL;
      e.variant = FAR_VARIANTS[Math.floor(Math.random() * FAR_VARIANTS.length)] ?? 0;
      e.gap = EYE_SPECS[e.variant].halfWidth * pick(FAR_GAP_MIN, FAR_GAP_MAX);
      e.gain = pick(GAIN_MIN, GAIN_MAX);
      e.flicker = pick(0.15, 0.5);
      e.dwell = pick(FAR_DWELL_MIN, FAR_DWELL_MAX);
      e.dark = pick(FAR_DARK_MIN, FAR_DARK_MAX);
      e.blinkIn = pick(FAR_BLINK_GAP_MIN, FAR_BLINK_GAP_MAX);
      return;
    }

    e.drift = pick(DRIFT_MIN, DRIFT_MAX) * (Math.random() < 0.5 ? -1 : 1);
    e.dist = pick(DIST_MIN, DIST_MAX);
    // Biased small, so the big ones stay events rather than the average case.
    e.size = lerp(SIZE_MIN, SIZE_MAX, Math.random() ** 1.8);
    e.gap = 0;
    e.roll = (Math.random() * 2 - 1) * ROLL;
    e.variant = Math.min(EYE_SPECS.length - 1, Math.floor(Math.random() * EYE_SPECS.length));
    e.gain = pick(GAIN_MIN, GAIN_MAX);
    e.flicker = pick(0.4, 1.4);
    e.dwell = pick(DWELL_MIN, DWELL_MAX);
    e.dark = pick(DARK_MIN, DARK_MAX);
    e.blinkIn = pick(BLINK_GAP_MIN, BLINK_GAP_MAX);
  };

  const makeEye = (far: boolean, slot: number): Eye => {
    const e: Eye = {
      base: new THREE.Vector3(),
      axis: new THREE.Vector3(),
      drift: 0,
      phase: 0,
      dist: 3,
      size: 0.5,
      roll: 0,
      variant: 0,
      gain: 1,
      flicker: 1,
      flickerPhase: 0,
      age: 0,
      dwell: 1,
      dark: 1,
      blinkIn: 1,
      blinkLeft: 0,
      gaze: new THREE.Vector2(),
      gazeTo: new THREE.Vector2(),
      gazeHold: 0,
      far,
      gap: 0,
      slot,
    };
    respawn(e);
    // Start mid-cycle, so the first frame opens on a sky that already has eyes
    // in it at every stage rather than the whole crowd fading up in unison.
    e.age = Math.random() * (e.dwell + e.dark);
    e.phase = Math.random() * TAU;
    return e;
  };

  const eyes: Eye[] = [
    ...Array.from({ length: NEAR_COUNT }, (_, i) => makeEye(false, i)),
    ...Array.from({ length: WATCHERS }, (_, i) => makeEye(true, NEAR_COUNT + i * 2)),
  ];

  const dir = new THREE.Vector3();
  const pos = new THREE.Vector3();
  const right = new THREE.Vector3();
  const camPos = new THREE.Vector3();
  const cast = new THREE.Vector3();
  const up = new THREE.Vector3();
  const centre = new THREE.Vector3();
  const slitPos = new THREE.Vector3();
  const slitScale = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const facing = new THREE.Quaternion();
  const roll = new THREE.Quaternion();
  const orient = new THREE.Quaternion();
  const matrix = new THREE.Matrix4();
  const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  const tint = new THREE.Color();

  const sync = (dt: number, camera: THREE.Camera, graphRadius: number) => {
    camera.getWorldQuaternion(facing);
    camera.getWorldPosition(camPos);
    // Both shells are quoted in spreads, so the swarm keeps crowding the volume
    // the camera flies through however far out the viewer dollies. Distance and
    // sprite size share the scale, so apparent size does not change with it.
    const radius = skySpread(camera, graphRadius);

    // Every slot is cleared first and only the live ones written back. An eye
    // changes variant when it respawns, which moves it between layers, so a slot
    // left alone would keep drawing the eye that used to own it.
    for (const layer of drawn) {
      for (let i = 0; i < TOTAL; i++) layer.mesh.setMatrixAt(i, hidden);
    }

    for (const e of eyes) {
      e.age += dt;
      if (e.age >= e.dwell + e.dark) respawn(e);

      // Blinks run whether or not the eye is up; one caught mid-fade is fine.
      e.blinkIn -= dt;
      if (e.blinkLeft > 0) e.blinkLeft -= dt;
      else if (e.blinkIn <= 0) {
        if (e.far) {
          e.blinkLeft = FAR_BLINK;
          e.blinkIn = pick(FAR_BLINK_GAP_MIN, FAR_BLINK_GAP_MAX);
        } else {
          e.blinkLeft = Math.random() < BLINK_SLOW_ODDS ? BLINK_SLOW : BLINK_QUICK;
          e.blinkIn = pick(BLINK_GAP_MIN, BLINK_GAP_MAX);
        }
      }

      // Fixate, then snap. The hold is the long part; the move between holds is
      // near-instant, which is what sells it as attention rather than drift.
      e.gazeHold -= dt;
      if (e.gazeHold <= 0) {
        if (Math.random() < LOCK_ODDS) {
          e.gazeTo.set(0, 0);
          e.gazeHold = pick(LOCK_MIN, LOCK_MAX);
        } else {
          // Uniform over the disc rather than over the square, so the corners of
          // the travel box are not favoured.
          const a = Math.random() * TAU;
          const r = Math.sqrt(Math.random());
          e.gazeTo.set(Math.cos(a) * r, Math.sin(a) * r);
          e.gazeHold = pick(GLANCE_MIN, GLANCE_MAX);
        }
      }
      // Exponential approach rather than a fixed step, so the snap takes the
      // same wall-clock time whatever the frame rate is doing.
      e.gaze.lerp(e.gazeTo, 1 - Math.exp(-SACCADE_RATE * dt));

      const fadeSpan = e.far ? FAR_FADE : FADE;
      const k = Math.max(0, Math.min(1, e.age / fadeSpan, (e.dwell - e.age) / fadeSpan));
      if (k <= 0) continue;
      const fade = k * k * (3 - 2 * k);

      e.phase += e.drift * dt;
      e.flickerPhase += e.flicker * dt;

      dir.copy(e.base).applyAxisAngle(e.axis, e.phase);
      pos.copy(dir).multiplyScalar(radius * e.dist);

      // A little smaller while faint, so an eye grows into being rather than
      // just brightening in place.
      const sizeWorld = radius * e.size * (0.86 + 0.14 * fade);
      scale.setScalar(sizeWorld);
      roll.setFromAxisAngle(ROLL_AXIS, e.roll);
      // Roll is applied after the camera's own rotation, so it tilts the eye in
      // screen space rather than swinging it around a world axis.
      orient.copy(facing).multiply(roll);

      const layer = e.blinkLeft > 0 ? frames[e.variant].shut : frames[e.variant].open;
      // Measured to the camera, not to the origin, so an eye on the near side of
      // its own shell is genuinely brighter than one on the far side of the same
      // shell -- which is most of what makes the swarm read as a volume rather
      // than as a sphere of decals.
      const away = Math.min(
        1,
        Math.max(0, (pos.distanceTo(camPos) / radius - HAZE_NEAR) / (HAZE_FAR - HAZE_NEAR)),
      );
      const haze = HAZE_FLOOR + (1 - HAZE_FLOOR) * (1 - away) ** 2;
      const level = fade * e.gain * haze * (0.86 + 0.14 * Math.sin(e.flickerPhase));
      // Additive blending has no per-instance opacity, so both the fade and the
      // haze ride in the colour -- the same trick the nebula clouds use for
      // their brightness.
      cast.copy(NO_CAST).lerp(HAZE_CAST, away);
      tint.setRGB(level * cast.x, level * cast.y, level * cast.z);

      // Both taken from the rolled billboard basis rather than from world axes,
      // so a pair stays level with itself and a slit tracks sideways across the
      // eye as drawn, whatever the camera has been doing.
      right.set(1, 0, 0).applyQuaternion(orient);
      up.set(0, 1, 0).applyQuaternion(orient);
      const place = placements[e.variant];

      // A lone eye is written as a pair of one, so the slit placement below has
      // a single path to go wrong in rather than two.
      const sides = e.gap > 0 ? 2 : 1;
      for (let side = 0; side < sides; side++) {
        centre.copy(pos);
        if (e.gap > 0) centre.addScaledVector(right, (side * 2 - 1) * e.gap * sizeWorld);
        const slot = e.slot + side;

        matrix.compose(centre, orient, scale);
        layer.mesh.setMatrixAt(slot, matrix);
        layer.mesh.setColorAt(slot, tint);

        // Nothing to show through a shut lid; the closed frame draws no slit of
        // its own either, so leaving this one hidden closes the eye completely.
        if (e.blinkLeft > 0) continue;

        // offsetY carries the eye's own centre, which sits below the sprite's.
        slitPos
          .copy(centre)
          .addScaledVector(right, e.gaze.x * place.rangeX * sizeWorld)
          .addScaledVector(up, (place.offsetY + e.gaze.y * place.rangeY) * sizeWorld);
        slitScale.set(place.scaleX * sizeWorld, place.scaleY * sizeWorld, 1);
        matrix.compose(slitPos, orient, slitScale);
        pupils.mesh.setMatrixAt(slot, matrix);
        // Same tint as its eye, so a slit dims and cools with distance in step
        // with the lids around it instead of floating free of them.
        pupils.mesh.setColorAt(slot, tint);
      }
    }

    for (const layer of drawn) {
      layer.mesh.instanceMatrix.needsUpdate = true;
      if (layer.mesh.instanceColor) layer.mesh.instanceColor.needsUpdate = true;
    }
  };

  return {
    objects: drawn.map((l) => l.mesh),
    sync,
    dispose() {
      for (const layer of drawn) layer.dispose();
      for (const f of frames) for (const t of f.textures) t.dispose();
      pupilTex.dispose();
    },
  };
}
