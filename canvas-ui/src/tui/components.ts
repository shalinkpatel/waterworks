import type { Spec, UIElement } from "@json-render/core";
import {
  createChart,
  defaultTheme,
  definePrimitive,
  drawBox,
  drawImage,
  drawMeter,
  inset,
  split,
  text,
  type Frame,
  type Key,
  type Part,
  type PartFunction,
  type Rect,
  type RootFunction,
  type RootProps,
  type StyleInput,
  type Theme,
} from "tui";
import {
  standardComponents,
  type ComponentRegistry,
  type ComponentRenderContext,
} from "@json-render/tui";
import { formatNumber } from "../catalog";
import { buildHyperedgeGadget, renderFlowGraphSvg, solveExactMinCut, type FlowGraphProps } from "../flow";
import { computePlotLayout, renderPlotSvg, seriesColor, type PlotProps } from "../plot";
import { DISPLAY_MATH_EX_PER_ROW, drawCachedImage, renderMathImage, renderSvgImage } from "./math";

export const wwTuiTheme: Theme = {
  ...defaultTheme,
  primary: { fg: "#2dd4bf", bold: true },
  success: { fg: "#2dd4bf" },
  highlight: { fg: "#fbbf24", bold: true },
  border: { fg: "#3b4354" },
  muted: { fg: "#94a3b8" },
};

const SERIES_TONES = ["primary", "muted", "highlight", "success", "code", "destructive"] as const;

function toneStyle(frame: Frame, tone?: unknown): StyleInput {
  const theme = frame.theme as unknown as Record<string, StyleInput | undefined>;
  if (typeof tone === "string" && tone !== "default" && theme[tone]) {
    return theme[tone]!;
  }
  return {};
}

export interface ElementHit {
  key: string;
  type: string;
  title: string;
  rect: Rect;
}

export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CommentEntry {
  id: string;
  target: string;
  text: string;
  region: Region;
  replies: string[];
  cleared?: boolean;
  /** Content element keys to pin the comment marker to across TUI scrolls (live union rect). */
  anchorKeys?: string[];
  /** Scroll index fallback for empty-area comments with no hit elements. */
  scrollIdx?: number;
}

export interface DraftSelection {
  region: Region;
  panels: Array<{ id: string; title: string; kind: string }>;
  element?: { selector: string; tag: string; id: string; classes: string; text: string; panel: string };
  label: string;
}

export interface TuiInteractionBridge {
  mode: "area" | "element" | null;
  hoveredKey: string | null;
  dragStart: { x: number; y: number } | null;
  dragCurrent: { x: number; y: number } | null;
  bodyRect: Rect;
  hits: ElementHit[];
  comments: CommentEntry[];
  draft: DraftSelection | null;
  onSetMode: (mode: "area" | "element" | null) => void;
  onToggleComments: () => void;
  onPickComplete: (draft: DraftSelection) => void;
  onQuit: () => void;
}

const bridges = new WeakMap<object, TuiInteractionBridge>();

export function attachBridge(session: object, bridge: TuiInteractionBridge): void {
  bridges.set(session, bridge);
}

function getBridge(session: object): TuiInteractionBridge | undefined {
  return bridges.get(session);
}

export function rectToRegion(rect: Rect, bounds: Rect): Region {
  const bw = Math.max(1, bounds.columns);
  const bh = Math.max(1, bounds.rows);
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const x1 = clamp((rect.x - bounds.x) / bw);
  const y1 = clamp((rect.y - bounds.y) / bh);
  const x2 = clamp((rect.x + rect.columns - bounds.x) / bw);
  const y2 = clamp((rect.y + rect.rows - bounds.y) / bh);
  return { x: x1, y: y1, width: Math.max(0, x2 - x1), height: Math.max(0, y2 - y1) };
}

export function regionToRect(region: Region, bounds: Rect): Rect {
  const x = bounds.x + Math.round(region.x * bounds.columns);
  const y = bounds.y + Math.round(region.y * bounds.rows);
  const columns = Math.max(2, Math.round(region.width * bounds.columns));
  const rows = Math.max(1, Math.round(region.height * bounds.rows));
  return { x, y, columns, rows };
}

function hitTestPoint(hits: ElementHit[], x: number, y: number): ElementHit | null {
  let best: ElementHit | null = null;
  let bestArea = Infinity;
  for (const hit of hits) {
    const r = hit.rect;
    if (x >= r.x && x < r.x + r.columns && y >= r.y && y < r.y + r.rows) {
      const area = r.columns * r.rows;
      if (area <= bestArea) {
        best = hit;
        bestArea = area;
      }
    }
  }
  return best;
}

function overlappingHits(hits: ElementHit[], box: Rect): ElementHit[] {
  return hits.filter(
    (h) =>
      h.rect.x < box.x + box.columns &&
      box.x < h.rect.x + h.rect.columns &&
      h.rect.y < box.y + box.rows &&
      box.y < h.rect.y + h.rect.rows,
  );
}

function hitToDraft(hit: ElementHit, bounds: Rect): DraftSelection {
  return {
    region: rectToRegion(hit.rect, bounds),
    panels: [{ id: hit.key, title: hit.title, kind: hit.type }],
    element: {
      selector: `[data-spec-key="${hit.key}"]`,
      tag: hit.type,
      id: hit.key,
      classes: "",
      text: hit.title,
      panel: hit.key,
    },
    label: `<${hit.type}#${hit.key}> · ${hit.title}`,
  };
}

function areaToDraft(box: Rect, hits: ElementHit[], bounds: Rect): DraftSelection {
  const region = rectToRegion(box, bounds);
  const matched = overlappingHits(hits, box);
  const panels = matched.map((h) => ({ id: h.key, title: h.title, kind: h.type }));
  const label = panels.length
    ? `Area (${panels.map((p) => p.title).slice(0, 3).join(", ")}${panels.length > 3 ? "…" : ""})`
    : "Area (canvas)";
  return { region, panels, label };
}

function clampRect(rect: Rect, bounds: Rect): Rect {
  const x1 = Math.max(bounds.x, Math.min(bounds.x + bounds.columns, rect.x));
  const y1 = Math.max(bounds.y, Math.min(bounds.y + bounds.rows, rect.y));
  const x2 = Math.max(x1, Math.min(bounds.x + bounds.columns, rect.x + rect.columns));
  const y2 = Math.max(y1, Math.min(bounds.y + bounds.rows, rect.y + rect.rows));
  return { x: x1, y: y1, columns: x2 - x1, rows: y2 - y1 };
}

/** Draws a transparent thatched bounding box over a region (works on both light and dark terminals). */
function drawRegionBox(
  frame: Frame,
  rawRect: Rect,
  bounds: Rect,
  opts: { border: "rounded" | "heavy"; hatch?: boolean; badge?: string; title?: string },
): void {
  const r = clampRect(rawRect, bounds);
  if (r.columns < 2 || r.rows < 2) return;

  const cells = frame.cells;
  // Transparent background (no `bg`): works cleanly on both light and dark terminals.
  const hatchStyle = frame.styles.style({ fg: "#0f766e", dim: true });
  const shadeStyle = frame.styles.style({ fg: "#2dd4bf", dim: true });

  for (let y = r.y + 1; y < r.y + r.rows - 1; y++) {
    for (let x = r.x + 1; x < r.x + r.columns - 1; x++) {
      if (x < 0 || y < 0 || x >= cells.columns || y >= cells.rows) continue;
      const idx = y * cells.columns + x;
      const ch = cells.chars[idx];
      if (ch === 0 || ch === 32) {
        if (opts.hatch) {
          if ((x + y) % 3 === 0) {
            cells.chars[idx] = 0x2571; // ╱ sparse transparent diagonal hatch
            cells.widths[idx] = 1;
            cells.styles[idx] = hatchStyle;
          }
        } else if ((x + y) % 2 === 0) {
          cells.chars[idx] = 0x00b7; // · subtle transparent dot stipple for draft/hover
          cells.widths[idx] = 1;
          cells.styles[idx] = shadeStyle;
        }
      }
    }
  }

  drawBox(cells, r, {
    border: opts.border,
    style: frame.styles.style(frame.theme.primary),
    ...(opts.title ? { title: opts.title, titleStyle: frame.styles.style(frame.theme.primary) } : {}),
  });

  if (opts.badge) {
    text(frame, r.x, r.y, ` ${opts.badge} `, { fg: "#0f1115", bg: "#2dd4bf", bold: true }, bounds);
  }
}

function latexToUnicode(raw: string): string {
  return raw
    .replace(/\$([^$\n]+)\$/g, (_, m: string) =>
      m
        .replace(/\\alpha/g, "α")
        .replace(/\\beta/g, "β")
        .replace(/\\gamma/g, "γ")
        .replace(/\\lambda/g, "λ")
        .replace(/\\Phi/g, "Φ")
        .replace(/\\Delta/g, "Δ")
        .replace(/\\kappa/g, "κ")
        .replace(/\\tau/g, "τ")
        .replace(/\\tilde\{([^}]+)\}/g, "$1̃")
        .replace(/\\bar\{([^}]+)\}/g, "$1̄")
        .replace(/\\text\{([^}]+)\}/g, "$1")
        .replace(/\\mathcal\{([^}]+)\}/g, "$1")
        .replace(/\\mathbf\{1\}/g, "1")
        .replace(/\\dots/g, "…")
        .replace(/\\le/g, "≤")
        .replace(/\\ge/g, "≥")
        .replace(/\\in/g, "∈")
        .replace(/\\times/g, "×")
        .replace(/\\to/g, "→")
        .replace(/_\{?0\}?/g, "₀")
        .replace(/_\{?1\}?/g, "₁")
        .replace(/_\{?2\}?/g, "₂")
        .replace(/_\{?3\}?/g, "₃")
        .replace(/_\{?e\}?/g, "ₑ")
        .replace(/\\,|\\;|\\!/g, " ")
        .replace(/[{}]/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1");
}

function drawCardBox(frame: Frame, rect: Rect, title?: string, tag?: string, borderTone?: string): Rect {
  if (rect.columns < 4 || rect.rows < 3) return rect;
  const cleanTitle = title ? latexToUnicode(title) : undefined;
  const titleText = cleanTitle ? (tag ? `${cleanTitle} [${tag}]` : cleanTitle) : undefined;
  const inner = drawBox(frame.cells, rect, {
    border: "rounded",
    style: frame.styles.style(borderTone ? toneStyle(frame, borderTone) : frame.theme.border),
    ...(titleText
      ? { title: titleText, titleStyle: frame.styles.style(frame.theme.heading) }
      : {}),
  });
  return inset(inner, [0, 1]);
}

function wrapPills(pills: Array<{ label?: string; value?: string }>, cols: number): string[] {
  const maxW = Math.max(16, cols);
  const out: string[] = [];
  let cur = "";
  for (const p of pills) {
    const tok = `[${p.label ?? ""}: ${p.value ?? ""}]`;
    if (!cur) {
      cur = tok;
    } else if (cur.length + 2 + tok.length <= maxW) {
      cur += `  ${tok}`;
    } else {
      out.push(cur);
      cur = tok;
    }
  }
  if (cur) out.push(cur);
  return out;
}

const Header = (ctx: ComponentRenderContext) => {
  const props = ctx.node.props as Record<string, unknown>;
  const { x, y, columns, rows } = ctx.rect;
  if (columns <= 0 || rows <= 0) return;
  let row = y;
  if (typeof props.kicker === "string" && props.kicker && row < y + rows) {
    for (const wl of wrapInlineMathLine(props.kicker.toUpperCase(), columns)) {
      if (row >= y + rows) break;
      text(ctx.frame, x, row++, wl, ctx.frame.theme.primary, ctx.rect);
    }
  }
  if (typeof props.title === "string" && row < y + rows) {
    for (const wl of wrapInlineMathLine(props.title, columns)) {
      if (row >= y + rows) break;
      drawInlineMathLine(ctx.frame, x, row++, columns, wl, { bold: true }, ctx.rect);
    }
  }
  if (typeof props.subtitle === "string" && props.subtitle && row < y + rows) {
    for (const wl of wrapInlineMathLine(props.subtitle, columns)) {
      if (row >= y + rows) break;
      drawInlineMathLine(ctx.frame, x, row++, columns, wl, ctx.frame.theme.muted, ctx.rect);
    }
  }
  const pills = Array.isArray(props.pills) ? (props.pills as Array<{ label?: string; value?: string }>) : [];
  if (pills.length > 0 && row < y + rows) {
    for (const pl of wrapPills(pills, columns)) {
      if (row >= y + rows) break;
      text(ctx.frame, x, row++, pl, ctx.frame.theme.muted, ctx.rect);
    }
  }
  if (row < y + rows) {
    text(ctx.frame, x, row, "─".repeat(Math.max(1, columns)), ctx.frame.theme.border, ctx.rect);
  }
};

const Grid = (ctx: ComponentRenderContext) => {
  const props = ctx.node.props as Record<string, unknown>;
  const children = ctx.node.children;
  if (children.length === 0) return;
  const cols = Math.min(children.length, Math.max(1, Number(props.columns) || 2));
  const gap = typeof props.gap === "number" ? Math.max(0, Math.floor(props.gap)) : 1;
  const rowCount = Math.ceil(children.length / cols);

  const rowRects =
    rowCount === 1
      ? [ctx.rect]
      : split(
          ctx.rect,
          "rows",
          Array.from({ length: rowCount }, () => -1),
          gap,
        );

  for (let r = 0; r < rowCount; r++) {
    const slice = children.slice(r * cols, (r + 1) * cols);
    const colRects =
      slice.length === 1
        ? [rowRects[r]]
        : split(
            rowRects[r],
            "columns",
            Array.from({ length: slice.length }, () => -1),
            gap,
          );
    for (let c = 0; c < slice.length; c++) {
      ctx.renderNode(slice[c], colRects[c]);
    }
  }
};

const Callout = (ctx: ComponentRenderContext) => {
  const props = ctx.node.props as Record<string, unknown>;
  const title = typeof props.title === "string" ? props.title : undefined;
  const content = String(props.content ?? "");
  const tone = props.tone === "amber" ? "highlight" : props.tone === "muted" ? "muted" : "primary";
  const inner = drawCardBox(ctx.frame, ctx.rect, title, undefined, tone);
  if (inner.rows <= 0 || inner.columns <= 0) return;
  const style = toneStyle(ctx.frame, tone);
  let row = inner.y;
  for (const para of content.split("\n")) {
    if (row >= inner.y + inner.rows) break;
    if (para.trim() === "") {
      row++;
      continue;
    }
    const clean = para.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1");
    for (const wl of wrapInlineMathLine(clean, inner.columns)) {
      if (row >= inner.y + inner.rows) break;
      drawInlineMathLine(ctx.frame, inner.x, row++, inner.columns, wl, style, inner);
    }
  }
};

const INLINE_MATH_RE = /(\\\(.+?\\\)|\$[^$\n]+\$)/g;

/** Visual column estimate of an inline-math-containing token so wrapping preserves `$...$` intact. */
function estimateVisualLen(token: string): number {
  if (token.startsWith("$") || token.startsWith("\\(")) {
    const inner = token.startsWith("\\(") ? token.slice(2, -2) : token.slice(1, -1);
    return Math.max(2, Math.min(32, Math.ceil(latexToUnicode(`$${inner}$`).length * 1.35) + 1));
  }
  return token.length;
}

/** Word-wraps a single paragraph line while keeping `$...$` / `\(...\)` expressions unbroken. */
function wrapInlineMathLine(line: string, maxCols: number, contIndent = ""): string[] {
  const safeCols = Math.max(12, maxCols - 1);
  if (maxCols <= 8) return [line];
  maxCols = safeCols;
  const pieces: string[] = [];
  let last = 0;
  INLINE_MATH_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_MATH_RE.exec(line)) !== null) {
    if (m.index > last) {
      for (const w of line.slice(last, m.index).split(/\s+/)) if (w) pieces.push(w);
    }
    pieces.push(m[0]);
    last = m.index + m[0].length;
  }
  if (last < line.length) {
    for (const w of line.slice(last).split(/\s+/)) if (w) pieces.push(w);
  }
  if (pieces.length === 0) return [""];

  const out: string[] = [];
  let cur = "";
  let curLen = 0;
  for (const tok of pieces) {
    const tlen = estimateVisualLen(tok);
    if (!cur) {
      cur = tok;
      curLen = tlen;
    } else if (curLen + 1 + tlen <= maxCols) {
      cur += " " + tok;
      curLen += 1 + tlen;
    } else {
      out.push(cur);
      cur = contIndent + tok;
      curLen = contIndent.length + tlen;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** Draws a single terminal line with inline `$...$` / `\(...\)` LaTeX segments typeset via Kitty graphics. */
function drawInlineMathLine(
  frame: Frame,
  x: number,
  y: number,
  maxCols: number,
  line: string,
  baseStyle: StyleInput,
  clip: Rect,
): void {
  let col = x;
  const limit = x + maxCols;
  let last = 0;
  INLINE_MATH_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_MATH_RE.exec(line)) !== null && col < limit) {
    if (match.index > last) {
      const plain = line.slice(last, match.index);
      text(frame, col, y, plain, baseStyle, clip);
      col += plain.length;
    }
    if (col >= limit) break;
    const tok = match[0];
    const latex = tok.startsWith("\\(") ? tok.slice(2, -2) : tok.slice(1, -1);
    const remaining = limit - col;
    // Fixed maxWidthPx so identical inline symbols ($u$, $w$, $\gamma$) always hit cache regardless of column!
    const raster = renderMathImage(latex, {
      display: false,
      color: "#2dd4bf",
      maxWidthPx: 960,
    });
    if (raster) {
      const cols = Math.min(remaining, Math.max(1, Math.ceil((raster.widthEx / raster.heightEx) * 2.0)));
      drawCachedImage(frame, { x: col, y, columns: cols, rows: 1 }, raster.image, raster.png);
      col += cols;
    } else {
      const fb = latexToUnicode(tok);
      text(frame, col, y, fb, frame.theme.primary, clip);
      col += fb.length;
    }
    last = match.index + tok.length;
  }
  if (last < line.length && col < limit) {
    text(frame, col, y, line.slice(last), baseStyle, clip);
  }
}

const Markdown = (ctx: ComponentRenderContext) => {
  const content = String((ctx.node.props as Record<string, unknown>)?.content ?? "");
  const { x, y, columns, rows } = ctx.rect;
  if (columns <= 0 || rows <= 0) return;
  const lines = content.split("\n");
  let row = y;
  for (const raw of lines) {
    if (row >= y + rows) break;
    if (raw.trim() === "") {
      row++;
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(raw);
    if (heading) {
      const lvl = heading[1].length;
      const style: StyleInput = lvl <= 2 ? { fg: "#f1f5f9", bold: true } : { fg: "#2dd4bf", bold: true };
      for (const wl of wrapInlineMathLine(heading[2], columns)) {
        if (row >= y + rows) break;
        drawInlineMathLine(ctx.frame, x, row++, columns, wl, style, ctx.rect);
      }
      continue;
    }
    const isBullet = /^\s*[-*]\s+/.test(raw);
    const clean = raw
      .replace(/^\s*[-*]\s+/, "• ")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1");
    for (const wl of wrapInlineMathLine(clean, columns, isBullet ? "  " : "")) {
      if (row >= y + rows) break;
      drawInlineMathLine(ctx.frame, x, row++, columns, wl, ctx.frame.theme.muted, ctx.rect);
    }
  }
};

const Table = (ctx: ComponentRenderContext) => {
  const props = ctx.node.props as Record<string, unknown>;
  const columns = (Array.isArray(props.columns) ? props.columns : []) as Array<{ label?: string; align?: string }>;
  const rows = (Array.isArray(props.rows) ? props.rows : []) as Array<{ value?: string; cells?: string[] }>;
  const { x, y, columns: W, rows: H } = ctx.rect;
  if (W <= 4 || H <= 2 || columns.length === 0) return;

  const nCols = columns.length;
  const widths: number[] = [];
  if (nCols === 2) {
    const w0 = Math.max(16, Math.min(34, Math.floor(W * 0.28)));
    widths.push(w0, Math.max(12, W - w0 - 2));
  } else {
    const each = Math.max(8, Math.floor((W - (nCols - 1) * 2) / nCols));
    for (let i = 0; i < nCols; i++) widths.push(each);
  }

  let row = y;
  let cx = x;
  for (let c = 0; c < nCols; c++) {
    const lbl = latexToUnicode(String(columns[c]?.label ?? "")).toUpperCase();
    text(ctx.frame, cx, row, lbl.slice(0, widths[c]), { fg: "#94a3b8", bold: true }, ctx.rect);
    cx += widths[c] + 2;
  }
  row++;
  if (row < y + H) {
    text(ctx.frame, x, row++, "─".repeat(Math.max(1, W)), ctx.frame.theme.border, ctx.rect);
  }
  for (const r of rows) {
    if (row >= y + H) break;
    const cells = Array.isArray(r.cells) ? r.cells : [];
    const wrappedCells = cells.map((cell, c) =>
      wrapInlineMathLine(
        String(cell ?? "").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1"),
        widths[c] ?? 12,
      ),
    );
    const maxLines = Math.max(1, ...wrappedCells.map((wc) => Math.min(8, wc.length)));
    for (let li = 0; li < maxLines && row < y + H; li++) {
      let rx = x;
      for (let c = 0; c < nCols; c++) {
        const line = wrappedCells[c]?.[li] ?? "";
        if (line) {
          const clip: Rect = { x: rx, y: row, columns: widths[c], rows: 1 };
          drawInlineMathLine(ctx.frame, rx, row, widths[c], line, c === 0 ? { fg: "#e2e8f0" } : ctx.frame.theme.muted, clip);
        }
        rx += widths[c] + 2;
      }
      row++;
    }
  }
};

const Equation = (ctx: ComponentRenderContext) => {
  const props = ctx.node.props as Record<string, unknown>;
  const label = typeof props.label === "string" ? props.label : "Equation";
  const tag = typeof props.tag === "string" ? props.tag : undefined;
  const inner = drawCardBox(ctx.frame, ctx.rect, label, tag);
  if (inner.rows <= 0 || inner.columns <= 0) return;

  let row = inner.y;
  if (typeof props.prose === "string" && props.prose) {
    for (const wl of wrapInlineMathLine(props.prose.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1"), inner.columns)) {
      if (row >= inner.y + inner.rows) break;
      drawInlineMathLine(ctx.frame, inner.x, row++, inner.columns, wl, ctx.frame.theme.muted, inner);
    }
  }
  const vars = Array.isArray(props.vars) ? (props.vars as Array<{ sym?: string; desc?: string }>) : [];
  const wrappedVars = vars.map((v) =>
    wrapInlineMathLine(
      `  $${String(v.sym ?? "")}$ — ${String(v.desc ?? "").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1")}`,
      inner.columns,
      "    ",
    ),
  );
  const noteLines = typeof props.note === "string" && props.note
    ? wrapInlineMathLine(String(props.note).replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1"), inner.columns)
    : [];
  const footerRows = wrappedVars.reduce((n, ls) => n + ls.length, 0) + noteLines.length;
  const remainingTotal = Math.max(1, inner.y + inner.rows - row - footerRows);

  const latex = String(props.latex ?? "");
  // Fixed maxWidthPx so display equations keep one stable cache entry & Kitty image ID across scrolls.
  const raster = renderMathImage(latex, {
    display: true,
    color: "#2dd4bf",
    maxWidthPx: 2600,
  });
  if (raster && remainingTotal >= 1) {
    // Content sizes height at constant DISPLAY_MATH_EX_PER_ROW; only scales down if wider than inner.columns.
    const naturalRows = Math.max(1, Math.round(raster.heightEx / DISPLAY_MATH_EX_PER_ROW));
    const naturalCols = Math.max(4, Math.ceil((raster.widthEx / raster.heightEx) * naturalRows * 2.0));
    const scale = Math.min(1, inner.columns / naturalCols, remainingTotal / naturalRows);
    const imgRows = Math.max(1, Math.ceil(naturalRows * scale));
    const imgCols = Math.min(inner.columns, Math.max(4, Math.round(naturalCols * scale)));
    const xOff = inner.x + Math.max(0, Math.floor((inner.columns - imgCols) / 2));
    drawCachedImage(ctx.frame, { x: xOff, y: row, columns: imgCols, rows: imgRows }, raster.image, raster.png);
    row += imgRows;
  } else if (row < inner.y + inner.rows) {
    text(ctx.frame, inner.x, row++, latex, { ...ctx.frame.theme.primary, bold: true }, inner);
  }

  for (const vLines of wrappedVars) {
    for (const wl of vLines) {
      if (row >= inner.y + inner.rows - noteLines.length) break;
      drawInlineMathLine(ctx.frame, inner.x, row++, inner.columns, wl, ctx.frame.theme.muted, inner);
    }
  }
  for (const nl of noteLines) {
    if (row >= inner.y + inner.rows) break;
    drawInlineMathLine(ctx.frame, inner.x, row++, inner.columns, nl, ctx.frame.theme.muted, inner);
  }
};

const Figure = (ctx: ComponentRenderContext) => {
  const props = ctx.node.props as Record<string, unknown>;
  const title = typeof props.title === "string" ? props.title : undefined;
  const tag = typeof props.tag === "string" ? props.tag : undefined;
  const pct = typeof props.maxWidthPct === "number" ? Math.max(15, Math.min(100, props.maxWidthPct)) : 100;
  const cardRect = pct < 100
    ? (() => {
        const w = Math.max(24, Math.floor((ctx.rect.columns * pct) / 100));
        return { x: ctx.rect.x + Math.floor((ctx.rect.columns - w) / 2), y: ctx.rect.y, columns: w, rows: ctx.rect.rows };
      })()
    : ctx.rect;
  const inner = drawCardBox(ctx.frame, cardRect, title, tag);
  if (inner.rows <= 0 || inner.columns <= 0) return;

  let row = inner.y;
  if (typeof props.subtitle === "string" && props.subtitle) {
    for (const wl of wrapInlineMathLine(props.subtitle.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1"), inner.columns)) {
      if (row >= inner.y + inner.rows) break;
      drawInlineMathLine(ctx.frame, inner.x, row++, inner.columns, wl, ctx.frame.theme.muted, inner);
    }
  }
  const capLines = typeof props.caption === "string" && props.caption
    ? wrapInlineMathLine(String(props.caption).replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1"), inner.columns)
    : [];
  const availRows = Math.max(1, inner.y + inner.rows - row - capLines.length);
  // Quantized 2x Retina width (2000px full-width, 1300px half-width); crisp on Retina while fitting 10+ charts in 48MB terminal VRAM LRU.
  const targetPx = inner.columns >= 80 ? 2000 : 1300;
  const raster = renderSvgImage(String(props.svg ?? ""), { maxWidthPx: targetPx });
  if (raster && availRows >= 1) {
    // Terminal cell aspect ~2:1 (height:width), so cols ≈ aspect * rows * 2.
    const desiredRows = Math.max(3, Math.round(inner.columns / Math.max(0.5, raster.aspect * 2.0)));
    const imgRows = Math.min(availRows, desiredRows);
    const imgCols = Math.min(inner.columns, Math.max(8, Math.round(raster.aspect * imgRows * 2.0)));
    const xOff = inner.x + Math.max(0, Math.floor((inner.columns - imgCols) / 2));
    const yOff = row + Math.max(0, Math.floor((availRows - imgRows) / 2));
    drawCachedImage(ctx.frame, { x: xOff, y: yOff, columns: imgCols, rows: imgRows }, raster.image, raster.png);
    row += availRows;
  } else if (row < inner.y + inner.rows) {
    text(ctx.frame, inner.x, row++, "[SVG figure]", ctx.frame.theme.muted, inner);
  }
  for (const cl of capLines) {
    if (row >= inner.y + inner.rows) break;
    drawInlineMathLine(ctx.frame, inner.x, row++, inner.columns, cl, ctx.frame.theme.muted, inner);
  }
};

interface DetailsState {
  open: boolean;
}
interface DetailsProps extends RootProps {
  summary: string;
  initialOpen: boolean;
  statePath: string;
  session: ComponentRenderContext["session"];
}
interface DetailsParts {
  readonly Root: RootFunction<Empty, Empty, DetailsProps>;
  readonly Bar: PartFunction<Empty, Empty, DetailsProps>;
}

const detailsPrimitive = definePrimitive<Empty, Empty, DetailsProps, DetailsParts>({
  name: "ww-details",
  state: () => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const toggle = (part: Part<Empty, Empty, DetailsProps>) => {
      const next = !Boolean(part.props.session.getValue(part.props.statePath));
      part.props.session.setValue(part.props.statePath, next);
      part.frame.redraw();
    };
    const draw = (part: Part<Empty, Empty, DetailsProps>) => {
      const { frame, rect, props } = part;
      if (rect.columns <= 0 || rect.rows <= 0) return;
      const open = Boolean(props.session.getValue(props.statePath));
      const marker = open ? "▾ " : "▸ ";
      const style: StyleInput = part.focused ? frame.theme.primary : frame.theme.muted;
      text(frame, rect.x, rect.y, `${marker}${props.summary}`, style, rect);
    };
    const keys = (key: Key, part: Part<Empty, Empty, DetailsProps>) => {
      if (key.name === "enter" || (key.name === "char" && key.text === " ")) {
        toggle(part);
        return true;
      }
      return false;
    };
    const mouse = (key: Key, part: Part<Empty, Empty, DetailsProps>) => {
      if (key.mouse?.action === "press" && key.mouse.button === "left") {
        toggle(part);
        return true;
      }
      return false;
    };
    const Bar = slot("bar", { focusable: true, keys, mouse, draw });
    return { Root, Bar };
  },
});

const Details = (ctx: ComponentRenderContext) => {
  const props = ctx.node.props as Record<string, unknown>;
  const summary = latexToUnicode(String(props.summary ?? "Details"));
  const statePath = `/__wwDet_${ctx.node.key}`;
  const stored = ctx.session.getValue(statePath);
  const open = stored !== undefined ? Boolean(stored) : Boolean(props.open);
  const headerRect: Rect = { x: ctx.rect.x, y: ctx.rect.y, columns: ctx.rect.columns, rows: 1 };
  detailsPrimitive.Root(
    ctx.frame,
    { id: `det:${ctx.node.key}`, summary, initialOpen: open, statePath, session: ctx.session },
    (root) => detailsPrimitive.Bar(root, headerRect),
  );
  if (!open || ctx.rect.rows <= 2 || ctx.node.children.length === 0) return;
  const bodyRect: Rect = { x: ctx.rect.x + 2, y: ctx.rect.y + 1, columns: Math.max(1, ctx.rect.columns - 2), rows: ctx.rect.rows - 1 };
  const rowsEach = Math.max(1, Math.floor(bodyRect.rows / ctx.node.children.length));
  let y = bodyRect.y;
  for (const child of ctx.node.children) {
    const h = Math.min(rowsEach, bodyRect.y + bodyRect.rows - y);
    if (h <= 0) break;
    ctx.renderNode(child, { x: bodyRect.x, y, columns: bodyRect.columns, rows: h });
    y += h;
  }
};

interface PlotHoverHit {
  seriesIdx: number;
  pointIdx: number;
  px: number;
  py: number;
  xLabel: string;
  yLabel: string;
  tooltip: string;
  seriesName: string;
  color: `#${string}`;
}
interface PlotTuiState {
  hover: PlotHoverHit | null;
}
interface PlotTuiProps extends RootProps {
  plotProps: PlotProps;
  stateKey: string;
  session: ComponentRenderContext["session"];
}
interface PlotTuiParts {
  readonly Root: RootFunction<PlotTuiState, Empty, PlotTuiProps>;
  readonly Body: PartFunction<PlotTuiState, Empty, PlotTuiProps>;
}

const plotPrimitive = definePrimitive<PlotTuiState, Empty, PlotTuiProps, PlotTuiParts>({
  name: "ww-plot",
  state: () => ({ hover: null }),
  api: () => ({}),
  slots: (slot, Root) => {
    const getHidden = (props: PlotTuiProps): Set<string> => {
      const saved = props.session.getValue(props.stateKey);
      return Array.isArray(saved) ? new Set(saved.map(String)) : new Set();
    };

    const resolveColorHex = (col: string): `#${string}` => {
      if (col.startsWith("#")) return col as `#${string}`;
      const map: Record<string, `#${string}`> = {
        "var(--teal)": "#2dd4bf",
        "var(--green)": "#2dd4bf",
        "var(--blue)": "#60a5fa",
        "var(--accent)": "#60a5fa",
        "var(--amber)": "#fbbf24",
        "var(--red)": "#f87171",
        "var(--violet)": "#a78bfa",
        "var(--purple)": "#c4b5fd",
        "var(--muted)": "#94a3b8",
      };
      return map[col] || "#2dd4bf";
    };

    const computeLegendPills = (props: PlotProps, hidden: Set<string>, x0: number, y0: number, maxW: number) => {
      const pills: Array<{ id: string; label: string; color: `#${string}`; x: number; y: number; w: number; isReset?: boolean }> = [];
      let cx = x0;
      let cy = y0;
      props.series.forEach((s, si) => {
        const isHid = hidden.has(s.id);
        const label = `${isHid ? "○" : "●"} ${s.name}`;
        const w = label.length + 2;
        if (cx > x0 && cx + w > x0 + maxW && cy === y0) {
          cx = x0;
          cy += 1;
        }
        pills.push({ id: s.id, label, color: resolveColorHex(seriesColor(s, si, true)), x: cx, y: cy, w });
        cx += w + 1;
      });
      if (hidden.size > 0) {
        const label = "Reset";
        const w = label.length + 2;
        if (cx + w > x0 + maxW && cy === y0) {
          cx = x0;
          cy += 1;
        }
        pills.push({ id: "__reset", label, color: "#94a3b8", x: cx, y: cy, w, isReset: true });
      }
      const rowsUsed = pills.length > 0 ? pills[pills.length - 1].y - y0 + 1 : 0;
      return { pills, rowsUsed };
    };

    const computeGeometry = (rect: Rect, props: PlotProps, hidden: Set<string>) => {
      const inner = inset(rect, [1, 2]);
      let row = inner.y;
      const subLines = typeof props.subtitle === "string" && props.subtitle
        ? wrapInlineMathLine(props.subtitle.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1"), inner.columns)
        : [];
      row += subLines.length;
      const hasLegend = props.series.length > 1;
      const legend = hasLegend
        ? computeLegendPills(props, hidden, inner.x, row, inner.columns)
        : { pills: [], rowsUsed: 0 };
      const legendY = row;
      row += legend.rowsUsed;
      const capLines = typeof props.caption === "string" && props.caption
        ? wrapInlineMathLine(props.caption.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1"), inner.columns)
        : [];
      const footerRows = Math.max(1, capLines.length);
      const availRows = Math.max(1, inner.y + inner.rows - row - footerRows);
      const lay = computePlotLayout(props);
      const svgH = hasLegend ? lay.H : lay.H + 28;
      const aspect = lay.W / Math.max(1, svgH);
      const desiredRows = Math.max(3, Math.round(inner.columns / Math.max(0.5, aspect * 2.0)));
      const imgRows = Math.min(availRows, desiredRows);
      const imgCols = Math.min(inner.columns, Math.max(8, Math.round(aspect * imgRows * 2.0)));
      const xOff = inner.x + Math.max(0, Math.floor((inner.columns - imgCols) / 2));
      const yOff = row + Math.max(0, Math.floor((availRows - imgRows) / 2));
      const iRect: Rect = { x: xOff, y: yOff, columns: imgCols, rows: imgRows };
      const footerY = Math.min(inner.y + inner.rows - 1, row + availRows);
      return { inner, lay, svgH, hasLegend, legend, legendY, subLines, capLines, iRect, footerY };
    };

    const draw = (part: Part<PlotTuiState, Empty, PlotTuiProps>) => {
      const { frame, rect, props, state } = part;
      const pp = props.plotProps;
      const hidden = getHidden(props);
      const inner = drawCardBox(frame, rect, pp.title, pp.tag);
      if (inner.rows <= 0 || inner.columns <= 0) return;

      const geo = computeGeometry(rect, pp, hidden);
      let row = inner.y;
      for (const sl of geo.subLines) {
        if (row >= inner.y + inner.rows) break;
        drawInlineMathLine(frame, inner.x, row++, inner.columns, sl, frame.theme.muted, inner);
      }

      // Interactive legend pills (click to show/hide series)
      if (geo.hasLegend) {
        for (const pill of geo.legend.pills) {
          if (pill.y >= inner.y + inner.rows) break;
          const isHid = !pill.isReset && hidden.has(pill.id);
          const pillText = `[${pill.label}]`;
          const style: StyleInput = pill.isReset
            ? { fg: "#fbbf24", bg: "#1e293b", bold: true }
            : isHid
              ? { fg: "#475569", dim: true }
              : { fg: pill.color, bold: true };
          text(frame, pill.x, pill.y, pillText, style, inner);
        }
      }

      // Render cached Kitty PNG of plot (no SVG re-rasterization on mouse hover!)
      const targetPx = inner.columns >= 80 ? 2000 : 1300;
      const svg = renderPlotSvg(pp, { hidden, omitLegend: geo.hasLegend });
      const raster = renderSvgImage(svg, { maxWidthPx: targetPx });
      if (raster && geo.iRect.rows >= 1) {
        drawCachedImage(frame, geo.iRect, raster.image, raster.png);
      }

      // Zero-latency hover crosshair (dashed X/Y target lines + reticle + axis pills + tooltip)
      const hov = state.hover;
      if (hov && geo.iRect.rows >= 2 && geo.iRect.columns >= 8) {
        const { lay, svgH, iRect } = geo;
        const mapX = (sxVal: number) => iRect.x + Math.max(0, Math.min(iRect.columns - 1, Math.round((sxVal / lay.W) * (iRect.columns - 1))));
        const mapY = (syVal: number) => iRect.y + Math.max(0, Math.min(iRect.rows - 1, Math.round((syVal / svgH) * (iRect.rows - 1))));
        const tx = mapX(hov.px);
        const ty = mapY(hov.py);
        const leftX = mapX(lay.L);
        const botY = mapY(lay.B);
        const guideStyle: StyleInput = { fg: "#fbbf24" };

        // Continuous dashed line (`┄` already carries built-in dash gaps) using default terminal bg (no navy checkerboard)
        for (let cx = leftX; cx < tx; cx++) {
          text(frame, cx, ty, "┄", guideStyle, iRect);
        }
        // Vertical dashed line down to the X-axis
        for (let cy = ty + 1; cy <= botY; cy++) {
          text(frame, tx, cy, "┆", guideStyle, iRect);
        }
        // Target reticle right on the hovered point
        text(frame, tx, ty, "◎", { fg: "#fbbf24", bold: true }, iRect);

        // Compact Y-axis & X-axis readout ticks at the axis intersections
        const yBadge = ` ${hov.yLabel} `;
        const yBx = Math.max(inner.x, leftX - yBadge.length);
        text(frame, yBx, ty, yBadge, { fg: "#0f172a", bg: "#fbbf24", bold: true }, inner);

        const xBadge = ` ${hov.xLabel} `;
        const xBx = Math.max(inner.x, Math.min(inner.x + inner.columns - xBadge.length, tx - Math.floor(xBadge.length / 2)));
        const xBy = Math.min(inner.y + inner.rows - 1, botY);
        text(frame, xBx, xBy, xBadge, { fg: "#0f172a", bg: "#fbbf24", bold: true }, inner);

        // Compact multi-line floating tooltip card near target (flipped left/above to stay inside chart)
        const rawTipLines = hov.tooltip.split(/\n+/).map((l) => l.trim()).filter(Boolean);
        const cardLines = [`● ${hov.seriesName}`, ...rawTipLines.slice(0, 4)];
        const tipW = Math.min(Math.max(20, inner.columns - 6), Math.max(...cardLines.map((l) => l.length)) + 3);
        const tipH = cardLines.length;
        const tipX = tx + 3 + tipW <= iRect.x + iRect.columns
          ? tx + 3
          : Math.max(iRect.x, tx - tipW - 2);
        const tipY = ty - tipH >= iRect.y
          ? ty - tipH
          : Math.min(iRect.y + iRect.rows - tipH, ty + 1);
        cardLines.forEach((ln, li) => {
          const yRow = tipY + li;
          if (yRow < inner.y || yRow >= inner.y + inner.rows) return;
          const body = ln.length > tipW - 3 ? `${ln.slice(0, tipW - 4)}…` : ln;
          const padded = ` ${body}`.padEnd(tipW - 1, " ");
          text(frame, tipX, yRow, "┃", { fg: hov.color, bg: "#0f172a", bold: true }, inner);
          text(
            frame,
            tipX + 1,
            yRow,
            padded,
            li === 0 ? { fg: hov.color, bg: "#0f172a", bold: true } : { fg: "#e2e8f0", bg: "#0f172a" },
            inner,
          );
        });
      }

      // Bottom rows: hover readout while hovering, otherwise full wrapped caption (or hint)
      if (geo.footerY < inner.y + inner.rows) {
        if (hov) {
          const flatTip = hov.tooltip.replace(/\s*\n+\s*/g, " · ");
          const line = `◎ ${hov.seriesName} · ${flatTip}`;
          let fy = geo.footerY;
          for (const wl of wrapPlain(line, inner.columns)) {
            if (fy >= inner.y + inner.rows) break;
            text(frame, inner.x, fy++, wl, { fg: "#fbbf24", bold: true }, inner);
          }
        } else if (geo.capLines.length > 0) {
          let fy = geo.footerY;
          for (const cl of geo.capLines) {
            if (fy >= inner.y + inner.rows) break;
            drawInlineMathLine(frame, inner.x, fy++, inner.columns, cl, frame.theme.muted, inner);
          }
        } else if (geo.hasLegend) {
          text(frame, inner.x, geo.footerY, "Hover chart for crosshair readout · Click legend items to toggle series".slice(0, inner.columns), frame.theme.muted, inner);
        }
      }
    };

    const mouse = (key: Key, part: Part<PlotTuiState, Empty, PlotTuiProps>) => {
      const m = key.mouse;
      if (!m) return false;
      const { props, rect, state } = part;
      const pp = props.plotProps;
      const hidden = getHidden(props);
      const geo = computeGeometry(rect, pp, hidden);

      // Legend pill click -> toggle series visibility
      if (m.action === "press" && m.button === "left" && geo.hasLegend) {
        for (const pill of geo.legend.pills) {
          if (m.y === pill.y && m.x >= pill.x && m.x < pill.x + pill.w) {
            if (pill.isReset) {
              props.session.setValue(props.stateKey, []);
            } else {
              const next = new Set(hidden);
              if (next.has(pill.id)) next.delete(pill.id);
              else if (next.size + 1 < pp.series.length) next.add(pill.id); // keep at least 1 visible
              props.session.setValue(props.stateKey, [...next]);
            }
            state.hover = null;
            part.frame.redraw();
            return true;
          }
        }
      }

      // Mouse move over chart image -> snap to nearest visible data point (60fps, zero SVG reraster)
      if (m.action === "move" || (m.action === "press" && m.button === "left")) {
        const { iRect, lay, svgH } = geo;
        const inPlot =
          m.x >= iRect.x &&
          m.x < iRect.x + iRect.columns &&
          m.y >= iRect.y &&
          m.y < iRect.y + iRect.rows;
        if (!inPlot) {
          if (state.hover) {
            state.hover = null;
            part.frame.redraw();
          }
          return false;
        }
        const svgX = ((m.x - iRect.x + 0.5) / Math.max(1, iRect.columns)) * lay.W;
        const svgY = ((m.y - iRect.y + 0.5) / Math.max(1, iRect.rows)) * svgH;

        const nBars = Math.max(1, lay.barSeriesIds.length);
        const catStep = lay.categories.length > 0 ? (lay.R - lay.L) / lay.categories.length : 60;
        const barW = Math.min(44, (catStep * 0.68) / nBars);

        let best: PlotHoverHit | null = null;
        let bestDist = 75;
        pp.series.forEach((s, si) => {
          if (hidden.has(s.id)) return;
          const kind = s.kind ?? "line+points";
          const ax = s.axis ?? "left";
          const col = resolveColorHex(seriesColor(s, si, true));
          const bi = kind === "bar" ? lay.barSeriesIds.indexOf(s.id) : 0;
          const barOff = kind === "bar" ? (bi - (nBars - 1) / 2) * (barW + 3) : 0;

          s.points.forEach((p, pi) => {
            const px = lay.sx(p.x) + barOff;
            const py = lay.sy(p.y, ax);
            const d = kind === "bar"
              ? Math.abs(svgX - px) * 1.15 + Math.abs(svgY - py) * 0.25
              : Math.hypot(svgX - px, svgY - py);
            if (d < bestDist) {
              bestDist = d;
              const xStr = typeof p.x === "string"
                ? p.x
                : `${formatNumber(p.x)}${pp.xSuffix ?? ""}`;
              const ySuf = ax === "right" ? (pp.yRightSuffix ?? "") : (pp.ySuffix ?? "");
              const yStr = `${formatNumber(p.y)}${ySuf}`;
              best = {
                seriesIdx: si,
                pointIdx: pi,
                px,
                py,
                xLabel: xStr,
                yLabel: yStr,
                tooltip: p.tooltip || `${xStr}: ${yStr}`,
                seriesName: s.name,
                color: col,
              };
            }
          });
        });

        const prev = state.hover;
        const nextHit = best as PlotHoverHit | null;
        const changed =
          (prev === null) !== (nextHit === null) ||
          (prev !== null && nextHit !== null && (prev.seriesIdx !== nextHit.seriesIdx || prev.pointIdx !== nextHit.pointIdx));
        if (changed) {
          state.hover = nextHit;
          part.frame.redraw();
        }
        return m.action === "press" ? nextHit !== null : false;
      }
      return false;
    };

    const Body = slot("body", { focusable: true, mouse, draw });
    return { Root, Body };
  },
});

function resolvePlotWidthPct(cols: number, explicitPct: unknown): number {
  if (typeof explicitPct === "number") return Math.max(15, Math.min(100, explicitPct));
  // Add balanced horizontal margin (10% each side) on wide full-span TUI plots; keep 2-col grid plots full-column.
  return cols >= 110 ? 80 : 100;
}

const Plot = (ctx: ComponentRenderContext) => {
  const props = ctx.node.props as unknown as PlotProps;
  const raw = ctx.node.props as Record<string, unknown>;
  const pct = resolvePlotWidthPct(ctx.rect.columns, raw.maxWidthPct);
  const cardRect = pct < 100
    ? (() => {
        const w = Math.max(36, Math.floor((ctx.rect.columns * pct) / 100));
        return { x: ctx.rect.x + Math.floor((ctx.rect.columns - w) / 2), y: ctx.rect.y, columns: w, rows: ctx.rect.rows };
      })()
    : ctx.rect;
  plotPrimitive.Root(
    ctx.frame,
    {
      id: `plot:${ctx.node.key}`,
      plotProps: props,
      stateKey: `/__wwPlotHid_${ctx.node.key}`,
      session: ctx.session,
    },
    (root) => plotPrimitive.Body(root, cardRect),
  );
};

interface SliderProps extends RootProps {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  unit: string;
  showSign: boolean;
  bindPath?: string;
  session: ComponentRenderContext["session"];
}
interface SliderParts {
  readonly Root: RootFunction<Empty, Empty, SliderProps>;
  readonly Track: PartFunction<Empty, Empty, SliderProps>;
}

const sliderPrimitive = definePrimitive<Empty, Empty, SliderProps, SliderParts>({
  name: "ww-slider",
  state: () => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const setVal = (part: Part<Empty, Empty, SliderProps>, next: number) => {
      const { min, max, step, bindPath, session } = part.props;
      const snapped = Math.round((Math.max(min, Math.min(max, next)) - min) / step) * step + min;
      if (bindPath) {
        session.setValue(bindPath, snapped);
        part.frame.redraw();
      }
    };
    const barLayout = (props: SliderProps, columns: number) => {
      const sign = props.showSign && props.value > 0 ? "+" : "";
      const valTxt = `${sign}${props.value}${props.unit}`;
      const prefix = `${props.label}: [`;
      const suffix = `] ${valTxt}`;
      const barW = Math.max(6, Math.min(18, columns - prefix.length - suffix.length));
      return { prefix, suffix, barW };
    };
    const draw = (part: Part<Empty, Empty, SliderProps>) => {
      const { frame, rect, props } = part;
      if (rect.columns <= 0 || rect.rows <= 0) return;
      const { prefix, suffix, barW } = barLayout(props, rect.columns);
      const ratio = props.max > props.min ? Math.max(0, Math.min(1, (props.value - props.min) / (props.max - props.min))) : 0;
      const filled = Math.round(ratio * barW);
      const line = `${prefix}${"█".repeat(filled)}${"░".repeat(barW - filled)}${suffix}`;
      const style: StyleInput = part.focused ? frame.theme.primary : frame.theme.muted;
      text(frame, rect.x, rect.y, line, style, rect);
    };
    const keys = (key: Key, part: Part<Empty, Empty, SliderProps>) => {
      const { value, step } = part.props;
      if (key.name === "right" || (key.name === "char" && (key.text === "+" || key.text === "=" || key.text === "l"))) {
        setVal(part, value + step);
        return true;
      }
      if (key.name === "left" || (key.name === "char" && (key.text === "-" || key.text === "h"))) {
        setVal(part, value - step);
        return true;
      }
      return false;
    };
    const mouse = (key: Key, part: Part<Empty, Empty, SliderProps>) => {
      const m = key.mouse;
      if (!m || (m.action !== "press" && m.action !== "drag") || m.button !== "left") return false;
      const { prefix, barW } = barLayout(part.props, part.rect.columns);
      const rel = m.x - (part.rect.x + prefix.length);
      const frac = Math.max(0, Math.min(1, rel / Math.max(1, barW - 1)));
      setVal(part, part.props.min + frac * (part.props.max - part.props.min));
      return true;
    };
    const Track = slot("track", { focusable: true, keys, mouse, draw });
    return { Root, Track };
  },
});

const Slider = (ctx: ComponentRenderContext) => {
  const props = ctx.node.props as Record<string, unknown>;
  const rawProps = (ctx.node as unknown as { rawProps?: Record<string, unknown>; bindings?: Record<string, string> });
  const bindPath = rawProps.bindings?.value ?? (typeof (rawProps.rawProps?.value as Record<string, unknown>)?.$bindState === "string"
    ? String((rawProps.rawProps?.value as Record<string, unknown>).$bindState)
    : undefined);
  const label = latexToUnicode(String(props.label ?? "Slider"));
  const min = Number(props.min ?? 0);
  const max = Number(props.max ?? 100);
  const step = Math.max(1, Number(props.step ?? 1));
  const value = bindPath !== undefined && ctx.session.getValue(bindPath) !== undefined
    ? Number(ctx.session.getValue(bindPath))
    : Number(props.value ?? min);
  sliderPrimitive.Root(
    ctx.frame,
    {
      id: `sl:${ctx.node.key}`,
      label,
      min,
      max,
      step,
      value,
      unit: props.unit ? String(props.unit) : "",
      showSign: Boolean(props.showSign),
      bindPath,
      session: ctx.session,
    },
    (root) => sliderPrimitive.Track(root, ctx.rect),
  );
};

const Stack = (ctx: ComponentRenderContext) => {
  const props = (ctx.node.props || {}) as Record<string, unknown>;
  if (props.direction === "horizontal") {
    standardComponents.Stack(ctx);
    return;
  }
  const hasCard = Boolean(props.border || props.title);
  const inner = hasCard
    ? drawCardBox(ctx.frame, ctx.rect, typeof props.title === "string" ? props.title : undefined, typeof props.tag === "string" ? props.tag : undefined)
    : ctx.rect;
  if (inner.rows <= 0 || inner.columns <= 0 || ctx.node.children.length === 0) return;
  if (ctx.node.children.length === 1) {
    ctx.renderNode(ctx.node.children[0], inner);
    return;
  }
  const ests = ctx.node.children.map((ch) => estimateNodeRows(ch, inner.columns, ctx.session));
  const totalEst = ests.reduce((a, b) => a + b, 0) || 1;
  let y = inner.y;
  const endY = inner.y + inner.rows;
  for (let i = 0; i < ctx.node.children.length && y < endY; i++) {
    const ch = ctx.node.children[i];
    const rem = endY - y;
    const h = i === ctx.node.children.length - 1
      ? rem
      : Math.max(1, Math.min(rem, totalEst <= inner.rows ? ests[i] : Math.round((ests[i] / totalEst) * inner.rows)));
    ctx.renderNode(ch, { x: inner.x, y, columns: inner.columns, rows: h });
    y += h;
  }
};

interface FlowTuiProps extends RootProps {
  title?: string;
  tag?: string;
  caption?: string;
  flowProps: FlowGraphProps;
  capSig: string;
  stateKey: string;
  session: ComponentRenderContext["session"];
}
interface FlowTuiParts {
  readonly Root: RootFunction<Empty, Empty, FlowTuiProps>;
  readonly Body: PartFunction<Empty, Empty, FlowTuiProps>;
}

const flowGraphPrimitive = definePrimitive<Empty, Empty, FlowTuiProps, FlowTuiParts>({
  name: "ww-flowgraph",
  state: () => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const getManual = (props: FlowTuiProps): Set<string> | null => {
      const saved = props.session.getValue(props.stateKey) as { sig?: string; vars?: string[] } | undefined;
      if (saved && saved.sig === props.capSig && Array.isArray(saved.vars)) {
        return new Set(saved.vars);
      }
      return null;
    };
    const imgRectFor = (rect: Rect, capRows: number): Rect => {
      const inner = inset(rect, [1, 2]);
      const availRows = Math.max(1, inner.rows - capRows);
      const asp = 920 / 310;
      const desiredRows = Math.max(3, Math.round(inner.columns / (asp * 2.0)));
      const imgRows = Math.min(availRows, desiredRows);
      const imgCols = Math.min(inner.columns, Math.max(8, Math.round(asp * imgRows * 2.0)));
      const xOff = inner.x + Math.max(0, Math.floor((inner.columns - imgCols) / 2));
      const yOff = inner.y + Math.max(0, Math.floor((availRows - imgRows) / 2));
      return { x: xOff, y: yOff, columns: imgCols, rows: imgRows };
    };
    const draw = (part: Part<Empty, Empty, FlowTuiProps>) => {
      const { frame, rect, props } = part;
      const manual = getManual(props);
      const tagText = manual ? `${props.tag ? props.tag + " · " : ""}manual (click s/t to snap)` : props.tag;
      const inner = drawCardBox(frame, rect, props.title, tagText);
      if (inner.rows <= 0 || inner.columns <= 0) return;
      const capLines = props.caption
        ? wrapInlineMathLine(String(props.caption).replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1"), inner.columns)
        : [];
      const iRect = imgRectFor(rect, capLines.length);
      const svg = renderFlowGraphSvg(props.flowProps, manual);
      const targetPx = inner.columns >= 80 ? 2000 : 1300;
      const raster = renderSvgImage(svg, { maxWidthPx: targetPx });
      if (raster) {
        drawCachedImage(frame, iRect, raster.image, raster.png);
      }
      let cy = iRect.y + iRect.rows;
      for (const cl of capLines) {
        if (cy >= inner.y + inner.rows) break;
        drawInlineMathLine(frame, inner.x, cy++, inner.columns, cl, frame.theme.muted, inner);
      }
    };
    const mouse = (key: Key, part: Part<Empty, Empty, FlowTuiProps>) => {
      const m = key.mouse;
      if (!m || m.action !== "press" || m.button !== "left") return false;
      const { props, rect } = part;
      const innerCols = Math.max(12, rect.columns - 4);
      const capRows = props.caption ? wrapInlineMathLine(String(props.caption), innerCols).length : 0;
      const iRect = imgRectFor(rect, capRows);
      if (m.x < iRect.x || m.x >= iRect.x + iRect.columns || m.y < iRect.y || m.y >= iRect.y + iRect.rows) return false;
      const svgX = ((m.x - iRect.x + 0.5) / Math.max(1, iRect.columns)) * 920;
      const svgY = ((m.y - iRect.y + 0.5) / Math.max(1, iRect.rows)) * 310;
      // Clicking source/sink resets to exact optimal min-cut; clicking movable u1/u2/u3 toggles S <-> T!
      const nodes = props.flowProps.nodes || [];
      let bestNode: (typeof nodes)[number] | null = null;
      let bestDist = 64;
      for (const n of nodes) {
        const d = Math.hypot(svgX - n.x, svgY - n.y);
        if (d < bestDist) {
          bestDist = d;
          bestNode = n;
        }
      }
      if (!bestNode) return false;
      if (bestNode.role === "source" || bestNode.role === "sink") {
        props.session.setValue(props.stateKey, null);
        part.frame.redraw();
        return true;
      }
      if (!bestNode.movable) return false;
      let cur = getManual(props);
      if (!cur) {
        // Initialize from current optimal min-cut so toggling flips just the clicked node!
        const opt = solveExactMinCut(props.flowProps.nodes, props.flowProps.edges).optInT;
        cur = new Set(nodes.filter((n) => n.movable && opt.has(n.id)).map((n) => n.id));
      } else {
        cur = new Set(cur);
      }
      if (cur.has(bestNode.id)) cur.delete(bestNode.id);
      else cur.add(bestNode.id);
      props.session.setValue(props.stateKey, { sig: props.capSig, vars: [...cur] });
      part.frame.redraw();
      return true;
    };
    const Body = slot("body", { focusable: true, mouse, draw });
    return { Root, Body };
  },
});

const FlowGraph = (ctx: ComponentRenderContext) => {
  const props = ctx.node.props as Record<string, unknown>;
  const he = props.hyperedge as { w_e: number; l1: number; l2: number } | undefined;
  const built = he ? buildHyperedgeGadget(Number(he.w_e), Number(he.l1), Number(he.l2)) : {
    nodes: (props.nodes as FlowGraphProps["nodes"]) || [],
    edges: (props.edges as FlowGraphProps["edges"]) || [],
  };
  const capSig = he ? `${he.w_e}|${he.l1}|${he.l2}` : "static";
  const pct = typeof props.maxWidthPct === "number" ? Math.max(15, Math.min(100, props.maxWidthPct)) : 100;
  const cardRect = pct < 100
    ? (() => {
        const w = Math.max(36, Math.floor((ctx.rect.columns * pct) / 100));
        return { x: ctx.rect.x + Math.floor((ctx.rect.columns - w) / 2), y: ctx.rect.y, columns: w, rows: ctx.rect.rows };
      })()
    : ctx.rect;
  flowGraphPrimitive.Root(
    ctx.frame,
    {
      id: `fg:${ctx.node.key}`,
      title: typeof props.title === "string" ? props.title : undefined,
      tag: typeof props.tag === "string" ? props.tag : undefined,
      caption: typeof props.caption === "string" ? props.caption : undefined,
      flowProps: { ...(props as unknown as FlowGraphProps), nodes: built.nodes, edges: built.edges },
      capSig,
      stateKey: `/__wwFlowT_${ctx.node.key}`,
      session: ctx.session,
    },
    (root) => flowGraphPrimitive.Body(root, cardRect),
  );
};

const Stat = (ctx: ComponentRenderContext) => {
  const props = ctx.node.props as Record<string, unknown>;
  const title = typeof props.title === "string" ? props.title : undefined;
  const tag = typeof props.tag === "string" ? props.tag : undefined;
  const inner = drawCardBox(ctx.frame, ctx.rect, title, tag);
  if (inner.rows <= 0 || inner.columns <= 0) return;

  const valueText = `${formatNumber(props.value)}${props.unit ? ` ${props.unit}` : ""}`;
  const valStyle = props.tone ? toneStyle(ctx.frame, props.tone) : ctx.frame.theme.primary;
  text(ctx.frame, inner.x, inner.y, valueText, { ...valStyle, bold: true }, inner);
  if (props.delta !== undefined && inner.rows > 1) {
    text(ctx.frame, inner.x, inner.y + 1, formatNumber(props.delta), ctx.frame.theme.muted, inner);
  }
};

const BarChart = (ctx: ComponentRenderContext) => {
  const props = ctx.node.props as Record<string, unknown>;
  const title = typeof props.title === "string" ? props.title : undefined;
  const tag = typeof props.tag === "string" ? props.tag : undefined;
  const bars = Array.isArray(props.bars) ? (props.bars as Array<Record<string, unknown>>) : [];
  const inner = drawCardBox(ctx.frame, ctx.rect, title, tag);
  if (inner.rows <= 0 || inner.columns <= 0) return;

  const max =
    typeof props.max === "number" && props.max > 0
      ? props.max
      : Math.max(0, ...bars.map((b) => Number(b.value) || 0)) || 1;
  const labelWidth = Math.min(16, Math.max(6, ...bars.map((b) => String(b.label ?? "").length)));
  const valWidth = 8;

  for (let i = 0; i < bars.length && i < inner.rows; i++) {
    const bar = bars[i];
    const y = inner.y + i;
    const label = String(bar.label ?? "").slice(0, labelWidth).padEnd(labelWidth);
    const valStr = formatNumber(bar.value).slice(0, valWidth).padStart(valWidth);
    const barCols = Math.max(0, inner.columns - labelWidth - valWidth - 2);
    const ratio = Math.max(0, Math.min(1, (Number(bar.value) || 0) / max));

    text(ctx.frame, inner.x, y, label, {}, inner);
    if (barCols > 0) {
      drawMeter(
        ctx.frame,
        { x: inner.x + labelWidth + 1, y, columns: barCols, rows: 1 },
        ratio,
        { style: toneStyle(ctx.frame, bar.tone ?? "primary") },
      );
    }
    text(ctx.frame, inner.x + inner.columns - valWidth, y, valStr, ctx.frame.theme.muted, inner);
  }
};

const LineChart = (ctx: ComponentRenderContext) => {
  const props = ctx.node.props as Record<string, unknown>;
  const title = typeof props.title === "string" ? props.title : undefined;
  const tag = typeof props.tag === "string" ? props.tag : undefined;
  const rawSeries = Array.isArray(props.series)
    ? (props.series as Array<{ name?: string; points?: Array<[number, number]>; tone?: string }>)
    : [];
  const inner = drawCardBox(ctx.frame, ctx.rect, title, tag);
  if (inner.rows <= 0 || inner.columns <= 0) return;

  const ys: number[] = [];
  const chartSeries = rawSeries.map((s, idx) => {
    const values = (s.points || []).map((p) => {
      const y = Number(p[1]);
      ys.push(y);
      return y;
    });
    const tone = s.tone ?? SERIES_TONES[idx % SERIES_TONES.length];
    return { values, style: toneStyle(ctx.frame, tone) };
  });

  const min = typeof props.min === "number" ? props.min : ys.length ? Math.min(...ys) : 0;
  const max = typeof props.max === "number" ? props.max : ys.length ? Math.max(...ys) : 0;

  const chartRows = Math.max(1, inner.rows - 1);
  if (chartSeries.some((s) => s.values.length > 0)) {
    createChart().draw(
      ctx.frame,
      { x: inner.x, y: inner.y, columns: inner.columns, rows: chartRows },
      { series: chartSeries, min, max },
    );
  } else {
    text(ctx.frame, inner.x, inner.y, "(no data)", ctx.frame.theme.muted, inner);
  }

  if (inner.rows > 1) {
    const legend = rawSeries
      .map((s) => `${s.name ?? "series"}: ${formatNumber(s.points?.at(-1)?.[1])}`)
      .join(" · ");
    const footer = `${legend}${legend ? "  " : ""}[${formatNumber(min)} – ${formatNumber(max)}]`;
    text(ctx.frame, inner.x, inner.y + inner.rows - 1, footer, ctx.frame.theme.muted, inner);
  }
};

// Interactive overlay primitive for `c` (drag area) and `e` (hover/click element) modes,
// matching priv/canvas/app.js directly in the terminal.
interface OverlayProps extends RootProps {
  bridge: TuiInteractionBridge;
}
type Empty = Record<string, never>;
interface OverlayParts {
  readonly Root: RootFunction<Empty, Empty, OverlayProps>;
  readonly Surface: PartFunction<Empty, Empty, OverlayProps>;
}

const overlayPrimitive = definePrimitive<Empty, Empty, OverlayProps, OverlayParts>({
  name: "canvas-overlay",
  state: () => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const draw = (part: Part<Empty, Empty, OverlayProps>) => {
      const { frame, rect, props } = part;
      const b = props.bridge;
      // Draw active area drag box with thatched fill
      if (b.mode === "area") {
        if (b.dragStart && b.dragCurrent) {
          const x1 = Math.min(b.dragStart.x, b.dragCurrent.x);
          const y1 = Math.min(b.dragStart.y, b.dragCurrent.y);
          const x2 = Math.max(b.dragStart.x, b.dragCurrent.x);
          const y2 = Math.max(b.dragStart.y, b.dragCurrent.y);
          const dragRect: Rect = {
            x: x1,
            y: y1,
            columns: Math.max(2, x2 - x1 + 1),
            rows: Math.max(2, y2 - y1 + 1),
          };
          drawRegionBox(frame, dragRect, b.bodyRect, { border: "heavy", hatch: true, title: "area" });
        } else {
          // Subtle whole-viewport outline preview so pressing Enter / a is obvious
          drawRegionBox(frame, b.bodyRect, b.bodyRect, { border: "rounded", hatch: false });
        }
        const hint = " AREA · Drag box, or press Enter for whole viewport · Esc cancel ";
        const hx = Math.max(rect.x, rect.x + rect.columns - hint.length - 1);
        text(frame, hx, rect.y, hint.slice(0, rect.columns), { fg: "#0f172a", bg: "#2dd4bf", bold: true }, rect);
      }
      // Draw element hover outline in element pick mode (never overwrite keyboard selection with stationary pointer!)
      if (b.mode === "element") {
        let target: ElementHit | null = b.hoveredKey ? (b.hits.find((h) => h.key === b.hoveredKey) ?? null) : null;
        if (!target && b.hits.length > 0) {
          target = b.hits[0];
          b.hoveredKey = target.key;
        }
        if (target && target.rect.columns >= 2 && target.rect.rows >= 2) {
          drawRegionBox(frame, target.rect, b.bodyRect, {
            border: "heavy",
            hatch: false,
            title: `▸ ${target.type}#${target.key}`,
          });
        }
        const idx = target ? b.hits.findIndex((h) => h.key === target!.key) + 1 : 0;
        const hint = ` ELEMENT (${idx}/${b.hits.length}) · ↑/↓/←/→ or hover · Enter/Click pick · Esc cancel `;
        const hx = Math.max(rect.x, rect.x + rect.columns - hint.length - 1);
        text(frame, hx, rect.y, hint.slice(0, rect.columns), { fg: "#0f172a", bg: "#fbbf24", bold: true }, rect);
      }
    };

    const mouse = (key: Key, part: Part<Empty, Empty, OverlayProps>) => {
      const m = key.mouse;
      if (!m) return false;
      const b = part.props.bridge;
      if (b.mode === "area") {
        if (m.action === "press" && m.button === "left") {
          b.dragStart = { x: m.x, y: m.y };
          b.dragCurrent = { x: m.x, y: m.y };
          part.frame.redraw();
          return true;
        }
        if (m.action === "drag" && b.dragStart) {
          if (b.dragCurrent && b.dragCurrent.x === m.x && b.dragCurrent.y === m.y) return false;
          b.dragCurrent = { x: m.x, y: m.y };
          part.frame.redraw();
          return true;
        }
        if (m.action === "release" && b.dragStart) {
          const end = { x: m.x, y: m.y };
          const x1 = Math.min(b.dragStart.x, end.x);
          const y1 = Math.min(b.dragStart.y, end.y);
          const x2 = Math.max(b.dragStart.x, end.x);
          const y2 = Math.max(b.dragStart.y, end.y);
          b.dragStart = null;
          b.dragCurrent = null;
          const w = x2 - x1 + 1;
          const h = y2 - y1 + 1;
          // Tiny single-click without dragging selects the whole viewport rather than an empty 1x1 cell
          const box: Rect = w <= 2 && h <= 2 ? b.bodyRect : { x: x1, y: y1, columns: w, rows: h };
          b.onPickComplete(areaToDraft(box, b.hits, b.bodyRect));
          return true;
        }
        // Do NOT return true on move/no-op events (tui calls frame.redraw() whenever mouse() returns true!)
        return false;
      }
      if (b.mode === "element") {
        if (m.action === "move") {
          const hit = hitTestPoint(b.hits, m.x, m.y);
          if (hit && hit.key !== b.hoveredKey) {
            b.hoveredKey = hit.key;
            part.frame.redraw();
            return true;
          }
          return false;
        }
        if (m.action === "press" && m.button === "left") {
          const hit = hitTestPoint(b.hits, m.x, m.y) ?? b.hits.find((h) => h.key === b.hoveredKey) ?? null;
          if (hit) {
            b.onPickComplete(hitToDraft(hit, b.bodyRect));
            return true;
          }
        }
        return false;
      }
      return false;
    };

    const keys = (key: Key, part: Part<Empty, Empty, OverlayProps>) => {
      const b = part.props.bridge;
      if (!key.alone) return false;
      if (key.name === "escape") {
        b.dragStart = null;
        b.dragCurrent = null;
        b.onSetMode(null);
        return true;
      }
      if (key.name === "char" && key.text === "c") {
        b.dragStart = null;
        b.dragCurrent = null;
        b.onSetMode(b.mode === "area" ? null : "area");
        return true;
      }
      if (key.name === "char" && key.text === "e") {
        b.dragStart = null;
        b.dragCurrent = null;
        b.onSetMode(b.mode === "element" ? null : "element");
        return true;
      }
      if (b.mode === "area" && (key.name === "enter" || (key.name === "char" && (key.text === "a" || key.text === " ")))) {
        b.dragStart = null;
        b.dragCurrent = null;
        b.onPickComplete(areaToDraft(b.bodyRect, b.hits, b.bodyRect));
        return true;
      }
      if (b.mode === "element") {
        if (key.name === "down" || key.name === "right" || key.name === "tab" || (key.name === "char" && key.text === "j")) {
          if (b.hits.length > 0) {
            const idx = b.hits.findIndex((h) => h.key === b.hoveredKey);
            b.hoveredKey = b.hits[(idx + 1) % b.hits.length].key;
            part.frame.redraw();
          }
          return true;
        }
        if (key.name === "up" || key.name === "left" || (key.name === "char" && key.text === "k")) {
          if (b.hits.length > 0) {
            const idx = b.hits.findIndex((h) => h.key === b.hoveredKey);
            b.hoveredKey = b.hits[(idx - 1 + b.hits.length) % b.hits.length].key;
            part.frame.redraw();
          }
          return true;
        }
        if (key.name === "enter") {
          const hit = b.hits.find((h) => h.key === b.hoveredKey) ?? b.hits[0];
          if (hit) b.onPickComplete(hitToDraft(hit, b.bodyRect));
          return true;
        }
      }
      return false;
    };

    const Surface = slot("surface", { focusable: true, trap: true, keys, mouse, draw });
    return { Root, Surface };
  },
});

// Clickable 1-row toolbar pinned at the bottom: mirrors web header controls (`c`, `e`, Comments, Quit).
interface FooterProps extends RootProps {
  title: string;
  status: string;
  commentBadge: string;
  commentsOpen: boolean;
  bridge?: TuiInteractionBridge;
}
interface FooterParts {
  readonly Root: RootFunction<Empty, Empty, FooterProps>;
  readonly Bar: PartFunction<Empty, Empty, FooterProps>;
}

interface ButtonSpan {
  start: number;
  end: number;
  id: "area" | "element" | "comments" | "quit";
  label: string;
  active: boolean;
}

function footerSpans(props: FooterProps, width: number): { left: string; spans: ButtonSpan[] } {
  const mode = props.bridge?.mode ?? null;
  const items: Array<{ id: ButtonSpan["id"]; label: string; active: boolean }> = [
    { id: "area", label: " [c] Area ", active: mode === "area" },
    { id: "element", label: " [e] Element ", active: mode === "element" },
    { id: "comments", label: ` [m] Comments (${props.commentBadge}) `, active: props.commentsOpen },
    { id: "quit", label: " [q] Quit ", active: false },
  ];
  const totalBtns = items.reduce((n, i) => n + i.label.length + 1, 0);
  const spans: ButtonSpan[] = [];
  let cursor = Math.max(0, width - totalBtns);
  for (const item of items) {
    spans.push({ start: cursor, end: cursor + item.label.length, ...item });
    cursor += item.label.length + 1;
  }
  const left =
    mode === "area"
      ? "AREA: drag mouse rectangle · Enter whole canvas · Esc cancel"
      : mode === "element"
        ? "ELEMENT: hover & click element · ↑/↓ cycle · Enter pick · Esc cancel"
        : `${props.title} · ${props.status}`;
  return { left, spans };
}

const footerPrimitive = definePrimitive<Empty, Empty, FooterProps, FooterParts>({
  name: "canvas-footer",
  state: () => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const draw = (part: Part<Empty, Empty, FooterProps>) => {
      const { frame, rect, props } = part;
      if (rect.columns <= 0 || rect.rows <= 0) return;
      const { left, spans } = footerSpans(props, rect.columns);
      const rightStart = spans[0]?.start ?? rect.columns;
      const leftMax = Math.max(0, rightStart - 2);
      if (leftMax > 0) {
        const leftStyle = props.bridge?.mode ? frame.theme.primary : frame.theme.muted;
        text(frame, rect.x, rect.y, left.slice(0, leftMax), leftStyle, rect);
      }
      for (const span of spans) {
        const style: StyleInput = span.active
          ? { fg: "#ffffff", bg: "#0f766e", bold: true }
          : { fg: "#0f766e" };
        text(frame, rect.x + span.start, rect.y, span.label, style, rect);
      }
    };
    const mouse = (key: Key, part: Part<Empty, Empty, FooterProps>) => {
      const m = key.mouse;
      if (!m || m.action !== "press" || m.button !== "left") return false;
      const b = part.props.bridge;
      if (!b) return false;
      const relX = m.x - part.rect.x;
      const { spans } = footerSpans(part.props, part.rect.columns);
      const clicked = spans.find((s) => relX >= s.start && relX < s.end);
      if (!clicked) return false;
      if (clicked.id === "area") b.onSetMode(b.mode === "area" ? null : "area");
      else if (clicked.id === "element") b.onSetMode(b.mode === "element" ? null : "element");
      else if (clicked.id === "comments") b.onToggleComments();
      else if (clicked.id === "quit") b.onQuit();
      return true;
    };
    const Bar = slot("bar", { focusable: false, mouse, draw });
    return { Root, Bar };
  },
});

function svgAspect(svg?: unknown, fallback?: unknown): number {
  if (typeof fallback === "number" && Number.isFinite(fallback) && fallback > 0.2) return fallback;
  if (typeof svg === "string") {
    const m = /\bviewBox="([^"]+)"/.exec(svg);
    if (m) {
      const p = m[1].trim().split(/\s+/).map(Number);
      if (p.length === 4 && p[2] > 0 && p[3] > 0) return p[2] / p[3];
    }
  }
  return 2.5;
}

/** Exact intrinsic row height of a display equation given horizontal inner column budget. */
function measureEquationRows(latex: string, innerCols: number): number {
  const raster = renderMathImage(latex, { display: true, color: "#2dd4bf", maxWidthPx: 2600 });
  if (!raster) return 2;
  const naturalRows = Math.max(1, Math.round(raster.heightEx / DISPLAY_MATH_EX_PER_ROW));
  const naturalCols = Math.max(4, Math.ceil((raster.widthEx / raster.heightEx) * naturalRows * 2.0));
  const hScale = Math.min(1, innerCols / naturalCols);
  return Math.max(1, Math.ceil(naturalRows * hScale));
}

function estimateNodeRows(
  node: ComponentRenderContext["node"],
  cols: number,
  session?: ComponentRenderContext["session"],
): number {
  const np = (node.props || {}) as Record<string, unknown>;
  const explicitSize = typeof np.size === "number" && np.size > 0 ? Math.round(np.size) : 0;
  const innerCols = Math.max(20, cols - 4);
  switch (node.type) {
    case "Header": {
      let h = 1; // divider rule
      if (typeof np.kicker === "string" && np.kicker) h += wrapInlineMathLine(np.kicker, cols).length;
      if (typeof np.title === "string" && np.title) h += wrapInlineMathLine(np.title, cols).length;
      if (typeof np.subtitle === "string" && np.subtitle) h += wrapInlineMathLine(np.subtitle, cols).length;
      const pills = Array.isArray(np.pills) ? (np.pills as Array<{ label?: string; value?: string }>) : [];
      if (pills.length > 0) h += wrapPills(pills, cols).length;
      return Math.max(4, explicitSize, h);
    }
    case "Callout": {
      const txt = String(np.content ?? "");
      let lines = 0;
      for (const p of txt.split("\n")) {
        lines += p.trim() === "" ? 1 : wrapInlineMathLine(p, innerCols).length;
      }
      return Math.max(3, explicitSize, Math.min(24, lines + 2));
    }
    case "Equation": {
      // Content sizes the container vertically (horizontally bounded by innerCols).
      const vars = Array.isArray(np.vars) ? (np.vars as Array<{ sym?: string; desc?: string }>) : [];
      const varRows = vars.reduce((n, v) => n + wrapInlineMathLine(`  $${String(v.sym ?? "")}$ — ${String(v.desc ?? "")}`, innerCols, "    ").length, 0);
      const proseRows = typeof np.prose === "string" && np.prose ? wrapInlineMathLine(np.prose, innerCols).length : 0;
      const eqRows = measureEquationRows(String(np.latex ?? ""), innerCols);
      const noteRows = typeof np.note === "string" && np.note ? wrapInlineMathLine(String(np.note), innerCols).length : 0;
      return 2 + proseRows + eqRows + varRows + noteRows;
    }
    case "Figure":
    case "Plot":
    case "FlowGraph": {
      // Content aspect ratio sizes the container vertically given horizontal innerCols!
      const pct = node.type === "Plot"
        ? resolvePlotWidthPct(cols, np.maxWidthPct)
        : typeof np.maxWidthPct === "number"
          ? Math.max(15, Math.min(100, np.maxWidthPct))
          : 100;
      const effInnerCols = Math.max(20, Math.floor((cols * pct) / 100) - 4);
      const fallbackAsp = node.type === "FlowGraph" ? 920 / 310 : node.type === "Plot"
        ? (typeof np.width === "number" && typeof np.height === "number" ? np.width / (np.height + 28) : 920 / 368)
        : undefined;
      const asp = svgAspect(np.svg, np.aspect ?? fallbackAsp);
      const imgRows = Math.max(3, Math.min(44, Math.round(effInnerCols / (asp * 2.0))));
      const subRows = typeof np.subtitle === "string" && np.subtitle ? wrapInlineMathLine(np.subtitle, effInnerCols).length : 0;
      let legendRows = 0;
      if (node.type === "Plot" && Array.isArray(np.series) && np.series.length > 1) {
        const totalW = (np.series as Array<{ name?: string }>).reduce((n, s) => n + String(s.name ?? "").length + 5, 0);
        legendRows = totalW > effInnerCols ? 2 : 1;
      }
      const capRows = (typeof np.caption === "string" && np.caption)
        ? wrapInlineMathLine(np.caption, effInnerCols).length
        : (node.type === "Plot" ? 1 : 0);
      return 2 + subRows + legendRows + imgRows + capRows;
    }
    case "Tabs": {
      const ch = node.children[0];
      return 2 + (ch ? estimateNodeRows(ch, cols, session) : 14);
    }
    case "Slider":
      return 1;
    case "Details": {
      const stored = session?.getValue(`/__wwDet_${node.key}`);
      const open = stored !== undefined ? Boolean(stored) : Boolean(np.open);
      return open ? 18 : 1;
    }
    case "Table": {
      const colsArr = Array.isArray(np.columns) ? np.columns : [];
      const rowsArr = Array.isArray(np.rows) ? (np.rows as Array<{ cells?: string[] }>) : [];
      const nCols = Math.max(1, colsArr.length);
      const widths: number[] = [];
      if (nCols === 2) {
        const w0 = Math.max(16, Math.min(34, Math.floor(cols * 0.28)));
        widths.push(w0, Math.max(12, cols - w0 - 2));
      } else {
        const each = Math.max(8, Math.floor((cols - (nCols - 1) * 2) / nCols));
        for (let i = 0; i < nCols; i++) widths.push(each);
      }
      let total = 2; // header + rule
      for (const r of rowsArr) {
        const cells = Array.isArray(r.cells) ? r.cells : [];
        const ml = Math.max(
          1,
          ...cells.map((cell, ci) =>
            Math.min(8, wrapInlineMathLine(String(cell ?? "").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1"), widths[ci] ?? 12).length),
          ),
        );
        total += ml;
      }
      return Math.max(5, Math.min(48, total));
    }
    case "BarChart": {
      if (explicitSize) return explicitSize;
      const bars = Array.isArray(np.bars) ? np.bars.length : 4;
      return Math.max(5, Math.min(14, bars + 4));
    }
    case "LineChart":
      return explicitSize || 14;
    case "Stat":
      return explicitSize || 5;
    case "Markdown": {
      const txt = String(np.content ?? "");
      let lines = 0;
      for (const l of txt.split("\n")) {
        if (l.trim() === "") lines += 1;
        else lines += wrapInlineMathLine(l, Math.max(24, cols)).length;
      }
      return Math.max(2, explicitSize, Math.min(48, lines));
    }
    case "Grid": {
      if (explicitSize) return explicitSize;
      const nCols = Math.max(1, Math.min(node.children.length || 1, Number(np.columns) || 2));
      const nRows = Math.max(1, Math.ceil(node.children.length / nCols));
      const colW = Math.max(20, Math.floor((cols - Math.max(0, nCols - 1)) / nCols));
      let mx = 1;
      for (const ch of node.children) mx = Math.max(mx, estimateNodeRows(ch, colW, session));
      return Math.min(48, nRows * mx + Math.max(0, nRows - 1));
    }
    case "Stack": {
      const hasCard = Boolean(np.title || np.border);
      let sum = hasCard ? 2 : 0;
      const childCols = hasCard ? Math.max(16, cols - 4) : cols;
      for (const ch of node.children) sum += estimateNodeRows(ch, childCols, session);
      return Math.max(hasCard ? 4 : 2, Math.min(48, sum));
    }
    default:
      return 8;
  }
}

// ChromeHost pins the 1-row clickable footer to the exact bottom row, tracks every rendered
// element's screen rect for hover/drag hit-testing, renders placed comment badges, activates
// the interactive area/element overlay when in `c`/`e` mode, and registers Dialog popups
// without stealing any layout rows.
const ChromeHost = (ctx: ComponentRenderContext) => {
  const [body, ...overlays] = ctx.node.children;
  const props = ctx.node.props as Record<string, unknown>;
  const bridge = getBridge(ctx.session);

  let bodyRect = ctx.rect;
  let footerRect: Rect | null = null;
  if (ctx.rect.rows >= 2) {
    const [bRect, fRect] = split(ctx.rect, "rows", [-1, 1], 0);
    bodyRect = bRect;
    footerRect = fRect;
  }

  if (bridge) {
    bridge.bodyRect = bodyRect;
    bridge.hits = [];
  }

  // Wrap renderNode to record every rendered spec element's bounding rect.
  const trackingRender = (node: typeof ctx.node, rect: Rect) => {
    if (
      bridge &&
      !node.key.startsWith("__ww_") &&
      node.type !== "Stack" &&
      node.type !== "Grid" &&
      rect.columns > 0 &&
      rect.rows > 0
    ) {
      const np = (node.props || {}) as Record<string, unknown>;
      const title = String(np.title || np.label || np.kicker || node.key);
      bridge.hits.push({ key: node.key, type: node.type, title, rect });
    }
    const comp = ctx.components[node.type];
    if (!comp) return;
    comp({
      ...ctx,
      node,
      rect,
      renderNode: trackingRender,
    });
  };

  const estimateRows = (node: ComponentRenderContext["node"], cols: number) =>
    estimateNodeRows(node, cols, ctx.session);

  let scrollLabel = "";
  let curScrollIdx = 0;
  if (body) {
    // Unwrap ChromeHost's single-child `__ww_body` wrapper to inspect the user's root Stack.
    const rootNode =
      body.type === "Stack" && body.children.length === 1 && body.children[0]?.type === "Stack"
        ? body.children[0]
        : body;
    const bp = (rootNode.props || {}) as Record<string, unknown>;
    const isVertStack = rootNode.type === "Stack" && bp.direction !== "horizontal" && rootNode.children.length > 2;
    const totalEst = isVertStack ? rootNode.children.reduce((n, c) => n + estimateRows(c, bodyRect.columns), 0) : 0;
    if (isVertStack && totalEst > bodyRect.rows) {
      const hasPinnedHeader = rootNode.children[0]?.type === "Header";
      let yCur = bodyRect.y;
      if (hasPinnedHeader) {
        const hh = Math.min(
          estimateRows(rootNode.children[0], bodyRect.columns),
          Math.max(4, Math.floor(bodyRect.rows * 0.35)),
        );
        trackingRender(rootNode.children[0], { x: bodyRect.x, y: yCur, columns: bodyRect.columns, rows: hh });
        yCur += hh;
      }
      const items = hasPinnedHeader ? rootNode.children.slice(1) : rootNode.children;
      const maxIdx = Math.max(0, items.length - 1);
      const rawIdx = Number(ctx.session.getValue("/__wwScrollIdx") ?? 0);
      const scrollIdx = Math.max(0, Math.min(maxIdx, Number.isFinite(rawIdx) ? Math.floor(rawIdx) : 0));
      curScrollIdx = scrollIdx;
      if (Number(ctx.session.getValue("/__wwScrollMax") ?? -1) !== maxIdx) {
        ctx.session.setValue("/__wwScrollMax", maxIdx);
      }
      scrollLabel = ` · [${scrollIdx + 1}/${items.length} j/k scroll]`;
      const avail = bodyRect.y + bodyRect.rows;
      const nonSplittable = new Set(["Figure", "Plot", "FlowGraph", "Equation", "Tabs", "Grid"]);
      for (let i = scrollIdx; i < items.length && yCur < avail; i++) {
        const ch = items[i];
        const rem = avail - yCur;
        const est = estimateRows(ch, bodyRect.columns);
        // Never squash graphical blocks to a partial bottom-edge height (keeps Kitty placement sizes constant on scroll up/down).
        // Instead, render a subtle expanding filler card previewing the next element until it fits in full.
        if (i > scrollIdx && est > rem && (nonSplittable.has(ch.type) || rem < 6)) {
          if (rem >= 3) {
            const np = (ch.props || {}) as Record<string, unknown>;
            const nextTitle = typeof np.title === "string" && np.title
              ? latexToUnicode(np.title)
              : typeof np.label === "string" && np.label
                ? latexToUnicode(np.label)
                : ch.type === "Tabs" && ch.children[0]
                  ? latexToUnicode(String((ch.children[0].props as Record<string, unknown>)?.title || "Interactive View"))
                  : ch.type;
            const fillRect: Rect = { x: bodyRect.x, y: yCur, columns: bodyRect.columns, rows: rem };
            const inner = drawBox(ctx.frame.cells, fillRect, {
              border: "rounded",
              style: ctx.frame.styles.style(ctx.frame.theme.border),
              title: `↓ Next: ${nextTitle}`,
              titleStyle: ctx.frame.styles.style(ctx.frame.theme.muted),
            });
            if (inner.rows >= 1 && inner.columns >= 10) {
              const midY = inner.y + Math.floor(inner.rows / 2);
              const msg = `↓ ${ch.type} (${est} rows · ${items.length - i} more blocks below) — press j / ↓ to reveal`;
              const startX = inner.x + Math.max(0, Math.floor((inner.columns - msg.length) / 2));
              text(ctx.frame, startX, midY, msg.slice(0, inner.columns), ctx.frame.theme.muted, inner);
            }
          }
          break;
        }
        const h = Math.min(rem, est);
        trackingRender(ch, { x: bodyRect.x, y: yCur, columns: bodyRect.columns, rows: h });
        yCur += h + 1;
      }
    } else {
      trackingRender(body, bodyRect);
    }
  }

  // Draw thatched bounding boxes + numbered badges pinned to their live scrolled content rects
  if (bridge && bridge.comments.length > 0) {
    bridge.comments.forEach((c, idx) => {
      if (c.cleared) return;
      if (c.anchorKeys && c.anchorKeys.length > 0) {
        const keySet = new Set(c.anchorKeys);
        const matched = bridge.hits.filter((h) => keySet.has(h.key));
        if (matched.length === 0) return; // anchored content scrolled completely off-screen
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const h of matched) {
          x0 = Math.min(x0, h.rect.x);
          y0 = Math.min(y0, h.rect.y);
          x1 = Math.max(x1, h.rect.x + h.rect.columns);
          y1 = Math.max(y1, h.rect.y + h.rect.rows);
        }
        drawRegionBox(
          ctx.frame,
          { x: x0, y: y0, columns: Math.max(1, x1 - x0), rows: Math.max(1, y1 - y0) },
          bodyRect,
          { border: "rounded", hatch: true, badge: `#${idx + 1}` },
        );
        return;
      }
      if (c.scrollIdx !== undefined && c.scrollIdx !== curScrollIdx) return;
      const r = regionToRect(c.region, bodyRect);
      drawRegionBox(ctx.frame, r, bodyRect, { border: "rounded", hatch: true, badge: `#${idx + 1}` });
    });
  }

  // Draw solid-tinted bounding box for active draft selection while Composer is open
  if (bridge && bridge.draft) {
    const r = regionToRect(bridge.draft.region, bodyRect);
    drawRegionBox(ctx.frame, r, bodyRect, { border: "heavy", hatch: false, badge: "draft" });
  }

  // Interactive area/element overlay when mode is active
  if (bridge && bridge.mode) {
    overlayPrimitive.Root(ctx.frame, { id: "__ww_overlay", bridge }, (root) => {
      overlayPrimitive.Surface(root, bodyRect);
    });
  }

  // Clickable bottom toolbar
  if (footerRect) {
    footerPrimitive.Root(
      ctx.frame,
      {
        id: "__ww_footer",
        title: String(props.title ?? "Waterworks canvas"),
        status: `${String(props.status ?? "live")}${scrollLabel}`,
        commentBadge: String(props.commentBadge ?? "0"),
        commentsOpen: Boolean(ctx.session.getValue("/__wwCommentsOpen")),
        bridge,
      },
      (root) => {
        footerPrimitive.Bar(root, footerRect!);
      },
    );
  }

  // Full-viewport responsive Comments modal (List + Live Preview, Enter -> Full Thread, Esc -> Back/Close)
  if (Boolean(ctx.session.getValue("/__wwCommentsOpen"))) {
    const commentsList = bridge?.comments ?? (Array.isArray(props.comments) ? (props.comments as CommentEntry[]) : []);
    commentsModalPrimitive.Root(
      ctx.frame,
      {
        id: "__ww_comments_modal",
        comments: commentsList,
        commentBadge: String(props.commentBadge ?? "0"),
        session: ctx.session,
      },
      (root) => {
        commentsModalPrimitive.Surface(root, ctx.rect);
      },
    );
  }

  // Register floating Dialog popups (composer) with 0 layout footprint
  for (const overlay of overlays) {
    ctx.renderNode(overlay, { x: 0, y: 0, columns: 0, rows: 0 });
  }
};

function wrapPlain(src: string, width: number): string[] {
  const w = Math.max(12, width);
  const out: string[] = [];
  for (const raw of src.split("\n")) {
    if (raw.trim() === "") {
      out.push("");
      continue;
    }
    const clean = raw.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1");
    let cur = "";
    for (const word of clean.split(/\s+/)) {
      if (!word) continue;
      if (!cur) {
        cur = word;
      } else if (cur.length + 1 + word.length <= w) {
        cur += ` ${word}`;
      } else {
        out.push(cur);
        cur = word;
      }
      while (cur.length > w) {
        out.push(cur.slice(0, w));
        cur = cur.slice(w);
      }
    }
    if (cur) out.push(cur);
  }
  return out.length > 0 ? out : [""];
}

interface ThreadLine {
  text: string;
  style: StyleInput;
}

function buildThreadLines(c: CommentEntry, idx: number, width: number): ThreadLine[] {
  const out: ThreadLine[] = [];
  const statusTag = c.cleared ? "✓ Resolved" : c.replies.length > 0 ? "↩ Replied" : "• Pending";
  out.push({
    text: `#${idx + 1} · ${c.target}   [${statusTag}]`,
    style: { fg: "#2dd4bf", bold: true, bg: "#0f172a" },
  });
  out.push({ text: "", style: { bg: "#0f172a" } });
  out.push({ text: "Comment", style: { fg: "#94a3b8", bold: true, bg: "#0f172a" } });
  for (const l of wrapPlain(c.text, width)) {
    out.push({ text: l, style: { fg: "#f1f5f9", bg: "#0f172a" } });
  }
  if (c.replies.length === 0) {
    out.push({ text: "", style: { bg: "#0f172a" } });
    out.push({ text: "Waiting for agent reply…", style: { fg: "#64748b", italic: true, bg: "#0f172a" } });
  } else {
    c.replies.forEach((r, ri) => {
      out.push({ text: "", style: { bg: "#0f172a" } });
      out.push({
        text: `Agent Reply${c.replies.length > 1 ? ` ${ri + 1}` : ""}`,
        style: { fg: "#fbbf24", bold: true, bg: "#0f172a" },
      });
      for (const l of wrapPlain(r, width)) {
        out.push({ text: l, style: { fg: "#e2e8f0", bg: "#0f172a" } });
      }
    });
  }
  return out;
}

interface CommentsModalProps extends RootProps {
  comments: CommentEntry[];
  commentBadge: string;
  session: ComponentRenderContext["session"];
}
interface CommentsModalParts {
  readonly Root: RootFunction<Empty, Empty, CommentsModalProps>;
  readonly Surface: PartFunction<Empty, Empty, CommentsModalProps>;
}

const commentsModalPrimitive = definePrimitive<Empty, Empty, CommentsModalProps, CommentsModalParts>({
  name: "ww-comments-modal",
  state: () => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const computeRect = (viewport: Rect): Rect => {
      const w = Math.max(56, Math.min(viewport.columns - 2, Math.floor(viewport.columns * 0.80)));
      const h = Math.max(14, Math.min(viewport.rows - 2, Math.floor(viewport.rows * 0.80)));
      const x = viewport.x + Math.max(0, Math.floor((viewport.columns - w) / 2));
      const y = viewport.y + Math.max(0, Math.floor((viewport.rows - h) / 2));
      return { x, y, columns: w, rows: h };
    };

    const getSelectedIdx = (comments: CommentEntry[], session: ComponentRenderContext["session"]): number => {
      if (comments.length === 0) return -1;
      const selId = String(session.getValue("/__wwSelectedComment") ?? "");
      const idx = comments.findIndex((c) => c.id === selId);
      return idx >= 0 ? idx : comments.length - 1;
    };

    const draw = (part: Part<Empty, Empty, CommentsModalProps>) => {
      const { comments, commentBadge, session } = part.props;
      const frame = part.frame;
      const modal = computeRect(part.rect);
      const bgStyle: StyleInput = { fg: "#e2e8f0", bg: "#0f172a" };
      const blank = " ".repeat(modal.columns);
      for (let r = 0; r < modal.rows; r++) {
        text(frame, modal.x, modal.y + r, blank, bgStyle, modal);
      }

      const detailOpen = Boolean(session.getValue("/__wwCommentDetailOpen"));
      const selIdx = getSelectedIdx(comments, session);
      const title = detailOpen && selIdx >= 0
        ? `Comments (${commentBadge}) · Thread #${selIdx + 1} · Full View`
        : `Comments (${commentBadge}) · Master–Detail Preview`;

      const boxInner = drawBox(frame.cells, modal, {
        border: "rounded",
        style: frame.styles.style({ fg: "#2dd4bf", bg: "#0f172a" }),
        title,
        titleStyle: frame.styles.style({ fg: "#f8fafc", bg: "#0f172a", bold: true }),
      });
      const inner = inset(boxInner, [0, 1]);
      if (inner.rows < 4 || inner.columns < 20) return;

      const contentH = inner.rows - 2; // reserve 1 separator + 1 footer hint bar
      const sepY = inner.y + contentH;
      const hintY = sepY + 1;

      if (comments.length === 0) {
        text(
          frame,
          inner.x,
          inner.y + 1,
          "No comments yet. Press c (drag area) or e (pick element) to leave a comment.",
          { fg: "#94a3b8", bg: "#0f172a" },
          inner,
        );
      } else if (detailOpen && selIdx >= 0) {
        // FULL-WIDTH SCROLLABLE THREAD VIEW (Enter opened this thread; Esc returns to list)
        const c = comments[selIdx];
        const lines = buildThreadLines(c, selIdx, inner.columns);
        const bodyRows = Math.max(1, contentH - 1);
        const maxScroll = Math.max(0, lines.length - bodyRows);
        const scroll = Math.max(0, Math.min(maxScroll, Number(session.getValue("/__wwCommentDetailScroll") ?? 0)));
        const endLine = Math.min(lines.length, scroll + bodyRows);
        const hdr = `FULL THREAD  (${scroll + 1}–${endLine} of ${lines.length} lines)`;
        text(frame, inner.x, inner.y, hdr.slice(0, inner.columns), { fg: "#94a3b8", bold: true, bg: "#0f172a" }, inner);
        for (let i = 0; i < bodyRows; i++) {
          const ln = lines[scroll + i];
          if (!ln) break;
          text(frame, inner.x, inner.y + 1 + i, ln.text.slice(0, inner.columns), ln.style, inner);
        }
      } else {
        // MASTER–DETAIL LIST (left ~38%) + LIVE FULL-HEIGHT PREVIEW (right ~62%)
        const listW = Math.max(26, Math.min(50, Math.floor(inner.columns * 0.38)));
        const divX = inner.x + listW + 1;
        const prevX = divX + 2;
        const prevW = Math.max(16, inner.x + inner.columns - prevX);

        // Left pane: scrollable thread list
        const listClip: Rect = { x: inner.x, y: inner.y, columns: listW, rows: contentH };
        text(frame, inner.x, inner.y, `THREADS (${comments.length})`, { fg: "#94a3b8", bold: true, bg: "#0f172a" }, listClip);
        const listBodyRows = Math.max(1, contentH - 1);
        let startIdx = 0;
        if (selIdx >= listBodyRows) {
          startIdx = Math.min(comments.length - listBodyRows, selIdx - Math.floor(listBodyRows / 2));
        }
        startIdx = Math.max(0, startIdx);
        for (let r = 0; r < listBodyRows; r++) {
          const ci = startIdx + r;
          if (ci >= comments.length) break;
          const c = comments[ci];
          const selected = ci === selIdx;
          const badge = c.cleared ? "✓" : c.replies.length > 0 ? "↩" : "•";
          const bodyPreview = c.text === "(from prior session)" && c.replies[0] ? c.replies[0] : c.text;
          const rawLabel = `${selected ? "▸" : " "} #${ci + 1} ${badge} ${c.target}: ${bodyPreview}`;
          const rowText = rawLabel.length > listW ? `${rawLabel.slice(0, listW - 1)}…` : rawLabel.padEnd(listW, " ");
          const style: StyleInput = selected
            ? { fg: "#fbbf24", bg: "#1e293b", bold: true }
            : c.cleared
              ? { fg: "#64748b", bg: "#0f172a" }
              : { fg: "#cbd5e1", bg: "#0f172a" };
          text(frame, inner.x, inner.y + 1 + r, rowText, style, listClip);
        }

        // Vertical divider across full contentH
        for (let r = 0; r < contentH; r++) {
          text(frame, divX, inner.y + r, "│", { fg: "#334155", bg: "#0f172a" }, inner);
        }

        // Right pane: full-height live wrapped preview of selected comment
        if (selIdx >= 0) {
          const prevClip: Rect = { x: prevX, y: inner.y, columns: prevW, rows: contentH };
          text(frame, prevX, inner.y, "PREVIEW (Enter to open full thread)", { fg: "#94a3b8", bold: true, bg: "#0f172a" }, prevClip);
          const lines = buildThreadLines(comments[selIdx], selIdx, prevW);
          const avail = Math.max(1, contentH - 1);
          const overflow = lines.length > avail;
          const showCount = overflow ? Math.max(1, avail - 1) : lines.length;
          for (let i = 0; i < showCount; i++) {
            const ln = lines[i];
            text(frame, prevX, inner.y + 1 + i, ln.text.slice(0, prevW), ln.style, prevClip);
          }
          if (overflow) {
            const more = lines.length - showCount;
            text(
              frame,
              prevX,
              inner.y + 1 + showCount,
              `… +${more} more lines — press Enter to open & scroll`,
              { fg: "#2dd4bf", bold: true, bg: "#0f172a" },
              prevClip,
            );
          }
        }
      }

      // Bottom separator & keybinding bar pinned to exact bottom of modal
      text(frame, inner.x, sepY, "─".repeat(inner.columns), { fg: "#334155", bg: "#0f172a" }, inner);
      const hint = detailOpen
        ? "↑/↓ or j/k: Scroll   PgUp/PgDn: Page   Esc: Back to list"
        : "↑/↓ or j/k: Select   Enter / Double-click: Open full thread   Esc: Close";
      text(frame, inner.x, hintY, hint.slice(0, inner.columns), { fg: "#94a3b8", bg: "#0f172a" }, inner);
    };

    const mouse = (key: Key, part: Part<Empty, Empty, CommentsModalProps>) => {
      const m = key.mouse;
      if (!m) return false;
      const { comments, session } = part.props;
      const modal = computeRect(part.rect);
      const inside =
        m.x >= modal.x && m.x < modal.x + modal.columns && m.y >= modal.y && m.y < modal.y + modal.rows;
      if (!inside) {
        if (m.action === "press" && m.button === "left") {
          session.setValue("/__wwCommentDetailOpen", false);
          session.setValue("/__wwCommentsOpen", false);
          part.frame.redraw();
          return true;
        }
        return false;
      }

      const detailOpen = Boolean(session.getValue("/__wwCommentDetailOpen"));
      const inner = inset(modal, [1, 2]);
      const contentH = Math.max(2, inner.rows - 2);

      if (m.action === "scroll-up" || m.action === "scroll-down") {
        const delta = m.action === "scroll-down" ? 1 : -1;
        if (detailOpen) {
          const cur = Number(session.getValue("/__wwCommentDetailScroll") ?? 0);
          session.setValue("/__wwCommentDetailScroll", Math.max(0, cur + delta * 3));
        } else if (comments.length > 0) {
          const selIdx = getSelectedIdx(comments, session);
          const next = Math.max(0, Math.min(comments.length - 1, selIdx + delta));
          session.setValue("/__wwSelectedComment", comments[next].id);
        }
        part.frame.redraw();
        return true;
      }

      if (m.action === "press" && m.button === "left" && !detailOpen && comments.length > 0) {
        const listW = Math.max(26, Math.min(50, Math.floor(inner.columns * 0.38)));
        const listBodyRows = Math.max(1, contentH - 1);
        const selIdx = getSelectedIdx(comments, session);
        let startIdx = 0;
        if (selIdx >= listBodyRows) {
          startIdx = Math.min(comments.length - listBodyRows, selIdx - Math.floor(listBodyRows / 2));
        }
        startIdx = Math.max(0, startIdx);
        if (m.x >= inner.x && m.x < inner.x + listW && m.y >= inner.y + 1 && m.y < inner.y + 1 + listBodyRows) {
          const clickedIdx = startIdx + (m.y - (inner.y + 1));
          if (clickedIdx >= 0 && clickedIdx < comments.length) {
            if (clickedIdx === selIdx) {
              session.setValue("/__wwCommentDetailScroll", 0);
              session.setValue("/__wwCommentDetailOpen", true);
            } else {
              session.setValue("/__wwSelectedComment", comments[clickedIdx].id);
            }
            part.frame.redraw();
          }
        } else if (m.x > inner.x + listW + 2 && m.y >= inner.y && m.y < inner.y + contentH) {
          // Clicking the preview pane opens the full thread
          session.setValue("/__wwCommentDetailScroll", 0);
          session.setValue("/__wwCommentDetailOpen", true);
          part.frame.redraw();
        }
        return true;
      }
      return false;
    };

    const keys = (key: Key, part: Part<Empty, Empty, CommentsModalProps>) => {
      const { comments, session } = part.props;
      if (!key.alone) return false;
      const detailOpen = Boolean(session.getValue("/__wwCommentDetailOpen"));
      if (key.name === "escape") {
        if (detailOpen) {
          session.setValue("/__wwCommentDetailOpen", false);
        } else {
          session.setValue("/__wwCommentsOpen", false);
        }
        part.frame.redraw();
        return true;
      }
      if (key.name === "char" && (key.text === "m" || key.text === "q")) {
        session.setValue("/__wwCommentDetailOpen", false);
        session.setValue("/__wwCommentsOpen", false);
        part.frame.redraw();
        return true;
      }
      if (detailOpen) {
        if (key.name === "down" || (key.name === "char" && key.text === "j")) {
          session.setValue("/__wwCommentDetailScroll", Number(session.getValue("/__wwCommentDetailScroll") ?? 0) + 1);
          part.frame.redraw();
          return true;
        }
        if (key.name === "up" || (key.name === "char" && key.text === "k")) {
          session.setValue("/__wwCommentDetailScroll", Math.max(0, Number(session.getValue("/__wwCommentDetailScroll") ?? 0) - 1));
          part.frame.redraw();
          return true;
        }
        if (key.name === "pagedown" || (key.name === "char" && key.text === " ")) {
          session.setValue("/__wwCommentDetailScroll", Number(session.getValue("/__wwCommentDetailScroll") ?? 0) + 12);
          part.frame.redraw();
          return true;
        }
        if (key.name === "pageup") {
          session.setValue("/__wwCommentDetailScroll", Math.max(0, Number(session.getValue("/__wwCommentDetailScroll") ?? 0) - 12));
          part.frame.redraw();
          return true;
        }
        return true;
      }
      if (comments.length > 0) {
        if (key.name === "down" || (key.name === "char" && key.text === "j")) {
          const idx = getSelectedIdx(comments, session);
          session.setValue("/__wwSelectedComment", comments[(idx + 1) % comments.length].id);
          part.frame.redraw();
          return true;
        }
        if (key.name === "up" || (key.name === "char" && key.text === "k")) {
          const idx = getSelectedIdx(comments, session);
          session.setValue("/__wwSelectedComment", comments[(idx - 1 + comments.length) % comments.length].id);
          part.frame.redraw();
          return true;
        }
        if (key.name === "enter") {
          session.setValue("/__wwCommentDetailScroll", 0);
          session.setValue("/__wwCommentDetailOpen", true);
          part.frame.redraw();
          return true;
        }
      }
      return true;
    };

    const Surface = slot("surface", { focusable: true, trap: true, keys, mouse, draw });
    return { Root, Surface };
  },
});

export const wwTuiComponents: ComponentRegistry = {
  ...standardComponents,
  Stack,
  Table,
  Markdown,
  Header,
  Grid,
  Callout,
  Equation,
  Figure,
  Details,
  Plot,
  Slider,
  FlowGraph,
  Stat,
  BarChart,
  LineChart,
  ChromeHost,
};

/** Wraps a canvas Spec inside ChromeHost with floating Composer and Comments popups. */
export function wrapWithChrome(
  inner: Spec | null,
  meta: {
    title: string;
    status: string;
    comments?: CommentEntry[];
    draftLabel?: string;
  },
): Spec {
  const prefix = "__ww_";
  const elements: Record<string, UIElement> = {};
  const bodyChildren: string[] = [];

  if (inner && inner.root && inner.elements && inner.elements[inner.root]) {
    for (const [k, v] of Object.entries(inner.elements)) elements[k] = v;
    bodyChildren.push(inner.root);
  } else {
    elements[`${prefix}empty`] = {
      type: "Text",
      props: { content: "Waiting for canvas content…", tone: "muted" },
      children: [],
    };
    bodyChildren.push(`${prefix}empty`);
  }

  const comments = meta.comments || [];
  const activeCount = comments.filter((c) => !c.cleared).length;
  const replyCount = comments.reduce((n, c) => n + c.replies.length, 0);
  const commentBadge = replyCount ? `${activeCount}/${replyCount}` : String(activeCount);

  elements[`${prefix}body`] = {
    type: "Stack",
    props: { direction: "vertical", gap: 0 },
    children: bodyChildren,
  };

  // Popup 1: Comment Composer (opened after `c` area drag or `e` element pick)
  elements[`${prefix}composer_meta`] = {
    type: "Text",
    props: { content: meta.draftLabel || "Whole canvas", tone: "primary", size: 1 },
    children: [],
  };
  elements[`${prefix}composer_input`] = {
    type: "Textarea",
    props: {
      label: "Comment (Enter to send, Esc to cancel)",
      placeholder: "What should change here?",
      submitShortcut: "enter",
      value: { $bindState: "/__wwCommentText" },
      size: 6,
    },
    on: { submit: { action: "wwSendComment" } },
    children: [],
  };
  elements[`${prefix}composer_send`] = {
    type: "Button",
    props: { label: "Send", tone: "primary", size: 10 },
    on: { press: { action: "wwSendComment" } },
    children: [],
  };
  elements[`${prefix}composer_cancel`] = {
    type: "Button",
    props: { label: "Cancel", size: 10 },
    on: { press: { action: "wwCancelComposer" } },
    children: [],
  };
  elements[`${prefix}composer_actions`] = {
    type: "Stack",
    props: { direction: "horizontal", gap: 1, size: 1 },
    children: [`${prefix}composer_send`, `${prefix}composer_cancel`],
  };
  elements[`${prefix}composer_dialog`] = {
    type: "Dialog",
    props: {
      open: { $bindState: "/__wwComposerOpen" },
      title: "Comment to agent",
      dismissible: true,
      width: 68,
      height: 14,
    },
    on: { close: { action: "wwCancelComposer" } },
    children: [`${prefix}composer_meta`, `${prefix}composer_input`, `${prefix}composer_actions`],
  };

  elements[`${prefix}root`] = {
    type: "ChromeHost",
    props: {
      title: meta.title,
      status: meta.status,
      commentBadge,
      comments,
    },
    children: [`${prefix}body`, `${prefix}composer_dialog`],
  };

  return {
    root: `${prefix}root`,
    elements,
    state: {
      ...(inner?.state || {}),
      __wwComposerOpen: false,
      __wwCommentsOpen: false,
      __wwCommentText: "",
      __wwSelectedComment: comments.length > 0 ? comments[comments.length - 1].id : "",
      __wwCommentDetailOpen: false,
      __wwCommentDetailScroll: 0,
    },
  };
}
