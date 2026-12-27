// Parsing the mermaid the diagram generator emits back into data, so the docs
// reader can draw it as real SVG instead of a fenced code block. The parser
// only needs to understand the exact shapes lib/wiki/diagrams.ts produces —
// it is not a general mermaid parser, and anything it doesn't recognize
// falls back to the highlighted-code rendering.

export type FlowchartDiagram = {
  kind: "flowchart";
  direction: "LR" | "TD";
  nodes: Array<{ id: string; label: string }>;
  edges: Array<{ from: string; to: string; label: string }>;
  note: string | null;
};

export type SequenceDiagram = {
  kind: "sequence";
  participants: Array<{ id: string; label: string }>;
  messages: Array<{ from: string; to: string; text: string }>;
  note: string | null;
};

export type ParsedDiagram = FlowchartDiagram | SequenceDiagram;

function stripFences(body: string): string[] {
  const lines = body.split("\n");
  if (lines[0]?.startsWith("```")) lines.shift();
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
  if (lines.length > 0 && lines[lines.length - 1].startsWith("```")) lines.pop();
  return lines;
}

export function parseDiagram(body: string): ParsedDiagram | null {
  const lines = stripFences(body);
  const first = lines[0] ?? "";
  if (first.startsWith("flowchart")) return parseFlowchart(lines, first.endsWith("TD") ? "TD" : "LR");
  if (first.startsWith("sequenceDiagram")) return parseSequence(lines);
  return null;
}

function parseFlowchart(lines: string[], direction: "LR" | "TD"): FlowchartDiagram {
  const nodes = new Map<string, string>();
  const edges: FlowchartDiagram["edges"] = [];
  let note: string | null = null;

  for (const raw of lines.slice(1)) {
    const line = raw.trim();
    const node = /^(\w+)\["([^"]+)"\]$/.exec(line);
    if (node) {
      nodes.set(node[1], node[2]);
      continue;
    }
    // Architecture: a -->|"count"| b. Data flow: a -- "kind ×n" --> b.
    const labelledArrow = /^(\w+)\s*-->\s*\|"([^"]*)"\|\s*(\w+)$/.exec(line) ?? /^(\w+)\s*--\s*"([^"]*)"\s*-->\s*(\w+)$/.exec(line);
    if (labelledArrow) {
      edges.push({ from: labelledArrow[1], to: labelledArrow[3], label: labelledArrow[2] });
      continue;
    }
    if (line.startsWith("no ") || line.startsWith("Note")) note = line;
  }
  return {
    kind: "flowchart",
    direction,
    nodes: [...nodes].map(([id, label]) => ({ id, label })),
    edges,
    note,
  };
}

function parseSequence(lines: string[]): SequenceDiagram {
  const participants: SequenceDiagram["participants"] = [];
  const messages: SequenceDiagram["messages"] = [];
  let note: string | null = null;

  for (const raw of lines.slice(1)) {
    const line = raw.trim();
    const participant = /^participant\s+(\S+)\s+as\s+(.+)$/.exec(line);
    if (participant) {
      participants.push({ id: participant[1], label: participant[2] });
      continue;
    }
    const message = /^(\S+)->>(\S+):\s*(.+)$/.exec(line);
    if (message) {
      messages.push({ from: message[1], to: message[2], text: message[3] });
      continue;
    }
    const noteLine = /^Note over\s+\S+:\s*(.+)$/.exec(line);
    if (noteLine) note = noteLine[1];
  }
  return { kind: "sequence", participants, messages, note };
}
