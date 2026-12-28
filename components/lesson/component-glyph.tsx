"use client";

import type { ComponentKind } from "@/lib/lesson/schema";

// Upright glyphs drawn on the top face of an isometric component. Stroke uses
// currentColor so the theme (and the active state) controls the colour.

export function ComponentGlyph({ kind }: { kind: ComponentKind }) {
  const stroke = {
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.25,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  const label = { fill: "currentColor", fontFamily: "var(--font-mono, monospace)", fontSize: 7, textAnchor: "middle" as const };

  switch (kind) {
    case "client":
      return (
        <g {...stroke}>
          <rect x={-7} y={-5} width={14} height={9} rx={1.5} />
          <path d="M-4 2h8M0 4v2" />
        </g>
      );
    case "server":
      return (
        <g {...stroke}>
          <rect x={-7} y={-6} width={14} height={5} rx={1} />
          <rect x={-7} y={1} width={14} height={5} rx={1} />
          <path d="M-4.5 -3.5h.01M-4.5 3.5h.01" />
        </g>
      );
    case "api":
      return (
        <g {...stroke}>
          <rect x={-8} y={-5} width={16} height={10} rx={2} />
          <path d="M-4.5 0h9M2 -2.5L4.5 0 2 2.5" />
        </g>
      );
    case "cache":
      return (
        <g {...stroke}>
          <path d="M1 -7 L-5 1h4l-1 6 6-8H0z" />
        </g>
      );
    case "database":
      return (
        <g {...stroke}>
          <ellipse cx={0} cy={-4.5} rx={7} ry={2.6} />
          <path d="M-7 -4.5v9c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6v-9M-7 0c0 1.4 3.1 2.6 7 2.6S7 1.4 7 0" />
        </g>
      );
    case "queue":
      return (
        <g {...stroke}>
          <rect x={-7} y={-5} width={5} height={4} rx={0.8} />
          <rect x={-1} y={-5} width={5} height={4} rx={0.8} />
          <rect x={-7} y={1} width={5} height={4} rx={0.8} />
          <rect x={-1} y={1} width={5} height={4} rx={0.8} />
        </g>
      );
    case "worker":
      return (
        <g {...stroke}>
          <circle cx={0} cy={0} r={6} />
          <path d="M0 -3.2V0l2.4 1.6" />
        </g>
      );
    case "function":
      return (
        <g>
          <text x={0} y={2.5} {...label} stroke="none">
            f(x)
          </text>
        </g>
      );
    case "class":
      return (
        <g {...stroke}>
          <rect x={-7} y={-6} width={14} height={5} rx={1} />
          <rect x={-7} y={1} width={14} height={5} rx={1} />
          <path d="M-2.5 -6v12" />
        </g>
      );
    case "module":
      return (
        <g {...stroke}>
          <rect x={-7} y={-6} width={5.5} height={5} rx={0.8} />
          <rect x={1.5} y={-6} width={5.5} height={5} rx={0.8} />
          <rect x={-7} y={1} width={5.5} height={5} rx={0.8} />
          <rect x={1.5} y={1} width={5.5} height={5} rx={0.8} />
        </g>
      );
    case "file":
      return (
        <g {...stroke}>
          <path d="M-5 -7h7l3 3v11h-10z" />
          <path d="M2 -7v3h3M-2.5 -1h5M-2.5 2h5" />
        </g>
      );
    default:
      // Data components draw their own visual; this is a fallback for empty data.
      return (
        <g {...stroke}>
          <rect x={-6} y={-5} width={12} height={10} rx={1} />
          <path d="M-2 -1h4M-2 2h4" />
        </g>
      );
  }
}
