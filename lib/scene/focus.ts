/**
 * What the graph is currently pointing at.
 *
 * Narrowing the graph to a subset and letting the rest fall back is one idea,
 * and describing it once means the node bodies, their glows, the halos, the
 * arcs and the pulses all dim against a single definition instead of each
 * layer growing its own — which is how those four drift apart.
 *
 * Hover is the only thing that narrows the graph today. The shape is kept
 * general because a filter is the same operation with a different source.
 */
export interface Focus {
  /** The node under the pointer, or -1. Takes the accent and the size bump. */
  primary: number;
  /** Nodes that stay lit. `null` lights the whole graph — the resting state. */
  lit: ReadonlySet<number> | null;
}

export const NO_FOCUS: Focus = { primary: -1, lit: null };

/**
 * Shared so the body, its glow, its halo and every arc touching it cannot
 * disagree. `primary` is tested separately because a neighbour set does not
 * contain the node it belongs to.
 */
export function isLit(focus: Focus, id: number): boolean {
  return focus.lit === null || id === focus.primary || focus.lit.has(id);
}

/** True while the viewer is pointing at one node. */
export function isHover(focus: Focus): boolean {
  return focus.primary >= 0;
}
