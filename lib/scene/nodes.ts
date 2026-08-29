/**
 * Node rendering: shaded spheres, a tight core glow that makes every node read
 * as a light source, and a wider halo behind the well-connected ones.
 */

import * as THREE from "three";
import { CLUSTER_HUES, palette, type GraphData } from "@/lib/graph";
import { makeBillboardLayer, makeRadialTexture, type BillboardLayer } from "./textures";

/** How far non-neighbours fade while a node is hovered. Against a dark ground
 *  this cannot go as low as it did on paper, or the graph vanishes entirely. */
export const DIM = 0.24;

export interface NodeLayer {
  objects: THREE.Object3D[];
  /** Colour per node id, reused by the link layer so arcs match their ends. */
  baseColors: THREE.Color[];
  /** Repaint instance colours; call only when the hovered node changes. */
  setHovered(hovered: number): void;
  /** Nodes the viewer is holding out of the layout. Repaints. */
  setPinned(pinned: ReadonlySet<number>): void;
  /** Push simulation positions into the GPU buffers. */
  sync(hovered: number, camera: THREE.Camera): void;
  dispose(): void;
}

export function createNodeLayer(data: GraphData): NodeLayer {
  const { nodes } = data;
  const count = nodes.length;

  const leafColor = new THREE.Color(palette.leaf);
  const hubColor = new THREE.Color(palette.hub);
  const white = new THREE.Color(0xffffff);

  /**
   * Hue says which community a node belongs to; lightness still says how
   * connected it is. The degree ramp is computed first and only its hue is
   * replaced, so the tuned leaf-to-hub brightness curve survives intact — and
   * hubs still wash out toward white, which is what makes them read as the
   * brightest thing on screen whatever cluster they lead.
   *
   * Links need no equivalent: they interpolate their endpoints' colours, so a
   * bridge between two communities draws itself as a gradient between them.
   */
  const hsl = { h: 0, s: 0, l: 0 };
  const baseColors = nodes.map((n) => {
    const ramp = new THREE.Color().lerpColors(leafColor, hubColor, n.weight);
    ramp.getHSL(hsl);
    return ramp.setHSL(
      CLUSTER_HUES[n.cluster % CLUSTER_HUES.length],
      // Pushed well up because the ramp desaturates as it brightens: at the
      // ramp's own saturation the hue survived only in the leaves and the
      // clusters were unreadable at anything but point-blank range. This is the
      // one number to turn if the communities read too loud or too faint.
      Math.min(1, hsl.s * 1.75),
      hsl.l,
    );
  });

  const geometry = new THREE.SphereGeometry(1, 14, 10);
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.42,
    metalness: 0.05,
    emissive: new THREE.Color(0xffffff),
    // Carries the whole leaf-to-hub ramp, so it has to be well above 1: the
    // sphere sits in front of its own glow billboard and would read as a dark
    // speck punched in the middle of the halo at anything dimmer.
    emissiveIntensity: 2.2,
  });
  // instanceColor folds into diffuse only; emissive is a uniform. Without this
  // the per-node brightness ramp and the hover dim both wash out, because every
  // sphere keeps glowing at the same emissive floor.
  material.onBeforeCompile = (shader) => {
    // vColor is a vec4 in the fragment shader as of r185: color_pars_fragment
    // declares it that way for plain USE_COLOR too, not only USE_COLOR_ALPHA, so
    // the swizzle is required. Without it the program fails to compile and the
    // spheres silently stop drawing, leaving only their glow billboards.
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <emissivemap_fragment>",
      "#include <emissivemap_fragment>\n\ttotalEmissiveRadiance *= vColor.rgb;",
    );
  };
  material.customProgramCacheKey = () => "graph-node-emissive-v2";

  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
  mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);

  const coreTexture = makeRadialTexture([
    [0, "rgba(255, 255, 255, 1)"],
    [0.14, "rgba(226, 238, 255, 0.85)"],
    [0.34, "rgba(150, 190, 255, 0.32)"],
    [1, "rgba(90, 140, 255, 0)"],
  ]);
  const core: BillboardLayer = makeBillboardLayer(coreTexture, count);
  core.mesh.renderOrder = 2;

  const hubIndices = nodes.filter((n) => n.hub).map((n) => n.id);
  const haloTexture = makeRadialTexture([
    [0, "rgba(160, 195, 255, 0.55)"],
    [0.35, "rgba(90, 140, 255, 0.18)"],
    [1, "rgba(60, 110, 255, 0)"],
  ]);
  const halo: BillboardLayer = makeBillboardLayer(haloTexture, hubIndices.length);
  halo.mesh.renderOrder = 1;

  const dummy = new THREE.Object3D();
  const scratch = new THREE.Color();
  /** Warm against an entirely cold field, so held nodes are unmistakable. */
  const pinColor = new THREE.Color(0xffc27a);
  let hoveredId = -1;
  let pinnedIds: ReadonlySet<number> = new Set<number>();
  const camPos = new THREE.Vector3();
  const toCamera = new THREE.Vector3();

  const paint = () => {
    const focused = hoveredId >= 0 ? data.neighbours[hoveredId] : null;
    for (let i = 0; i < count; i++) {
      const lit = hoveredId < 0 || i === hoveredId || focused?.has(i);
      scratch.copy(baseColors[i]);
      // Applied before the hover treatment, so a held node still lights up.
      if (pinnedIds.has(i)) scratch.lerp(pinColor, 0.6);
      if (i === hoveredId) scratch.lerp(white, 0.55);
      else if (!lit) scratch.multiplyScalar(DIM);
      mesh.setColorAt(i, scratch);
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  };

  const setHovered = (hovered: number) => {
    hoveredId = hovered;
    paint();
  };

  const setPinned = (pinned: ReadonlySet<number>) => {
    pinnedIds = pinned;
    paint();
  };

  const sync = (hovered: number, camera: THREE.Camera) => {
    const focused = hovered >= 0 ? data.neighbours[hovered] : null;
    camera.getWorldPosition(camPos);

    for (let i = 0; i < count; i++) {
      const n = nodes[i];
      dummy.position.set(n.x ?? 0, n.y ?? 0, n.z ?? 0);
      dummy.quaternion.identity();
      dummy.scale.setScalar(i === hovered ? n.r * 1.45 : n.r);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);

      // Screen-aligned billboard: the glow takes the camera's orientation.
      // Centred on the node it would be cut in half by that node's own front
      // hemisphere, and a dim leaf then reads as a black speck punched through
      // its halo. Sitting it just off the surface keeps the glow whole, while a
      // node genuinely in front of it still occludes it.
      const lit = hovered < 0 || i === hovered || focused?.has(i);
      toCamera.copy(camPos).sub(dummy.position).normalize().multiplyScalar(n.r * 1.05);
      dummy.position.add(toCamera);
      dummy.quaternion.copy(camera.quaternion);
      dummy.scale.setScalar(n.r * (i === hovered ? 4.2 : 2.5) * (lit ? 1 : DIM));
      dummy.updateMatrix();
      core.mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    core.mesh.instanceMatrix.needsUpdate = true;

    for (let h = 0; h < hubIndices.length; h++) {
      const n = nodes[hubIndices[h]];
      const lit = hovered < 0 || n.id === hovered || focused?.has(n.id);
      dummy.position.set(n.x ?? 0, n.y ?? 0, n.z ?? 0);
      dummy.quaternion.copy(camera.quaternion);
      dummy.scale.setScalar(n.r * 11 * (lit ? 1 : DIM));
      dummy.updateMatrix();
      halo.mesh.setMatrixAt(h, dummy.matrix);
    }
    halo.mesh.instanceMatrix.needsUpdate = true;
  };

  setHovered(-1);

  return {
    objects: [mesh, core.mesh, halo.mesh],
    baseColors,
    setHovered,
    setPinned,
    sync,
    dispose() {
      geometry.dispose();
      material.dispose();
      mesh.dispose();
      core.dispose();
      halo.dispose();
      coreTexture.dispose();
      haloTexture.dispose();
    },
  };
}
