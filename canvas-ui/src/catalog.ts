import {
  applySpecPatch,
  defineCatalog,
  type JsonPatch,
  type Spec,
  type UIElement,
} from "@json-render/core";
import {
  schema,
  standardComponentDefinitions,
  TuiToneSchema,
  type ActionDefinition,
  type ComponentDefinition,
} from "@json-render/tui/server";
import { z } from "zod";

const TagToneSchema = z.enum(["accent", "amber", "muted"]);

const customComponentDefinitions = {
  Header: {
    props: z.object({
      kicker: z.string().optional(),
      title: z.string(),
      subtitle: z.string().optional(),
      pills: z.array(z.object({ label: z.string(), value: z.string() })).optional(),
      size: z.number().optional(),
    }),
    slots: [],
    events: [],
    description: "Editorial report header with kicker, display title, subtitle, and metadata pills.",
    example: {
      kicker: "ARCHITECTURE & LIVE A/B",
      title: "Mesh Router Exploration",
      subtitle: "Comparing candidate vs baseline under steady load.",
      pills: [{ label: "cluster", value: "prod-1" }],
    },
  },
  Grid: {
    props: z.object({
      columns: z.number().int().min(1).max(6).optional(),
      gap: z.number().optional(),
      size: z.number().optional(),
    }),
    slots: ["default"],
    events: [],
    description: "Responsive multi-column grid container (e.g. 4-col KPI row or 2-col card pair).",
    example: { columns: 2, gap: 1 },
  },
  Callout: {
    props: z.object({
      title: z.string().optional(),
      content: z.string(),
      tone: TagToneSchema.optional(),
      size: z.number().optional(),
    }),
    slots: [],
    events: [],
    description: "Tinted callout or takeaway banner (accent teal, amber highlight, or muted).",
    example: { tone: "accent", title: "Takeaway", content: "Raising block size cut TTFT by 19 ms." },
  },
  Equation: {
    props: z.object({
      label: z.string().optional(),
      prose: z.string().optional(),
      latex: z.string(),
      vars: z.array(z.object({ sym: z.string(), desc: z.string() })).optional(),
      note: z.string().optional(),
      tag: z.string().optional(),
      tagTone: TagToneSchema.optional(),
      size: z.number().optional(),
    }),
    slots: [],
    events: [],
    description: "Display a LaTeX math equation card (KaTeX MathML on web, Unicode math in TUI) with optional variable legend.",
    example: {
      label: "Router Score",
      prose: "Composite score balancing KV prefix overlap and active decode load.",
      latex: "S(w, r) = \\lambda \\cdot \\frac{M(w, r)}{L(r)} - (1 - \\lambda) \\cdot \\frac{Q_w}{Q_{\\max}}",
      vars: [
        { sym: "M(w, r)", desc: "matched prefix blocks on worker w" },
        { sym: "Q_w", desc: "active queued tokens on worker w" },
      ],
    },
  },
  Stat: {
    props: z.object({
      title: z.string().optional(),
      value: z.union([z.string(), z.number()]),
      unit: z.string().optional(),
      delta: z.union([z.string(), z.number()]).optional(),
      tag: z.string().optional(),
      tagTone: TagToneSchema.optional(),
      tone: TuiToneSchema.optional(),
      size: z.number().optional(),
    }),
    slots: [],
    events: [],
    description: "Display a headline KPI metric card with uppercase label, prominent value, and delta.",
    example: { title: "Throughput", value: 1842, unit: "tok/s", delta: "+14.2%" },
  },
  BarChart: {
    props: z.object({
      title: z.string().optional(),
      subtitle: z.string().optional(),
      tag: z.string().optional(),
      tagTone: TagToneSchema.optional(),
      bars: z.array(
        z.object({
          label: z.string(),
          value: z.number(),
          tone: TuiToneSchema.optional(),
        }),
      ),
      max: z.number().optional(),
      size: z.number().optional(),
    }),
    slots: [],
    events: [],
    description: "Display labeled horizontal bars comparing numeric values.",
    example: {
      title: "Latency by stage (ms)",
      tag: "p95",
      bars: [
        { label: "prefill", value: 42 },
        { label: "decode", value: 118 },
      ],
    },
  },
  LineChart: {
    props: z.object({
      title: z.string().optional(),
      subtitle: z.string().optional(),
      tag: z.string().optional(),
      tagTone: TagToneSchema.optional(),
      series: z.array(
        z.object({
          name: z.string(),
          points: z.array(z.tuple([z.number(), z.number()])),
          tone: TuiToneSchema.optional(),
        }),
      ),
      min: z.number().optional(),
      max: z.number().optional(),
      size: z.number().optional(),
    }),
    slots: [],
    events: [],
    description: "Display one or more named (x, y) numeric series with legend and range.",
    example: {
      title: "Tokens/sec",
      tag: "live",
      series: [{ name: "candidate", points: [[0, 10], [1, 24], [2, 31]] }],
    },
  },
  Figure: {
    props: z.object({
      title: z.string().optional(),
      subtitle: z.string().optional(),
      svg: z.string(),
      caption: z.string().optional(),
      tag: z.string().optional(),
      tagTone: TagToneSchema.optional(),
      aspect: z.number().optional(),
      size: z.number().optional(),
    }),
    slots: [],
    events: [],
    description: "Display a self-contained SVG diagram or data chart (sanitized inline SVG on web, Kitty-graphics raster via resvg in TUI).",
    example: {
      title: "Architecture",
      svg: "<svg viewBox=\"0 0 200 60\" xmlns=\"http://www.w3.org/2000/svg\"><rect x=\"4\" y=\"4\" width=\"192\" height=\"52\" rx=\"6\" fill=\"#f0fdfa\" stroke=\"#0f766e\"/></svg>",
    },
  },
  Details: {
    props: z.object({
      summary: z.string(),
      open: z.boolean().optional(),
      size: z.number().optional(),
    }),
    slots: ["default"],
    events: [],
    description: "Collapsible disclosure section (native <details> on web, compact toggleable container in TUI).",
    example: { summary: "Show full data table", open: false },
  },
} satisfies Record<string, ComponentDefinition>;

export const componentDefinitions = {
  ...standardComponentDefinitions,
  ...customComponentDefinitions,
};

export const actionDefinitions = {
  canvasAction: {
    params: z.object({
      action: z.string(),
      to: z.string().optional(),
      data: z.record(z.string(), z.unknown()).optional(),
    }),
    description: "Send a canvas.action.v1 message back to the canvas owner or target endpoint.",
  },
} satisfies Record<string, ActionDefinition>;

export const catalog = defineCatalog(schema, {
  components: componentDefinitions,
  actions: actionDefinitions,
});

export interface LegacyPanel {
  id: string;
  kind: string;
  title?: string;
  width?: number;
  value?: string | number;
  unit?: string;
  delta?: string | number;
  series?: Array<{ name: string; points: Array<[number, number]> }>;
  bars?: Array<{ label: string; value: number }>;
  columns?: string[];
  rows?: unknown[][];
  text?: string;
}

/** Converts legacy `canvas.render.v1 { panels }` payloads into a shared json-render Spec. */
export function panelsToSpec(panels: LegacyPanel[], title?: string): Spec {
  const elements: Record<string, UIElement> = {};
  const childIds: string[] = [];

  for (const panel of panels) {
    if (!panel || typeof panel.id !== "string" || typeof panel.kind !== "string") continue;
    const key = `panel:${panel.id}`;
    childIds.push(key);
    const panelTitle = panel.title ?? panel.id;

    switch (panel.kind) {
      case "stat":
        elements[key] = {
          type: "Stat",
          props: {
            title: panelTitle,
            value: panel.value ?? "",
            ...(panel.unit !== undefined ? { unit: panel.unit } : {}),
            ...(panel.delta !== undefined ? { delta: panel.delta } : {}),
          },
          children: [],
        };
        break;
      case "line":
        elements[key] = {
          type: "LineChart",
          props: {
            title: panelTitle,
            series: (panel.series || []).map((s) => ({
              name: String(s.name ?? ""),
              points: Array.isArray(s.points) ? s.points : [],
            })),
          },
          children: [],
        };
        break;
      case "bar":
        elements[key] = {
          type: "BarChart",
          props: {
            title: panelTitle,
            bars: (panel.bars || []).map((b) => ({
              label: String(b.label ?? ""),
              value: Number(b.value) || 0,
            })),
          },
          children: [],
        };
        break;
      case "table":
        elements[key] = {
          type: "Stack",
          props: { direction: "vertical", border: "rounded", padding: 1, title: panelTitle },
          children: [`${key}:table`],
        };
        elements[`${key}:table`] = {
          type: "Table",
          props: {
            columns: (panel.columns || []).map((label) => ({ label: String(label) })),
            rows: (panel.rows || []).map((cells, idx) => ({
              value: String(idx),
              cells: Array.isArray(cells) ? cells.map((c) => String(c ?? "")) : [],
            })),
          },
          children: [],
        };
        break;
      case "text":
        elements[key] = {
          type: "Stack",
          props: { direction: "vertical", border: "rounded", padding: 1, title: panelTitle },
          children: [`${key}:text`],
        };
        elements[`${key}:text`] = {
          type: "Text",
          props: { content: String(panel.text ?? ""), wrap: true },
          children: [],
        };
        break;
      default:
        elements[key] = {
          type: "Text",
          props: { content: `Unsupported panel kind: ${panel.kind}`, tone: "muted" },
          children: [],
        };
    }
  }

  elements.root = {
    type: "Stack",
    props: {
      direction: "vertical",
      gap: 1,
      ...(title ? { title } : {}),
    },
    children: childIds,
  };

  return { root: "root", elements };
}

/** Applies a list of RFC 6902 JSON patches to a Spec without mutating the caller's object; skips malformed patches. */
export function applyPatches(spec: Spec, patches: readonly JsonPatch[]): Spec {
  const next = structuredClone(spec);
  for (const patch of patches) {
    try {
      applySpecPatch(next, patch);
    } catch {
      // Skip malformed patch so a single bad message cannot break replay or live updates.
    }
  }
  return next;
}

export function formatNumber(value: unknown): string {
  return typeof value === "number"
    ? value.toLocaleString(undefined, { maximumFractionDigits: 3 })
    : String(value ?? "");
}

export function computeLinePaths(
  series: ReadonlyArray<{ name: string; points: ReadonlyArray<readonly [number, number]> }>,
  width: number,
  height: number,
  fixedMin?: number,
  fixedMax?: number,
): { paths: Array<{ name: string; d: string }>; min: number; max: number } {
  const points = series.flatMap((s) => s.points);
  if (points.length === 0) return { paths: [], min: fixedMin ?? 0, max: fixedMax ?? 0 };
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const xmin = Math.min(...xs);
  const xmax = Math.max(...xs);
  const ymin = fixedMin ?? Math.min(...ys);
  const ymax = fixedMax ?? Math.max(...ys);
  const sx = (x: number) => (xmax === xmin ? width / 2 : ((x - xmin) / (xmax - xmin)) * width);
  const sy = (y: number) => (ymax === ymin ? height / 2 : height - ((y - ymin) / (ymax - ymin)) * height);
  const paths = series.map((s) => ({
    name: s.name,
    d: s.points.map((p, i) => `${i ? "L" : "M"}${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`).join(""),
  }));
  return { paths, min: ymin, max: ymax };
}
