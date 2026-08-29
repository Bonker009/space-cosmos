/**
 * `d3-force-3d` ships no type declarations and `@types/d3-force-3d` does not
 * exist, so this describes the slice of the API we use. It builds on the
 * installed `@types/d3-force`, since the library is a drop-in for d3-force@3
 * and only adds the third dimension.
 */
declare module "d3-force-3d" {
  import type {
    Force,
    ForceCenter,
    ForceCollide,
    ForceLink,
    ForceManyBody,
    ForceX,
    ForceY,
    Simulation,
    SimulationLinkDatum,
    SimulationNodeDatum,
  } from "d3-force";

  /** Node data gains a z axis and a fixed-position fz. */
  export interface SimulationNodeDatum3D extends SimulationNodeDatum {
    z?: number | undefined;
    vz?: number | undefined;
    fz?: number | null | undefined;
  }

  /**
   * Custom forces are handed the dimension count as a third argument, which the
   * 2D typings do not describe. It is declared optional so a Force3D stays
   * assignable to the inherited `Simulation.force()` parameter type.
   */
  export interface Force3D<
    NodeDatum extends SimulationNodeDatum3D,
    LinkDatum extends SimulationLinkDatum<NodeDatum> | undefined,
  > extends Force<NodeDatum, LinkDatum> {
    (alpha: number): void;
    initialize?: (nodes: NodeDatum[], random: () => number, nDim?: number) => void;
  }

  export interface Simulation3D<
    NodeDatum extends SimulationNodeDatum3D,
    LinkDatum extends SimulationLinkDatum<NodeDatum> | undefined,
  > extends Simulation<NodeDatum, LinkDatum> {
    /** 1, 2 or 3. Also settable as the second argument to forceSimulation. */
    numDimensions(): number;
    numDimensions(dimensions: number): this;
  }

  export interface ForceZ<NodeDatum extends SimulationNodeDatum3D>
    extends Force<NodeDatum, undefined> {
    strength(): (d: NodeDatum, i: number, data: NodeDatum[]) => number;
    strength(
      strength: number | ((d: NodeDatum, i: number, data: NodeDatum[]) => number),
    ): this;
    z(): (d: NodeDatum, i: number, data: NodeDatum[]) => number;
    z(z: number | ((d: NodeDatum, i: number, data: NodeDatum[]) => number)): this;
  }

  export interface ForceCenter3D<NodeDatum extends SimulationNodeDatum3D>
    extends ForceCenter<NodeDatum> {
    z(): number;
    z(z: number): this;
  }

  export function forceSimulation<
    NodeDatum extends SimulationNodeDatum3D,
    LinkDatum extends SimulationLinkDatum<NodeDatum> | undefined = undefined,
  >(nodes?: NodeDatum[], numDimensions?: number): Simulation3D<NodeDatum, LinkDatum>;

  export function forceCenter<NodeDatum extends SimulationNodeDatum3D>(
    x?: number,
    y?: number,
    z?: number,
  ): ForceCenter3D<NodeDatum>;

  export function forceLink<
    NodeDatum extends SimulationNodeDatum3D,
    LinkDatum extends SimulationLinkDatum<NodeDatum>,
  >(links?: LinkDatum[]): ForceLink<NodeDatum, LinkDatum>;

  export function forceManyBody<
    NodeDatum extends SimulationNodeDatum3D,
  >(): ForceManyBody<NodeDatum>;

  export function forceCollide<
    NodeDatum extends SimulationNodeDatum3D,
  >(): ForceCollide<NodeDatum>;

  export function forceX<NodeDatum extends SimulationNodeDatum3D>(
    x?: number | ((d: NodeDatum, i: number, data: NodeDatum[]) => number),
  ): ForceX<NodeDatum>;

  export function forceY<NodeDatum extends SimulationNodeDatum3D>(
    y?: number | ((d: NodeDatum, i: number, data: NodeDatum[]) => number),
  ): ForceY<NodeDatum>;

  export function forceZ<NodeDatum extends SimulationNodeDatum3D>(
    z?: number | ((d: NodeDatum, i: number, data: NodeDatum[]) => number),
  ): ForceZ<NodeDatum>;
}
