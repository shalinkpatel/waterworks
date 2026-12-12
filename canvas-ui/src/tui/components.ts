import {
  createChart,
  drawMeter,
  split,
  text,
  type Rect,
  type StyleInput,
} from "tui";
import {
  standardComponents,
  type ComponentRegistry,
  type ComponentRenderContext,
} from "@json-render/tui";
import { formatNumber } from "../catalog";
import { DISPLAY_MATH_EX_PER_ROW, drawCachedImage, drawSlicedImage, recordMathHit, renderMathImage, renderSvgImage } from "./math";
import { getTuiPalette } from "./theme";
import { getActiveBlockClip } from "./viewport";
import {
  centeredRect,
  drawCardBox,
  drawInlineMathLine,
  estimateNodeRows,
  latexToUnicode,
  SERIES_TONES,
  stripMd,
  toneStyle,
  wrapInlineMathLine,
  wrapPills,
  wwTuiTheme,
} from "./text";
import { Details, FlowGraph, Plot, Slider } from "./interactive";
import {
  attachBridge,
  ChromeHost,
  rectToRegion,
  regionToRect,
  wrapWithChrome,
  type CommentEntry,
  type DraftSelection,
  type ElementHit,
  type Region,
  type TuiInteractionBridge,
} from "./chrome";

export {
  attachBridge,
  rectToRegion,
  regionToRect,
  wrapWithChrome,
  wwTuiTheme,
  type CommentEntry,
  type DraftSelection,
  type ElementHit,
  type Region,
  type TuiInteractionBridge,
};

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
      : split(ctx.rect, "rows", Array.from({ length: rowCount }, () => -1), gap);

  for (let r = 0; r < rowCount; r++) {
    const slice = children.slice(r * cols, (r + 1) * cols);
    const colRects =
      slice.length === 1
        ? [rowRects[r]]
        : split(rowRects[r], "columns", Array.from({ length: slice.length }, () => -1), gap);
    for (let c = 0; c < slice.length; c++) {
      ctx.renderNode(slice[c], colRects[c]);
    }
  }
};

const Stack = (ctx: ComponentRenderContext) => {
  const props = (ctx.node.props || {}) as Record<string, unknown>;
  if (props.direction === "horizontal") {
    standardComponents.Stack(ctx);
    return;
  }
  const hasCard = Boolean(props.border || props.title);
  const inner = hasCard
    ? drawCardBox(
        ctx.frame,
        ctx.rect,
        typeof props.title === "string" ? props.title : undefined,
        typeof props.tag === "string" ? props.tag : undefined,
      )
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
    const h =
      i === ctx.node.children.length - 1
        ? rem
        : Math.max(1, Math.min(rem, totalEst <= inner.rows ? ests[i] : Math.round((ests[i] / totalEst) * inner.rows)));
    ctx.renderNode(ch, { x: inner.x, y, columns: inner.columns, rows: h });
    y += h;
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
    for (const wl of wrapInlineMathLine(stripMd(para), inner.columns)) {
      if (row >= inner.y + inner.rows) break;
      drawInlineMathLine(ctx.frame, inner.x, row++, inner.columns, wl, style, inner);
    }
  }
};

const Markdown = (ctx: ComponentRenderContext) => {
  const content = String((ctx.node.props as Record<string, unknown>)?.content ?? "");
  const { x, y, columns, rows } = ctx.rect;
  if (columns <= 0 || rows <= 0) return;
  let row = y;
  for (const raw of content.split("\n")) {
    if (row >= y + rows) break;
    if (raw.trim() === "") {
      row++;
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(raw);
    if (heading) {
      const pal = getTuiPalette();
      const lvl = heading[1].length;
      const style: StyleInput = lvl <= 2 ? { fg: pal.headingFg, bold: true } : { fg: pal.accentFg, bold: true };
      for (const wl of wrapInlineMathLine(heading[2], columns)) {
        if (row >= y + rows) break;
        drawInlineMathLine(ctx.frame, x, row++, columns, wl, style, ctx.rect);
      }
      continue;
    }
    const isBullet = /^\s*[-*]\s+/.test(raw);
    const clean = stripMd(raw.replace(/^\s*[-*]\s+/, "• "));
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

  const pal = getTuiPalette();
  let row = y;
  let cx = x;
  for (let c = 0; c < nCols; c++) {
    const lbl = latexToUnicode(String(columns[c]?.label ?? "")).toUpperCase();
    text(ctx.frame, cx, row, lbl.slice(0, widths[c]), { fg: pal.mutedFg, bold: true }, ctx.rect);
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
      wrapInlineMathLine(stripMd(String(cell ?? "")), widths[c] ?? 12),
    );
    const maxLines = Math.max(1, ...wrappedCells.map((wc) => Math.min(8, wc.length)));
    for (let li = 0; li < maxLines && row < y + H; li++) {
      let rx = x;
      for (let c = 0; c < nCols; c++) {
        const line = wrappedCells[c]?.[li] ?? "";
        if (line) {
          const clip: Rect = { x: rx, y: row, columns: widths[c], rows: 1 };
          drawInlineMathLine(ctx.frame, rx, row, widths[c], line, c === 0 ? { fg: pal.bodyFg } : ctx.frame.theme.muted, clip);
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
    for (const wl of wrapInlineMathLine(stripMd(props.prose), inner.columns)) {
      if (row >= inner.y + inner.rows) break;
      drawInlineMathLine(ctx.frame, inner.x, row++, inner.columns, wl, ctx.frame.theme.muted, inner);
    }
  }
  const vars = Array.isArray(props.vars) ? (props.vars as Array<{ sym?: string; desc?: string }>) : [];
  const wrappedVars = vars.map((v) =>
    wrapInlineMathLine(`  $${String(v.sym ?? "")}$ — ${stripMd(String(v.desc ?? ""))}`, inner.columns, "    "),
  );
  const noteLines =
    typeof props.note === "string" && props.note
      ? wrapInlineMathLine(stripMd(String(props.note)), inner.columns)
      : [];
  const footerRows = wrappedVars.reduce((n, ls) => n + ls.length, 0) + noteLines.length;
  const remainingTotal = Math.max(1, inner.y + inner.rows - row - footerRows);

  const latex = String(props.latex ?? "");
  const raster = renderMathImage(latex, {
    display: true,
    color: getTuiPalette().mathColor,
    maxWidthPx: 4800,
  });
  if (raster && remainingTotal >= 1) {
    const naturalRows = Math.max(1, Math.round(raster.heightEx / DISPLAY_MATH_EX_PER_ROW));
    const naturalCols = Math.max(4, Math.ceil((raster.widthEx / raster.heightEx) * naturalRows * 2.0));
    const scale = Math.min(1, inner.columns / naturalCols, remainingTotal / naturalRows);
    const imgRows = Math.max(1, Math.ceil(naturalRows * scale));
    const imgCols = Math.min(inner.columns, Math.max(4, Math.round(naturalCols * scale)));
    const xOff = inner.x + Math.max(0, Math.floor((inner.columns - imgCols) / 2));
    const imgRect: Rect = { x: xOff, y: row, columns: imgCols, rows: imgRows };
    drawCachedImage(ctx.frame, imgRect, raster.image, raster.png);
    recordMathHit(imgRect, raster, latex);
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
  const inner = drawCardBox(ctx.frame, centeredRect(ctx.rect, pct, 24), title, tag);
  if (inner.rows <= 0 || inner.columns <= 0) return;

  let row = inner.y;
  if (typeof props.subtitle === "string" && props.subtitle) {
    for (const wl of wrapInlineMathLine(stripMd(props.subtitle), inner.columns)) {
      if (row >= inner.y + inner.rows) break;
      drawInlineMathLine(ctx.frame, inner.x, row++, inner.columns, wl, ctx.frame.theme.muted, inner);
    }
  }
  const capLines =
    typeof props.caption === "string" && props.caption
      ? wrapInlineMathLine(stripMd(String(props.caption)), inner.columns)
      : [];
  const availRows = Math.max(1, inner.y + inner.rows - row - capLines.length);
  const targetPx = inner.columns >= 80 ? 3750 : 2500;
  const raster = renderSvgImage(String(props.svg ?? ""), { maxWidthPx: targetPx });
  const clip = getActiveBlockClip();
  if (raster && availRows >= 1) {
    const desiredRows = Math.max(3, Math.round(inner.columns / Math.max(0.5, raster.aspect * 2.0)));
    if (clip && (clip.srcRowOffset > 0 || clip.visibleRows < clip.fullHeight)) {
      const fullImgRows = Math.max(3, Math.min(clip.fullHeight - 2, desiredRows));
      const imgCols = Math.min(inner.columns, Math.max(8, Math.round(raster.aspect * fullImgRows * 2.0)));
      const xOff = inner.x + Math.max(0, Math.floor((inner.columns - imgCols) / 2));
      const imgSrcRow = Math.max(0, Math.min(fullImgRows - 1, clip.srcRowOffset));
      const imgVisRows = Math.min(availRows, fullImgRows - imgSrcRow);
      drawSlicedImage(
        ctx.frame,
        { x: xOff, y: row, columns: imgCols, rows: imgVisRows },
        raster.image,
        imgCols,
        fullImgRows,
        imgSrcRow,
        raster.png,
      );
      row += imgVisRows;
    } else {
      const imgRows = Math.min(availRows, desiredRows);
      const imgCols = Math.min(inner.columns, Math.max(8, Math.round(raster.aspect * imgRows * 2.0)));
      const xOff = inner.x + Math.max(0, Math.floor((inner.columns - imgCols) / 2));
      const yOff = row + Math.max(0, Math.floor((availRows - imgRows) / 2));
      drawCachedImage(ctx.frame, { x: xOff, y: yOff, columns: imgCols, rows: imgRows }, raster.image, raster.png);
      row += availRows;
    }
  } else if (row < inner.y + inner.rows) {
    text(ctx.frame, inner.x, row++, "Rendering figure…", ctx.frame.theme.muted, inner);
  }
  for (const cl of capLines) {
    if (row >= inner.y + inner.rows) break;
    drawInlineMathLine(ctx.frame, inner.x, row++, inner.columns, cl, ctx.frame.theme.muted, inner);
  }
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
    ? (props.series as Array<{ name?: string; points?: [number, number][]; tone?: string }>)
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
