import {
  drawBox,
  inset,
  text,
  type Frame,
  type Rect,
  type StyleInput,
  type Theme,
} from "tui";
import type { ComponentRenderContext } from "@json-render/tui";
import { DISPLAY_MATH_EX_PER_ROW, drawCachedImage, isAsyncPoolActive, peekMathImage, recordMathHit, renderMathImage } from "./math";
import { DARK_PALETTE, getTuiPalette } from "./theme";

export type Empty = Record<string, never>;

export const wwTuiTheme: Theme = DARK_PALETTE.theme;

export const SERIES_TONES = ["primary", "muted", "highlight", "success", "code", "destructive"] as const;

export function toneStyle(frame: Frame, tone?: unknown): StyleInput {
  if (typeof tone === "string" && tone in frame.theme) {
    return frame.theme[tone as keyof Theme];
  }
  return {};
}

export function resolveColorHex(col: string): `#${string}` {
  if (col.startsWith("#")) return col as `#${string}`;
  const pal = getTuiPalette();
  return pal.colorVars[col] || pal.accentFg;
}

export function resolvePlotWidthPct(cols: number, explicitPct: unknown): number {
  if (typeof explicitPct === "number") return Math.max(15, Math.min(100, explicitPct));
  // Add balanced horizontal margin (10% each side) on wide full-span TUI plots; keep 2-col grid plots full-column.
  return cols >= 110 ? 80 : 100;
}

export function centeredRect(rect: Rect, pct: number, minW = 24): Rect {
  if (pct >= 100) return rect;
  const w = Math.min(rect.columns, Math.max(minW, Math.floor((rect.columns * pct) / 100)));
  return {
    x: rect.x + Math.max(0, Math.floor((rect.columns - w) / 2)),
    y: rect.y,
    columns: w,
    rows: rect.rows,
  };
}

export function stripMd(raw: string): string {
  return raw.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1");
}

function lruGet<K, V>(cache: Map<K, V>, key: K): V | undefined {
  const val = cache.get(key);
  if (val !== undefined) {
    cache.delete(key);
    cache.set(key, val);
  }
  return val;
}

function lruSet<K, V>(cache: Map<K, V>, key: K, val: V, limit: number): V {
  if (cache.size >= limit) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  cache.set(key, val);
  return val;
}

const unicodeCache = new Map<string, string>();

/** Clean readable Unicode fallback for LaTeX inside box borders, slider labels, and width estimates. */
export function latexToUnicode(raw: string): string {
  const hit = lruGet(unicodeCache, raw);
  if (hit !== undefined) return hit;
  const out = raw
    .replace(/\$([^$\n]+)\$/g, (_, m: string) =>
      m
        .replace(/\\alpha(?![A-Za-z])/g, "α")
        .replace(/\\beta(?![A-Za-z])/g, "β")
        .replace(/\\gamma(?![A-Za-z])/g, "γ")
        .replace(/\\lambda(?![A-Za-z])/g, "λ")
        .replace(/\\Delta(?![A-Za-z])/g, "Δ")
        .replace(/\\Phi(?![A-Za-z])/g, "Φ")
        .replace(/\\(?:Sigma|sum)(?![A-Za-z])/g, "Σ")
        .replace(/\\infty(?![A-Za-z])/g, "∞")
        .replace(/\\text\{([^}]+)\}/g, "$1")
        .replace(/\\mathcal\{([^}]+)\}/g, "$1")
        .replace(/\\mathbf\{1\}/g, "1")
        .replace(/\\dots(?![A-Za-z])/g, "…")
        .replace(/\\leq?(?![A-Za-z])/g, "≤")
        .replace(/\\geq?(?![A-Za-z])/g, "≥")
        .replace(/\\in(?![A-Za-z])/g, "∈")
        .replace(/\\times(?![A-Za-z])/g, "×")
        .replace(/\\to(?![A-Za-z])/g, "→")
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
  return lruSet(unicodeCache, raw, out, 1024);
}

export function drawCardBox(frame: Frame, rect: Rect, title?: string, tag?: string, borderTone?: string): Rect {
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

export function wrapPills(pills: Array<{ label?: string; value?: string }>, cols: number): string[] {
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

export function wrapPlain(src: string, width: number): string[] {
  const w = Math.max(12, width);
  const out: string[] = [];
  for (const raw of src.split("\n")) {
    if (raw.trim() === "") {
      out.push("");
      continue;
    }
    const clean = stripMd(raw);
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

const INLINE_MATH_RE = /(\\\(.+?\\\)|\$[^$\n]+\$)/g;
const wrapCache = new Map<string, string[]>();

function estimateVisualLen(token: string): number {
  if (token.startsWith("$") || token.startsWith("\\(")) {
    const inner = token.startsWith("\\(") ? token.slice(2, -2) : token.slice(1, -1);
    return Math.max(2, Math.min(32, Math.ceil(latexToUnicode(`$${inner}$`).length * 1.35) + 1));
  }
  return token.length;
}

/** Word-wraps a single paragraph line while keeping `$...$` / `\(...\)` expressions unbroken (LRU-cached). */
export function wrapInlineMathLine(line: string, maxCols: number, contIndent = ""): string[] {
  if (maxCols <= 8) return [line];
  const safeCols = Math.max(12, maxCols - 1);
  const key = `${safeCols}\0${contIndent}\0${line}`;
  const hit = lruGet(wrapCache, key);
  if (hit !== undefined) return hit;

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
  if (pieces.length === 0) return lruSet(wrapCache, key, [""], 2048);

  const out: string[] = [];
  let cur = "";
  let curLen = 0;
  for (const p of pieces) {
    const pLen = estimateVisualLen(p);
    if (!cur) {
      cur = p;
      curLen = pLen;
    } else if (curLen + 1 + pLen <= safeCols) {
      cur += ` ${p}`;
      curLen += 1 + pLen;
    } else {
      out.push(cur);
      cur = contIndent + p;
      curLen = contIndent.length + pLen;
    }
  }
  if (cur) out.push(cur);
  return lruSet(wrapCache, key, out, 2048);
}

/** Draws a line containing inline `$...$` / `\(...\)` math using Kitty graphics (with graceful fallback). */
export function drawInlineMathLine(
  frame: Frame,
  x: number,
  y: number,
  maxCols: number,
  line: string,
  baseStyle: StyleInput,
  clip: Rect,
): void {
  if (maxCols <= 0) return;
  if (!line.includes("$") && !line.includes("\\(")) {
    text(frame, x, y, line, baseStyle, clip);
    return;
  }
  let col = x;
  const limit = x + maxCols;
  let last = 0;
  INLINE_MATH_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_MATH_RE.exec(line)) !== null) {
    if (col >= limit) break;
    if (match.index > last) {
      const seg = line.slice(last, match.index);
      text(frame, col, y, seg, baseStyle, clip);
      col += seg.length;
    }
    if (col >= limit) break;
    const tok = match[0];
    const latex = tok.startsWith("\\(") ? tok.slice(2, -2) : tok.slice(1, -1);
    const remaining = limit - col;
    const raster = renderMathImage(latex, {
      display: false,
      color: getTuiPalette().mathColor,
      maxWidthPx: 1800,
    });
    if (raster && remaining >= 1) {
      const cols = Math.min(remaining, Math.max(1, Math.ceil((raster.widthEx / raster.heightEx) * 2.0)));
      const imgRect: Rect = { x: col, y, columns: cols, rows: 1 };
      drawCachedImage(frame, imgRect, raster.image, raster.png);
      recordMathHit(imgRect, raster, latex);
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

export function svgAspect(svg?: unknown, fallback?: unknown): number {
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

const eqRowsCache = new Map<string, number>();

/** Exact intrinsic row height of a display equation given horizontal inner column budget. */
export function measureEquationRows(latex: string, innerCols: number): number {
  const key = `${innerCols}\0${latex}`;
  const hit = lruGet(eqRowsCache, key);
  if (hit !== undefined) return hit;
  const opts = { display: true, color: getTuiPalette().mathColor, maxWidthPx: 4800 };
  const raster = isAsyncPoolActive() ? (peekMathImage(latex, opts) ?? null) : renderMathImage(latex, opts);
  if (!raster) {
    return /\\(?:frac|dfrac|sum|prod|int|underbrace|overbrace|begin\{)/.test(latex) ? 3 : 2;
  }
  const naturalRows = Math.max(1, Math.round(raster.heightEx / DISPLAY_MATH_EX_PER_ROW));
  const naturalCols = Math.max(4, Math.ceil((raster.widthEx / raster.heightEx) * naturalRows * 2.0));
  const hScale = Math.min(1, innerCols / naturalCols);
  return lruSet(eqRowsCache, key, Math.max(1, Math.ceil(naturalRows * hScale)), 512);
}

// WeakMap-memoized row estimator keyed by node.props object identity -> cols -> rows.
// Stateful Details subtrees bypass the cache so toggling open/closed updates height immediately.
const nodeRowsMemo = new WeakMap<object, Map<number, number>>();

function hasStatefulChild(node: ComponentRenderContext["node"]): boolean {
  if (node.type === "Details") return true;
  for (const ch of node.children) {
    if (hasStatefulChild(ch)) return true;
  }
  return false;
}

export function estimateNodeRows(
  node: ComponentRenderContext["node"],
  cols: number,
  session?: ComponentRenderContext["session"],
): number {
  const np = (node.props || {}) as Record<string, unknown>;
  const canMemo = node.props && typeof node.props === "object" && node.type !== "Equation" && !hasStatefulChild(node);
  if (canMemo) {
    const byCols = nodeRowsMemo.get(node.props);
    const cached = byCols?.get(cols);
    if (cached !== undefined) return cached;
  }

  const rows = computeNodeRows(node, np, cols, session);

  if (canMemo) {
    let byCols = nodeRowsMemo.get(node.props);
    if (!byCols) {
      byCols = new Map();
      nodeRowsMemo.set(node.props, byCols);
    }
    if (byCols.size > 16) byCols.clear();
    byCols.set(cols, rows);
  }
  return rows;
}

function computeNodeRows(
  node: ComponentRenderContext["node"],
  np: Record<string, unknown>,
  cols: number,
  session?: ComponentRenderContext["session"],
): number {
  const explicitSize = typeof np.size === "number" && np.size > 0 ? Math.round(np.size) : 0;
  const innerCols = Math.max(20, cols - 4);
  switch (node.type) {
    case "Header": {
      let h = 1;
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
      const vars = Array.isArray(np.vars) ? (np.vars as Array<{ sym?: string; desc?: string }>) : [];
      const varRows = vars.reduce(
        (n, v) => n + wrapInlineMathLine(`  $${String(v.sym ?? "")}$ — ${String(v.desc ?? "")}`, innerCols, "    ").length,
        0,
      );
      const proseRows = typeof np.prose === "string" && np.prose ? wrapInlineMathLine(np.prose, innerCols).length : 0;
      const eqRows = measureEquationRows(String(np.latex ?? ""), innerCols);
      const noteRows = typeof np.note === "string" && np.note ? wrapInlineMathLine(String(np.note), innerCols).length : 0;
      return 2 + proseRows + eqRows + varRows + noteRows;
    }
    case "Figure":
    case "Plot":
    case "FlowGraph": {
      const pct = node.type === "Plot"
        ? resolvePlotWidthPct(cols, np.maxWidthPct)
        : typeof np.maxWidthPct === "number"
          ? Math.max(15, Math.min(100, np.maxWidthPct))
          : 100;
      const effInnerCols = Math.max(20, Math.floor((cols * pct) / 100) - 4);
      const fallbackAsp = node.type === "FlowGraph"
        ? 920 / 310
        : node.type === "Plot"
          ? (typeof np.width === "number" && typeof np.height === "number" ? np.width / (np.height + 28) : 920 / 368)
          : undefined;
      const asp = svgAspect(np.svg, np.aspect ?? fallbackAsp);
      const imgRows = Math.max(3, Math.min(44, Math.round(effInnerCols / (asp * 2.0))));
      const subRows = typeof np.subtitle === "string" && np.subtitle ? wrapInlineMathLine(np.subtitle, effInnerCols).length : 0;
      let legendRows = 0;
      if (node.type === "Plot" && Array.isArray(np.series) && (np.series.length > 1 || Boolean(np.quadrant))) {
        const filters = Array.isArray(np.filters) ? (np.filters as Array<{ label?: string; items?: Array<{ label?: string }> }>) : [];
        let rowsCount = filters.length;
        let cx = 0;
        let legLines = 1;
        for (const s of np.series as Array<{ name?: string }>) {
          const w = String(s.name ?? "").length + 5;
          if (cx > 0 && cx + w > effInnerCols) { legLines += 1; cx = 0; }
          cx += w + 1;
        }
        if (np.quadrant) {
          const zw = 18;
          if (cx > 0 && cx + zw > effInnerCols) legLines += 1;
        }
        legendRows = rowsCount + legLines;
      }
      const capRows = typeof np.caption === "string" && np.caption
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
      let total = 2;
      for (const r of rowsArr) {
        const cells = Array.isArray(r.cells) ? r.cells : [];
        const ml = Math.max(
          1,
          ...cells.map((cell, ci) => Math.min(8, wrapInlineMathLine(stripMd(String(cell ?? "")), widths[ci] ?? 12).length)),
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
        lines += l.trim() === "" ? 1 : wrapInlineMathLine(l, Math.max(24, cols)).length;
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
      return explicitSize || 8;
  }
}
