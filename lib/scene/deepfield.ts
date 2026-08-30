/**
 * The cosmic web: galaxy clusters strung along filaments, with voids between.
 *
 * This is what the universe actually looks like at the largest scale — matter
 * collapsed onto a foam of sheets and threads, with clusters at the nodes where
 * threads meet — and it is the one structure that still reads as *structure*
 * when everything in it is a single pixel. A uniform scatter of distant
 * galaxies would just be more starfield.
 *
 * It lives from 80 graph radii out, beyond where the near sky can reach once
 * skySpread has capped, and fades in with viewing distance so it costs nothing
 * and shows nothing while the viewer is doing the thing this app is for. The
 * reward for pulling back is new structure rather than the same sky rescaled.
 *
 * Positions are in graph radii and scaled to world in sync(), like every other
 * sky layer — but unlike the near sky this one is anchored to the origin rather
 * than chasing the camera, so pulling back genuinely carries the viewer out
 * among the clusters instead of dragging them along.
 *
 * The web drifts. Clusters wander on slow Lissajous paths and the whole thing
 * turns on its own axis, so the far sky is alive rather than painted on. What
 * makes that affordable, and what makes it hold together, is described at
 * `deltas` below: every galaxy carries the identity of the one or two clusters
 * it belongs to, and rides them, so a filament stretches between its endpoints
 * instead of tearing off them.
 */

import * as THREE from "three";
import { smoothstep, viewRadii } from "./galactic";
import { makeBillboardLayer, makeRadialTexture, type BillboardLayer } from "./textures";
import { bakeGalaxyTexture } from "./nebula-texture";

/** Shell the web occupies, in graph radii. The near sky's outermost shell is
 *  its belt at 18 spreads, which tops out at 54 radii, so 80 leaves a gap. */
const INNER = 80;
const OUTER = 600;

const CLUSTER_COUNT = [26, 44] as const;
/** Galaxies gravitationally bound to one cluster. */
const CLUSTER_MEMBERS = [160, 380] as const;
/** Threads each cluster reaches out along. Two is what turns a set of isolated
 *  bars into something that reads as a connected web. */
const THREADS_PER_CLUSTER = 2;
/** Galaxies strung along a thread between two clusters. */
const FILAMENT_MEMBERS = [70, 150] as const;
/** Galaxies belonging to nothing, thinly filling the voids. Without these the
 *  web reads as floating clumps rather than as a structure in something. */
const FIELD_MEMBERS = 2600;
/** Cluster members promoted to sprites with visible spiral structure. */
const RESOLVED_PER_CLUSTER = 4;
/** Distinct spirals baked for those. Each costs a draw call. */
const RESOLVED_VARIANTS = 3;

/**
 * Fade window, in graph radii. Nothing is drawn or moved at all below the near
 * edge — the layer is switched off, not merely transparent, so neither its draw
 * calls nor its per-frame position rewrite cost anything during ordinary use.
 * The rig frames the graph from about 2.55 radii out, so that is where the
 * viewer spends nearly all of their time.
 */
const FADE = [12, 60] as const;

/** Point size as a fraction of the graph radius. At 100 radii out this puts a
 *  galaxy at roughly three pixels; the ones at 600 are correctly sub-pixel. */
const MEMBER_SIZE_RATIO = 0.36;

/** Cluster wander, as a multiple of the cluster's own radius. Large, because
 *  motion that is small against the thing moving is motion nobody can see. */
const WANDER_AMP = [0.6, 1.6] as const;
/** Radians per second on each axis of the wander. Slow enough that the web
 *  reads as drifting rather than as vibrating. */
const WANDER_RATE = [0.012, 0.045] as const;
/** Rotation of the web as a whole, in radians per second. */
const WEB_SPIN = 0.006;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const randIn = ([lo, hi]: readonly [number, number]) =>
  Math.round(lerp(lo, hi, Math.random()));
const randBetween = ([lo, hi]: readonly [number, number]) => lerp(lo, hi, Math.random());

/** Roughly normal, via the central limit theorem. Cheaper than Box-Muller. */
function gaussian() {
  return (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
}

function randomDirection(out: THREE.Vector3) {
  const u = Math.random() * 2 - 1;
  const th = Math.random() * Math.PI * 2;
  const rr = Math.sqrt(Math.max(0, 1 - u * u));
  return out.set(rr * Math.cos(th), u, rr * Math.sin(th));
}

interface Cluster {
  /** Where it sits with the wander at zero. */
  home: THREE.Vector3;
  /** Own radius, as a fraction of its distance, so apparent size holds up. */
  radius: number;
  /** 0..1 by distance through the shell; drives redshift and dimming. */
  depth: number;
  amp: number;
  /** Per-axis angular rate and phase, so no two clusters trace the same path. */
  rate: THREE.Vector3;
  phase: THREE.Vector3;
}

export interface DeepField {
  objects: THREE.Object3D[];
  sync(camera: THREE.Camera, graphRadius: number, dt: number): void;
  dispose(): void;
}

export function createDeepField(): DeepField {
  const group = new THREE.Group();
  const dir = new THREE.Vector3();
  const scratch = new THREE.Vector3();

  // --- cluster centres ----------------------------------------------------

  const clusters: Cluster[] = Array.from({ length: randIn(CLUSTER_COUNT) }, () => {
    // Cube root, because volume grows as the cube of radius: sampling the
    // radius uniformly would crowd every cluster onto the inner shell.
    const t = Math.cbrt(Math.random());
    const dist = lerp(INNER, OUTER, t);
    const radius = dist * lerp(0.05, 0.12, Math.random());
    return {
      home: randomDirection(new THREE.Vector3()).multiplyScalar(dist),
      radius,
      depth: t,
      amp: radius * randBetween(WANDER_AMP),
      rate: new THREE.Vector3(
        randBetween(WANDER_RATE),
        randBetween(WANDER_RATE),
        randBetween(WANDER_RATE),
      ),
      phase: new THREE.Vector3(
        Math.random() * Math.PI * 2,
        Math.random() * Math.PI * 2,
        Math.random() * Math.PI * 2,
      ),
    };
  });

  // Each cluster reaches for its two nearest neighbours. Pairs are deduplicated,
  // so a mutual nearest pair gets one thread rather than two stacked on each
  // other; the result is a connected web rather than a set of isolated bars.
  const threads: [number, number][] = [];
  const linked = new Set<number>();
  const order: number[] = clusters.map((_, i) => i);
  for (let i = 0; i < clusters.length; i++) {
    order.sort(
      (a, b) =>
        clusters[i].home.distanceToSquared(clusters[a].home) -
        clusters[i].home.distanceToSquared(clusters[b].home),
    );
    let taken = 0;
    for (const j of order) {
      if (j === i) continue;
      if (taken >= THREADS_PER_CLUSTER) break;
      taken++;
      const key = i < j ? i * clusters.length + j : j * clusters.length + i;
      if (linked.has(key)) continue;
      linked.add(key);
      threads.push([i, j]);
    }
  }

  // --- the galaxies themselves -------------------------------------------

  // Allocated against the upper bound of each range, not against a fresh draw
  // from it: every cluster and thread rolls its own count below, so a single
  // sample here would under-allocate whenever those rolled higher, and the
  // overflow would be swallowed silently by the typed array.
  const capacity =
    clusters.length * CLUSTER_MEMBERS[1] +
    threads.length * FILAMENT_MEMBERS[1] +
    FIELD_MEMBERS;

  /** Position with every cluster's wander at zero. Never rewritten. */
  const home = new Float32Array(capacity * 3);
  /** What is handed to the GPU: home plus the clusters' current offsets. */
  const positions = new Float32Array(capacity * 3);
  const colors = new Float32Array(capacity * 3);
  /**
   * The two clusters a galaxy rides, and how far between them it sits. A
   * cluster member names its own cluster twice; a filament galaxy names the
   * pair at its ends and blends, which is what keeps a thread attached as its
   * endpoints wander apart. Void galaxies name the null cluster, whose offset
   * is permanently zero — a sentinel rather than a branch, so the per-frame
   * loop over tens of thousands of points stays straight-line.
   */
  const linkA = new Int32Array(capacity);
  const linkB = new Int32Array(capacity);
  const blend = new Float32Array(capacity);
  const NULL_CLUSTER = clusters.length;
  const deltas = new Float32Array((clusters.length + 1) * 3);

  const colour = new THREE.Color();
  let written = 0;

  /**
   * Distance reddens and dims: partly real redshift, mostly that it is the
   * cheapest cue the eye reads as depth when everything is a single pixel.
   */
  const place = (v: THREE.Vector3, depth: number, gain: number, a: number, b: number, w: number) => {
    v.toArray(home, written * 3);
    const light = lerp(0.55, 0.16, depth) * gain;
    colour.setHSL(lerp(0.58, 0.06, depth ** 1.5), lerp(0.25, 0.5, depth), Math.min(0.85, light));
    colour.toArray(colors, written * 3);
    linkA[written] = a;
    linkB[written] = b;
    blend[written] = w;
    written++;
  };

  clusters.forEach((cluster, ci) => {
    const members = randIn(CLUSTER_MEMBERS);
    for (let i = 0; i < members; i++) {
      // Gaussian rather than uniform: a cluster has a dense core that thins
      // outward, and a flat disc of members would read as a bubble.
      scratch
        .copy(randomDirection(dir))
        .multiplyScalar(Math.abs(gaussian()) * cluster.radius)
        .add(cluster.home);
      place(scratch, cluster.depth, lerp(0.7, 1.25, Math.random()), ci, ci, 0);
    }
  });

  for (const [ai, bi] of threads) {
    const a = clusters[ai];
    const b = clusters[bi];
    const members = randIn(FILAMENT_MEMBERS);
    const length = a.home.distanceTo(b.home);
    // Threads are thin against their own length; that ratio is what makes them
    // read as threads rather than as another elongated cluster.
    const jitter = length * 0.035;
    for (let i = 0; i < members; i++) {
      const t = Math.random();
      // Thinner in the middle, where the matter has already drained into the
      // clusters at either end.
      if (Math.random() > 0.35 + 0.65 * Math.abs(t - 0.5) * 2) continue;
      scratch.lerpVectors(a.home, b.home, t);
      scratch.addScaledVector(randomDirection(dir), Math.abs(gaussian()) * jitter);
      place(scratch, lerp(a.depth, b.depth, t), lerp(0.5, 0.9, Math.random()), ai, bi, t);
    }
  }

  for (let i = 0; i < FIELD_MEMBERS; i++) {
    const t = Math.cbrt(Math.random());
    scratch.copy(randomDirection(dir)).multiplyScalar(lerp(INNER, OUTER, t));
    place(scratch, t, lerp(0.3, 0.7, Math.random()), NULL_CLUSTER, NULL_CLUSTER, 0);
  }

  // The filament loop skips some of its budget, so the buffers are trimmed to
  // what was actually written rather than left with a tail of galaxies sitting
  // at the origin — which would otherwise draw as a knot inside the graph.
  const livePositions = positions.subarray(0, written * 3);
  const memberGeometry = new THREE.BufferGeometry();
  const positionAttr = new THREE.BufferAttribute(livePositions, 3).setUsage(
    THREE.DynamicDrawUsage,
  );
  memberGeometry.setAttribute("position", positionAttr);
  memberGeometry.setAttribute(
    "color",
    new THREE.BufferAttribute(colors.subarray(0, written * 3), 3),
  );

  const memberTexture = makeRadialTexture(
    [
      [0, "rgba(255,255,255,1)"],
      [0.4, "rgba(235,228,225,0.5)"],
      [1, "rgba(210,190,190,0)"],
    ],
    64,
  );
  const memberMaterial = new THREE.PointsMaterial({
    map: memberTexture,
    size: MEMBER_SIZE_RATIO,
    vertexColors: true,
    sizeAttenuation: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    fog: false,
  });
  const members = new THREE.Points(memberGeometry, memberMaterial);
  members.frustumCulled = false;
  members.renderOrder = -4;
  group.add(members);

  // --- intracluster glow --------------------------------------------------

  const haloTexture = makeRadialTexture(
    [
      [0, "rgba(228, 224, 240, 0.30)"],
      [0.28, "rgba(190, 180, 215, 0.15)"],
      [0.62, "rgba(140, 125, 175, 0.05)"],
      [1, "rgba(100, 90, 140, 0)"],
    ],
    256,
  );
  const HALO_OPACITY = 0.75;
  const halos: BillboardLayer = makeBillboardLayer(haloTexture, clusters.length, HALO_OPACITY);
  halos.mesh.renderOrder = -5;
  group.add(halos.mesh);

  // --- the few that resolve into spirals ----------------------------------

  interface Resolved {
    cluster: number;
    /** Offset from its cluster's home, so it rides the same wander. */
    offset: THREE.Vector3;
    scale: number;
    incline: number;
    quaternion: THREE.Quaternion;
    tint: THREE.Color;
  }

  const resolved: Resolved[] = [];
  clusters.forEach((cluster, ci) => {
    for (let i = 0; i < RESOLVED_PER_CLUSTER; i++) {
      resolved.push({
        cluster: ci,
        offset: randomDirection(new THREE.Vector3()).multiplyScalar(
          Math.abs(gaussian()) * cluster.radius * 0.7,
        ),
        scale: cluster.radius * lerp(0.16, 0.42, Math.random() ** 1.5),
        // Floored above zero: a disc taken to near edge-on collapses into a
        // bright hairline that reads as an artefact rather than as a galaxy.
        incline: lerp(0.3, 1, Math.random() ** 1.4),
        quaternion: new THREE.Quaternion().setFromEuler(
          new THREE.Euler(
            Math.random() * Math.PI,
            Math.random() * Math.PI,
            Math.random() * Math.PI,
          ),
        ),
        tint: new THREE.Color()
          .setHSL(lerp(0.58, 0.06, cluster.depth ** 1.5), 0.35, 0.6)
          .multiplyScalar(lerp(0.4, 0.85, Math.random())),
      });
    }
  });

  const SPIRAL_OPACITY = 0.85;
  const resolvedBuckets: Resolved[][] = Array.from({ length: RESOLVED_VARIANTS }, () => []);
  resolved.forEach((r, i) => resolvedBuckets[i % RESOLVED_VARIANTS].push(r));

  const spirals = resolvedBuckets.map((bucket) => {
    const texture = bakeGalaxyTexture(Math.floor(Math.random() * 0x7fffffff));
    const layer: BillboardLayer = makeBillboardLayer(texture, bucket.length, SPIRAL_OPACITY);
    layer.mesh.renderOrder = -4;
    layer.mesh.instanceColor = new THREE.InstancedBufferAttribute(
      new Float32Array(bucket.length * 3),
      3,
    );
    bucket.forEach((r, i) => layer.mesh.setColorAt(i, r.tint));
    layer.mesh.instanceColor.needsUpdate = true;
    group.add(layer.mesh);
    return { texture, layer, seeds: bucket };
  });

  const dummy = new THREE.Object3D();
  const webAxis = randomDirection(new THREE.Vector3());
  let time = 0;

  const sync = (camera: THREE.Camera, graphRadius: number, dt: number) => {
    const fade = smoothstep(FADE[0], FADE[1], viewRadii(camera, graphRadius));
    // Switched off outright below the fade window. The early return also skips
    // the position rewrite below, which is the only per-frame cost here that
    // scales with the size of the web.
    group.visible = fade > 0.001;
    if (!group.visible) return;

    time += dt;
    const spread = Math.max(graphRadius, 1);
    group.scale.setScalar(spread);
    group.quaternion.setFromAxisAngle(webAxis, time * WEB_SPIN);
    // PointsMaterial.size is in world units and ignores object scale, so it
    // has to be scaled by hand or the whole web is sub-pixel.
    memberMaterial.size = MEMBER_SIZE_RATIO * spread;
    memberMaterial.opacity = fade;
    halos.material.opacity = HALO_OPACITY * fade;

    // Each cluster's current offset from home. The null cluster's three slots
    // are never written and stay zero, which is what pins the void galaxies.
    for (let i = 0; i < clusters.length; i++) {
      const c = clusters[i];
      deltas[i * 3] = Math.sin(time * c.rate.x + c.phase.x) * c.amp;
      deltas[i * 3 + 1] = Math.sin(time * c.rate.y + c.phase.y) * c.amp;
      deltas[i * 3 + 2] = Math.sin(time * c.rate.z + c.phase.z) * c.amp;
    }

    for (let p = 0; p < written; p++) {
      const a = linkA[p] * 3;
      const b = linkB[p] * 3;
      const w = blend[p];
      const i = p * 3;
      positions[i] = home[i] + deltas[a] + (deltas[b] - deltas[a]) * w;
      positions[i + 1] = home[i + 1] + deltas[a + 1] + (deltas[b + 1] - deltas[a + 1]) * w;
      positions[i + 2] = home[i + 2] + deltas[a + 2] + (deltas[b + 2] - deltas[a + 2]) * w;
    }
    positionAttr.needsUpdate = true;

    for (let i = 0; i < clusters.length; i++) {
      const cluster = clusters[i];
      dummy.position.set(
        cluster.home.x + deltas[i * 3],
        cluster.home.y + deltas[i * 3 + 1],
        cluster.home.z + deltas[i * 3 + 2],
      );
      dummy.quaternion.copy(camera.quaternion);
      dummy.scale.setScalar(cluster.radius * 2.6);
      dummy.updateMatrix();
      halos.mesh.setMatrixAt(i, dummy.matrix);
    }
    halos.mesh.instanceMatrix.needsUpdate = true;

    for (const s of spirals) {
      s.layer.material.opacity = SPIRAL_OPACITY * fade;
      for (let i = 0; i < s.seeds.length; i++) {
        const r = s.seeds[i];
        const c = r.cluster * 3;
        dummy.position.set(
          clusters[r.cluster].home.x + deltas[c] + r.offset.x,
          clusters[r.cluster].home.y + deltas[c + 1] + r.offset.y,
          clusters[r.cluster].home.z + deltas[c + 2] + r.offset.z,
        );
        // Fixed inclination rather than facing the camera: a disc that swung
        // to follow the viewer reads as a sticker on the screen.
        dummy.quaternion.copy(r.quaternion);
        dummy.scale.set(r.scale, r.scale * r.incline, 1);
        dummy.updateMatrix();
        s.layer.mesh.setMatrixAt(i, dummy.matrix);
      }
      s.layer.mesh.instanceMatrix.needsUpdate = true;
    }
  };

  return {
    objects: [group],
    sync,
    dispose() {
      memberGeometry.dispose();
      memberMaterial.dispose();
      memberTexture.dispose();
      halos.dispose();
      haloTexture.dispose();
      for (const s of spirals) {
        s.layer.dispose();
        s.texture.dispose();
      }
    },
  };
}
