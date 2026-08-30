"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { Simulation3D } from "d3-force-3d";
import {
  ALPHA_TARGET,
  createGraphData,
  createSimulation,
  DRAG_ALPHA,
  palette,
  type GraphLink,
  type GraphNode,
} from "@/lib/graph";
import { createCameraRig } from "@/lib/scene/camera-rig";
import { createLinkLayer } from "@/lib/scene/links";
import { createGalacticFrame } from "@/lib/scene/galactic";
import { createNebula } from "@/lib/scene/nebula";
import { createDeepField } from "@/lib/scene/deepfield";
import { createWind } from "@/lib/scene/wind";
import { createMilkyWay } from "@/lib/scene/milkyway";
import { createMeteors } from "@/lib/scene/meteors";
import { createComet } from "@/lib/scene/comet";
import { createSpaceship } from "@/lib/scene/spaceship";
import { createEyes } from "@/lib/scene/eyes";
import { createNodeLayer } from "@/lib/scene/nodes";
import { pickAt } from "@/lib/scene/picking";
import { NO_FOCUS, type Focus } from "@/lib/scene/focus";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

const NODE_TARGET = 2400;
const FOV = 55;
/** Fog density is derived from the graph radius, so the look is scale-free. */
const FOG_K = 1.7;
// The frustum belongs to the camera rig, which is the only thing that knows how
// far the viewer has dollied out. It used to be set here too, at 18 radii
// against the rig's 32, so the two overwrote each other every single frame.
/**
 * Bloom. Only genuinely bright things should bleed, so the threshold sits well
 * above the sky: the node cores run an emissive intensity of 2.2 and the
 * meteors, pulses and eyes are additive, so they clear it while the nebula and
 * the starfield do not. Strength is low because almost everything out here is
 * already additive and stacking a glow on a glow washes the middle out.
 */
const BLOOM_STRENGTH = 0.65;
const BLOOM_RADIUS = 0.55;
const BLOOM_THRESHOLD = 0.6;

/** Ticks run before the first frame so the camera opens on a formed graph. */
const PRESETTLE_TICKS = 90;
/** Ticks run up front when motion is reduced, so the graph arrives laid out. */
const SETTLE_TICKS = 400;

export interface GraphViewProps {
  className?: string;
  /**
   * Streams faint streaks through the volume, so the graph reads as sitting in
   * a moving medium. Off by default: it is one more draw call and a thousand
   * more moving things, and it is a taste call rather than a default.
   */
  wind?: boolean;
  /** A dense belt of stars around one great circle, with a diffuse glow. */
  milkyWay?: boolean;
  /** Occasional shooting stars that flare and fade. */
  meteors?: boolean;
  /** One comet on a slow pass, with separate ion and dust tails. */
  comet?: boolean;
  /** A small craft making slow passes, with an exhaust trail. */
  spaceship?: boolean;
  /**
   * Spiked, glowing eyes that open out of the dark all around the graph, watch,
   * blink, and fade back out.
   */
  eyes?: boolean;
  /**
   * Bleed the bright things into their surroundings.
   *
   * This moves tone mapping, so it is not a purely additive switch. three drops
   * every material to NoToneMapping while it is rendering into a render target,
   * which is what a composer renders into -- so the eleven layers that opt out
   * with `toneMapped: false` cannot opt out of anything here, and the ACES
   * curve that keeps the hub cores from clipping has to be applied once at the
   * end of the chain instead. That is the right order anyway: bloom wants
   * linear light, and a curve applied before it would flatten the very
   * highlights it exists to find.
   */
  bloom?: boolean;
}

export default function GraphView({
  className,
  wind = false,
  milkyWay = false,
  meteors = false,
  comet = false,
  spaceship = false,
  eyes = false,
  bloom = false,
}: GraphViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const reduceQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const reduceMotion = reduceQuery.matches;

    // three creates its own canvas, so every mount gets a fresh one. A canvas
    // keeps its WebGL context for life, so reusing one across StrictMode's
    // double mount would hand the second renderer a context the first tore down.
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: "high-performance",
      });
    } catch {
      // No WebGL: leave the dark ground in place rather than throwing.
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(palette.void, 1);
    // Without this the hub cores clip to flat white and lose their hue at the
    // exact point they are meant to read as the brightest thing on screen.
    // The glows, stars and nebula opt out via toneMapped: false -- except under
    // bloom, where the composer renders to a target, three forces every
    // material to NoToneMapping there, and OutputPass applies this curve to the
    // whole frame at the end instead. Both paths read this setting.
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.25;
    const el = renderer.domElement;
    el.style.display = "block";
    el.style.width = "100%";
    el.style.height = "100%";
    el.style.touchAction = "none";
    container.appendChild(el);

    const scene = new THREE.Scene();
    const fog = new THREE.FogExp2(palette.void, 0.0042);
    scene.fog = fog;

    const camera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 6000);
    camera.position.set(0, 0, 420);

    scene.add(new THREE.AmbientLight(0x5878c8, 1.15));
    // Key and rim hang off the camera rather than the world. The rig
    // auto-orbits, so world-fixed lights leave the ship shaded by wherever it
    // happens to be flying: on half of every pass its hull faces away from the
    // key and flattens into a silhouette. Camera-relative keeps the three-point
    // read steady through the orbit. The spheres barely notice either way --
    // their emissive ramp swamps the diffuse term.
    //
    // Both the light and its target have to be parented. A DirectionalLight
    // aims from its own position at target.position, and target defaults to an
    // unparented object at the world origin, so attaching only the light would
    // leave it aiming back at the middle of the graph from a moving point.
    const key = new THREE.DirectionalLight(0xdce8ff, 1.5);
    key.position.set(1, 1.4, 1);
    key.target.position.set(0, 0, 0);
    camera.add(key, key.target);
    const rim = new THREE.DirectionalLight(0x3f6bd8, 0.9);
    rim.position.set(-1, -0.6, -0.8);
    rim.target.position.set(0, 0, 0);
    camera.add(rim, rim.target);
    // Lights are gathered by traversing the scene, so a camera left outside it
    // contributes none of its children. The camera sits at identity under the
    // scene, so this changes no transform.
    scene.add(camera);

    // ---- scene layers ----------------------------------------------------

    const data = createGraphData(NODE_TARGET);
    const nodes = data.nodes;
    const sim: Simulation3D<GraphNode, GraphLink> = createSimulation(data);
    // Ticks are driven from the render loop, so d3's own timer must not run.
    sim.stop();

    const nodeLayer = createNodeLayer(data);
    const linkLayer = createLinkLayer(data, nodeLayer.baseColors);
    // One plane, one core, one set of dust lanes, shared by both bands so they
    // describe a single galaxy rather than two crossing each other.
    const galactic = createGalacticFrame();
    const nebula = createNebula(galactic);
    // The cosmic web, well outside the near sky. Draws nothing until the
    // viewer has pulled back far enough for it to mean anything.
    const deepField = createDeepField();
    const windLayer = wind ? createWind() : null;
    const milkyWayLayer = milkyWay ? createMilkyWay(galactic) : null;
    const meteorLayer = meteors ? createMeteors() : null;
    const cometLayer = comet ? createComet() : null;
    const shipLayer = spaceship ? createSpaceship() : null;
    const eyeLayer = eyes ? createEyes() : null;

    for (const o of [
      ...(milkyWayLayer?.objects ?? []),
      ...deepField.objects,
      ...nebula.objects,
      ...(windLayer?.objects ?? []),
      ...(cometLayer?.objects ?? []),
      ...(meteorLayer?.objects ?? []),
      ...(shipLayer?.objects ?? []),
      ...(eyeLayer?.objects ?? []),
      ...linkLayer.objects,
      ...nodeLayer.objects,
    ]) {
      scene.add(o);
    }

    const rig = createCameraRig(camera, el, reduceMotion);

    // ---- post ------------------------------------------------------------

    /**
     * Render chain when bloom is on: the scene into a half-float target so
     * highlights survive above 1, the bloom off that, then one pass at the end
     * for the tone curve and the colour space. Null when bloom is off, and the
     * renderer draws straight to the canvas as before.
     *
     * The first lever if this turns out to be heavy is composer.setPixelRatio:
     * the bloom mips are already half-res, but the base render is not, and on a
     * retina display this is drawing the whole scene at twice the linear size.
     */
    let composer: EffectComposer | null = null;
    let bloomPass: UnrealBloomPass | null = null;
    if (bloom) {
      composer = new EffectComposer(renderer);
      composer.addPass(new RenderPass(scene, camera));
      bloomPass = new UnrealBloomPass(
        new THREE.Vector2(1, 1),
        BLOOM_STRENGTH,
        BLOOM_RADIUS,
        BLOOM_THRESHOLD,
      );
      composer.addPass(bloomPass);
      // Reads renderer.toneMapping and renderer.toneMappingExposure, which are
      // set above, so the two render paths agree on the curve.
      composer.addPass(new OutputPass());
    }

    // ---- frame state -----------------------------------------------------

    let viewW = 1;
    let viewH = 1;
    let hovered = -1;
    let focus: Focus = NO_FOCUS;
    let dragging = -1;
    /** Nodes the viewer has taken out of the layout and placed by hand. */
    const pinned = new Set<number>();
    let pointerInside = false;
    let pickPending = false;
    let raf = 0;
    let running = false;
    // THREE.Clock is deprecated in r185, so the frame delta is tracked directly.
    let lastFrame = performance.now();

    const pointerPx = new THREE.Vector2();
    const ndc = new THREE.Vector2();
    const raycaster = new THREE.Raycaster();
    const dragPlane = new THREE.Plane();
    const dragPoint = new THREE.Vector3();
    const planeNormal = new THREE.Vector3();

    /**
     * A hovered node lights itself and its neighbours; nothing hovered lights
     * the whole graph. Assembled in one place so every layer is handed the same
     * description rather than each deriving its own from a raw id.
     */
    const refreshFocus = () => {
      focus =
        hovered >= 0
          ? { primary: hovered, lit: data.neighbours[hovered] }
          : NO_FOCUS;
      nodeLayer.setFocus(focus);
    };

    const setHovered = (next: number) => {
      if (next === hovered) return;
      hovered = next;
      el.style.cursor = next >= 0 ? "grab" : "";
      refreshFocus();
    };

    const syncScene = (dt: number) => {
      nodeLayer.sync(camera, dt);
      linkLayer.sync(focus, dt);
      nebula.sync(camera, rig.graphRadius);
      deepField.sync(camera, rig.graphRadius, dt);
      windLayer?.sync(dt, camera, rig.graphRadius);
      milkyWayLayer?.sync(camera, rig.graphRadius);
      meteorLayer?.sync(dt, camera, rig.graphRadius);
      cometLayer?.sync(dt, camera, rig.graphRadius);
      // The ship is the one moving thing still quoted against the layout alone,
      // and deliberately: it is a craft flying around this graph, not sky, so
      // it should recede with the graph as the viewer pulls away from both.
      shipLayer?.sync(dt, rig.graphRadius);
      eyeLayer?.sync(dt, camera, rig.graphRadius);
      // Scale fog to the graph so depth reads the same at any layout size.
      fog.density = FOG_K / Math.max(rig.graphRadius, 1);
    };

    const renderFrame = (dt: number) => {
      if (pickPending) {
        if (pointerInside && dragging < 0) {
          setHovered(pickAt(nodes, camera, pointerPx.x, pointerPx.y, viewW, viewH));
        }
        pickPending = false;
      }
      rig.update(nodes, dt);
      if (composer) composer.render(dt);
      else renderer.render(scene, camera);
    };

    const loop = () => {
      const now = performance.now();
      const dt = Math.min((now - lastFrame) / 1000, 0.1);
      lastFrame = now;

      sim.tick();
      syncScene(dt);
      renderFrame(dt);
      raf = requestAnimationFrame(loop);
    };

    const start = () => {
      if (running || reduceMotion) return;
      running = true;
      lastFrame = performance.now();
      raf = requestAnimationFrame(loop);
    };

    const stop = () => {
      if (!running) return;
      running = false;
      cancelAnimationFrame(raf);
    };

    /**
     * Pause whenever the page is not being looked at. Deliberately keyed off
     * document.hidden alone: an IntersectionObserver reports a full-viewport
     * canvas as not intersecting while the tab is backgrounded and does not
     * reliably fire again on the way back, which leaves the graph frozen until
     * the viewer clicks it.
     */
    const sync = () => {
      if (!document.hidden && !reduceMotion) start();
      else stop();
    };

    /** Redraw once while paused, e.g. on hover or drag under reduced motion. */
    const redrawIdle = () => {
      if (running) return;
      syncScene(0);
      renderFrame(0);
    };

    // ---- sizing ----------------------------------------------------------

    const resize = () => {
      const rect = container.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      viewW = rect.width;
      viewH = rect.height;
      renderer.setSize(rect.width, rect.height, false);
      // The composer keeps its own render targets, so it has to be told too or
      // the scene is drawn at the old size and stretched across the new canvas.
      composer?.setSize(rect.width, rect.height);
      camera.aspect = rect.width / rect.height;
      camera.updateProjectionMatrix();
      redrawIdle();
    };

    // ---- interaction -----------------------------------------------------

    const setPointer = (e: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      pointerPx.x = e.clientX - rect.left;
      pointerPx.y = e.clientY - rect.top;
      ndc.x = (pointerPx.x / rect.width) * 2 - 1;
      ndc.y = -(pointerPx.y / rect.height) * 2 + 1;
      pointerInside = true;
    };

    /**
     * Capture phase, so this decides before OrbitControls' own bubble-phase
     * listener: with controls.enabled already false, it bails out early and
     * never half-starts a camera orbit under the drag.
     */
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      setPointer(e);
      const hit = pickAt(nodes, camera, pointerPx.x, pointerPx.y, viewW, viewH);
      if (hit < 0) return; // not on a node: let OrbitControls orbit

      setHovered(hit);
      dragging = hit;

      const n = nodes[dragging];
      // Drag across the plane that faces the camera through the grabbed node.
      dragPoint.set(n.x ?? 0, n.y ?? 0, n.z ?? 0);
      camera.getWorldDirection(planeNormal);
      dragPlane.setFromNormalAndCoplanarPoint(planeNormal, dragPoint);

      n.fx = n.x;
      n.fy = n.y;
      n.fz = n.z;

      rig.controls.enabled = false;
      // OrbitControls fires no start/end events while disabled, so the orbit
      // has to be suspended and resumed by hand around a node drag.
      rig.suspendOrbit();
      el.style.cursor = "grabbing";
      el.setPointerCapture(e.pointerId);
      if (!reduceMotion) sim.alphaTarget(DRAG_ALPHA);
    };

    const onPointerMove = (e: PointerEvent) => {
      setPointer(e);

      if (dragging >= 0) {
        raycaster.setFromCamera(ndc, camera);
        if (raycaster.ray.intersectPlane(dragPlane, dragPoint)) {
          const n = nodes[dragging];
          n.fx = dragPoint.x;
          n.fy = dragPoint.y;
          n.fz = dragPoint.z;
          if (reduceMotion) {
            sim.tick();
            redrawIdle();
          }
        }
        return;
      }

      // Picking is deferred to at most once per frame rather than per event.
      pickPending = true;
      redrawIdle();
    };

    const endPointer = (e: PointerEvent) => {
      if (dragging >= 0) {
        // Dropped nodes stay put. Releasing them back into the simulation undid
        // the reshape the instant the pointer came up, which made the graph
        // impossible to arrange on purpose; fx/fy/fz stay set until the viewer
        // double-clicks the node to hand it back.
        pinned.add(dragging);
        nodeLayer.setPinned(pinned);
        sim.alphaTarget(ALPHA_TARGET);
        dragging = -1;
        rig.controls.enabled = true;
        rig.resumeOrbitSoon();
        el.style.cursor = hovered >= 0 ? "grab" : "";
      }
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    };

    /**
     * On a node: hand it back to the layout, or lift it out where it stands.
     * On empty space: give the camera back to the rig, which re-frames.
     */
    const onDoubleClick = (e: MouseEvent) => {
      const rect = el.getBoundingClientRect();
      const hit = pickAt(
        nodes,
        camera,
        e.clientX - rect.left,
        e.clientY - rect.top,
        viewW,
        viewH,
      );

      if (hit < 0) {
        rig.reframe();
        redrawIdle();
        return;
      }

      const n = nodes[hit];
      if (pinned.has(hit)) {
        pinned.delete(hit);
        n.fx = null;
        n.fy = null;
        n.fz = null;
      } else {
        pinned.add(hit);
        n.fx = n.x;
        n.fy = n.y;
        n.fz = n.z;
      }
      nodeLayer.setPinned(pinned);
      // A one-shot kick rather than a raised target: alpha decays back on its
      // own, so a released node is reabsorbed without leaving the graph hot.
      if (!reduceMotion) sim.alpha(0.3);
      redrawIdle();
    };

    const onPointerLeave = () => {
      if (dragging >= 0) return;
      pointerInside = false;
      setHovered(-1);
      redrawIdle();
    };

    // ---- environment -----------------------------------------------------

    /**
     * The hull is metalness 0.7 and the wings 0.6, and a metallic surface has
     * almost no diffuse term — most of what it should show is a reflection of
     * whatever is around it. With scene.environment unset that reflection is
     * black, which is why the wings read as the darkest part of the craft:
     * they are the one metallic thing here with no emissive to fall back on.
     *
     * Generated from the scene rather than loaded, so the craft reflects this
     * sky rather than a stock one, and the project goes on shipping no assets,
     * no loader and no licence to track — the same reasoning spaceship.ts gives
     * for building the hull out of primitives.
     *
     * Run once. The result is a heavily blurred irradiance map, so it stays
     * convincing as the layout breathes and the sky drifts; regenerating it per
     * frame would mean six extra scene renders plus a convolution, for a
     * difference nothing on screen could resolve.
     */
    const buildEnvironment = () => {
      const pmrem = new THREE.PMREMGenerator(renderer);

      // Fog is exponential and scaled to the graph, so at sky distances it
      // resolves to flat void — capture it and the reflection carries none of
      // the colour it exists to pick up.
      const fogWas = scene.fog;
      scene.fog = null;

      // A craft should not light itself. Its additive exhaust would burn a
      // hotspot into its own reflection, and it is the only object here close
      // enough to the sample point to do that.
      const shipVisible = shipLayer?.objects.map((o) => o.visible);
      shipLayer?.objects.forEach((o) => (o.visible = false));

      // fromScene samples from the origin, which is where the graph is centred.
      // Its far plane defaults to 100 and the sky sits thousands of units out,
      // so leaving that alone would capture the graph and nothing behind it.
      const target = pmrem.fromScene(scene, 0, 1, camera.far);
      scene.environment = target.texture;
      // Assigning the environment is not enough on its own: fromScene renders
      // the scene to fill the cube, which compiles every standard material
      // against an environment of null, and they go on using that program.
      // Found the hard way -- without this the reflection is simply absent,
      // with no error and no warning.
      scene.traverse((o) => {
        const m = (o as Partial<THREE.Mesh>).material;
        if (m && !Array.isArray(m) && m.isMaterial) m.needsUpdate = true;
      });

      shipLayer?.objects.forEach((o, i) => (o.visible = shipVisible![i]));
      scene.fog = fogWas;
      pmrem.dispose();
      return target;
    };

    // ---- wiring ----------------------------------------------------------

    const ro = new ResizeObserver(resize);
    ro.observe(container);
    resize();

    if (reduceMotion) {
      // Arrive already laid out and framed, then never animate.
      sim.tick(SETTLE_TICKS);
      for (let i = 0; i < 240; i++) rig.update(nodes, 0);
      rig.controls.addEventListener("change", redrawIdle);
    } else {
      // Open on a formed graph rather than mid-expansion, so the camera is
      // never sitting inside the cloud on the first frames.
      sim.tick(PRESETTLE_TICKS);
      for (let i = 0; i < 200; i++) rig.update(nodes, 0);
    }
    // After the settle, so the cube sees a formed graph, and after syncScene,
    // which is what puts the far plane on the sky rather than on the opening
    // guess of 6000.
    syncScene(0);
    const environment = buildEnvironment();
    renderFrame(0);
    sync();

    el.addEventListener("pointerdown", onPointerDown, true);
    el.addEventListener("pointermove", onPointerMove);
    el.addEventListener("pointerup", endPointer);
    el.addEventListener("pointercancel", endPointer);
    el.addEventListener("pointerleave", onPointerLeave);
    el.addEventListener("dblclick", onDoubleClick);
    document.addEventListener("visibilitychange", sync);

    return () => {
      stop();
      ro.disconnect();
      el.removeEventListener("pointerdown", onPointerDown, true);
      el.removeEventListener("pointermove", onPointerMove);
      el.removeEventListener("pointerup", endPointer);
      el.removeEventListener("pointercancel", endPointer);
      el.removeEventListener("pointerleave", onPointerLeave);
      el.removeEventListener("dblclick", onDoubleClick);
      document.removeEventListener("visibilitychange", sync);
      rig.controls.removeEventListener("change", redrawIdle);
      rig.dispose();
      sim.stop();

      // A leaked renderer burns a WebGL context and browsers cap those at
      // roughly 16, so every mount has to give its context back.
      scene.clear();
      scene.environment = null;
      environment.dispose();
      deepField.dispose();
      nodeLayer.dispose();
      linkLayer.dispose();
      nebula.dispose();
      windLayer?.dispose();
      milkyWayLayer?.dispose();
      meteorLayer?.dispose();
      cometLayer?.dispose();
      shipLayer?.dispose();
      eyeLayer?.dispose();
      // The composer owns two full-size half-float targets and the bloom pass
      // owns a mip chain of five more, none of which the renderer knows about.
      bloomPass?.dispose();
      composer?.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      el.remove();
    };
    // `wind` changes what is in the scene, so flipping it rebuilds. The teardown
    // above is symmetric, so that is safe — just not something to do per frame.
  }, [wind, milkyWay, meteors, comet, spaceship, eyes, bloom]);

  return <div ref={containerRef} aria-hidden="true" className={className} />;
}
