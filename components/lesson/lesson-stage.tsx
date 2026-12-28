"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { isNodeVisible, type SceneFrame } from "@/lib/lesson/engine";
import { placeNodes, type PlacedNode } from "@/lib/lesson/layout";
import { DATA_COMPONENTS, type ComponentKind, type LessonEdge, type LessonScene, type TreeNodeData } from "@/lib/lesson/schema";
import { nodeAriaLabel } from "@/lib/lesson/a11y";
import { ComponentGlyph } from "./component-glyph";
import { DataVisual } from "./data-visual";

// The isometric stage: a pure renderer for one lesson scene and one engine
// frame. Nodes are 2.5D solids (or structured-data panels); edges are quadratic
// arcs whose packets are placed analytically from the frame. No lesson-specific
// code lives here — the scene data drives everything.

export type Selection = { kind: "node" | "edge"; id: string } | null;

const UX = 30;
const UY = 15;
const UZ = 26;
const HW = 0.62;
const HD = 0.62;
const HZ = 0.95;
const MIN_ZOOM = 0.45;
const MAX_ZOOM = 3.4;

const DATA_SET: ReadonlySet<string> = new Set(DATA_COMPONENTS);

type Pt = { x: number; y: number };

function project(x: number, y: number, z = 0): Pt {
  return { x: (x - y) * UX, y: (x + y) * UY - z * UZ };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

const KIND_COLOR: Record<ComponentKind, string> = {
  client: "var(--kind-4)",
  server: "var(--kind-1)",
  api: "var(--kind-1)",
  cache: "var(--outgoing)",
  database: "var(--incoming)",
  queue: "var(--kind-2)",
  worker: "var(--kind-3)",
  function: "var(--kind-1)",
  class: "var(--kind-2)",
  module: "var(--kind-3)",
  file: "var(--kind-4)",
  array: "var(--kind-2)",
  linkedList: "var(--kind-2)",
  tree: "var(--kind-3)",
  graph: "var(--kind-1)",
  matrix: "var(--kind-4)",
  tensor: "var(--kind-4)",
};

type Box = { top: Pt[]; right: Pt[]; left: Pt[]; center: Pt; label: Pt };

function boxOf(node: PlacedNode): Box {
  const x0 = node.x - HW;
  const x1 = node.x + HW;
  const y0 = node.y - HD;
  const y1 = node.y + HD;
  const bB = project(x1, y0, 0);
  const bC = project(x1, y1, 0);
  const bD = project(x0, y1, 0);
  const tA = project(x0, y0, HZ);
  const tB = project(x1, y0, HZ);
  const tC = project(x1, y1, HZ);
  const tD = project(x0, y1, HZ);
  return {
    top: [tA, tB, tC, tD],
    right: [tB, tC, bC, bB],
    left: [tD, tC, bC, bD],
    center: project(node.x, node.y, HZ),
    label: { x: project(node.x, node.y, 0).x, y: (node.x + node.y) * UY + HW * 2 * UY + 17 },
  };
}

function pointsOf(points: Pt[]): string {
  return points.map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(" ");
}

type EdgeGeometry = { a: Pt; control: Pt; b: Pt };

function edgeGeometry(nodes: Map<string, PlacedNode>, edge: LessonEdge): EdgeGeometry | null {
  const from = nodes.get(edge.from);
  const to = nodes.get(edge.to);
  if (!from || !to) return null;
  if (edge.from === edge.to) {
    // A self-loop (recursion): arc above the node.
    const base = project(from.x, from.y, HZ + 0.1);
    return {
      a: { x: base.x - 14, y: base.y - 2 },
      control: { x: base.x, y: base.y - 52 },
      b: { x: base.x + 14, y: base.y - 2 },
    };
  }
  const a = project(from.x, from.y, HZ + 0.1);
  const b = project(to.x, to.y, HZ + 0.1);
  const lift = edge.kind === "return" ? 0.8 : 1.3;
  const control = project((from.x + to.x) / 2, (from.y + to.y) / 2, HZ + lift);
  return { a, control, b };
}

function quadPoint(a: Pt, c: Pt, b: Pt, t: number): Pt {
  const mt = 1 - t;
  return {
    x: mt * mt * a.x + 2 * mt * t * c.x + t * t * b.x,
    y: mt * mt * a.y + 2 * mt * t * c.y + t * t * b.y,
  };
}

function treeShape(tree: TreeNodeData | undefined): { leaves: number; depth: number } {
  if (!tree) return { leaves: 1, depth: 0 };
  const children = tree.children ?? [];
  if (children.length === 0) return { leaves: 1, depth: 0 };
  let leaves = 0;
  let depth = 0;
  for (const child of children) {
    const shape = treeShape(child);
    leaves += shape.leaves;
    depth = Math.max(depth, shape.depth + 1);
  }
  return { leaves, depth };
}

/** The structured panel hugs its contents so small values stay small. */
function dataSize(node: PlacedNode): { w: number; h: number } {
  const data = node.data ?? {};
  switch (node.component) {
    case "array":
    case "linkedList": {
      const count = Math.min(6, (data.items ?? []).length);
      return { w: Math.max(40, count * 26 + 6), h: 30 };
    }
    case "matrix":
    case "tensor": {
      const rows = (data.rows ?? (data.values ? [data.values] : [])).slice(0, 4);
      const cols = Math.min(4, rows[0]?.length ?? 0);
      return { w: Math.max(40, cols * 18 + 10), h: Math.max(26, rows.length * 16 + 14) };
    }
    case "graph": {
      const vertices = data.graph?.vertices.length ?? 0;
      const radius = Math.max(22, Math.min(34, vertices * 6));
      return { w: radius * 2 + 30, h: radius * 2 + 30 };
    }
    case "tree": {
      const shape = treeShape(data.tree);
      return { w: Math.max(36, (shape.leaves - 1) * 22 + 30), h: Math.max(30, shape.depth * 22 + 28) };
    }
    default:
      return { w: 40, h: 30 };
  }
}

function boundsOf(nodes: PlacedNode[], edges: LessonEdge[]): { x: number; y: number; width: number; height: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const grow = (point: Pt): void => {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  };
  const map = new Map(nodes.map((node) => [node.id, node]));
  for (const node of nodes) {
    const box = boxOf(node);
    if (DATA_SET.has(node.component)) {
      const size = dataSize(node);
      grow({ x: box.center.x - size.w / 2 - 2, y: box.center.y - size.h / 2 - 2 });
      grow({ x: box.center.x + size.w / 2 + 2, y: box.center.y + size.h / 2 });
    } else {
      for (const point of [...box.top, ...box.right, ...box.left]) grow(point);
    }
    const half = (node.label.length * 6.3) / 2;
    grow({ x: box.label.x - half, y: box.label.y });
    grow({ x: box.label.x + half, y: box.label.y + 4 });
  }
  for (const edge of edges) {
    const geometry = edgeGeometry(map, edge);
    if (geometry) grow(geometry.control);
  }
  const pad = 46;
  return { x: minX - pad, y: minY - pad, width: maxX - minX + pad * 2, height: maxY - minY + pad * 2 };
}

function toViewBox(svg: SVGSVGElement, clientX: number, clientY: number): Pt {
  const ctm = svg.getScreenCTM();
  if (!ctm) return { x: clientX, y: clientY };
  const point = svg.createSVGPoint();
  point.x = clientX;
  point.y = clientY;
  const mapped = point.matrixTransform(ctm.inverse());
  return { x: mapped.x, y: mapped.y };
}

type LessonStageProps = {
  lesson: LessonScene;
  frame: SceneFrame;
  selection: Selection;
  onSelect: (selection: Selection) => void;
  reducedMotion: boolean;
};

export function LessonStage({ lesson, frame, selection, onSelect, reducedMotion }: LessonStageProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const placed = useMemo(() => placeNodes(lesson.nodes, lesson.edges), [lesson]);
  const nodeMap = useMemo(() => new Map(placed.map((node) => [node.id, node])), [placed]);
  const bounds = useMemo(() => boundsOf(placed, lesson.edges), [placed, lesson]);
  const visible = useMemo(() => new Set(placed.filter((node) => isNodeVisible(node, frame)).map((node) => node.id)), [placed, frame]);

  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 });
  const dragRef = useRef<{ pointerId: number; start: Pt; last: Pt; moved: boolean } | null>(null);
  const movedRef = useRef(false);
  const [dragging, setDragging] = useState(false);

  const zoomAt = useCallback((point: Pt, factor: number) => {
    setView((current) => {
      const zoom = clamp(current.zoom * factor, MIN_ZOOM, MAX_ZOOM);
      if (zoom === current.zoom) return current;
      const ratio = zoom / current.zoom;
      return { zoom, x: point.x - (point.x - current.x) * ratio, y: point.y - (point.y - current.y) * ratio };
    });
  }, []);

  const zoomBy = useCallback(
    (factor: number) => zoomAt({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }, factor),
    [bounds, zoomAt],
  );
  const fit = useCallback(() => setView({ zoom: 1, x: 0, y: 0 }), []);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      zoomAt(toViewBox(svg, event.clientX, event.clientY), event.deltaY < 0 ? 1.12 : 0.89);
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        zoomBy(1.25);
      } else if (event.key === "-") {
        event.preventDefault();
        zoomBy(0.8);
      } else if (event.key === "0") {
        event.preventDefault();
        fit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fit, zoomBy]);

  function onPointerDown(event: ReactPointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return;
    const svg = svgRef.current;
    if (!svg) return;
    const point = toViewBox(svg, event.clientX, event.clientY);
    dragRef.current = { pointerId: event.pointerId, start: point, last: point, moved: false };
    movedRef.current = false;
    svg.setPointerCapture(event.pointerId);
    setDragging(true);
  }

  function onPointerMove(event: ReactPointerEvent<SVGSVGElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const svg = svgRef.current;
    if (!svg) return;
    const point = toViewBox(svg, event.clientX, event.clientY);
    if (!drag.moved) {
      const dx = point.x - drag.start.x;
      const dy = point.y - drag.start.y;
      if (dx * dx + dy * dy < 9) return;
      drag.moved = true;
      movedRef.current = true;
    }
    const dx = point.x - drag.last.x;
    const dy = point.y - drag.last.y;
    drag.last = point;
    setView((current) => ({ ...current, x: current.x + dx, y: current.y + dy }));
  }

  function endDrag(event: ReactPointerEvent<SVGSVGElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    const svg = svgRef.current;
    if (svg?.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);
    if (drag.moved) window.setTimeout(() => (movedRef.current = false), 0);
  }

  const selectNode = (id: string) => {
    if (movedRef.current) return;
    onSelect(selection?.kind === "node" && selection.id === id ? null : { kind: "node", id });
  };
  const selectEdge = (id: string) => {
    if (movedRef.current) return;
    onSelect(selection?.kind === "edge" && selection.id === id ? null : { kind: "edge", id });
  };

  const ordered = useMemo(() => [...placed].sort((a, b) => a.x + a.y - (b.x + b.y)), [placed]);
  const transition = reducedMotion ? undefined : "stroke 220ms ease, stroke-width 220ms ease, opacity 220ms ease, fill 220ms ease";

  return (
    <div
      className="relative h-full w-full overflow-hidden"
      style={{ backgroundImage: "radial-gradient(var(--line) 1px, transparent 1px)", backgroundSize: "22px 22px" }}
    >
      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex justify-end p-2">
        <div className="pointer-events-auto flex items-center gap-0.5 rounded border border-line bg-surface/90 px-1 py-0.5 text-xs shadow-sm">
          <button type="button" onClick={() => zoomBy(0.8)} aria-label="Zoom out" title="Zoom out (-)" className="rounded px-1.5 py-0.5 hover:bg-raised">
            −
          </button>
          <span className="w-10 text-center font-mono text-[0.65rem] text-fg-muted">{Math.round(view.zoom * 100)}%</span>
          <button type="button" onClick={() => zoomBy(1.25)} aria-label="Zoom in" title="Zoom in (+)" className="rounded px-1.5 py-0.5 hover:bg-raised">
            +
          </button>
          <span className="mx-0.5 h-3 w-px bg-line" />
          <button type="button" onClick={fit} aria-label="Fit to view" title="Fit to view (0)" className="rounded px-1.5 py-0.5 hover:bg-raised">
            Fit
          </button>
        </div>
      </div>

      <svg
        ref={svgRef}
        viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`}
        className="h-full w-full touch-none select-none"
        style={{ cursor: dragging ? "grabbing" : "grab" }}
        role="application"
        aria-label={`${lesson.title} — interactive scene. ${frame.step.title}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClick={() => {
          if (!movedRef.current) onSelect(null);
        }}
      >
        <defs>
          <marker id="lesson-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--line)" />
          </marker>
          <marker id="lesson-arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--accent)" />
          </marker>
          <marker id="lesson-data-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M 0 0 L 8 4 L 0 8 z" fill="var(--fg-muted)" />
          </marker>
        </defs>

        <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}>
          {lesson.edges.map((edge) => {
            if (!visible.has(edge.from) || !visible.has(edge.to)) return null;
            const geometry = edgeGeometry(nodeMap, edge);
            if (!geometry) return null;
            const active = frame.activeEdges.includes(edge.id);
            const selected = selection?.kind === "edge" && selection.id === edge.id;
            const d = `M ${geometry.a.x} ${geometry.a.y} Q ${geometry.control.x} ${geometry.control.y} ${geometry.b.x} ${geometry.b.y}`;
            const mid = quadPoint(geometry.a, geometry.control, geometry.b, 0.5);
            const stroke = active || selected ? "var(--accent)" : "var(--edge)";
            const dashed = edge.kind === "return" || edge.branch !== undefined;
            return (
              <g key={edge.id}>
                <path
                  d={d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={12}
                  style={{ cursor: "pointer" }}
                  onClick={(event) => {
                    event.stopPropagation();
                    selectEdge(edge.id);
                  }}
                />
                <path
                  d={d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={selected ? 2.2 : active ? 1.8 : 1.1}
                  strokeDasharray={dashed ? "5 4" : undefined}
                  opacity={active || selected ? 1 : 0.5}
                  markerEnd={active || selected ? "url(#lesson-arrow-active)" : "url(#lesson-arrow)"}
                  style={{ transition, pointerEvents: "none" }}
                />
                {(active || selected) && (edge.label || edge.condition) && (
                  <text
                    x={mid.x}
                    y={mid.y - 6}
                    textAnchor="middle"
                    className="font-mono"
                    fontSize={9.5}
                    fill={active || selected ? "var(--accent)" : "var(--fg-muted)"}
                    stroke="var(--canvas)"
                    strokeWidth={4}
                    paintOrder="stroke"
                    style={{ transition, pointerEvents: "none" }}
                  >
                    {edge.label ?? edge.condition}
                  </text>
                )}
                {frame.flows
                  .filter((flow) => flow.edgeId === edge.id)
                  .flatMap((flow, flowIndex) =>
                    flow.packets.map((t, packetIndex) => {
                      const point = quadPoint(geometry.a, geometry.control, geometry.b, t);
                      return (
                        <g key={`${flowIndex}-${packetIndex}`} style={{ pointerEvents: "none" }}>
                          <circle cx={point.x} cy={point.y} r={6} fill="var(--accent)" opacity={0.18} />
                          <circle cx={point.x} cy={point.y} r={3} fill="var(--accent)" stroke="var(--surface)" strokeWidth={1} />
                        </g>
                      );
                    }),
                  )}
              </g>
            );
          })}

          {ordered.map((node) => {
            if (!visible.has(node.id)) return null;
            const box = boxOf(node);
            const active = frame.activeNodes.includes(node.id);
            const selected = selection?.kind === "node" && selection.id === node.id;
            const dimmed = frame.activeNodes.length > 0 && !active && !selected;
            const color = KIND_COLOR[node.component];
            const state = frame.nodeStates[node.id];
            const focused = active || selected;
            const label = nodeAriaLabel(node, focused, state);
            const onKeyDown = (event: React.KeyboardEvent<SVGGElement>) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                event.stopPropagation();
                selectNode(node.id);
              }
            };

            if (DATA_SET.has(node.component)) {
              const palette = {
                fill: `color-mix(in srgb, ${color} ${focused ? 26 : 12}%, var(--surface))`,
                stroke: focused ? color : "var(--line)",
                text: focused ? "var(--fg)" : "var(--fg-muted)",
              };
              const size = dataSize(node);
              return (
                <g
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  aria-label={label}
                  aria-pressed={selected}
                  onClick={(event) => {
                    event.stopPropagation();
                    selectNode(node.id);
                  }}
                  onKeyDown={onKeyDown}
                  style={{ cursor: "pointer", opacity: dimmed ? 0.55 : 1, transition, outline: "none" }}
                >
                  <title>{node.detail ?? node.label}</title>
                  <rect
                    x={box.center.x - size.w / 2}
                    y={box.center.y - size.h / 2}
                    width={size.w}
                    height={size.h}
                    rx={8}
                    fill={palette.fill}
                    fillOpacity={0.55}
                    stroke={palette.stroke}
                    strokeWidth={focused ? 1.3 : 1}
                    style={{ transition }}
                  />
                  <g transform={`translate(${box.center.x} ${box.center.y})`}>
                    <DataVisual node={node} active={focused} palette={palette} />
                  </g>
                  <text
                    x={box.center.x}
                    y={box.center.y + size.h / 2 + 13}
                    textAnchor="middle"
                    className="font-mono"
                    fontSize={10.5}
                    fill={focused ? "var(--fg)" : "var(--fg-muted)"}
                    stroke="var(--canvas)"
                    strokeWidth={4}
                    paintOrder="stroke"
                    style={{ transition, pointerEvents: "none" }}
                  >
                    {node.label}
                  </text>
                  {state && (
                    <text
                      x={box.center.x}
                      y={box.center.y + size.h / 2 + 25}
                      textAnchor="middle"
                      className="font-mono"
                      fontSize={8.5}
                      fill={focused ? "var(--accent)" : "var(--fg-muted)"}
                      stroke="var(--canvas)"
                      strokeWidth={3}
                      paintOrder="stroke"
                      style={{ pointerEvents: "none" }}
                    >
                      {state}
                    </text>
                  )}
                </g>
              );
            }

            const fillTop = `color-mix(in srgb, ${color} ${focused ? 30 : 18}%, var(--surface))`;
            const fillRight = `color-mix(in srgb, ${color} ${focused ? 18 : 10}%, var(--raised))`;
            const fillLeft = `color-mix(in srgb, ${color} ${focused ? 26 : 16}%, var(--raised))`;
            const stroke = focused ? color : "var(--line)";
            const labelFill = focused ? "var(--fg)" : "var(--fg-muted)";
            return (
              <g
                key={node.id}
                role="button"
                tabIndex={0}
                aria-label={label}
                aria-pressed={selected}
                onClick={(event) => {
                  event.stopPropagation();
                  selectNode(node.id);
                }}
                onKeyDown={onKeyDown}
                style={{
                  cursor: "pointer",
                  opacity: dimmed ? 0.55 : 1,
                  transition,
                  filter: focused ? "drop-shadow(0 3px 10px color-mix(in srgb, var(--accent) 35%, transparent))" : undefined,
                  outline: "none",
                }}
              >
                <title>{node.detail ?? node.label}</title>
                <polygon points={pointsOf(box.right)} style={{ fill: fillRight, stroke, strokeWidth: focused ? 1.4 : 1, transition }} />
                <polygon points={pointsOf(box.left)} style={{ fill: fillLeft, stroke, strokeWidth: focused ? 1.4 : 1, transition }} />
                <polygon points={pointsOf(box.top)} style={{ fill: fillTop, stroke, strokeWidth: focused ? 1.4 : 1, transition }} />
                <g transform={`translate(${box.center.x} ${box.center.y})`} style={{ color: focused ? "var(--fg)" : "var(--fg-muted)", transition, pointerEvents: "none" }}>
                  <ComponentGlyph kind={node.component} />
                </g>
                <text
                  x={box.label.x}
                  y={box.label.y}
                  textAnchor="middle"
                  className="font-mono"
                  fontSize={10.5}
                  fill={labelFill}
                  stroke="var(--canvas)"
                  strokeWidth={4}
                  paintOrder="stroke"
                  style={{ transition, pointerEvents: "none" }}
                >
                  {node.label}
                </text>
                {state && (
                  <text
                    x={box.label.x}
                    y={box.label.y + 12}
                    textAnchor="middle"
                    className="font-mono"
                    fontSize={8.5}
                    fill={focused ? "var(--accent)" : "var(--fg-muted)"}
                    stroke="var(--canvas)"
                    strokeWidth={3}
                    paintOrder="stroke"
                    style={{ pointerEvents: "none" }}
                  >
                    {state}
                  </text>
                )}
              </g>
            );
          })}
        </g>
      </svg>

      <div className="pointer-events-none absolute inset-x-0 bottom-1 z-10 flex items-center justify-between px-3 text-[0.65rem] text-fg-muted">
        <span>drag to pan · scroll to zoom · click a component</span>
        <span className="font-mono">{frame.activeNodes.length > 0 ? `${frame.activeNodes.length} active` : ""}</span>
      </div>
    </div>
  );
}
