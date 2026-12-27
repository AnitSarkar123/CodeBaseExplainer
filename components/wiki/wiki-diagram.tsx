"use client";

import { useMemo, useState } from "react";
import dagre from "@dagrejs/dagre";

import { parseDiagram } from "@/lib/wiki/mermaid";

// The docs reader's diagrams, drawn as SVG from the parsed mermaid text.
// Nodes and edges are the same stored facts the generator emitted, so the
// drawing can be interactive for free: hover highlights, clicking a node
// hands its label to the reader (which opens the map or the source explorer).

const NODE_H = 30;
const PAD = 16;
const ROW_H = 34;

function nodeWidth(label: string): number {
  return Math.max(96, label.length * 6.6 + 28);
}

function displayLabel(label: string, prefix: string): string {
  if (prefix === "") return label;
  if (label === prefix) return label;
  return label.startsWith(`${prefix}/`) ? label.slice(prefix.length + 1) : label;
}

/** The directory prefix every label shares, so boxes can show just the part that differs. */
function sharedPrefix(labels: string[]): string {
  if (labels.length < 2) return "";
  let prefix = labels[0];
  for (const label of labels) {
    while (!label.startsWith(prefix)) prefix = prefix.slice(0, -1);
    if (prefix === "") return "";
  }
  // A prefix ending mid-segment is not a directory shared by all.
  return prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
}

type FlowNode = { id: string; label: string };
type FlowEdge = { from: string; to: string; label: string };

function Flowchart({
  diagram,
  onNodeClick,
}: {
  diagram: { direction: "LR" | "TD"; nodes: FlowNode[]; edges: FlowEdge[]; note: string | null };
  onNodeClick?: (label: string) => void;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const horizontal = diagram.direction === "LR";
  const prefix = useMemo(() => sharedPrefix(diagram.nodes.map((node) => node.label).filter((label) => label !== "(root)")), [diagram]);

  const layout = useMemo(() => {
    type GraphLabel = { rankdir: "LR" | "TD"; nodesep: number; ranksep: number; marginx: number; marginy: number; width?: number; height?: number };
    type NodeLabel = { width: number; height: number; x?: number; y?: number };
    const g = new dagre.graphlib.Graph<GraphLabel, NodeLabel, object>();
    g.setGraph({ rankdir: diagram.direction, nodesep: 14, ranksep: 56, marginx: PAD, marginy: PAD });
    g.setDefaultEdgeLabel(() => ({}));
    for (const node of diagram.nodes) {
      g.setNode(node.id, { width: nodeWidth(displayLabel(node.label, prefix)), height: NODE_H });
    }
    for (const edge of diagram.edges) g.setEdge(edge.from, edge.to);
    dagre.layout(g);
    const position = new Map<string, { x: number; y: number; w: number }>();
    for (const node of diagram.nodes) {
      const placed = g.node(node.id);
      if (placed.x === undefined || placed.y === undefined) continue;
      position.set(node.id, { x: placed.x - placed.width / 2, y: placed.y - placed.height / 2, w: placed.width });
    }
    const graph = g.graph();
    return { position, width: graph.width ?? 400, height: graph.height ?? 200 };
  }, [diagram, prefix]);

  const { position, width, height } = layout;

  return (
    <div className="my-2 overflow-x-auto">
      <svg viewBox={`0 0 ${width} ${height + (diagram.note ? 18 : 0)}`} className="h-auto w-full" style={{ maxWidth: width }} role="img" aria-label="Architecture diagram">
      <defs>
        <marker id="wiki-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--edge)" />
        </marker>
      </defs>
      {diagram.edges.map((edge, i) => {
        const from = position.get(edge.from);
        const to = position.get(edge.to);
        if (!from || !to) return null;
        const active = hover === `${edge.from}->${edge.to}` || hover === edge.from || hover === edge.to;
        const x1 = horizontal ? from.x + from.w : from.x + from.w / 2;
        const y1 = horizontal ? from.y + NODE_H / 2 : from.y + NODE_H;
        const x2 = horizontal ? to.x : to.x + to.w / 2;
        const y2 = horizontal ? to.y + NODE_H / 2 : to.y;
        const midX = (x1 + x2) / 2;
        const midY = (y1 + y2) / 2;
        const d = horizontal
          ? `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`
          : `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
        return (
          <g key={i}>
            <path
              d={d}
              fill="none"
              stroke={active ? "var(--accent)" : "var(--edge)"}
              strokeWidth={active ? 1.75 : 1.25}
              markerEnd="url(#wiki-arrow)"
              onMouseEnter={() => setHover(`${edge.from}->${edge.to}`)}
              onMouseLeave={() => setHover(null)}
            />
            {edge.label && (
              <text
                x={midX}
                y={horizontal ? midY - 5 : midY}
                textAnchor="middle"
                className="font-mono"
                fontSize={9}
                fill={active ? "var(--accent)" : "var(--fg-muted)"}
                stroke="var(--surface)"
                strokeWidth={3}
                paintOrder="stroke"
              >
                {edge.label}
              </text>
            )}
          </g>
        );
      })}
      {diagram.nodes.map((node) => {
        const pos = position.get(node.id);
        if (!pos) return null;
        const active = hover === node.id;
        return (
          <g
            key={node.id}
            onMouseEnter={() => setHover(node.id)}
            onMouseLeave={() => setHover(null)}
            onClick={() => onNodeClick?.(node.label)}
            className={onNodeClick ? "cursor-pointer" : undefined}
          >
            <title>{node.label}</title>
            <rect
              x={pos.x}
              y={pos.y}
              width={pos.w}
              height={NODE_H}
              rx={6}
              fill={active ? "var(--raised)" : "var(--surface)"}
              stroke={active ? "var(--accent)" : "var(--line)"}
            />
            <text x={pos.x + pos.w / 2} y={pos.y + NODE_H / 2 + 3.5} textAnchor="middle" className="font-mono" fontSize={10} fill="var(--fg)">
              {displayLabel(node.label, prefix)}
            </text>
          </g>
        );
      })}
      {diagram.note && (
        <text x={PAD} y={height + 10} className="font-mono" fontSize={9.5} fill="var(--fg-muted)">
          {diagram.note}
        </text>
      )}
      </svg>
    </div>
  );
}

function Sequence({ diagram, onNodeClick }: { diagram: Extract<NonNullable<ReturnType<typeof parseDiagram>>, { kind: "sequence" }>; onNodeClick?: (label: string) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  const widthOf = (label: string): number => Math.max(110, Math.min(label.length, 40) * 6.2 + 24);
  const gap = 28;
  const xs = new Map<string, number>();
  let x = PAD;
  for (const participant of diagram.participants) {
    xs.set(participant.id, x + widthOf(participant.label) / 2);
    x += widthOf(participant.label) + gap;
  }
  const width = Math.max(x, ...diagram.messages.map((m) => Math.max(xs.get(m.from) ?? 0, xs.get(m.to) ?? 0)) ) + PAD;
  const lifelineEnd = PAD + 34 + diagram.messages.length * ROW_H + (diagram.note ? 30 : 6);

  return (
    <svg viewBox={`0 0 ${width} ${lifelineEnd}`} className="my-2 max-w-full" role="img" aria-label="Call sequence diagram">
      {diagram.participants.map((participant) => {
        const cx = xs.get(participant.id) ?? 0;
        const w = widthOf(participant.label);
        const active = hover === participant.id;
        return (
          <g key={participant.id}>
            <line x1={cx} y1={PAD + 28} x2={cx} y2={lifelineEnd - 6} stroke="var(--line)" strokeDasharray="3 4" />
            <g
              onMouseEnter={() => setHover(participant.id)}
              onMouseLeave={() => setHover(null)}
              onClick={() => onNodeClick?.(participant.label)}
              className={onNodeClick ? "cursor-pointer" : undefined}
            >
              <rect x={cx - w / 2} y={PAD} width={w} height={28} rx={6} fill={active ? "var(--raised)" : "var(--surface)"} stroke={active ? "var(--accent)" : "var(--line)"} />
              <text x={cx} y={PAD + 18} textAnchor="middle" className="font-mono" fontSize={9.5} fill="var(--fg)">
                {participant.label}
              </text>
            </g>
          </g>
        );
      })}
      {diagram.messages.map((message, i) => {
        const y = PAD + 34 + i * ROW_H;
        const x1 = xs.get(message.from) ?? 0;
        const x2 = xs.get(message.to) ?? 0;
        const active = hover === message.from || hover === message.to;
        return (
          <g key={i}>
            <line
              x1={x1}
              y1={y}
              x2={x2}
              y2={y}
              stroke={active ? "var(--accent)" : "var(--edge)"}
              strokeWidth={1.25}
              markerEnd="url(#wiki-arrow)"
            />
            <text x={(x1 + x2) / 2} y={y - 4} textAnchor="middle" className="font-mono" fontSize={9.5} fill={active ? "var(--accent)" : "var(--fg)"}>
              {message.text}
            </text>
          </g>
        );
      })}
      {diagram.note && (
        <text x={PAD} y={lifelineEnd - 2} className="font-mono" fontSize={9.5} fill="var(--fg-muted)">
          {diagram.note}
        </text>
      )}
    </svg>
  );
}

export function WikiDiagram({ body, onNodeClick }: { body: string; onNodeClick?: (kind: "subsystem" | "symbol", label: string) => void }) {
  const parsed = useMemo(() => parseDiagram(body), [body]);
  if (!parsed) return null;
  if (parsed.kind === "flowchart") {
    return <Flowchart diagram={parsed} onNodeClick={onNodeClick ? (label) => onNodeClick("subsystem", label) : undefined} />;
  }
  return <Sequence diagram={parsed} onNodeClick={onNodeClick ? (label) => onNodeClick("symbol", label) : undefined} />;
}
