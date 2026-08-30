/**
 * Note titles for the generated vault.
 *
 * The graph is synthetic, so the titles are too — but they carry structure the
 * same way colour does. Every community draws its titles from one subject, so
 * searching a subject lights that cluster and nothing else. Random names would
 * have made search look like it worked while telling the viewer nothing about
 * the shape of the thing they were searching.
 */

/**
 * One subject per community, cycled the way CLUSTER_HUES is. Deliberately
 * spread across fields: neighbouring hubs are wired together by the ring, and
 * a run of titles from one discipline would read as a single cluster.
 */
const SUBJECTS = [
  "Distributed Systems", "Type Theory", "Phenomenology", "Cellular Automata",
  "Information Theory", "Graph Layout", "Category Theory", "Bayesian Inference",
  "Compiler Design", "Colour Perception", "Memory Palaces", "Orbital Mechanics",
  "Formal Verification", "Swarm Behaviour", "Signal Processing", "Cryptography",
  "Topology", "Renaissance Optics", "Systems Thinking", "Protein Folding",
  "Game Design", "Urban Planning", "Linguistic Drift", "Numerical Methods",
  "Cartography", "Sleep Research", "Fermentation", "Typography",
  "Glaciology", "Operant Conditioning", "Mycology", "Set Theory",
  "Ecology", "Acoustics", "Metallurgy", "Epidemiology",
  "Bird Migration", "Chaos Theory", "Archival Practice", "Lens Design",
  "Tidal Forces", "Knot Theory", "Fluid Dynamics", "Seed Banks",
] as const;

/**
 * Leaf titles. Every form keeps the cluster's own subject in the string, which
 * is what makes a subject search select a community rather than a scatter.
 * `other` is a second subject, so a few notes read as bridges between fields —
 * matching the cross-links the layout already draws.
 */
const LEAF_FORMS: ((subject: string, other: string) => string)[] = [
  (s) => `Notes on ${s}`,
  (s) => `${s}, revisited`,
  (s) => `${s} primer`,
  (s) => `On ${s}`,
  (s) => `${s} in practice`,
  (s) => `Why ${s} is hard`,
  (s) => `${s} — open questions`,
  (s) => `A short history of ${s}`,
  (s) => `Reading list: ${s}`,
  (s, o) => `${s} and ${o}`,
  (s, o) => `${s} vs ${o}`,
  (s) => `${s}, first pass`,
];

export function subjectFor(cluster: number): string {
  return SUBJECTS[cluster % SUBJECTS.length];
}

/**
 * Titles a whole vault at once rather than one node at a time, because the
 * duplicate pass needs to see every name that came before it. Forms are picked
 * by walking an offset stride through the list instead of at random, so one
 * cluster spends its whole form list before repeating any of it.
 */
export function titleVault(
  nodes: { id: number; cluster: number; hub: boolean }[],
): string[] {
  const titles = new Array<string>(nodes.length);
  const seen = new Map<string, number>();
  const leafIndex = new Map<number, number>();

  for (const n of nodes) {
    const subject = subjectFor(n.cluster);
    let title: string;
    if (n.hub) {
      // The hub is the subject itself: the note a community hangs off.
      title = subject;
    } else {
      const k = leafIndex.get(n.cluster) ?? 0;
      leafIndex.set(n.cluster, k + 1);
      const other = subjectFor(n.cluster + 1 + (k % 3));
      title = LEAF_FORMS[k % LEAF_FORMS.length](subject, other);
    }

    // Clusters run longer than the form list, so collisions are expected rather
    // than exceptional. Numbering them is what a real vault does too.
    const hits = seen.get(title) ?? 0;
    seen.set(title, hits + 1);
    titles[n.id] = hits === 0 ? title : `${title} (${hits + 1})`;
  }

  return titles;
}
