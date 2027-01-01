import type { LessonScene } from "../lesson/schema.ts";
import type { VideoPlan } from "./plan.ts";

// A self-contained storyboard page: the scene's own nodes and edges, the
// plan's timing, a caption line and a progress bar. No framework and no
// network — open it in a browser, or record it headlessly (see docs/planned/video.md).
// The page only replays what the stored scene says; it is a drawing of the
// repository's structure, not a recording of the program running.

type Box = { id: string; label: string; kind: string; x: number; y: number; w: number; h: number };

function layout(scene: LessonScene, width: number, height: number): Box[] {
  const nodes = scene.nodes;
  if (nodes.length === 0) return [];
  const stageTop = height * 0.12;
  const stageHeight = height * 0.6;
  const margin = width * 0.06;
  const usableWidth = width - margin * 2;
  // A grid keeps the layout deterministic for any scene, whatever its shape.
  const cols = Math.min(nodes.length, Math.max(2, Math.round(Math.sqrt(nodes.length * 1.8))));
  const rows = Math.ceil(nodes.length / cols);
  const cellWidth = usableWidth / cols;
  const cellHeight = stageHeight / rows;
  const boxWidth = Math.min(cellWidth * 0.78, 320);
  const boxHeight = Math.min(cellHeight * 0.62, 92);
  return nodes.map((node, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    return {
      id: node.id,
      label: node.label,
      kind: node.component,
      x: margin + cellWidth * (col + 0.5),
      y: stageTop + cellHeight * (row + 0.5),
      w: boxWidth,
      h: boxHeight,
    };
  });
}

function json(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\u003c");
}

export function storyboardHtml(scene: LessonScene, plan: VideoPlan): string {
  const boxes = layout(scene, plan.width, plan.height);
  const edges = scene.edges.map((edge) => ({ id: edge.id, from: edge.from, to: edge.to, label: edge.label ?? "" }));
  const payload = json({ boxes, edges, plan, title: scene.title, summary: scene.summary });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${scene.title.replace(/[<>&]/g, "")}</title>
<style>
  html, body { margin: 0; padding: 0; background: #0b0f14; color: #e6edf3; font-family: ui-sans-serif, system-ui, sans-serif; }
  .stage { position: relative; width: ${plan.width}px; height: ${plan.height}px; overflow: hidden; background: #0b0f14; }
  svg { position: absolute; inset: 0; width: 100%; height: 100%; }
  .node rect { fill: #121821; stroke: #2a3644; stroke-width: 2; rx: 10; }
  .node.active rect { fill: #16324a; stroke: #4ea1f7; stroke-width: 4; }
  .node text { fill: #dbe6f1; font-size: ${Math.round(plan.width / 60)}px; text-anchor: middle; font-family: ui-monospace, monospace; }
  .node .kind { fill: #7c8fa4; font-size: ${Math.round(plan.width / 90)}px; }
  .edge path { fill: none; stroke: #3b4a5c; stroke-width: 2; }
  .edge.active path { stroke: #4ea1f7; stroke-width: 4; }
  .caption { position: absolute; left: 6%; right: 6%; bottom: ${plan.format === "portrait" ? "10%" : "9%"}; font-size: ${Math.round(plan.width / 26)}px; line-height: 1.25; text-align: center; background: rgba(11,15,20,0.82); padding: 18px 22px; border-radius: 12px; }
  .heading { position: absolute; left: 6%; top: 4%; font-size: ${Math.round(plan.width / 46)}px; font-weight: 600; }
  .step { position: absolute; left: 6%; top: 9.5%; color: #7c8fa4; font-size: ${Math.round(plan.width / 70)}px; }
  .bar { position: absolute; left: 0; right: 0; bottom: 0; height: 8px; background: #16202b; }
  .bar span { display: block; height: 100%; width: 0; background: #4ea1f7; }
</style>
</head>
<body>
<div class="stage" id="stage">
  <div class="heading" id="heading"></div>
  <div class="step" id="step"></div>
  <svg id="canvas" viewBox="0 0 ${plan.width} ${plan.height}"></svg>
  <div class="caption" id="caption"></div>
  <div class="bar"><span id="progress"></span></div>
</div>
<script>
const data = ${payload};
const ns = "http://www.w3.org/2000/svg";
const svg = document.getElementById("canvas");
const byId = new Map(data.boxes.map((b) => [b.id, b]));
const edgeGroup = document.createElementNS(ns, "g");
svg.appendChild(edgeGroup);
for (const edge of data.edges) {
  const a = byId.get(edge.from), b = byId.get(edge.to);
  if (!a || !b) continue;
  const g = document.createElementNS(ns, "g");
  g.setAttribute("class", "edge");
  g.setAttribute("data-id", edge.id);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M " + a.x + " " + (a.y + a.h / 2) + " C " + a.x + " " + (a.y + b.y) / 2 + ", " + b.x + " " + (a.y + b.y) / 2 + ", " + b.x + " " + (b.y - b.h / 2));
  g.appendChild(path);
  edgeGroup.appendChild(g);
}
const nodeGroup = document.createElementNS(ns, "g");
svg.appendChild(nodeGroup);
for (const box of data.boxes) {
  const g = document.createElementNS(ns, "g");
  g.setAttribute("class", "node");
  g.setAttribute("data-id", box.id);
  const rect = document.createElementNS(ns, "rect");
  rect.setAttribute("x", box.x - box.w / 2); rect.setAttribute("y", box.y - box.h / 2);
  rect.setAttribute("width", box.w); rect.setAttribute("height", box.h);
  const label = document.createElementNS(ns, "text");
  label.setAttribute("x", box.x); label.setAttribute("y", box.y);
  label.textContent = box.label.length > 28 ? box.label.slice(0, 27) + "…" : box.label;
  const kind = document.createElementNS(ns, "text");
  kind.setAttribute("class", "kind"); kind.setAttribute("x", box.x); kind.setAttribute("y", box.y + box.h * 0.28);
  kind.textContent = box.kind;
  g.appendChild(rect); g.appendChild(label); g.appendChild(kind);
  nodeGroup.appendChild(g);
}
const heading = document.getElementById("heading");
heading.textContent = data.title;
const stepEl = document.getElementById("step");
const caption = document.getElementById("caption");
const progress = document.getElementById("progress");
const duration = Math.max(data.plan.totalSeconds, 0.001);
const started = performance.now();
function render(now) {
  const t = Math.min((now - started) / 1000, duration);
  const segment = data.plan.segments.find((s) => t >= s.start && t < s.end) || data.plan.segments[data.plan.segments.length - 1];
  const cue = data.plan.cues.find((c) => t >= c.start && t < c.end);
  if (segment) {
    stepEl.textContent = segment.title;
    caption.textContent = cue ? cue.text : segment.narration;
    for (const g of nodeGroup.children) g.classList.toggle("active", segment.activeNodes.includes(g.getAttribute("data-id")));
    for (const g of edgeGroup.children) g.classList.toggle("active", segment.activeEdges.includes(g.getAttribute("data-id")));
  }
  progress.style.width = ((t / duration) * 100).toFixed(2) + "%";
  if ((now - started) / 1000 < duration) requestAnimationFrame(render);
  else window.__storyboardDone = true;
}
requestAnimationFrame(render);
window.__storyboardPlan = data.plan;
</script>
</body>
</html>`;
}
