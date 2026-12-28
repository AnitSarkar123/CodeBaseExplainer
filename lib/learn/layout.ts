import type { LearnEdge, LearnNode } from "./types.ts";

// Deterministic isometric placement. The model describes the graph, not the
// coordinates: layers come from the edges (longest path from a source layer),
// and everything inside a layer is spread evenly. Pure, so a plain script can
// run it.

const X_GAP = 1.9;
const Y_GAP = 1.85;

export function layoutNodes(nodes: Array<Omit<LearnNode, "x" | "y">>, edges: LearnEdge[]): LearnNode[] {
  const layer = new Map<string, number>();
  for (const node of nodes) layer.set(node.id, 0);

  // Longest-path layering with a hard pass cap; a cycle settles instead of
  // looping forever.
  for (let pass = 0; pass < nodes.length; pass++) {
    let changed = false;
    for (const edge of edges) {
      const from = layer.get(edge.from);
      const to = layer.get(edge.to);
      if (from === undefined || to === undefined) continue;
      if (from + 1 > to) {
        layer.set(edge.to, from + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const byLayer = new Map<number, string[]>();
  for (const node of nodes) {
    const index = layer.get(node.id) ?? 0;
    const list = byLayer.get(index) ?? [];
    list.push(node.id);
    byLayer.set(index, list);
  }

  const placed = new Map<string, LearnNode>();
  for (const node of nodes) {
    const index = layer.get(node.id) ?? 0;
    const group = byLayer.get(index) ?? [node.id];
    const row = group.indexOf(node.id);
    placed.set(node.id, {
      ...node,
      x: index * X_GAP,
      y: (row - (group.length - 1) / 2) * Y_GAP,
    });
  }
  return nodes.map((node) => placed.get(node.id) as LearnNode);
}
