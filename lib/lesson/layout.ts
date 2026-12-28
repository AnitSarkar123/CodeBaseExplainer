import type { LessonEdge, LessonNode } from "./schema.ts";

// Deterministic isometric placement. The scene gives optional layout hints
// (column, row, layer); whatever is missing is derived from the edge graph —
// a longest-path layer plus an even row inside the layer. Pure, so a plain
// script can compute the same coordinates as the browser.

export type PlacedNode = LessonNode & { x: number; y: number };

const X_GAP = 2.3;
const Y_GAP = 2.1;

export function computeLayers(nodes: LessonNode[], edges: LessonEdge[]): Map<string, number> {
  const layer = new Map<string, number>();
  // Seeded from the scene's layout hints so untouched nodes follow them.
  for (const node of nodes) layer.set(node.id, node.layout?.column ?? node.layout?.layer ?? 0);
  for (let pass = 0; pass < nodes.length; pass++) {
    let changed = false;
    for (const edge of edges) {
      if (edge.branch !== undefined) continue; // branches can run backwards
      const from = layer.get(edge.from);
      const to = layer.get(edge.to);
      if (from === undefined || to === undefined || from === to) continue;
      if (from + 1 > to) {
        layer.set(edge.to, from + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return layer;
}

export function placeNodes(nodes: LessonNode[], edges: LessonEdge[]): PlacedNode[] {
  const layers = computeLayers(nodes, edges);

  const columnOf = new Map<string, number>();
  for (const node of nodes) {
    const hint = node.layout;
    const column = hint?.column ?? hint?.layer ?? layers.get(node.id) ?? 0;
    columnOf.set(node.id, column);
  }

  const byColumn = new Map<number, string[]>();
  for (const node of nodes) {
    const column = columnOf.get(node.id) ?? 0;
    const list = byColumn.get(column) ?? [];
    list.push(node.id);
    byColumn.set(column, list);
  }

  const placed = new Map<string, PlacedNode>();
  for (const node of nodes) {
    const column = columnOf.get(node.id) ?? 0;
    const group = byColumn.get(column) ?? [node.id];
    const hintRow = node.layout?.row;
    const row = hintRow !== undefined ? hintRow : group.indexOf(node.id) - (group.length - 1) / 2;
    placed.set(node.id, { ...node, x: column * X_GAP, y: row * Y_GAP });
  }
  return nodes.map((node) => placed.get(node.id) as PlacedNode);
}
