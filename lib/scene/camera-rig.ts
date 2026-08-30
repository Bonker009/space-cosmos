/**
 * Camera behaviour: a slow auto-orbit that yields to the viewer, and framing
 * that keeps the drifting graph in view — but only until the viewer takes the
 * camera. After that it is theirs: nothing drags the view back to the whole
 * cluster again, so the graph can be pulled apart and explored from inside.
 * Double-clicking empty space hands the camera back and re-frames.
 */

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { GraphNode } from "@/lib/graph";

/** Slack around the bounding sphere once the camera has framed it. */
const FIT_MARGIN = 1.18;
/** Per-frame easing toward the fit target, so reframing glides. */
const FIT_EASE = 0.05;
/** Idle delay before the camera picks the auto-orbit back up. */
const ORBIT_RESUME_MS = 2600;
/**
 * Far plane headroom past the camera, in graph radii. Must clear the outermost
 * thing in the scene, which is no longer the near sky: the deep field's cosmic
 * web runs out to 600 radii from the origin, and unlike the near sky it does
 * not chase the camera, so at any dolly distance it can be that much further
 * away again. At 32 — enough for the Milky Way belt alone — the entire web sat
 * behind the far plane and never drew.
 */
const FAR_RADII = 700;

export interface CameraRig {
  controls: OrbitControls;
  /** Bounding radius measured on the last fit; drives fog and the nebula. */
  graphRadius: number;
  /** False once the viewer has taken the camera; no framing runs while false. */
  auto: boolean;
  /** Re-frame and advance the controls. `dt` is in seconds. */
  update(nodes: GraphNode[], dt: number): void;
  /** Give the camera back to the rig and let it frame the graph again. */
  reframe(): void;
  /** Suspend the auto-orbit while a node is being dragged. */
  suspendOrbit(): void;
  resumeOrbitSoon(): void;
  dispose(): void;
}

export function createCameraRig(
  camera: THREE.PerspectiveCamera,
  domElement: HTMLElement,
  reduceMotion: boolean,
): CameraRig {
  const controls = new OrbitControls(camera, domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.rotateSpeed = 0.55;
  // Both are the viewer's now. The dolly used to be routed through a zoom ratio
  // against the fitted distance, because the fit would otherwise undo it every
  // frame; with framing switched off on first touch there is nothing to fight.
  controls.enableZoom = true;
  controls.zoomSpeed = 0.85;
  // The dolly is unbounded: the viewer can sit inside a single node or pull
  // back until the whole sky is a speck. What used to make limits necessary was
  // the frustum, not the controls — update() now tracks the near and far planes
  // against the dolly instead of against the layout alone.
  //
  // Taken to the extreme this ends with the camera exactly on the target, where
  // OrbitControls' spherical coordinates degenerate and rotation stops doing
  // anything. Double-clicking empty space calls reframe() and recovers it.
  controls.minDistance = 0;
  controls.maxDistance = Infinity;
  controls.enablePan = true;
  // Panning in the screen plane, not along the ground plane: there is no ground
  // here, and a floating graph reads as sticking to the cursor this way.
  controls.screenSpacePanning = true;
  controls.panSpeed = 0.9;
  controls.autoRotate = !reduceMotion;
  controls.autoRotateSpeed = 0.38;

  let orbitTimer: ReturnType<typeof setTimeout> | null = null;

  const rig: CameraRig = {
    controls,
    graphRadius: 100,
    auto: true,
    update,
    reframe,
    suspendOrbit,
    resumeOrbitSoon,
    dispose,
  };

  function suspendOrbit() {
    controls.autoRotate = false;
    if (orbitTimer) clearTimeout(orbitTimer);
  }

  function resumeOrbitSoon() {
    if (reduceMotion) return;
    if (orbitTimer) clearTimeout(orbitTimer);
    orbitTimer = setTimeout(() => {
      controls.autoRotate = true;
    }, ORBIT_RESUME_MS);
  }

  function reframe() {
    rig.auto = true;
  }

  /**
   * OrbitControls fires this for a rotate, a dolly and a pan alike, and only
   * for viewer input — the auto-orbit does not trigger it — which makes it
   * exactly the signal for "the camera is theirs now".
   */
  function onTakeOver() {
    rig.auto = false;
    suspendOrbit();
  }

  controls.addEventListener("start", onTakeOver);
  controls.addEventListener("end", resumeOrbitSoon);

  const centroid = new THREE.Vector3();
  const offset = new THREE.Vector3();

  /**
   * Frame the layout by moving the camera rather than constraining the forces:
   * measure the bounding sphere and ease toward the distance that fits it. On a
   * wide viewport the vertical field of view is the binding constraint and on a
   * tall one the horizontal is, so both are computed and the larger wins.
   *
   * The measurement runs whether or not framing does, because the fog and the
   * whole sky are scaled off the radius.
   */
  function update(nodes: GraphNode[], dt: number) {
    const count = nodes.length;
    if (count > 0) {
      centroid.set(0, 0, 0);
      for (const n of nodes) {
        centroid.x += n.x ?? 0;
        centroid.y += n.y ?? 0;
        centroid.z += n.z ?? 0;
      }
      centroid.divideScalar(count);

      let radius = 0;
      for (const n of nodes) {
        const dx = (n.x ?? 0) - centroid.x;
        const dy = (n.y ?? 0) - centroid.y;
        const dz = (n.z ?? 0) - centroid.z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + n.r;
        if (d > radius) radius = d;
      }

      if (radius > 0) {
        rig.graphRadius = radius;

        // The frustum tracks the graph and the dolly both. The sky shells are
        // quoted in graph radii, so a constant far plane silently clips the
        // outermost stars once the layout grows past it; and with the dolly
        // unbounded, a far plane measured only from the origin would put the
        // graph itself behind it as soon as the viewer pulled back far enough.
        // Measuring from the camera instead keeps the whole sky in range at any
        // distance. Only rebuilt on a real change, since it costs a matrix.
        const distance = camera.position.distanceTo(controls.target);
        const wantFar = distance + radius * FAR_RADII;
        // Near follows the dolly down so the viewer can get inside a node
        // without the near plane eating it, but never rises above the value the
        // depth buffer wants at rest.
        const wantNear = Math.max(Math.min(radius * 0.002, distance * 0.01), 0.01);
        if (
          Math.abs(camera.far - wantFar) > wantFar * 0.05 ||
          Math.abs(camera.near - wantNear) > wantNear * 0.05
        ) {
          camera.far = wantFar;
          camera.near = wantNear;
          camera.updateProjectionMatrix();
        }

        if (rig.auto) {
          const vFov = THREE.MathUtils.degToRad(camera.fov);
          const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect);
          const desired =
            Math.max(radius / Math.sin(vFov / 2), radius / Math.sin(hFov / 2)) * FIT_MARGIN;

          controls.target.lerp(centroid, FIT_EASE);
          offset.copy(camera.position).sub(controls.target);
          const current = offset.length() || 1;
          offset.multiplyScalar((current + (desired - current) * FIT_EASE) / current);
          camera.position.copy(controls.target).add(offset);
        }
      }
    }

    // Passing the delta matters: without it autoRotate advances a fixed angle
    // per call, so a 144Hz display orbits well over twice as fast as 60Hz.
    controls.update(dt);
  }

  function dispose() {
    if (orbitTimer) clearTimeout(orbitTimer);
    controls.removeEventListener("start", onTakeOver);
    controls.removeEventListener("end", resumeOrbitSoon);
    controls.dispose();
  }

  return rig;
}
