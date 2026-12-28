"use client";

import type { JsonValue, LessonNode, TreeNodeData } from "@/lib/lesson/schema";

// Structured-data visuals for the data components (arrays, linked lists,
// trees, graphs, matrices, tensors). Drawn in screen coordinates, centred on
// the node's projected anchor; the stage positions and styles them.

function textOf(value: JsonValue): string {
  if (value === null) return "null";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return Array.isArray(value) ? `[${value.length}]` : "{…}";
}

function short(value: JsonValue, max = 4): string {
  const text = textOf(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

type Palette = { fill: string; stroke: string; text: string };

type DataVisualProps = { node: LessonNode; active: boolean; palette: Palette };

export function DataVisual({ node, active, palette }: DataVisualProps) {
  const data = node.data ?? {};
  const strokeWidth = active ? 1.4 : 1;
  const cell = (key: number | string, x: number, y: number, w: number, h: number, label: string) => (
    <g key={key}>
      <rect x={x} y={y} width={w} height={h} rx={3} fill={palette.fill} stroke={palette.stroke} strokeWidth={strokeWidth} />
      <text x={x + w / 2} y={y + h / 2 + 2.8} textAnchor="middle" fontSize={7.5} fill={palette.text} className="font-mono">
        {label}
      </text>
    </g>
  );

  switch (node.component) {
    case "array":
    case "linkedList": {
      const items = (data.items ?? []).slice(0, 6);
      if (items.length === 0) return cell(-1, -16, -10, 32, 20, "[]");
      const cellW = 26;
      const cellH = 22;
      const offset = -(items.length * cellW) / 2;
      const linked = node.component === "linkedList";
      return (
        <g>
          {items.map((value, index) => (
            <g key={index}>
              {cell(index, offset + index * cellW + 1, -cellH / 2, cellW - 2, cellH, short(value))}
              {linked && index < items.length - 1 && (
                <path
                  d={`M ${offset + (index + 1) * cellW - 1} 0 l 2 0`}
                  stroke={palette.stroke}
                  strokeWidth={strokeWidth}
                  markerEnd="url(#lesson-data-arrow)"
                />
              )}
            </g>
          ))}
        </g>
      );
    }
    case "matrix":
    case "tensor": {
      const rows: JsonValue[][] =
        data.rows ??
        (data.values ? [data.values] : []);
      if (rows.length === 0) return cell(-1, -16, -10, 32, 20, "∅");
      const cellW = 18;
      const cellH = 16;
      const visible = rows.slice(0, 4).map((row) => row.slice(0, 4));
      const width = visible[0].length * cellW;
      const height = visible.length * cellH;
      const offsetX = -width / 2;
      const offsetY = -height / 2;
      return (
        <g>
          {visible.map((row, rowIndex) =>
            row.map((value, colIndex) =>
              cell(
                `${rowIndex}-${colIndex}`,
                offsetX + colIndex * cellW + 1,
                offsetY + rowIndex * cellH + 1,
                cellW - 2,
                cellH - 2,
                short(value, 3),
              ),
            ),
          )}
          {node.component === "tensor" && Array.isArray(data.dims) && (
            <text x={0} y={offsetY + height + 11} textAnchor="middle" fontSize={7} fill={palette.stroke} className="font-mono">
              {data.dims.map((dim) => String(dim)).join("×")}
            </text>
          )}
        </g>
      );
    }
    case "graph": {
      const graph = data.graph;
      if (!graph || graph.vertices.length === 0) return cell(-1, -16, -10, 32, 20, "graph");
      const radius = Math.max(22, Math.min(34, graph.vertices.length * 6));
      const positions = new Map<string, { x: number; y: number }>();
      graph.vertices.forEach((vertex, index) => {
        const angle = (index / graph.vertices.length) * Math.PI * 2 - Math.PI / 2;
        positions.set(vertex, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
      });
      return (
        <g>
          {graph.edges.map(([from, to], index) => {
            const a = positions.get(from);
            const b = positions.get(to);
            if (!a || !b) return null;
            return <line key={index} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={palette.stroke} strokeWidth={strokeWidth} opacity={0.7} />;
          })}
          {graph.vertices.map((vertex) => {
            const point = positions.get(vertex);
            if (!point) return null;
            return (
              <g key={vertex}>
                <circle cx={point.x} cy={point.y} r={8} fill={palette.fill} stroke={palette.stroke} strokeWidth={strokeWidth} />
                <text x={point.x} y={point.y + 2.8} textAnchor="middle" fontSize={7.5} fill={palette.text} className="font-mono">
                  {vertex.slice(0, 2)}
                </text>
              </g>
            );
          })}
        </g>
      );
    }
    case "tree": {
      const root = data.tree;
      if (!root) return cell(-1, -16, -10, 32, 20, "tree");
      const placed: Array<{ x: number; y: number; value: JsonValue }> = [];
      const links: Array<{ from: { x: number; y: number }; to: { x: number; y: number } }> = [];
      let leaf = 0;
      const walk = (branch: TreeNodeData, depth: number): { x: number; y: number } => {
        const children = branch.children ?? [];
        let x = 0;
        if (children.length === 0) {
          x = leaf++;
        } else {
          const points = children.map((child) => walk(child, depth + 1));
          x = points.reduce((sum, point) => sum + point.x, 0) / points.length;
          for (const point of points) links.push({ from: { x, y: depth * 22 }, to: point });
        }
        const point = { x, y: depth * 22 };
        placed.push({ ...point, value: branch.value });
        return point;
      };
      walk(root, 0);
      const width = Math.max(1, leaf - 1);
      const shift = -(width * 22) / 2;
      return (
        <g transform={`translate(${shift} 0)`}>
          {links.map((link, index) => (
            <line key={index} x1={link.from.x * 22} y1={link.from.y} x2={link.to.x * 22} y2={link.to.y} stroke={palette.stroke} strokeWidth={strokeWidth} opacity={0.7} />
          ))}
          {placed.map((point, index) => (
            <g key={index} transform={`translate(${point.x * 22} ${point.y})`}>
              <circle r={8} fill={palette.fill} stroke={palette.stroke} strokeWidth={strokeWidth} />
              <text y={2.8} textAnchor="middle" fontSize={7.5} fill={palette.text} className="font-mono">
                {short(point.value, 3)}
              </text>
            </g>
          ))}
        </g>
      );
    }
    default:
      return null;
  }
}
