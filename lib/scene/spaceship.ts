/**
 * A small craft making slow passes around the graph, with lit engines and a
 * fading exhaust trail.
 *
 * The hull is built from primitives rather than loaded from a model: a GLTF
 * would mean an asset to ship, a loader, an async path through a scene that is
 * otherwise synchronous, and a licence to track — all for something that is a
 * few dozen pixels across.
 */

import * as THREE from "three";
import { makeRadialTexture } from "./textures";

/** Orbit radius and speed, in graph radii and radians per second. */
const ORBIT = 1.85;
const SPEED = 0.075;
/** Hull length, in graph radii. */
const SIZE = 0.05;
/** Exhaust trail samples. */
const TRAIL = 42;
/** Seconds between trail samples. */
const TRAIL_STEP = 0.045;
/**
 * How strongly the hull reads the scene environment. Well under 1 because the
 * captured sky is genuinely HDR — it takes in the additive, deliberately
 * un-tonemapped glow layers — so a straight 1 blows the craft to white.
 */
const ENV_REFLECT = 0.7;

/** Trail point size, in graph radii. */
const TRAIL_SIZE = 0.03;
/** Reach of the engine light, in hull lengths. */
const ENGINE_RANGE = 4;
/** Engine light brightness, as irradiance at one hull length. */
const ENGINE_LIGHT = 7;

export interface Spaceship {
  objects: THREE.Object3D[];
  sync(dt: number, graphRadius: number): void;
  dispose(): void;
}

export function createSpaceship(): Spaceship {
  const group = new THREE.Group();
  const hull = new THREE.Group();
  group.add(hull);

  // --- hull ---------------------------------------------------------------

  const bodyGeometry = new THREE.ConeGeometry(0.22, 1, 6);
  // Cones point up the Y axis; the craft flies down -Z, so lie it forward.
  bodyGeometry.rotateX(-Math.PI / 2);
  const bodyMaterial = new THREE.MeshStandardMaterial({
    color: 0x8f9bbd,
    roughness: 0.45,
    metalness: 0.7,
    emissive: new THREE.Color(0x1b2b55),
    emissiveIntensity: 0.6,
    // The craft is the only thing here meant to reflect its surroundings, so
    // it is the only thing that opts in. See buildEnvironment in graph-view.
    envMapIntensity: ENV_REFLECT,
  });
  const body = new THREE.Mesh(bodyGeometry, bodyMaterial);
  hull.add(body);

  const wingGeometry = new THREE.BoxGeometry(1.15, 0.035, 0.3);
  const wingMaterial = new THREE.MeshStandardMaterial({
    color: 0x6b779c,
    roughness: 0.5,
    metalness: 0.6,
    // The wings are the reason this exists: metallic, and the one part of the
    // craft with no emissive to fall back on, so with nothing to reflect they
    // were a flat black bar.
    envMapIntensity: ENV_REFLECT,
  });
  const wing = new THREE.Mesh(wingGeometry, wingMaterial);
  wing.position.z = 0.12;
  hull.add(wing);

  // --- engine glow --------------------------------------------------------

  const glowTexture = makeRadialTexture(
    [
      [0, "rgba(255,255,255,1)"],
      [0.3, "rgba(150,205,255,0.7)"],
      [1, "rgba(70,140,255,0)"],
    ],
    64,
  );
  const glowMaterial = new THREE.SpriteMaterial({
    map: glowTexture,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    fog: false,
  });
  const glow = new THREE.Sprite(glowMaterial);
  glow.scale.setScalar(0.85);
  glow.position.z = 0.55;
  hull.add(glow);

  // The sprite is additive and lights nothing, so on its own the exhaust
  // reads as a decal sitting behind an unrelated hull. A short-range light at
  // the nozzle puts the falloff onto the hull itself, which is what makes a
  // craft read as self-lit against a dark field. Range is tight enough that it
  // never reaches the graph, so it costs one shader recompile and nothing per
  // frame. Lifted off the axis because the wing faces are +/-Y: a light sitting
  // dead on the centreline would graze them and leave them unlit.
  const engineLight = new THREE.PointLight(0x8ec8ff, 0, 0, 2);
  engineLight.position.set(0, 0.1, 0.52);
  hull.add(engineLight);

  // --- exhaust trail ------------------------------------------------------

  const trailPositions = new Float32Array(TRAIL * 3);
  const trailColors = new Float32Array(TRAIL * 3);
  const trailGeometry = new THREE.BufferGeometry();
  trailGeometry.setAttribute(
    "position",
    new THREE.BufferAttribute(trailPositions, 3).setUsage(THREE.DynamicDrawUsage),
  );
  trailGeometry.setAttribute(
    "color",
    new THREE.BufferAttribute(trailColors, 3).setUsage(THREE.DynamicDrawUsage),
  );
  const trailMaterial = new THREE.PointsMaterial({
    map: glowTexture,
    size: TRAIL_SIZE,
    vertexColors: true,
    sizeAttenuation: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    fog: false,
  });
  const trail = new THREE.Points(trailGeometry, trailMaterial);
  trail.frustumCulled = false;
  group.add(trail);

  // --- flight -------------------------------------------------------------

  const pos = new THREE.Vector3();
  const next = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  /** Ring buffer of past positions, in graph radii. */
  const history = new Float32Array(TRAIL * 3);
  let historyLen = 0;
  let sinceSample = 0;
  let elapsed = Math.random() * 50;

  /** A tilted, slightly wobbling circuit, so passes are never identical. */
  const orbitAt = (t: number, out: THREE.Vector3) => {
    const a = t * SPEED;
    const r = ORBIT * (1 + 0.14 * Math.sin(a * 0.7));
    return out.set(
      Math.cos(a) * r,
      Math.sin(a * 1.3) * ORBIT * 0.38,
      Math.sin(a) * r,
    );
  };

  const sync = (dt: number, graphRadius: number) => {
    elapsed += dt;
    const scale = Math.max(graphRadius, 1);
    // Point size is in world units and ignores object scale — set it directly.
    trailMaterial.size = TRAIL_SIZE * scale;
    // A PointLight reads distance and intensity in world units, so neither one
    // inherits the hull scale the way the light position does. With decay 2 the
    // irradiance falls as 1/d², so intensity has to track the square of the hull
    // length for the craft to be lit identically at any graph size.
    const hullLength = SIZE * scale;
    engineLight.distance = ENGINE_RANGE * hullLength;
    engineLight.intensity = ENGINE_LIGHT * hullLength * hullLength;

    orbitAt(elapsed, pos);
    // Aim at where it will be shortly, rather than differentiating the path.
    orbitAt(elapsed + 0.35, next);

    hull.position.copy(pos).multiplyScalar(scale);
    hull.scale.setScalar(SIZE * scale);
    hull.up.copy(up);
    hull.lookAt(next.multiplyScalar(scale));
    // lookAt points -Z at the target, which is the direction the hull was built
    // to fly, so no extra correction is needed here.

    sinceSample += dt;
    if (sinceSample >= TRAIL_STEP) {
      sinceSample = 0;
      // Shift the ring buffer back one slot and drop the newest sample in front.
      for (let i = Math.min(historyLen, TRAIL - 1); i > 0; i--) {
        history[i * 3] = history[(i - 1) * 3];
        history[i * 3 + 1] = history[(i - 1) * 3 + 1];
        history[i * 3 + 2] = history[(i - 1) * 3 + 2];
      }
      history[0] = pos.x;
      history[1] = pos.y;
      history[2] = pos.z;
      if (historyLen < TRAIL) historyLen++;
    }

    for (let i = 0; i < TRAIL; i++) {
      const o = i * 3;
      if (i < historyLen) {
        trailPositions[o] = history[o] * scale;
        trailPositions[o + 1] = history[o + 1] * scale;
        trailPositions[o + 2] = history[o + 2] * scale;
        const fade = (1 - i / TRAIL) ** 2 * 0.8;
        trailColors[o] = fade * 0.45;
        trailColors[o + 1] = fade * 0.75;
        trailColors[o + 2] = fade;
      } else {
        trailColors[o] = trailColors[o + 1] = trailColors[o + 2] = 0;
      }
    }
    trailGeometry.getAttribute("position").needsUpdate = true;
    trailGeometry.getAttribute("color").needsUpdate = true;
  };

  return {
    objects: [group],
    sync,
    dispose() {
      bodyGeometry.dispose();
      bodyMaterial.dispose();
      wingGeometry.dispose();
      wingMaterial.dispose();
      glowMaterial.dispose();
      glowTexture.dispose();
      trailGeometry.dispose();
      trailMaterial.dispose();
    },
  };
}
