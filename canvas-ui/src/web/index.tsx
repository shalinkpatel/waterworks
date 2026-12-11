import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { createStateStore, type Spec, type StateModel, type StateStore } from "@json-render/core";
import { JSONUIProvider, Renderer } from "@json-render/react";
import { applyPatches } from "../catalog";
import { buildGlossaryFromSpec } from "../glossary";
import { GlossaryContext, mathJaxCss, webRegistry } from "./registry";

export { applyPatches };

// Warm editorial report palette & typography matching deep-mesa-a3tm (light + dark).
const SPEC_STYLES = `
#spec-root {
  --ww-bg: #faf9f6;
  --ww-surface: #ffffff;
  --ww-surface-alt: #f3f1ec;
  --ww-border: #e4e0d8;
  --ww-border-strong: #cfc9bc;
  --ww-text: #18181b;
  --ww-muted: #52525b;
  --ww-faint: #71717a;
  --ww-accent: #0f766e;
  --ww-accent-bg: #f0fdfa;
  --ww-accent-border: #99f6e4;
  --ww-accent-text: #134e4a;
  --ww-amber: #b45309;
  --ww-amber-bg: #fffbeb;
  --ww-amber-border: #fde68a;
  --ww-amber-text: #78350f;
  --ww-slate: #94a3b8;
  --ww-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  --ww-sans: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
  --ww-serif: "Iowan Old Style", "Palatino Linotype", Georgia, serif;
  /* Adaptive SVG diagram/chart palette (light mode — exact theory.html palette) */
  --bg: #fafbfc;
  --surface: #ffffff;
  --surface-2: #f3f5f8;
  --card: #ffffff;
  --viz-bg: #fcfdff;
  --border: #dfe4ea;
  --code-bd: #e5e9f0;
  --ink: #1b2430;
  --text: #1b2430;
  --muted: #5b6778;
  --accent: #2563eb;
  --accent-soft: #eff6ff;
  --accent-bd: #dbeafe;
  --green: #0f766e;
  --green-soft: #f0fdfa;
  --green-bd: #99f6e4;
  --green-ink: #115e59;
  --red: #dc2626;
  --red-soft: #fef2f2;
  --amber: #b45309;
  --amber-soft: #fffbeb;
  --amber-bg: #fffbeb;
  --amber-bd: #fde68a;
  --amber-ink: #92400e;
  --purple: #6d28d9;
  --purple-soft: #f5f3ff;
  --purple-bd: #ddd6fe;
  --purple-ink: #5b21b6;
  --svg-panel: transparent;
  --svg-card: #ffffff;
  --svg-border: #e2e8f0;
  --svg-grid: #f1f5f9;
  --svg-axis: #94a3b8;
  --svg-ink: #1e293b;
  --svg-sub: #475569;
  --svg-muted: #64748b;
  --svg-faint: #94a3b8;
  --svg-badge: #f1f5f9;
  --svg-zero: #cbd5e1;
  --blue: #2563eb;
  --blue-bg: #eff6ff;
  --blue-fill: #dbeafe;
  --blue-ink: #1e40af;
  --blue-bd: #bfdbfe;
  --violet: #7c3aed;
  --violet-bg: #f5f3ff;
  --violet-fill: #ede9fe;
  --violet-ink: #5b21b6;
  --violet-bd: #ddd6fe;
  --teal: #0f766e;
  --teal-bg: #f0fdfa;
  --teal-fill: #ccfbf1;
  --teal-ink: #115e59;
  --teal-bd: #99f6e4;
  --danger: #dc2626;
  --danger-bg: #fef2f2;
  --danger-bd: #fca5a5;
  --good: #0f766e;
  --warn: #b45309;
  --bad: #dc2626;
  --solo-bg: #f1f5f9;
  --solo-bd: #94a3b8;
  --dot-ring: #ffffff;
  --pill-node-A: #2563eb;
  --pill-node-T: #0f766e;
}
@media (prefers-color-scheme: dark) {
  #spec-root {
    --ww-bg: #0f1115;
    --ww-surface: #171a21;
    --ww-surface-alt: #1f242e;
    --ww-border: #2a303c;
    --ww-border-strong: #3b4354;
    --ww-text: #f1f5f9;
    --ww-muted: #cbd5e1;
    --ww-faint: #94a3b8;
    --ww-accent: #2dd4bf;
    --ww-accent-bg: #0d2b2a;
    --ww-accent-border: #115e59;
    --ww-accent-text: #99f6e4;
    --ww-amber: #fbbf24;
    --ww-amber-bg: #2a1f0b;
    --ww-amber-border: #78350f;
    --ww-amber-text: #fde68a;
    --ww-slate: #64748b;
    /* Adaptive SVG diagram/chart palette (dark mode — exact theory.html palette) */
    --bg: #0f1115;
    --surface: #171b22;
    --surface-2: #1f2530;
    --card: #171b22;
    --viz-bg: #13171f;
    --border: #2e3748;
    --code-bd: #333d50;
    --ink: #e6edf3;
    --text: #e6edf3;
    --muted: #9aa7b8;
    --accent: #60a5fa;
    --accent-soft: #172554;
    --accent-bd: #1e3a8a;
    --green: #2dd4bf;
    --green-soft: #0f292a;
    --green-bd: #115e59;
    --green-ink: #99f6e4;
    --red: #f87171;
    --red-soft: #3b1219;
    --amber: #fbbf24;
    --amber-soft: #2e2008;
    --amber-bg: #2e2008;
    --amber-bd: #78350f;
    --amber-ink: #fde68a;
    --purple: #c4b5fd;
    --purple-soft: #231645;
    --purple-bd: #4c1d95;
    --purple-ink: #ddd6fe;
    --svg-panel: transparent;
    --svg-card: #12161f;
    --svg-border: #2e3748;
    --svg-grid: #222938;
    --svg-axis: #64748b;
    --svg-ink: #f1f5f9;
    --svg-sub: #cbd5e1;
    --svg-muted: #94a3b8;
    --svg-faint: #64748b;
    --svg-badge: #1f2633;
    --svg-zero: #475569;
    --blue: #60a5fa;
    --blue-bg: #172554;
    --blue-fill: #1e3a8a;
    --blue-ink: #bfdbfe;
    --blue-bd: #2563eb;
    --violet: #a78bfa;
    --violet-bg: #261649;
    --violet-fill: #3b1d70;
    --violet-ink: #ddd6fe;
    --violet-bd: #7c3aed;
    --teal: #2dd4bf;
    --teal-bg: #0f292a;
    --teal-fill: #134e4a;
    --teal-ink: #99f6e4;
    --teal-bd: #0d9488;
    --danger: #f87171;
    --danger-bg: #3b1219;
    --danger-bd: #b91c1c;
    --good: #2dd4bf;
    --warn: #fbbf24;
    --bad: #f87171;
    --solo-bg: #262e3d;
    --solo-bd: #475569;
    --dot-ring: #12161f;
    --pill-node-A: #1d4ed8;
    --pill-node-T: #0f766e;
  }
}
#spec-root { background: var(--ww-bg); color: var(--ww-text); min-height: 100vh; font-family: var(--ww-sans); line-height: 1.58; -webkit-font-smoothing: antialiased; }
.ww-spec { max-width: 1040px; margin: 0 auto; padding: 36px 28px 80px; display: flex; flex-direction: column; gap: 16px; }
.ww-report-header { border-bottom: 1px solid var(--ww-border); padding-bottom: 18px; }
.ww-kicker { font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--ww-accent); margin-bottom: 6px; }
.ww-display-title { font-family: var(--ww-serif); font-size: 30px; line-height: 1.12; font-weight: 600; margin: 0 0 8px; letter-spacing: -0.02em; }
.ww-subtitle { font-size: 14.5px; color: var(--ww-muted); margin: 0; }
.ww-meta-row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.ww-pill { font-family: var(--ww-mono); font-size: 11px; background: var(--ww-surface); border: 1px solid var(--ww-border); border-radius: 999px; padding: 3px 10px; color: var(--ww-muted); }
.ww-pill strong { color: var(--ww-text); }

.ww-grid { display: grid; align-items: stretch; }
.ww-grid-1 { grid-template-columns: 1fr; }
.ww-grid-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.ww-grid-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.ww-grid-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.ww-grid-5 { grid-template-columns: repeat(5, minmax(0, 1fr)); }
.ww-grid-6 { grid-template-columns: repeat(6, minmax(0, 1fr)); }
@media (max-width: 820px) { .ww-grid-3, .ww-grid-4, .ww-grid-5, .ww-grid-6 { grid-template-columns: repeat(2, minmax(0, 1fr)); } .ww-grid-2 { grid-template-columns: 1fr; } }

.ww-card { background: var(--ww-surface); border: 1px solid var(--ww-border); border-radius: 10px; padding: 16px 20px; min-width: 0; }
.ww-card .ww-markdown p { font-size: 13.5px; line-height: 1.55; margin: 0.3rem 0; }
.ww-card .ww-markdown ul { font-size: 13.5px; line-height: 1.55; margin: 0.25rem 0; }
.ww-card-head { font-size: 14px; font-weight: 700; margin: 0 0 8px; display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--ww-text); }
.ww-card-sub { font-size: 12.5px; color: var(--ww-muted); margin: -4px 0 10px; }
.ww-tag { font-family: var(--ww-mono); font-size: 10px; font-weight: 600; padding: 2px 7px; border-radius: 4px; background: var(--ww-accent-bg); color: var(--ww-accent); border: 1px solid var(--ww-accent-border); }
.ww-tag-amber { background: var(--ww-amber-bg); color: var(--ww-amber); border-color: var(--ww-amber-border); }
.ww-tag-muted { background: var(--ww-surface-alt); color: var(--ww-muted); border-color: var(--ww-border); }

.ww-kpi { background: var(--ww-surface); border: 1px solid var(--ww-border); border-radius: 10px; padding: 14px 16px; min-width: 0; }
.ww-kpi-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 4px; }
.ww-kpi-label { font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--ww-faint); }
.ww-kpi-val { font-size: 28px; font-weight: 700; letter-spacing: -0.03em; line-height: 1.1; font-variant-numeric: tabular-nums; }
.ww-kpi-unit { font-size: 15px; font-weight: 600; opacity: 0.8; }
.ww-kpi-sub { font-size: 12px; color: var(--ww-muted); margin-top: 4px; }

.ww-callout { border-radius: 8px; padding: 10px 14px; font-size: 12.5px; line-height: 1.5; }
.ww-callout-accent { background: var(--ww-accent-bg); border: 1px solid var(--ww-accent-border); color: var(--ww-accent-text); }
.ww-callout-amber { background: var(--ww-amber-bg); border: 1.2px dashed var(--ww-amber); color: var(--ww-amber-text); }
.ww-callout-muted { background: var(--ww-surface-alt); border: 1px solid var(--ww-border); color: var(--ww-muted); }
.ww-callout-title { font-size: 10.5px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; margin-bottom: 3px; }

.ww-eq-box { display: flex; flex-direction: column; background: var(--surface-2); border: 1px solid var(--border); border-left: 3px solid var(--accent); border-radius: 8px; padding: 12px 16px; }
.ww-card .ww-eq-box { background: var(--surface-2); border: 1px solid var(--border); border-left: 3px solid var(--accent); padding: 10px 14px; }
.ww-eq-prose { font-size: 13px; color: var(--ww-muted); margin: 0 0 8px; line-height: 1.5; }
.ww-eq-math { overflow-x: auto; margin: 2px 0; padding: 10px 6px; font-size: 1.04rem; color: var(--ww-text); }
.ww-math-display { display: block; text-align: center; }
.ww-math-display mjx-container[jax="SVG"][display="true"] { margin: 0.2rem 0; }
.ww-math-inline { display: inline; }
.ww-var-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 14px; margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--ww-border); font-size: 11.5px; color: var(--ww-muted); line-height: 1.45; }
.ww-eq-note { font-family: var(--ww-mono); font-size: 11px; color: var(--ww-faint); margin-top: 6px; }

.ww-stack { min-width: 0; }
.ww-label { font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--ww-faint); margin-bottom: 4px; display: block; }
.ww-mark { background: var(--ww-amber-bg); color: var(--ww-amber-text); border-radius: 2px; padding: 0 2px; }

.ww-markdown h1, .ww-markdown h2 { font-family: var(--ww-serif); font-weight: 600; margin: 1.5rem 0 0.65rem; letter-spacing: -0.015em; color: var(--ww-text); }
.ww-markdown h2 { font-size: 22px; padding-top: 1.1rem; border-top: 1px solid var(--ww-border); }
.ww-report-header + .ww-markdown > h2:first-child { border-top: 0; padding-top: 0; margin-top: 0.25rem; }
.ww-markdown h3 { font-size: 16px; font-weight: 700; margin: 1rem 0 0.4rem; color: var(--ww-text); }
.ww-markdown h4 { font-size: 14px; font-weight: 700; margin: 0.5rem 0 0.25rem; color: var(--ww-text); }
.ww-markdown p { margin: 0.45rem 0; color: var(--ww-text); font-size: 14.5px; line-height: 1.62; }
.ww-markdown ul { margin: 0.4rem 0 0.6rem; padding-left: 1.35rem; color: var(--ww-text); font-size: 14px; line-height: 1.6; }
.ww-markdown li { margin-bottom: 0.35rem; }
.ww-markdown code, .ww-code { font-family: var(--ww-mono); font-size: 12px; background: var(--ww-surface-alt); border: 1px solid var(--ww-border); padding: 1px 5px; border-radius: 4px; color: var(--ww-text); }
.ww-code { padding: 10px 12px; overflow: auto; }
.ww-card .ww-card:not(.ww-eq-box), .ww-details-body .ww-card:not(.ww-eq-box) { border: 0; padding: 4px 0; background: transparent; box-shadow: none; }
.ww-table-wrap { overflow-x: auto; }
.ww-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.ww-table th { text-align: left; font-size: 11.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--ww-faint); padding: 8px 10px; border-bottom: 1.5px solid var(--ww-border-strong); background: var(--ww-surface-alt); }
.ww-table td { padding: 8px 10px; border-bottom: 1px solid var(--ww-border); color: var(--ww-text); vertical-align: top; }
.ww-table th.num, .ww-table td.num { text-align: right; font-variant-numeric: tabular-nums; font-family: var(--ww-mono); font-size: 12.5px; }
.ww-table tbody tr:hover { background: var(--ww-surface-alt); }

.ww-bars { display: flex; flex-direction: column; gap: 8px; }
.ww-bar-row { display: grid; grid-template-columns: 6.5rem 1fr 4.5rem; gap: 10px; align-items: center; font-size: 12.5px; }
.ww-bar-label { color: var(--ww-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ww-bar-track { height: 10px; background: var(--ww-surface-alt); border-radius: 999px; overflow: hidden; display: block; }
.ww-bar-fill { display: block; height: 100%; border-radius: 999px; }
.ww-bar-val { text-align: right; font-family: var(--ww-mono); font-size: 12px; font-variant-numeric: tabular-nums; color: var(--ww-text); }

.ww-legend { display: flex; gap: 14px; flex-wrap: wrap; align-items: center; font-size: 11.5px; color: var(--ww-muted); margin-top: 8px; }
.ww-dot { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 5px; vertical-align: -1px; }
.ww-range { margin-left: auto; font-family: var(--ww-mono); font-size: 11px; color: var(--ww-faint); }

.ww-table-wrap { overflow-x: auto; }
.ww-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.ww-table th { text-align: left; font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--ww-faint); padding: 8px 9px; border-bottom: 1.5px solid var(--ww-border-strong); }
.ww-table td { padding: 8px 9px; border-bottom: 1px solid var(--ww-border); color: var(--ww-text); }
.ww-table th.num, .ww-table td.num { text-align: right; font-variant-numeric: tabular-nums; font-family: var(--ww-mono); font-size: 12px; }
.ww-table tbody tr { cursor: pointer; transition: background 0.1s ease; }
.ww-table tbody tr:hover { background: var(--ww-surface-alt); }
.ww-table tbody tr.active { background: var(--ww-accent-bg); }
.ww-table tbody tr:last-child td { border-bottom: none; }

.ww-listbox { display: flex; flex-direction: column; gap: 4px; }
.ww-list-item { text-align: left; border-radius: 6px; padding: 6px 10px; border: 1px solid var(--ww-border); background: var(--ww-surface); color: var(--ww-text); }
.ww-list-item.active { background: var(--ww-accent); color: #fff; border-color: var(--ww-accent); }

.ww-field { display: flex; flex-direction: column; gap: 4px; }
.ww-input, .ww-textarea { font: inherit; font-size: 13px; padding: 7px 10px; border: 1px solid var(--ww-border-strong); border-radius: 6px; background: var(--ww-surface); color: var(--ww-text); }
.ww-checkboxes { display: flex; flex-direction: column; gap: 6px; }
.ww-check-row { display: flex; flex-wrap: wrap; gap: 14px; }
.ww-check-item { display: flex; gap: 6px; align-items: center; font-size: 13px; color: var(--ww-text); }
.ww-check-item input { accent-color: var(--ww-accent); }

.ww-tabs { display: flex; flex-direction: column; gap: 14px; }
.ww-tab-bar { display: flex; gap: 6px; border-bottom: 1px solid var(--ww-border); padding-bottom: 10px; flex-wrap: wrap; }
.ww-tab { font-family: var(--ww-sans); font-size: 12.5px; font-weight: 600; padding: 5px 12px; border-radius: 999px; border: 1px solid var(--ww-border); background: var(--ww-surface); color: var(--ww-muted); }
.ww-tab.active { background: var(--ww-accent); border-color: var(--ww-accent); color: #fff; }

.ww-scroll { max-height: 20rem; overflow: auto; border: 1px solid var(--ww-border); border-radius: 7px; padding: 10px 12px; background: var(--ww-surface-alt); }
.ww-plain, .ww-diff { margin: 0; font: 12px/1.5 var(--ww-mono); }
.ww-diff .diff-add { background: var(--ww-accent-bg); color: var(--ww-accent-text); }
.ww-diff .diff-del { background: #dc26261a; color: #dc2626; }
.ww-diff .diff-hunk { color: var(--ww-faint); }

.ww-btn { font-family: var(--ww-sans); font-size: 12.5px; font-weight: 600; padding: 6px 14px; border-radius: 999px; border: 1px solid var(--ww-border-strong); background: var(--ww-surface); color: var(--ww-text); cursor: pointer; align-self: flex-start; }
.ww-btn-primary { background: var(--ww-accent); border-color: var(--ww-accent); color: #fff; }
.ww-btn-destructive { border-color: #dc2626; color: #dc2626; }

.ww-meter-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 6px; }
.ww-mono-val { font-family: var(--ww-mono); font-size: 12px; color: var(--ww-text); }
.ww-meter-track { height: 8px; background: var(--ww-surface-alt); border-radius: 999px; overflow: hidden; }
.ww-meter-fill { height: 100%; border-radius: 999px; transition: width 0.15s ease; }

.ww-spark-svg { width: 100%; height: 2.75rem; display: block; }
.ww-draw-canvas { width: 100%; max-height: 16rem; }
.ww-dialog-backdrop { position: fixed; inset: 0; z-index: 1100; background: #0006; display: grid; place-items: center; }
.ww-dialog { background: var(--ww-surface); border: 1px solid var(--ww-border-strong); border-radius: 10px; min-width: 20rem; max-width: 36rem; padding: 16px 18px; box-shadow: 0 12px 36px #0005; }
.ww-dialog-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
.ww-figure { margin: 0; display: flex; flex-direction: column; gap: 8px; }
.ww-figure-svg { overflow-x: auto; width: 100%; }
.ww-figure-svg > svg { width: 100%; height: auto !important; display: block; }
.ww-figure-svg svg .mono { font-family: var(--ww-mono); }
.ww-figure-cap { font-size: 12.5px; color: var(--ww-muted); margin-top: 2px; line-height: 1.45; }
.ww-plot { position: relative; display: flex; flex-direction: column; gap: 8px; }
.ww-plot-legend { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 2px; }
.ww-plot-pill { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; border: 1px solid var(--ww-border); background: var(--ww-surface-alt); color: var(--ww-text); font-size: 12px; font-weight: 500; cursor: pointer; transition: opacity 0.15s, border-color 0.15s; user-select: none; }
.ww-plot-pill:hover { border-color: var(--ww-accent); }
.ww-plot-pill.is-hidden { opacity: 0.38; text-decoration: line-through; }
.ww-plot-swatch { width: 10px; height: 10px; border-radius: 3px; display: inline-block; flex-shrink: 0; }
.ww-plot-svg-wrap { position: relative; width: 100%; }
.ww-plot-svg-wrap > svg { width: 100%; height: auto !important; display: block; }
.ww-plot-tip { position: absolute; pointer-events: none; z-index: 20; background: var(--ww-surface); color: var(--ww-text); border: 1px solid var(--ww-border-strong); border-radius: 8px; padding: 8px 11px; font-size: 12px; line-height: 1.45; box-shadow: 0 6px 20px #0003; max-width: 280px; white-space: pre-line; transform: translate(-50%, -100%); margin-top: -10px; }
.ww-plot-tip strong { color: var(--ww-accent); }
.ww-plot-tip.ww-var-tip { position: fixed; z-index: 60; max-width: 340px; }
.ww-math-inline.ww-var-hoverable, .ww-math-display.ww-var-hoverable { cursor: help; }
.ww-slider { display: flex; flex-direction: column; gap: 4px; min-width: 170px; flex: 1 1 170px; }
.ww-slider-top { display: flex; justify-content: space-between; align-items: baseline; font-size: 12.5px; color: var(--ww-muted); }
.ww-slider-val { font-family: var(--ww-mono); font-weight: 700; color: var(--ww-text); font-size: 12.5px; }
.ww-slider input[type="range"] { width: 100%; accent-color: var(--ww-accent); cursor: pointer; margin: 2px 0; }
.ww-flow { display: flex; flex-direction: column; gap: 10px; }
.ww-flow-metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
@media (max-width: 720px) { .ww-flow-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.ww-flow-pill { display: flex; flex-direction: column; gap: 2px; padding: 9px 12px; border-radius: 8px; background: var(--ww-surface-alt); border: 1px solid var(--ww-border); }
.ww-flow-pill.good { background: var(--ww-accent-bg); border-color: var(--ww-accent-border); }
.ww-flow-pill.warn { background: var(--ww-amber-bg); border-color: var(--ww-amber-border); }
.ww-flow-pill-lbl { font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--ww-faint); }
.ww-flow-pill-val { font-family: var(--ww-mono); font-size: 13px; font-weight: 700; color: var(--ww-text); }
.ww-flow-pill.good .ww-flow-pill-val { color: var(--ww-accent-text); }
.ww-flow-pill.warn .ww-flow-pill-val { color: var(--ww-amber-text); }
.ww-flow-node { cursor: pointer; transition: transform 0.12s; }
.ww-flow-node:hover circle { stroke-width: 3.2; }
.ww-details { background: var(--ww-surface); border: 1px solid var(--ww-border); border-radius: 10px; }
.ww-details-summary { cursor: pointer; padding: 10px 14px; font-size: 13px; font-weight: 600; color: var(--ww-muted); list-style: none; display: flex; align-items: center; gap: 8px; user-select: none; }
.ww-details-summary::-webkit-details-marker { display: none; }
.ww-details-summary::before { content: "▸"; font-size: 11px; color: var(--ww-accent); transition: transform 0.15s; }
.ww-details[open] > .ww-details-summary::before { transform: rotate(90deg); }
.ww-details[open] > .ww-details-summary { border-bottom: 1px solid var(--ww-border); color: var(--ww-text); }
.ww-details-body { padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
`;

function ensureStyles(): void {
  if (typeof document === "undefined" || document.getElementById("ww-spec-styles")) return;
  const style = document.createElement("style");
  style.id = "ww-spec-styles";
  style.textContent = `${mathJaxCss()}\n${SPEC_STYLES}`;
  document.head.appendChild(style);
}

export interface SpecMountOptions {
  onAction: (payload: Record<string, unknown>) => void;
}

export interface SpecHandle {
  update: (spec: Spec | null, stateUpdates?: Record<string, unknown>) => void;
}

export function mountSpecRenderer(container: HTMLElement, options: SpecMountOptions): SpecHandle {
  ensureStyles();
  const root: Root = createRoot(container);
  let store: StateStore = createStateStore({});
  let lastSpecRoot: string | null = null;

  const handlers = {
    canvasAction: (params: Record<string, unknown>) => {
      const { action, to, data, ...rest } = params || {};
      options.onAction({
        ...(data && typeof data === "object" ? data : {}),
        ...rest,
        action: typeof action === "string" ? action : "action",
        ...(typeof to === "string" && to ? { to } : {}),
        state: store.getSnapshot(),
      });
    },
  };

  function renderTree(spec: Spec | null) {
    if (!spec) {
      root.render(null);
      return;
    }
    const glossary = buildGlossaryFromSpec(spec);
    root.render(
      <div className="ww-spec">
        <GlossaryContext.Provider value={glossary}>
          <JSONUIProvider registry={webRegistry} store={store} handlers={handlers}>
            <Renderer spec={spec} registry={webRegistry} />
          </JSONUIProvider>
        </GlossaryContext.Provider>
      </div>,
    );
  }

  return {
    update(spec: Spec | null, stateUpdates?: Record<string, unknown>) {
      if (!spec) {
        lastSpecRoot = null;
        renderTree(null);
        return;
      }
      const specState = (spec.state && typeof spec.state === "object" ? spec.state : {}) as StateModel;
      if (lastSpecRoot !== spec.root || Object.keys(store.getSnapshot()).length === 0) {
        store = createStateStore({ ...specState, ...(stateUpdates || {}) });
        lastSpecRoot = spec.root;
      } else {
        const merged: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(specState)) merged[`/${k}`] = v;
        if (stateUpdates) {
          for (const [k, v] of Object.entries(stateUpdates)) {
            merged[k.startsWith("/") ? k : `/${k}`] = v;
          }
        }
        if (Object.keys(merged).length > 0) store.update(merged);
      }
      renderTree(spec);
    },
  };
}
