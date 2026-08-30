/**
 * Node rendering: shaded bodies, a tight core glow that makes every node read
 * as a light source, and a wider halo behind the well-connected ones.
 *
 * Shape carries structure alongside colour and size: hubs are slowly turning
 * icosahedra, leaves are spheres. Two geometries means two draw calls instead
 * of one, which is the whole cost — everything else about the layer is shared.
 */

import * as THREE from "three";
import { CLUSTER_HUES, palette, type GraphData } from "@/lib/graph";
import { makeBillboardLayer, makeRadialTexture, type BillboardLayer } from "./textures";
import { isLit, NO_FOCUS, type Focus } from "./focus";

/** How far non-neighbours fade while a node is hovered. Against a dark ground
 *  this cannot go as low as it did on paper, or the graph vanishes entirely. */
export const DIM = 0.24;

/**
 * An icosahedron inscribed in the unit sphere holds radius 1 only at its twelve
 * vertices; its faces sit at 0.795 and its edge midpoints at 0.951. Left alone a
 * hub would visibly shrink the moment it stopped being a sphere, so the geometry
 * is grown to put those midpoints on the unit sphere. Baked into the geometry
 * rather than the instance scale, because that scale is n.r — the same radius
 * picking and collision read, and it has to stay honest.
 */
const HUB_SHAPE_GAIN = 1 / 0.9511;

/** Radians per second. Slow, and per hub, so the field never turns in step. */
const HUB_SPIN_MIN = 0.05;
const HUB_SPIN_MAX = 0.16;

export interface NodeLayer {
  objects: THREE.Object3D[];
  /** Colour per node id, reused by the link layer so arcs match their ends. */
  baseColors: THREE.Color[];
  /** Repaint instance colours. Call only when the focus actually changes. */
  setFocus(focus: Focus): void;
  /** Nodes the viewer is holding out of the layout. Repaints. */
  setPinned(pinned: ReadonlySet<number>): void;
  /** Push simulation positions into the GPU buffers. */
  sync(camera: THREE.Camera, dt: number): void;
  dispose(): void;
}

/**
 * instanceColor folds into diffuse only; emissive is a uniform. Without the
 * patch below the per-node brightness ramp and the hover dim both wash out,
 * because every body keeps glowing at the same emissive floor.
 */
function makeNodeMaterial(flatShading: boolean) {
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.42,
    metalness: 0.05,
    // The bodies opt out of the scene environment. They are barely metallic
    // and already carry an emissive ramp doing the work, and letting the
    // captured sky add irradiance on top washed all 2400 of them out to white.
    envMapIntensity: 0,
    emissive: new THREE.Color(0xffffff),
    // Carries the whole leaf-to-hub ramp, so it has to be well above 1: the
    // body sits in front of its own glow billboard and would read as a dark
    // speck punched in the middle of the halo at anything dimmer.
    emissiveIntensity: 2.2,
    flatShading,
  });
  material.onBeforeCompile = (shader) => {
    // vColor is a vec4 in the fragment shader as of r185: color_pars_fragment
    // declares it that way for plain USE_COLOR too, not only USE_COLOR_ALPHA, so
    // the swizzle is required. Without it the program fails to compile and the
    // bodies silently stop drawing, leaving only their glow billboards.
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <emissivemap_fragment>",
      "#include <emissivemap_fragment>\n\ttotalEmissiveRadiance *= vColor.rgb;",
    );
  };
  // flatShading is one of Three's own program parameters, so the two materials
  // still compile as separate programs despite sharing this key.
  material.customProgramCacheKey = () => "graph-node-emissive-v2";
  return material;
}

function makeNodeMesh(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  count: number,
) {
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
  mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  return mesh;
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

  // Split on the structural flag the data model already carries. The hub list
  // doubles as the halo layer's index list further down.
  const hubIds = nodes.filter((n) => n.hub).map((n) => n.id);
  const leafIds = nodes.filter((n) => !n.hub).map((n) => n.id);
  /** Instance slot within the node's own bucket, by node id. */
  const slotOf = new Int32Array(count);
  hubIds.forEach((id, slot) => (slotOf[id] = slot));
  leafIds.forEach((id, slot) => (slotOf[id] = slot));

  const hubGeometry = new THREE.IcosahedronGeometry(1, 0);
  hubGeometry.scale(HUB_SHAPE_GAIN, HUB_SHAPE_GAIN, HUB_SHAPE_GAIN);
  // Leaves are a few pixels across for most of the time they are on screen; a
  // finer sphere than this spends vertices where nothing can resolve them.
  const leafGeometry = new THREE.SphereGeometry(1, 10, 8);

  // Flat shading on the hubs only. At full brightness the emissive term buries
  // it, but a hub dimmed to DIM behind a hover drops back into the range where
  // the facets read — which is exactly when a hub most needs to keep its shape.
  const hubMaterial = makeNodeMaterial(true);
  const leafMaterial = makeNodeMaterial(false);

  const hubMesh = makeNodeMesh(hubGeometry, hubMaterial, hubIds.length);
  const leafMesh = makeNodeMesh(leafGeometry, leafMaterial, leafIds.length);

  // A fixed axis and phase per hub, so each turns on its own schedule the way
  // the layout's wander does.
  const spinAxes = hubIds.map(() => new THREE.Vector3().randomDirection());
  const spinPhases = Float32Array.from(hubIds, () => Math.random() * Math.PI * 2);
  const spinRates = Float32Array.from(
    hubIds,
    () =>
      (HUB_SPIN_MIN + Math.random() * (HUB_SPIN_MAX - HUB_SPIN_MIN)) *
      (Math.random() < 0.5 ? -1 : 1),
  );
  let spin = 0;

  const coreTexture = makeRadialTexture([
    [0, "rgba(255, 255, 255, 1)"],
    [0.14, "rgba(226, 238, 255, 0.85)"],
    [0.34, "rgba(150, 190, 255, 0.32)"],
    [1, "rgba(90, 140, 255, 0)"],
  ]);
  const core: BillboardLayer = makeBillboardLayer(coreTexture, count);
  core.mesh.renderOrder = 2;

  const haloTexture = makeRadialTexture([
    [0, "rgba(160, 195, 255, 0.55)"],
    [0.35, "rgba(90, 140, 255, 0.18)"],
    [1, "rgba(60, 110, 255, 0)"],
  ]);
  const halo: BillboardLayer = makeBillboardLayer(haloTexture, hubIds.length);
  halo.mesh.renderOrder = 1;

  const dummy = new THREE.Object3D();
  const scratch = new THREE.Color();
  /** Warm against an entirely cold field, so held nodes are unmistakable. */
  const pinColor = new THREE.Color(0xffc27a);
  let focus: Focus = NO_FOCUS;
  let pinnedIds: ReadonlySet<number> = new Set<number>();
  const camPos = new THREE.Vector3();
  const toCamera = new THREE.Vector3();

  const paint = () => {
    for (let i = 0; i < count; i++) {
      const lit = isLit(focus, i);
      scratch.copy(baseColors[i]);
      // Applied before the hover treatment, so a held node still lights up.
      if (pinnedIds.has(i)) scratch.lerp(pinColor, 0.6);
      if (i === focus.primary) scratch.lerp(white, 0.55);
      else if (!lit) scratch.multiplyScalar(DIM);
      (nodes[i].hub ? hubMesh : leafMesh).setColorAt(slotOf[i], scratch);
    }
    if (hubMesh.instanceColor) hubMesh.instanceColor.needsUpdate = true;
    if (leafMesh.instanceColor) leafMesh.instanceColor.needsUpdate = true;
  };

  const setFocus = (next: Focus) => {
    focus = next;
    paint();
  };

  const setPinned = (pinned: ReadonlySet<number>) => {
    pinnedIds = pinned;
    paint();
  };

  const sync = (camera: THREE.Camera, dt: number) => {
    camera.getWorldPosition(camPos);
    spin += dt;

    for (let i = 0; i < count; i++) {
      const n = nodes[i];
      const slot = slotOf[i];
      dummy.position.set(n.x ?? 0, n.y ?? 0, n.z ?? 0);
      if (n.hub) {
        dummy.quaternion.setFromAxisAngle(
          spinAxes[slot],
          spinPhases[slot] + spin * spinRates[slot],
        );
      } else {
        // A sphere's orientation is unobservable, so the leaves — most of the
        // field — skip the trig entirely.
        dummy.quaternion.identity();
      }
      dummy.scale.setScalar(i === focus.primary ? n.r * 1.45 : n.r);
      dummy.updateMatrix();
      (n.hub ? hubMesh : leafMesh).setMatrixAt(slot, dummy.matrix);

      // Screen-aligned billboard: the glow takes the camera's orientation.
      // Centred on the node it would be cut in half by that node's own front
      // hemisphere, and a dim leaf then reads as a black speck punched through
      // its halo. Sitting it just off the surface keeps the glow whole, while a
      // node genuinely in front of it still occludes it.
      const lit = isLit(focus, i);
      toCamera.copy(camPos).sub(dummy.position).normalize().multiplyScalar(n.r * 1.05);
      dummy.position.add(toCamera);
      dummy.quaternion.copy(camera.quaternion);
      dummy.scale.setScalar(n.r * (i === focus.primary ? 4.2 : 2.5) * (lit ? 1 : DIM));
      dummy.updateMatrix();
      core.mesh.setMatrixAt(i, dummy.matrix);
    }
    hubMesh.instanceMatrix.needsUpdate = true;
    leafMesh.instanceMatrix.needsUpdate = true;
    core.mesh.instanceMatrix.needsUpdate = true;

    for (let h = 0; h < hubIds.length; h++) {
      const n = nodes[hubIds[h]];
      const lit = isLit(focus, n.id);
      dummy.position.set(n.x ?? 0, n.y ?? 0, n.z ?? 0);
      dummy.quaternion.copy(camera.quaternion);
      dummy.scale.setScalar(n.r * 11 * (lit ? 1 : DIM));
      dummy.updateMatrix();
      halo.mesh.setMatrixAt(h, dummy.matrix);
    }
    halo.mesh.instanceMatrix.needsUpdate = true;
  };

  paint();

  return {
    objects: [leafMesh, hubMesh, core.mesh, halo.mesh],
    baseColors,
    setFocus,
    setPinned,
    sync,
    dispose() {
      hubGeometry.dispose();
      leafGeometry.dispose();
      hubMaterial.dispose();
      leafMaterial.dispose();
      hubMesh.dispose();
      leafMesh.dispose();
      core.dispose();
      halo.dispose();
      coreTexture.dispose();
      haloTexture.dispose();
    },
  };
}
