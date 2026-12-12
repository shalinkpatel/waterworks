import {
  definePrimitive,
  inset,
  text,
  type Key,
  type Part,
  type PartFunction,
  type Rect,
  type RootFunction,
  type RootProps,
  type StyleInput,
} from "tui";
import type { ComponentRenderContext } from "@json-render/tui";
import { formatNumber } from "../catalog";
import { buildHyperedgeGadget, renderFlowGraphSvg, solveExactMinCut, type FlowGraphProps } from "../flow";
import { computePlotLayout, renderPlotSvg, resolveHiddenSeries, seriesColor, type ComputedPlot, type PlotProps } from "../plot";
import { drawCachedImage, renderSvgImage, type SvgRaster } from "./math";
import { getTuiPalette } from "./theme";
import {
  centeredRect,
  drawCardBox,
  drawInlineMathLine,
  latexToUnicode,
  resolveColorHex,
  resolvePlotWidthPct,
  stripMd,
  wrapInlineMathLine,
  wrapPlain,
  type Empty,
} from "./text";

// ── Details (collapsible section) ────────────────────────────────────────────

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
      const cur = part.props.session.getValue(part.props.statePath);
      const next = cur !== undefined ? !Boolean(cur) : !part.props.initialOpen;
      part.props.session.setValue(part.props.statePath, next);
      part.frame.redraw();
    };
    const draw = (part: Part<Empty, Empty, DetailsProps>) => {
      const { frame, rect, props } = part;
      if (rect.columns <= 0 || rect.rows <= 0) return;
      const cur = props.session.getValue(props.statePath);
      const open = cur !== undefined ? Boolean(cur) : props.initialOpen;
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

export const Details = (ctx: ComponentRenderContext) => {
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
  const bodyRect: Rect = {
    x: ctx.rect.x + 2,
    y: ctx.rect.y + 1,
    columns: Math.max(1, ctx.rect.columns - 2),
    rows: ctx.rect.rows - 1,
  };
  const rowsEach = Math.max(1, Math.floor(bodyRect.rows / ctx.node.children.length));
  let y = bodyRect.y;
  for (const child of ctx.node.children) {
    const h = Math.min(rowsEach, bodyRect.y + bodyRect.rows - y);
    if (h <= 0) break;
    ctx.renderNode(child, { x: bodyRect.x, y, columns: bodyRect.columns, rows: h });
    y += h;
  }
};

// ── Plot (clickable legend pills + 60fps zero-reraster dashed crosshair) ─────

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
  specRef: unknown;
  rasterKey: string;
  raster: SvgRaster | null;
  layoutSpecRef: unknown;
  layoutHiddenSig: string;
  lay: ComputedPlot | null;
}
interface PlotTuiProps extends RootProps {
  plotProps: PlotProps;
  specPropsRef: unknown;
  stateKey: string;
  session: ComponentRenderContext["session"];
}
interface PlotTuiParts {
  readonly Root: RootFunction<PlotTuiState, Empty, PlotTuiProps>;
  readonly Body: PartFunction<PlotTuiState, Empty, PlotTuiProps>;
}

const plotPrimitive = definePrimitive<PlotTuiState, Empty, PlotTuiProps, PlotTuiParts>({
  name: "ww-plot",
  state: () => ({
    hover: null,
    specRef: null,
    rasterKey: "",
    raster: null,
    layoutSpecRef: null,
    layoutHiddenSig: "",
    lay: null,
  }),
  api: () => ({}),
  slots: (slot, Root) => {
    const getManualHidden = (props: PlotTuiProps): Set<string> => {
      const saved = props.session.getValue(props.stateKey);
      return Array.isArray(saved) ? new Set(saved.map(String)) : new Set();
    };
    const getDisabledTags = (props: PlotTuiProps): Set<string> => {
      const saved = props.session.getValue(`${props.stateKey}__tags`);
      return Array.isArray(saved) ? new Set(saved.map(String)) : new Set();
    };
    const getZoomQuadrant = (props: PlotTuiProps): boolean =>
      Boolean(props.session.getValue(`${props.stateKey}__zoom`));

    const getLayout = (
      props: PlotTuiProps,
      state: PlotTuiState,
      hidden: Set<string>,
      zoomQuadrant: boolean,
    ): ComputedPlot => {
      const hiddenSig = `${zoomQuadrant ? "Z|" : ""}${hidden.size === 0 ? "" : [...hidden].sort().join(",")}`;
      if (state.lay && state.layoutSpecRef === props.specPropsRef && state.layoutHiddenSig === hiddenSig) {
        return state.lay;
      }
      const lay = computePlotLayout(props.plotProps, hidden, zoomQuadrant);
      state.lay = lay;
      state.layoutSpecRef = props.specPropsRef;
      state.layoutHiddenSig = hiddenSig;
      return lay;
    };

    const computeLegendPills = (
      props: PlotProps,
      hidden: Set<string>,
      disabledTags: Set<string>,
      zoomQuadrant: boolean,
      hasAnyReset: boolean,
      x0: number,
      y0: number,
      maxW: number,
    ) => {
      const pills: Array<{
        id: string;
        label: string;
        color: `#${string}`;
        x: number;
        y: number;
        w: number;
        kind: "series" | "filter" | "zoom" | "reset";
      }> = [];
      const rowLabels: Array<{ x: number; y: number; text: string }> = [];
      let cy = y0;
      const pal = getTuiPalette();

      for (const fg of props.filters || []) {
        const prefix = `${fg.label}: `;
        rowLabels.push({ x: x0, y: cy, text: prefix });
        let cx = x0 + prefix.length;
        for (const it of fg.items) {
          const isOff = disabledTags.has(it.id);
          const label = `${isOff ? "○" : "●"} ${it.label}`;
          const w = label.length + 2;
          if (cx > x0 + prefix.length && cx + w > x0 + maxW) {
            cx = x0 + prefix.length;
            cy += 1;
          }
          pills.push({ id: it.id, label, color: pal.accentFg, x: cx, y: cy, w, kind: "filter" });
          cx += w + 1;
        }
        cy += 1;
      }

      let cx = x0;
      props.series.forEach((s, si) => {
        const isHid = hidden.has(s.id);
        const label = `${isHid ? "○" : "●"} ${s.name}`;
        const w = label.length + 2;
        if (cx > x0 && cx + w > x0 + maxW) {
          cx = x0;
          cy += 1;
        }
        pills.push({ id: s.id, label, color: resolveColorHex(seriesColor(s, si, true)), x: cx, y: cy, w, kind: "series" });
        cx += w + 1;
      });
      if (props.quadrant) {
        const label = zoomQuadrant ? "⊖ Full View" : "⊕ Zoom Quadrant";
        const w = label.length + 2;
        if (cx > x0 && cx + w > x0 + maxW) {
          cx = x0;
          cy += 1;
        }
        pills.push({ id: "__zoom", label, color: pal.amberFg, x: cx, y: cy, w, kind: "zoom" });
        cx += w + 1;
      }
      if (hasAnyReset) {
        const label = "Reset";
        const w = label.length + 2;
        if (cx > x0 && cx + w > x0 + maxW) {
          cx = x0;
          cy += 1;
        }
        pills.push({ id: "__reset", label, color: pal.mutedFg, x: cx, y: cy, w, kind: "reset" });
      }
      const rowsUsed = pills.length > 0 ? Math.max(...pills.map((p) => p.y)) - y0 + 1 : 0;
      return { pills, rowLabels, rowsUsed };
    };

    const computeGeometry = (
      rect: Rect,
      props: PlotTuiProps,
      state: PlotTuiState,
      hidden: Set<string>,
      disabledTags: Set<string>,
      zoomQuadrant: boolean,
      hasAnyReset: boolean,
    ) => {
      const pp = props.plotProps;
      const inner = inset(rect, [1, 2]);
      let row = inner.y;
      const subLines = typeof pp.subtitle === "string" && pp.subtitle
        ? wrapInlineMathLine(stripMd(pp.subtitle), inner.columns)
        : [];
      row += subLines.length;
      const hasLegend = pp.series.length > 1 || Boolean(pp.quadrant) || Boolean(pp.filters?.length);
      const legend = hasLegend
        ? computeLegendPills(pp, hidden, disabledTags, zoomQuadrant, hasAnyReset, inner.x, row, inner.columns)
        : { pills: [], rowLabels: [], rowsUsed: 0 };
      const legendY = row;
      row += legend.rowsUsed;
      const capLines = typeof pp.caption === "string" && pp.caption
        ? wrapInlineMathLine(stripMd(pp.caption), inner.columns)
        : [];
      const footerRows = Math.max(1, capLines.length);
      const availRows = Math.max(1, inner.y + inner.rows - row - footerRows);
      const lay = getLayout(props, state, hidden, zoomQuadrant);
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
      const manualHidden = getManualHidden(props);
      const disabledTags = getDisabledTags(props);
      const zoomQuadrant = getZoomQuadrant(props);
      const hidden = resolveHiddenSeries(pp, manualHidden, disabledTags);
      const hasAnyReset = manualHidden.size > 0 || disabledTags.size > 0;
      const inner = drawCardBox(frame, rect, pp.title, pp.tag);
      if (inner.rows <= 0 || inner.columns <= 0) return;

      const geo = computeGeometry(rect, props, state, hidden, disabledTags, zoomQuadrant, hasAnyReset);
      let row = inner.y;
      for (const sl of geo.subLines) {
        if (row >= inner.y + inner.rows) break;
        drawInlineMathLine(frame, inner.x, row++, inner.columns, sl, frame.theme.muted, inner);
      }

      const pal = getTuiPalette();
      const tip = pal.tooltip;

      if (geo.hasLegend) {
        for (const rl of geo.legend.rowLabels) {
          if (rl.y >= inner.y + inner.rows) break;
          text(frame, rl.x, rl.y, rl.text, frame.theme.muted, inner);
        }
        for (const pill of geo.legend.pills) {
          if (pill.y >= inner.y + inner.rows) break;
          const isHid =
            (pill.kind === "series" && hidden.has(pill.id)) ||
            (pill.kind === "filter" && disabledTags.has(pill.id));
          const style: StyleInput =
            pill.kind === "reset"
              ? { fg: pal.amberFg, bg: tip.resetBg, bold: true }
              : pill.kind === "zoom"
                ? zoomQuadrant
                  ? { fg: pal.bar.btnActiveFg, bg: pal.bar.btnActiveBg, bold: true }
                  : { fg: pal.amberFg, bg: tip.resetBg, bold: true }
                : isHid
                  ? { fg: pal.faintFg, dim: true }
                  : { fg: pill.color, bold: true };
          text(frame, pill.x, pill.y, `[${pill.label}]`, style, inner);
        }
      }

      const targetPx = inner.columns >= 80 ? 3750 : 2500;
      const hiddenSig = hidden.size === 0 ? "" : [...hidden].sort().join(",");
      const rKey = `${pal.mode}|${zoomQuadrant ? 1 : 0}|${hiddenSig}|${geo.hasLegend ? 1 : 0}|${targetPx}`;
      if (state.specRef !== props.specPropsRef || state.rasterKey !== rKey || !state.raster) {
        const svg = renderPlotSvg(pp, { hidden, omitLegend: geo.hasLegend, zoomQuadrant });
        state.raster = renderSvgImage(svg, { maxWidthPx: targetPx });
        state.specRef = props.specPropsRef;
        state.rasterKey = rKey;
      }
      if (state.raster && geo.iRect.rows >= 1) {
        drawCachedImage(frame, geo.iRect, state.raster.image, state.raster.png);
      }

      // Zero-latency hover crosshair (continuous default-bg dashes + reticle + axis ticks + tooltip card)
      const hov = state.hover;
      if (hov && geo.iRect.rows >= 2 && geo.iRect.columns >= 8) {
        const { lay, svgH, iRect } = geo;
        const mapX = (sxVal: number) => iRect.x + Math.max(0, Math.min(iRect.columns - 1, Math.round((sxVal / lay.W) * (iRect.columns - 1))));
        const mapY = (syVal: number) => iRect.y + Math.max(0, Math.min(iRect.rows - 1, Math.round((syVal / svgH) * (iRect.rows - 1))));
        const tx = mapX(hov.px);
        const ty = mapY(hov.py);
        const leftX = mapX(lay.L);
        const botY = mapY(lay.B);
        const guideStyle: StyleInput = { fg: tip.crosshairFg };

        for (let cx = leftX; cx < tx; cx++) {
          text(frame, cx, ty, "┄", guideStyle, iRect);
        }
        for (let cy = ty + 1; cy <= botY; cy++) {
          text(frame, tx, cy, "┆", guideStyle, iRect);
        }
        text(frame, tx, ty, "◎", { fg: tip.crosshairFg, bold: true }, iRect);

        const yBadge = ` ${hov.yLabel} `;
        const yBx = Math.max(inner.x, leftX - yBadge.length);
        text(frame, yBx, ty, yBadge, { fg: tip.badgeFg, bg: tip.badgeBg, bold: true }, inner);

        const xBadge = ` ${hov.xLabel} `;
        const xBx = Math.max(inner.x, Math.min(inner.x + inner.columns - xBadge.length, tx - Math.floor(xBadge.length / 2)));
        const xBy = Math.min(inner.y + inner.rows - 1, botY);
        text(frame, xBx, xBy, xBadge, { fg: tip.badgeFg, bg: tip.badgeBg, bold: true }, inner);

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
          text(frame, tipX, yRow, "┃", { fg: hov.color, bg: tip.bg, bold: true }, inner);
          text(
            frame,
            tipX + 1,
            yRow,
            padded,
            li === 0 ? { fg: hov.color, bg: tip.bg, bold: true } : { fg: tip.fg, bg: tip.bg },
            inner,
          );
        });
      }

      if (geo.footerY < inner.y + inner.rows) {
        if (hov) {
          const flatTip = hov.tooltip.replace(/\s*\n+\s*/g, " · ");
          const line = `◎ ${hov.seriesName} · ${flatTip}`;
          let fy = geo.footerY;
          for (const wl of wrapPlain(line, inner.columns)) {
            if (fy >= inner.y + inner.rows) break;
            text(frame, inner.x, fy++, wl, { fg: tip.crosshairFg, bold: true }, inner);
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
      const manualHidden = getManualHidden(props);
      const disabledTags = getDisabledTags(props);
      const zoomQuadrant = getZoomQuadrant(props);
      const hidden = resolveHiddenSeries(pp, manualHidden, disabledTags);
      const hasAnyReset = manualHidden.size > 0 || disabledTags.size > 0;
      const geo = computeGeometry(rect, props, state, hidden, disabledTags, zoomQuadrant, hasAnyReset);

      if (m.action === "press" && m.button === "left" && geo.hasLegend) {
        for (const pill of geo.legend.pills) {
          if (m.y === pill.y && m.x >= pill.x && m.x < pill.x + pill.w) {
            if (pill.kind === "reset") {
              props.session.setValue(props.stateKey, []);
              props.session.setValue(`${props.stateKey}__tags`, []);
            } else if (pill.kind === "zoom") {
              props.session.setValue(`${props.stateKey}__zoom`, !zoomQuadrant);
            } else if (pill.kind === "filter") {
              const next = new Set(disabledTags);
              if (next.has(pill.id)) next.delete(pill.id);
              else next.add(pill.id);
              const eff = resolveHiddenSeries(pp, manualHidden, next);
              if (eff.size < pp.series.length) {
                props.session.setValue(`${props.stateKey}__tags`, [...next]);
              }
            } else {
              const next = new Set(manualHidden);
              if (next.has(pill.id)) next.delete(pill.id);
              else if (resolveHiddenSeries(pp, new Set([...next, pill.id]), disabledTags).size < pp.series.length) {
                next.add(pill.id);
              }
              props.session.setValue(props.stateKey, [...next]);
            }
            state.hover = null;
            state.rasterKey = "";
            part.frame.redraw();
            return true;
          }
        }
      }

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

export const Plot = (ctx: ComponentRenderContext) => {
  const raw = (ctx.node.props || {}) as Record<string, unknown>;
  const pct = resolvePlotWidthPct(ctx.rect.columns, raw.maxWidthPct);
  const cardRect = centeredRect(ctx.rect, pct, 36);
  if (!Array.isArray(raw.series) || raw.series.length === 0) {
    const inner = drawCardBox(ctx.frame, cardRect, typeof raw.title === "string" ? raw.title : undefined, typeof raw.tag === "string" ? raw.tag : undefined);
    if (inner.rows > 0 && inner.columns > 0) text(ctx.frame, inner.x, inner.y, "(no data)", ctx.frame.theme.muted, inner);
    return;
  }
  const props = raw as unknown as PlotProps;
  const specPropsRef = ctx.session.spec?.elements?.[ctx.node.key]?.props ?? raw;
  plotPrimitive.Root(
    ctx.frame,
    {
      id: `plot:${ctx.node.key}`,
      plotProps: props,
      specPropsRef,
      stateKey: `/__wwPlotHid_${ctx.node.key}`,
      session: ctx.session,
    },
    (root) => plotPrimitive.Body(root, cardRect),
  );
};

// ── Slider (click/drag + keyboard step) ──────────────────────────────────────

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
    const barLayout = (props: SliderProps, columns: number) => {
      const sign = props.showSign && props.value > 0 ? "+" : "";
      const valStr = `${sign}${props.value}${props.unit}`;
      const prefix = `${props.label}: ${valStr}  `;
      const barW = Math.max(8, columns - prefix.length);
      return { prefix, barW };
    };
    const setVal = (part: Part<Empty, Empty, SliderProps>, raw: number) => {
      const { min, max, step, bindPath, session } = part.props;
      const snapped = Math.round((Math.max(min, Math.min(max, raw)) - min) / step) * step + min;
      const clamped = Math.max(min, Math.min(max, Number(snapped.toFixed(6))));
      if (bindPath) {
        session.setValue(bindPath, clamped);
        part.frame.redraw();
      }
    };
    const draw = (part: Part<Empty, Empty, SliderProps>) => {
      const { frame, rect, props } = part;
      if (rect.columns <= 4 || rect.rows <= 0) return;
      const { prefix, barW } = barLayout(props, rect.columns);
      const frac = props.max > props.min ? Math.max(0, Math.min(1, (props.value - props.min) / (props.max - props.min))) : 0;
      const knob = Math.round(frac * (barW - 1));
      const track = "━".repeat(knob) + "●" + "─".repeat(Math.max(0, barW - 1 - knob));
      text(frame, rect.x, rect.y, prefix, part.focused ? frame.theme.primary : frame.theme.muted, rect);
      const trackStyle: StyleInput = part.focused ? { fg: getTuiPalette().amberFg, bold: true } : frame.theme.primary;
      text(frame, rect.x + prefix.length, rect.y, track, trackStyle, rect);
    };
    const keys = (key: Key, part: Part<Empty, Empty, SliderProps>) => {
      const { value, step } = part.props;
      if (key.name === "right" || key.name === "up" || (key.name === "char" && (key.text === "+" || key.text === "=" || key.text === "l"))) {
        setVal(part, value + step);
        return true;
      }
      if (key.name === "left" || key.name === "down" || (key.name === "char" && (key.text === "-" || key.text === "h"))) {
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

export const Slider = (ctx: ComponentRenderContext) => {
  const props = ctx.node.props as Record<string, unknown>;
  const rawProps = ctx.node as unknown as { rawProps?: Record<string, unknown>; bindings?: Record<string, string> };
  const bindPath =
    rawProps.bindings?.value ??
    (typeof (rawProps.rawProps?.value as Record<string, unknown>)?.$bindState === "string"
      ? String((rawProps.rawProps?.value as Record<string, unknown>).$bindState)
      : undefined);
  const label = latexToUnicode(String(props.label ?? "Slider"));
  const min = Number(props.min ?? 0);
  const max = Number(props.max ?? 100);
  const parsedStep = Number(props.step);
  const step = Number.isFinite(parsedStep) && parsedStep > 0 ? parsedStep : 1;
  const value =
    bindPath !== undefined && ctx.session.getValue(bindPath) !== undefined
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

// ── FlowGraph (interactive min-cut node click toggles) ───────────────────────

interface FlowTuiState {
  specRef: unknown;
  rasterKey: string;
  raster: SvgRaster | null;
}
interface FlowTuiProps extends RootProps {
  title?: string;
  tag?: string;
  caption?: string;
  flowProps: FlowGraphProps;
  specPropsRef: unknown;
  capSig: string;
  stateKey: string;
  session: ComponentRenderContext["session"];
}
interface FlowTuiParts {
  readonly Root: RootFunction<FlowTuiState, Empty, FlowTuiProps>;
  readonly Body: PartFunction<FlowTuiState, Empty, FlowTuiProps>;
}

const flowGraphPrimitive = definePrimitive<FlowTuiState, Empty, FlowTuiProps, FlowTuiParts>({
  name: "ww-flowgraph",
  state: () => ({ specRef: null, rasterKey: "", raster: null }),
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
    const draw = (part: Part<FlowTuiState, Empty, FlowTuiProps>) => {
      const { frame, rect, props, state } = part;
      const manual = getManual(props);
      const tagText = manual ? `${props.tag ? props.tag + " · " : ""}manual (click s/t to snap)` : props.tag;
      const inner = drawCardBox(frame, rect, props.title, tagText);
      if (inner.rows <= 0 || inner.columns <= 0) return;
      const capLines = props.caption
        ? wrapInlineMathLine(stripMd(String(props.caption)), inner.columns)
        : [];
      const iRect = imgRectFor(rect, capLines.length);
      const targetPx = inner.columns >= 80 ? 3750 : 2500;
      const manSig = manual ? [...manual].sort().join(",") : "opt";
      const rKey = `${getTuiPalette().mode}|${props.capSig}|${manSig}|${targetPx}`;
      if (state.specRef !== props.specPropsRef || state.rasterKey !== rKey || !state.raster) {
        const svg = renderFlowGraphSvg(props.flowProps, manual);
        state.raster = renderSvgImage(svg, { maxWidthPx: targetPx });
        state.specRef = props.specPropsRef;
        state.rasterKey = rKey;
      }
      if (state.raster) {
        drawCachedImage(frame, iRect, state.raster.image, state.raster.png);
      }
      let cy = iRect.y + iRect.rows;
      for (const cl of capLines) {
        if (cy >= inner.y + inner.rows) break;
        drawInlineMathLine(frame, inner.x, cy++, inner.columns, cl, frame.theme.muted, inner);
      }
    };
    const mouse = (key: Key, part: Part<FlowTuiState, Empty, FlowTuiProps>) => {
      const m = key.mouse;
      if (!m || m.action !== "press" || m.button !== "left") return false;
      const { props, rect } = part;
      const innerCols = Math.max(12, rect.columns - 4);
      const capRows = props.caption ? wrapInlineMathLine(stripMd(String(props.caption)), innerCols).length : 0;
      const iRect = imgRectFor(rect, capRows);
      if (m.x < iRect.x || m.x >= iRect.x + iRect.columns || m.y < iRect.y || m.y >= iRect.y + iRect.rows) return false;
      const svgX = ((m.x - iRect.x + 0.5) / Math.max(1, iRect.columns)) * 920;
      const svgY = ((m.y - iRect.y + 0.5) / Math.max(1, iRect.rows)) * 310;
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

export const FlowGraph = (ctx: ComponentRenderContext) => {
  const props = ctx.node.props as Record<string, unknown>;
  const he = props.hyperedge as { w_e: number; l1: number; l2: number } | undefined;
  const built = he
    ? buildHyperedgeGadget(Number(he.w_e), Number(he.l1), Number(he.l2))
    : {
        nodes: (props.nodes as FlowGraphProps["nodes"]) || [],
        edges: (props.edges as FlowGraphProps["edges"]) || [],
      };
  const capSig = he ? `${he.w_e}|${he.l1}|${he.l2}` : "static";
  const pct = typeof props.maxWidthPct === "number" ? Math.max(15, Math.min(100, props.maxWidthPct)) : 100;
  const cardRect = centeredRect(ctx.rect, pct, 36);
  const specPropsRef = ctx.session.spec?.elements?.[ctx.node.key]?.props ?? props;
  flowGraphPrimitive.Root(
    ctx.frame,
    {
      id: `fg:${ctx.node.key}`,
      title: typeof props.title === "string" ? props.title : undefined,
      tag: typeof props.tag === "string" ? props.tag : undefined,
      caption: typeof props.caption === "string" ? props.caption : undefined,
      flowProps: { ...(props as unknown as FlowGraphProps), nodes: built.nodes, edges: built.edges },
      specPropsRef,
      capSig,
      stateKey: `/__wwFlowT_${ctx.node.key}`,
      session: ctx.session,
    },
    (root) => flowGraphPrimitive.Body(root, cardRect),
  );
};
