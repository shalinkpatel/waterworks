// Shared data-chart geometry & SVG renderer for the interactive `Plot` component
// (used by Web React for clickable legends + hover tooltips, and by TUI via resvg).

export interface PlotPoint {
  x: number | string;
  y: number;
  yMin?: number;
  yMax?: number;
  label?: string;
  tooltip?: string;
  color?: string;
  r?: number;
}

export interface PlotSeries {
  id: string;
  name: string;
  kind?: "line" | "scatter" | "line+points" | "bar";
  color?: string;
  dashed?: boolean;
  axis?: "left" | "right";
  tags?: string[];
  points: PlotPoint[];
}

export interface PlotFilterGroup {
  id: string;
  label: string;
  items: Array<{ id: string; label: string }>;
}

export interface PlotRefLine {
  axis: "x" | "y";
  value: number;
  label?: string;
  color?: string;
  dashed?: boolean;
}

export interface PlotProps {
  title?: string;
  subtitle?: string;
  tag?: string;
  tagTone?: "accent" | "amber" | "muted";
  xScale?: "linear" | "log10" | "log2" | "category";
  xLabel?: string;
  yLabel?: string;
  yRightLabel?: string;
  xSuffix?: string;
  ySuffix?: string;
  yRightSuffix?: string;
  xMin?: number;
  xMax?: number;
  yMin?: number;
  yMax?: number;
  yRightMin?: number;
  yRightMax?: number;
  quadrant?: { x0: number; y0: number; label?: string };
  filters?: PlotFilterGroup[];
  refLines?: PlotRefLine[];
  series: PlotSeries[];
  caption?: string;
  width?: number;
  height?: number;
  size?: number;
}

/** Combines manually hidden series IDs with disabled filter-group tags into one effective hidden set. */
export function resolveHiddenSeries(
  props: PlotProps,
  manualHidden: ReadonlySet<string>,
  disabledTags?: ReadonlySet<string>,
): Set<string> {
  const out = new Set<string>(manualHidden);
  if (!disabledTags || disabledTags.size === 0) return out;
  for (const s of props.series || []) {
    if (Array.isArray(s.tags) && s.tags.some((t) => disabledTags.has(t))) {
      out.add(s.id);
    }
  }
  return out;
}

export const PLOT_PALETTE = [
  "#0f766e", // teal
  "#2563eb", // blue
  "#d97706", // amber
  "#7c3aed", // violet
  "#dc2626", // red
  "#64748b", // slate
  "#0891b2", // cyan
];

export const PLOT_PALETTE_DARK = [
  "#2dd4bf",
  "#60a5fa",
  "#fbbf24",
  "#a78bfa",
  "#f87171",
  "#94a3b8",
  "#22d3ee",
];

export function seriesColor(s: PlotSeries, idx: number, dark = false): string {
  if (s.color) return s.color;
  const pal = dark ? PLOT_PALETTE_DARK : PLOT_PALETTE;
  return pal[idx % pal.length];
}

export function fmtTick(v: number, scale?: string, suffix = ""): string {
  if (scale === "log10") {
    const raw = Math.pow(10, v);
    if (raw >= 1000) return `${(raw / 1000).toFixed(raw >= 10000 ? 0 : 1).replace(/\.0$/, "")}k${suffix}`;
    if (raw >= 1) return `${Math.round(raw)}${suffix}`;
    return `${raw.toFixed(1)}${suffix}`;
  }
  if (scale === "log2") {
    return `${Math.round(Math.pow(2, v))}${suffix}`;
  }
  const abs = Math.abs(v);
  let s: string;
  if (abs >= 1000) s = `${(v / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  else if (abs >= 10) s = v.toFixed(1).replace(/\.0$/, "");
  else if (abs >= 1) s = v.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
  else s = v.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
  return `${s}${suffix}`;
}

export interface ComputedPlot {
  W: number;
  H: number;
  L: number;
  R: number;
  T: number;
  B: number;
  hasRight: boolean;
  categories: string[];
  xScale: "linear" | "log10" | "log2" | "category";
  tx: (x: number | string) => number;
  sx: (x: number | string) => number;
  sy: (y: number, axis?: "left" | "right") => number;
  xTicks: Array<{ pos: number; label: string }>;
  yTicks: Array<{ pos: number; label: string }>;
  yRightTicks: Array<{ pos: number; label: string }>;
  barSeriesIds: string[];
}

export function computePlotLayout(
  props: PlotProps,
  hidden: ReadonlySet<string> = new Set(),
  zoomQuadrant = false,
): ComputedPlot {
  const W = props.width ?? 920;
  const H = props.height ?? 340;
  const xScale = props.xScale ?? "linear";
  const allSeries = props.series || [];
  const vis = allSeries.filter((s) => !hidden.has(s.id));
  const active = vis.length > 0 ? vis : allSeries;
  const hasRight = active.some((s) => s.axis === "right");
  const L = 64;
  const R = hasRight ? W - 64 : W - 22;
  const T = 20;
  const B = H - 54;

  // Collect categories if categorical
  const categories: string[] = [];
  if (xScale === "category") {
    for (const s of allSeries) {
      for (const p of s.points) {
        const k = String(p.x);
        if (!categories.includes(k)) categories.push(k);
      }
    }
  }

  const tx = (x: number | string): number => {
    if (xScale === "category") return Math.max(0, categories.indexOf(String(x)));
    const n = Number(x);
    if (xScale === "log10") return Math.log10(Math.max(1e-6, n));
    if (xScale === "log2") return Math.log2(Math.max(1e-6, n));
    return n;
  };

  const minMax = (arr: number[], dLo: number, dHi: number): [number, number] => {
    if (arr.length === 0) return [dLo, dHi];
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return [lo, hi];
  };

  // When zooming strictly into the dominated quadrant (x >= x0, y >= y0), compute tight bounds
  // from in-quadrant points plus interpolated axis crossings so curves fill 100% of the viewport.
  const doZoom = Boolean(zoomQuadrant && props.quadrant && xScale !== "category");
  const qxs: number[] = [];
  const qys: number[] = [];
  if (doZoom && props.quadrant) {
    const qx0 = tx(props.quadrant.x0);
    const qy0 = props.quadrant.y0;
    for (const s of active) {
      if ((s.axis ?? "left") !== "left") continue;
      const pts = s.points;
      for (let i = 0; i < pts.length; i++) {
        const xv = tx(pts[i].x);
        const yv = pts[i].y;
        if (i > 0) {
          const x0 = tx(pts[i - 1].x);
          const y0 = pts[i - 1].y;
          if ((x0 < qx0) !== (xv < qx0) && Math.abs(xv - x0) > 1e-12) {
            const t = (qx0 - x0) / (xv - x0);
            const yc = y0 + t * (yv - y0);
            if (yc >= qy0) { qxs.push(qx0); qys.push(yc); }
          }
          if ((y0 < qy0) !== (yv < qy0) && Math.abs(yv - y0) > 1e-12) {
            const t = (qy0 - y0) / (yv - y0);
            const xc = x0 + t * (xv - x0);
            if (xc >= qx0) { qxs.push(xc); qys.push(qy0); }
          }
        }
        if (xv >= qx0 && yv >= qy0) {
          qxs.push(xv);
          qys.push(yv);
        }
      }
    }
    // Keep positive horizontal ceiling reference lines inside the zoomed quadrant viewport.
    for (const rl of props.refLines || []) {
      if (rl.axis === "y" && rl.value > qy0) qys.push(rl.value);
    }
  }

  // X range
  let xLo = 0;
  let xHi = Math.max(1, categories.length - 1);
  if (xScale !== "category") {
    if (doZoom && props.quadrant && qxs.length > 0) {
      xLo = tx(props.quadrant.x0);
      const [, maxX] = minMax(qxs, xLo, xLo + 1);
      xHi = maxX > xLo ? maxX + (maxX - xLo) * 0.06 : xLo + 1;
    } else {
      const xs: number[] = [];
      for (const s of active) for (const p of s.points) xs.push(tx(p.x));
      for (const rl of props.refLines || []) if (rl.axis === "x") xs.push(tx(rl.value));
      if (props.quadrant) xs.push(tx(props.quadrant.x0));
      const [dLo, dHi] = minMax(xs, 0, 1);
      xLo = props.xMin !== undefined ? tx(props.xMin) : dLo;
      xHi = props.xMax !== undefined ? tx(props.xMax) : dHi;
      if (xHi <= xLo) {
        xLo -= 0.5;
        xHi += 0.5;
      } else {
        const pad = (xHi - xLo) * 0.05;
        if (props.xMin === undefined) xLo -= pad;
        if (props.xMax === undefined) xHi += pad;
      }
    }
  }

  const sx = (x: number | string): number => {
    if (xScale === "category") {
      const n = Math.max(1, categories.length);
      const i = tx(x);
      return L + ((i + 0.5) / n) * (R - L);
    }
    return L + ((tx(x) - xLo) / (xHi - xLo)) * (R - L);
  };

  // Y left & right ranges
  const calcY = (axis: "left" | "right", fixedMin?: number, fixedMax?: number) => {
    if (axis === "left" && doZoom && props.quadrant && qys.length > 0) {
      const lo = props.quadrant.y0;
      const [, maxY] = minMax(qys, lo, lo + 1);
      const hi = maxY > lo ? maxY + (maxY - lo) * 0.14 : lo + 1;
      return [lo, hi] as const;
    }
    const ys: number[] = [];
    let hasBar = false;
    for (const s of active) {
      if ((s.axis ?? "left") !== axis) continue;
      if (s.kind === "bar") hasBar = true;
      for (const p of s.points) {
        ys.push(p.y);
        if (p.yMin !== undefined) ys.push(p.yMin);
        if (p.yMax !== undefined) ys.push(p.yMax);
      }
    }
    if (axis === "left") {
      for (const rl of props.refLines || []) if (rl.axis === "y") ys.push(rl.value);
      if (props.quadrant) ys.push(props.quadrant.y0);
    }
    const [dLo, dHi] = minMax(ys, 0, 1);
    let lo = fixedMin !== undefined ? fixedMin : dLo;
    let hi = fixedMax !== undefined ? fixedMax : dHi;
    if (hasBar && fixedMin === undefined) lo = Math.min(0, lo);
    if (hi <= lo) {
      lo -= 0.5;
      hi += 0.5;
    } else {
      const pad = (hi - lo) * 0.09;
      if (fixedMin === undefined && !hasBar) lo -= pad * 0.6;
      if (fixedMax === undefined) hi += pad;
    }
    return [lo, hi] as const;
  };

  const [yLo, yHi] = calcY("left", props.yMin, props.yMax);
  const [yrLo, yrHi] = hasRight ? calcY("right", props.yRightMin, props.yRightMax) : [0, 1];

  const sy = (y: number, axis: "left" | "right" = "left"): number => {
    const [lo, hi] = axis === "right" ? [yrLo, yrHi] : [yLo, yHi];
    return B - ((y - lo) / (hi - lo)) * (B - T);
  };

  // X ticks
  const xTicks: Array<{ pos: number; label: string }> = [];
  if (xScale === "category") {
    for (const c of categories) xTicks.push({ pos: sx(c), label: c });
  } else if (xScale === "log10" || xScale === "log2") {
    for (let e = Math.ceil(xLo); e <= Math.floor(xHi); e++) {
      xTicks.push({ pos: L + ((e - xLo) / (xHi - xLo)) * (R - L), label: fmtTick(e, xScale, props.xSuffix ?? "") });
    }
    if (xTicks.length < 2) {
      xTicks.length = 0;
      for (let i = 0; i <= 4; i++) {
        const v = xLo + (i / 4) * (xHi - xLo);
        const orig = xScale === "log10" ? Math.pow(10, v) : Math.pow(2, v);
        xTicks.push({ pos: L + (i / 4) * (R - L), label: fmtTick(orig, "linear", props.xSuffix ?? "") });
      }
    }
  } else {
    for (let i = 0; i <= 5; i++) {
      const v = xLo + (i / 5) * (xHi - xLo);
      xTicks.push({ pos: L + (i / 5) * (R - L), label: fmtTick(v, "linear", props.xSuffix ?? "") });
    }
  }

  const yTicks: Array<{ pos: number; label: string }> = [];
  for (let i = 0; i <= 4; i++) {
    const v = yLo + (i / 4) * (yHi - yLo);
    yTicks.push({ pos: sy(v, "left"), label: fmtTick(v, "linear", props.ySuffix ?? "") });
  }

  const yRightTicks: Array<{ pos: number; label: string }> = [];
  if (hasRight) {
    for (let i = 0; i <= 4; i++) {
      const v = yrLo + (i / 4) * (yrHi - yrLo);
      yRightTicks.push({ pos: sy(v, "right"), label: fmtTick(v, "linear", props.yRightSuffix ?? "") });
    }
  }

  const barSeriesIds = active.filter((s) => s.kind === "bar").map((s) => s.id);
  return { W, H, L, R, T, B, hasRight, categories, xScale, tx, sx, sy, xTicks, yTicks, yRightTicks, barSeriesIds };
}

export interface PlacedLabel {
  x: number;
  y: number;
  anchor: "start" | "end";
  text: string;
}

/** Greedy collision-free label placement for scatter/line points (keeps labels inside plot bounds). */
export function placePlotLabels(
  items: ReadonlyArray<{ cx: number; cy: number; text: string }>,
  bounds: { L: number; R: number; T: number; B: number },
): Map<number, PlacedLabel> {
  const placed: Array<{ x0: number; x1: number; y0: number; y1: number }> = [];
  const out = new Map<number, PlacedLabel>();
  const LH = 14;
  items.forEach((it, idx) => {
    const lw = Math.max(28, it.text.length * 6.5);
    const cands: Array<{ x: number; y: number; anchor: "start" | "end" }> = [
      { x: it.cx + 8, y: it.cy - 6,  anchor: "start" },
      { x: it.cx + 8, y: it.cy + 14, anchor: "start" },
      { x: it.cx - 8, y: it.cy - 6,  anchor: "end" },
      { x: it.cx - 8, y: it.cy + 14, anchor: "end" },
      { x: it.cx + 8, y: it.cy - 20, anchor: "start" },
      { x: it.cx - 8, y: it.cy - 20, anchor: "end" },
      { x: it.cx + 8, y: it.cy + 28, anchor: "start" },
      { x: it.cx - 8, y: it.cy + 28, anchor: "end" },
    ];
    for (const c of cands) {
      const x0 = c.anchor === "start" ? c.x : c.x - lw;
      const x1 = c.anchor === "start" ? c.x + lw : c.x;
      const y0 = c.y - LH + 2;
      const y1 = c.y + 3;
      if (x0 < bounds.L + 2 || x1 > bounds.R - 2 || y0 < bounds.T + 2 || y1 > bounds.B - 2) continue;
      const hits = placed.some((b) => !(x1 + 3 < b.x0 || x0 - 3 > b.x1 || y1 + 2 < b.y0 || y0 - 2 > b.y1));
      if (!hits) {
        placed.push({ x0, x1, y0, y1 });
        out.set(idx, { ...c, text: it.text });
        return;
      }
    }
  });
  return out;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Pure SVG string renderer for TUI Kitty-graphics rasterization (transparent background). */
export function renderPlotSvg(
  props: PlotProps,
  opts?: { hidden?: ReadonlySet<string>; omitLegend?: boolean; zoomQuadrant?: boolean },
): string {
  const hidden = opts?.hidden;
  const omitLegend = Boolean(opts?.omitLegend);
  const zoomQuadrant = Boolean(opts?.zoomQuadrant);
  const lay = computePlotLayout(props, hidden, zoomQuadrant);
  const { W, H, L, R, T, B, sx, sy, barSeriesIds } = lay;
  const svgH = omitLegend ? H : H + 28;
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${svgH}" font-family="DejaVu Sans, sans-serif">`);
  out.push(`<defs><clipPath id="ww-pclip"><rect x="${L}" y="${T}" width="${R - L}" height="${B - T}"/></clipPath></defs>`);

  // Optional shaded quadrant
  if (props.quadrant) {
    const qx = Math.max(L, Math.min(R, sx(props.quadrant.x0)));
    const qy = Math.max(T, Math.min(B, sy(props.quadrant.y0, "left")));
    out.push(`<rect x="${qx.toFixed(1)}" y="${T}" width="${(R - qx).toFixed(1)}" height="${(qy - T).toFixed(1)}" fill="var(--teal)" fill-opacity="0.08"/>`);
    if (props.quadrant.label) {
      out.push(`<text x="${(R - 8).toFixed(1)}" y="${T + 15}" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--teal)">${esc(props.quadrant.label)}</text>`);
    }
  }

  // Grid & axes
  for (const tk of lay.yTicks) {
    out.push(`<line x1="${L}" y1="${tk.pos.toFixed(1)}" x2="${R}" y2="${tk.pos.toFixed(1)}" stroke="var(--svg-grid)" stroke-width="1"/>`);
    out.push(`<text x="${L - 8}" y="${(tk.pos + 3.5).toFixed(1)}" text-anchor="end" font-size="10.5" fill="var(--svg-muted)">${esc(tk.label)}</text>`);
  }
  for (const tk of lay.xTicks) {
    out.push(`<line x1="${tk.pos.toFixed(1)}" y1="${T}" x2="${tk.pos.toFixed(1)}" y2="${B}" stroke="var(--svg-grid)" stroke-width="0.8"/>`);
    out.push(`<text x="${tk.pos.toFixed(1)}" y="${B + 16}" text-anchor="middle" font-size="10.5" fill="var(--svg-muted)">${esc(tk.label)}</text>`);
  }
  for (const tk of lay.yRightTicks) {
    out.push(`<text x="${R + 8}" y="${(tk.pos + 3.5).toFixed(1)}" text-anchor="start" font-size="10.5" fill="var(--amber)">${esc(tk.label)}</text>`);
  }
  out.push(`<line x1="${L}" y1="${B}" x2="${R}" y2="${B}" stroke="var(--svg-axis)" stroke-width="1.2"/>`);
  out.push(`<line x1="${L}" y1="${T}" x2="${L}" y2="${B}" stroke="var(--svg-axis)" stroke-width="1.2"/>`);

  // Reference lines (skip lines outside viewport when zoomed)
  for (const rl of props.refLines || []) {
    const col = rl.color || "var(--amber)";
    const dash = rl.dashed !== false ? ' stroke-dasharray="5,4"' : "";
    if (rl.axis === "x") {
      const px = sx(rl.value);
      if (px < L - 1 || px > R + 1) continue;
      out.push(`<line x1="${px.toFixed(1)}" y1="${T}" x2="${px.toFixed(1)}" y2="${B}" stroke="${col}" stroke-width="1.4"${dash}/>`);
      if (rl.label) out.push(`<text x="${(px - 6).toFixed(1)}" y="${B - 8}" text-anchor="end" font-size="11" font-weight="600" fill="${col}">${esc(rl.label)}</text>`);
    } else {
      const py = sy(rl.value, "left");
      if (py < T - 1 || py > B + 1) continue;
      out.push(`<line x1="${L}" y1="${py.toFixed(1)}" x2="${R}" y2="${py.toFixed(1)}" stroke="${col}" stroke-width="1.2"${dash}/>`);
      if (rl.label) out.push(`<text x="${(R - 6).toFixed(1)}" y="${(py - 5).toFixed(1)}" text-anchor="end" font-size="10.5" fill="${col}">${esc(rl.label)}</text>`);
    }
  }

  // Precompute collision-free inline point labels for TUI SVG (matching Web!)
  const labelItems: Array<{ key: string; cx: number; cy: number; text: string }> = [];
  for (const s of props.series) {
    if (hidden?.has(s.id)) continue;
    const kind = s.kind ?? "line+points";
    if (kind === "bar" || kind === "line") continue;
    const ax = s.axis ?? "left";
    s.points.forEach((p, pi) => {
      if (p.label) labelItems.push({ key: `${s.id}:${pi}`, cx: sx(p.x), cy: sy(p.y, ax), text: p.label });
    });
  }
  const placedIdx = placePlotLabels(labelItems, { L, R, T, B });
  const placedLabels = new Map<string, PlacedLabel>();
  placedIdx.forEach((pl, i) => placedLabels.set(labelItems[i].key, pl));

  // Series (clipped cleanly to plot box so quadrant-zoom never spills outside axes)
  out.push(`<g clip-path="url(#ww-pclip)">`);
  const nBars = Math.max(1, barSeriesIds.length);
  const catStep = lay.categories.length > 0 ? (R - L) / lay.categories.length : 60;
  const barW = Math.min(44, (catStep * 0.68) / nBars);

  props.series.forEach((s, si) => {
    if (hidden?.has(s.id)) return;
    const col = seriesColor(s, si, true);
    const kind = s.kind ?? "line+points";
    const ax = s.axis ?? "left";
    if (kind === "bar") {
      const bi = barSeriesIds.indexOf(s.id);
      const off = (bi - (nBars - 1) / 2) * (barW + 3);
      const zeroY = Math.min(B, Math.max(T, sy(0, ax)));
      for (const p of s.points) {
        const cx = sx(p.x) + off;
        const py = sy(p.y, ax);
        const top = Math.min(py, zeroY);
        const bh = Math.max(1, Math.abs(zeroY - py));
        const bcol = p.color || col;
        out.push(`<rect x="${(cx - barW / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="${bcol}" fill-opacity="0.82"/>`);
        if (p.yMin !== undefined && p.yMax !== undefined) {
          const y1 = sy(p.yMax, ax), y2 = sy(p.yMin, ax);
          out.push(`<line x1="${cx.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="var(--svg-ink)" stroke-width="1.6"/>`);
          out.push(`<line x1="${(cx - 5).toFixed(1)}" y1="${y1.toFixed(1)}" x2="${(cx + 5).toFixed(1)}" y2="${y1.toFixed(1)}" stroke="var(--svg-ink)" stroke-width="1.6"/>`);
          out.push(`<line x1="${(cx - 5).toFixed(1)}" y1="${y2.toFixed(1)}" x2="${(cx + 5).toFixed(1)}" y2="${y2.toFixed(1)}" stroke="var(--svg-ink)" stroke-width="1.6"/>`);
        }
      }
    } else {
      if (kind !== "scatter" && s.points.length >= 2) {
        const d = s.points.map((p, i) => `${i ? "L" : "M"}${sx(p.x).toFixed(1)},${sy(p.y, ax).toFixed(1)}`).join(" ");
        const dash = s.dashed ? ' stroke-dasharray="6,4"' : "";
        out.push(`<path d="${d}" fill="none" stroke="${col}" stroke-width="2.2"${dash}/>`);
      }
      if (kind !== "line") {
        s.points.forEach((p, pi) => {
          const cx = sx(p.x), cy = sy(p.y, ax), rad = p.r ?? (kind === "scatter" ? 5.5 : 4.0);
          out.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${rad}" fill="${col}" stroke="var(--dot-ring)" stroke-width="1.4"/>`);
          const pl = placedLabels.get(`${s.id}:${pi}`);
          if (pl) {
            out.push(`<text x="${pl.x.toFixed(1)}" y="${pl.y.toFixed(1)}" text-anchor="${pl.anchor}" font-size="11" font-weight="600" fill="var(--svg-sub)">${esc(pl.text)}</text>`);
          }
        });
      }
    }
  });
  out.push(`</g>`);

  // Axis labels
  if (props.xLabel) {
    out.push(`<text x="${((L + R) / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--svg-sub)">${esc(props.xLabel)}</text>`);
  }
  if (props.yLabel) {
    out.push(`<text x="16" y="${((T + B) / 2).toFixed(1)}" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--svg-sub)" transform="rotate(-90 16 ${((T + B) / 2).toFixed(1)})">${esc(props.yLabel)}</text>`);
  }
  if (props.yRightLabel && lay.hasRight) {
    out.push(`<text x="${W - 14}" y="${((T + B) / 2).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="600" fill="var(--amber)" transform="rotate(90 ${W - 14} ${((T + B) / 2).toFixed(1)})">${esc(props.yRightLabel)}</text>`);
  }

  // Wrapped legend strip for TUI (skipped when interactive TUI legend pills are rendered)
  if (!omitLegend) {
    let lx = L;
    let ly = H + 8;
    props.series.forEach((s, si) => {
      if (hidden?.has(s.id)) return;
      const col = seriesColor(s, si, true);
      const itemW = 24 + s.name.length * 6.8;
      if (lx > L && lx + itemW > R) {
        lx = L;
        ly += 16;
      }
      out.push(`<rect x="${lx}" y="${ly}" width="10" height="10" rx="2" fill="${col}"/>`);
      out.push(`<text x="${lx + 14}" y="${ly + 9}" font-size="11" fill="var(--svg-sub)">${esc(s.name)}</text>`);
      lx += itemW;
    });
  }

  out.push("</svg>");
  return out.join("");
}
