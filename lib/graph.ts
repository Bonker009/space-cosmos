/**
 * Obsidian-style graph view, in three dimensions. d3-force-3d supplies the
 * layout (link springs, octree repulsion, collision, recentring) and this module
 * adds the vault-shaped data plus a slow wander force so the graph keeps
 * drifting on its own instead of settling and freezing.
 *
 * The layout lives in abstract world units centred on the origin; the camera
 * does the framing, so viewport size never enters the simulation.
 */

import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  forceZ,
  type Force3D,
  type Simulation3D,
  type SimulationNodeDatum3D,
} from "d3-force-3d";
import type { SimulationLinkDatum } from "d3-force";
import { titleVault } from "./titles";

/** Deep space. Mirrored by the ground colour in app/globals.css. */
export const palette = {
  void: 0x070b1c,
  /** low degree: recedes into the dark, but must still register */
  leaf: 0x4472d8,
  /** high degree: the brightest thing on screen */
  hub: 0xd6e6ff,
  /** links inherit their endpoints' colours; this is only the hover accent */
  linkLit: 0xbcd6ff,
} as const;

/**
 * One hue per community, cycled. Deliberately narrow and cool: the sky behind
 * the graph is already gold and rose, and warm is reserved for nodes the viewer
 * is holding, so a full spectrum here would collide with both.
 *
 * Ordered so that consecutive clusters land far apart on the wheel — the ring
 * wires neighbouring hubs together, and walking the hues in order would give
 * every neighbour a near-identical colour.
 */
export const CLUSTER_HUES = [0.48, 0.645, 0.565, 0.735, 0.525, 0.69, 0.6] as const;

export interface GraphNode extends SimulationNodeDatum3D {
  id: number;
  /** Note name. The only human-readable thing about a node, so search reads it. */
  title: string;
  degree: number;
  r: number;
  /** 0..1 by degree; drives colour, emissive strength and halo size */
  weight: number;
  /** Community index: a hub and the leaves hanging off it. Drives hue. */
  cluster: number;
  hub: boolean;
  /** two slowly rotating angles giving spherical drift */
  wanderA: number;
  wanderB: number;
  wanderSpeedA: number;
  wanderSpeedB: number;
}

export type GraphLink = SimulationLinkDatum<GraphNode>;

export interface GraphData {
  nodes: GraphNode[];
  links: GraphLink[];
  /** adjacency by node id, for neighbour highlighting */
  neighbours: Set<number>[];
}

// --- tuning ---------------------------------------------------------------

/** Never zero, so the layout keeps ticking and is never frozen. */
export const ALPHA_TARGET = 0.015;
/** Warmer target while a node is being dragged. */
export const DRAG_ALPHA = 0.25;

const LINK_DISTANCE = 26;
const CHARGE = -95;
/** Repulsion reach, quoted at REFERENCE_NODES and grown with the cloud below. */
const CHARGE_MAX_DISTANCE = 260;
/** Node count the distance-based tuning above was chosen against. */
const REFERENCE_NODES = 700;
const CENTER_STRENGTH = 0.2;
/** Gravity toward the origin, so repulsion cannot inflate the cloud forever. */
const GRAVITY = 0.02;
const VELOCITY_DECAY = 0.42;

/** Per-tick steering force. Small, because damping integrates it over time. */
const WANDER_FORCE = 0.05;
const WANDER_TURN_MIN = 0.0009;
const WANDER_TURN_MAX = 0.0032;

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n));
}

function radiusFor(degree: number) {
  return 0.7 + Math.sqrt(degree) * 0.88;
}

function turnRate() {
  return (
    (WANDER_TURN_MIN + Math.random() * (WANDER_TURN_MAX - WANDER_TURN_MIN)) *
    (Math.random() < 0.5 ? -1 : 1)
  );
}

/**
 * Builds a vault-shaped graph: hubs joined in a loose ring, leaves hanging off
 * each hub, and a few cross-links so clusters read as one connected map.
 *
 * Initial positions are deliberately left unset — d3-force-3d seeds nodes on a
 * spherical distribution itself, which is the right 3D starting point.
 */
export function createGraphData(nodeTarget = 700): GraphData {
  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [];
  const degree: number[] = [];

  const push = (cluster: number) => {
    const id = nodes.length;
    nodes.push({
      id,
      // Filled once the whole vault exists: a title depends on whether the node
      // turned out to be a hub, and degree is not known until every link is in.
      title: "",
      degree: 0,
      r: 0,
      weight: 0,
      cluster,
      hub: false,
      wanderA: Math.random() * Math.PI * 2,
      wanderB: Math.random() * Math.PI * 2,
      // Each node turns at its own rate, so the drift never synchronises.
      wanderSpeedA: turnRate(),
      wanderSpeedB: turnRate(),
    });
    degree.push(0);
    return id;
  };

  const connect = (a: number, b: number) => {
    if (a === b) return;
    links.push({ source: a, target: b });
    degree[a]++;
    degree[b]++;
  };

  // ~11 nodes per cluster, so the hub count follows the requested total. The
  // ceiling is high enough to stay out of the way: it is the leaf budget below,
  // not the hub count, that decides how many nodes actually get built.
  const hubCount = clamp(Math.round(nodeTarget / 11), 12, 400);
  const hubs: number[] = [];
  // Each hub founds its own community; its leaves inherit the index below.
  for (let i = 0; i < hubCount; i++) hubs.push(push(i));

  for (let i = 0; i < hubCount; i++) connect(hubs[i], hubs[(i + 1) % hubCount]);
  for (let i = 0; i < hubCount; i += 3) connect(hubs[i], hubs[(i + 4) % hubCount]);

  // Leaves are handed out from a budget rather than drawn per hub, so the graph
  // lands on nodeTarget instead of drifting with the dice.
  let leafBudget = Math.max(0, nodeTarget - hubCount);

  for (let h = 0; h < hubs.length; h++) {
    const hub = hubs[h];
    // Whatever earlier hubs left on the table is spread over the ones still to
    // come, so the total holds while each cluster still varies in size.
    const share = leafBudget / (hubs.length - h);
    const leaves =
      leafBudget <= 0
        ? 0
        : Math.max(
            1,
            Math.min(leafBudget, Math.round(share * (0.55 + Math.random() * 0.9))),
          );
    leafBudget -= leaves;
    const own: number[] = [];
    for (let i = 0; i < leaves; i++) {
      const leaf = push(h);
      own.push(leaf);
      connect(hub, leaf);
    }
    // A few leaves link to each other; that is what gives clusters their texture.
    for (let i = 0; i < own.length; i++) {
      if (Math.random() < 0.26) {
        connect(own[i], own[(i + 1 + Math.floor(Math.random() * 2)) % own.length]);
      }
    }
  }

  // Rounding can leave a handful of the budget unspent; hang the remainder off
  // random hubs so the count lands exactly rather than a few nodes short.
  while (leafBudget > 0) {
    const h = Math.floor(Math.random() * hubs.length);
    connect(hubs[h], push(h));
    leafBudget--;
  }

  const crossCount = Math.round(nodes.length * 0.07);
  for (let i = 0; i < crossCount; i++) {
    connect(
      Math.floor(Math.random() * nodes.length),
      Math.floor(Math.random() * nodes.length),
    );
  }

  const neighbours: Set<number>[] = nodes.map(() => new Set<number>());
  for (const l of links) {
    const a = l.source as number;
    const b = l.target as number;
    neighbours[a].add(b);
    neighbours[b].add(a);
  }

  // Size and brightness carry the degree, so structure reads at a glance. On a
  // dark ground the ramp runs the other way than it did on paper: hubs glow.
  const maxDegree = Math.max(...degree);
  nodes.forEach((n, i) => {
    n.degree = degree[i];
    n.r = radiusFor(degree[i]);
    n.weight = Math.min(Math.sqrt(degree[i] / Math.max(maxDegree, 1)), 1);
    n.hub = degree[i] >= 5;
  });

  // Last, because a hub is named for its subject and a leaf is named after it.
  const titles = titleVault(nodes);
  nodes.forEach((n, i) => (n.title = titles[i]));

  return { nodes, links, neighbours };
}

/**
 * A steering force, not a random one: two angles rotate slowly, so drift curves
 * through space instead of twitching. Alpha is ignored on purpose — this is what
 * keeps the graph alive once the layout has settled.
 */
function wanderForce(): Force3D<GraphNode, GraphLink> {
  let nodes: GraphNode[] = [];

  const force = () => {
    for (const n of nodes) {
      // A held node follows the pointer, not the drift.
      if (n.fx != null || n.fy != null || n.fz != null) continue;
      n.wanderA += n.wanderSpeedA;
      n.wanderB += n.wanderSpeedB;
      // Spherical heading, so the wander uses all three axes evenly.
      const sinB = Math.sin(n.wanderB);
      n.vx = (n.vx ?? 0) + Math.cos(n.wanderA) * sinB * WANDER_FORCE;
      n.vy = (n.vy ?? 0) + Math.sin(n.wanderA) * sinB * WANDER_FORCE;
      n.vz = (n.vz ?? 0) + Math.cos(n.wanderB) * WANDER_FORCE;
    }
  };

  force.initialize = (n: GraphNode[]) => {
    nodes = n;
  };

  return force;
}

export function createSimulation(data: GraphData): Simulation3D<GraphNode, GraphLink> {
  return forceSimulation<GraphNode, GraphLink>(data.nodes, 3)
    .force(
      "link",
      forceLink<GraphNode, GraphLink>(data.links)
        .id((d) => d.id)
        .distance(LINK_DISTANCE),
    )
    .force(
      "charge",
      forceManyBody<GraphNode>()
        .strength(CHARGE)
        // A bigger cloud is wider, so a reach quoted for 700 nodes would only
        // ever push at close neighbours and the graph would pack into a ball.
        // Radius grows with the cube root of the count, so the reach does too.
        .distanceMax(
          CHARGE_MAX_DISTANCE *
            Math.max(1, Math.cbrt(data.nodes.length / REFERENCE_NODES)),
        ),
    )
    .force(
      "collide",
      forceCollide<GraphNode>()
        .radius((d) => d.r + 1.5)
        // Kept soft: a hard collision constraint reads as jitter at rest.
        .strength(0.35)
        .iterations(1),
    )
    .force("center", forceCenter<GraphNode>(0, 0, 0).strength(CENTER_STRENGTH))
    .force("x", forceX<GraphNode>(0).strength(GRAVITY))
    .force("y", forceY<GraphNode>(0).strength(GRAVITY))
    .force("z", forceZ<GraphNode>(0).strength(GRAVITY))
    .force("wander", wanderForce())
    .velocityDecay(VELOCITY_DECAY)
    .alphaTarget(ALPHA_TARGET);
}
