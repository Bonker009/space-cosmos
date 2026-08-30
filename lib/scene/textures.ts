/** Shared sprite and billboard helpers for the graph scene. */

import * as THREE from "three";

/** Radial falloff sprite, shared by the node glows, the pulses and the nebula. */
export function makeRadialTexture(stops: [number, string][], size = 128): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    for (const [offset, color] of stops) g.addColorStop(offset, color);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export interface BillboardLayer {
  mesh: THREE.InstancedMesh;
  /** Exposed so callers can fade a whole layer with viewing distance. */
  material: THREE.MeshBasicMaterial;
  dispose(): void;
}

/**
 * An additive, screen-aligned billboard layer. Frustum culling is off because
 * every instance moves each frame, which leaves the construction-time bounding
 * sphere stale and would pop the layer out of view.
 */
export function makeBillboardLayer(
  texture: THREE.Texture,
  instances: number,
  opacity = 1,
): BillboardLayer {
  const geometry = new THREE.PlaneGeometry(1, 1);
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
    // These carry their own falloff; scene fog would only mute them.
    fog: false,
  });
  const mesh = new THREE.InstancedMesh(geometry, material, instances);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;

  return {
    mesh,
    material,
    dispose() {
      geometry.dispose();
      material.dispose();
      mesh.dispose();
    },
  };
}
