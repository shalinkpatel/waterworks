import type { Spec, UIElement } from "@json-render/core";
import { getKittyTransportMode } from "./kitty";
import { getTuiPalette } from "./theme";
import { encodingForTransport, JobPriority, type RasterJobSpec, type RasterWorkerPool } from "./worker-pool";

/**
 * Yields indices outward from `center` within `[0, count)`: `center, center+1, center-1, center+2, center-2, ...`
 * Adapted from `kitpdf/src/image_pipeline.rs` (`InterleavedAroundWithMax`).
 */
export function interleavedAround(center: number, count: number): number[] {
  if (count <= 0) return [];
  const c = Math.max(0, Math.min(count - 1, center));
  const out: number[] = [c];
  for (let delta = 1; out.length < count; delta++) {
    if (c + delta < count) out.push(c + delta);
    if (c - delta >= 0) out.push(c - delta);
  }
  return out;
}

const INLINE_RE = /(\\\(.+?\\\)|\$[^$\n]+\$)/g;

function collectElementJobs(
  el: UIElement,
  mathColor: string,
  palMode: "light" | "dark",
  svgVars: Readonly<Record<string, string>>,
  mutedFg: string,
  encoding: "rgba" | "zlib" | "png",
  seen: Set<string>,
  out: RasterJobSpec[],
): void {
  const p = (el.props || {}) as Record<string, unknown>;
  const addInline = (str: unknown) => {
    if (typeof str !== "string" || (!str.includes("$") && !str.includes("\\("))) return;
    INLINE_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = INLINE_RE.exec(str)) !== null) {
      const tok = m[0];
      const latex = tok.startsWith("\\(") ? tok.slice(2, -2) : tok.slice(1, -1);
      const trimmed = latex.trim();
      if (!trimmed) continue;
      const key = `0\x00${mathColor}\x001800\x00${trimmed}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ kind: "math", key, latex: trimmed, display: false, color: mathColor, maxWidthPx: 1800, encoding });
      }
    }
  };

  if (el.type === "Equation" && typeof p.latex === "string") {
    const trimmed = p.latex.trim();
    if (trimmed) {
      const key = `1\x00${mathColor}\x004800\x00${trimmed}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ kind: "math", key, latex: trimmed, display: true, color: mathColor, maxWidthPx: 4800, encoding });
      }
    }
    addInline(p.prose);
    if (Array.isArray(p.vars)) {
      for (const v of p.vars as Array<{ sym?: string; desc?: string }>) {
        if (typeof v.sym === "string") addInline(`$${v.sym}$`);
        addInline(v.desc);
      }
    }
  } else if (el.type === "Markdown" || el.type === "Callout") {
    addInline(p.content);
  } else if (el.type === "Header") {
    addInline(p.title);
    addInline(p.subtitle);
  } else if (el.type === "Figure" && typeof p.svg === "string") {
    const key = `${palMode}\x003750\x00${p.svg}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({
        kind: "svg",
        key,
        rawSvg: p.svg,
        mode: palMode,
        svgVars,
        mutedFg,
        maxWidthPx: 3750,
        encoding,
      });
    }
  }
}

/**
 * Enqueues off-screen math and SVG figures outward from `centerBlockIdx` into the worker pool's PRELOAD lane.
 */
export function enqueueOutwardPrewarm(
  pool: RasterWorkerPool,
  spec: Spec | null,
  centerBlockIdx: number,
  isCached: (kind: "math" | "svg", key: string) => boolean,
): number {
  if (!spec?.elements || !spec.root) return 0;
  const rootEl = spec.elements[spec.root];
  if (!rootEl) return 0;
  const topIds = Array.isArray(rootEl.children) ? rootEl.children : [];
  if (topIds.length === 0) return 0;

  const pal = getTuiPalette();
  const encoding = encodingForTransport(getKittyTransportMode());
  const seen = new Set<string>();
  const visitedIds = new Set<string>();
  // Prewarm up to 24 blocks outward around centerBlockIdx so huge docs don't queue hundreds of jobs.
  const order = interleavedAround(centerBlockIdx, topIds.length).slice(0, 24);
  let submitted = 0;

  const visitTree = (id: string, jobs: RasterJobSpec[]) => {
    if (visitedIds.has(id)) return;
    visitedIds.add(id);
    const el = spec.elements[id];
    if (!el) return;
    collectElementJobs(el, pal.mathColor, pal.mode, pal.svgVars, pal.mutedFg, encoding, seen, jobs);
    if (Array.isArray(el.children)) {
      for (const cid of el.children) visitTree(cid, jobs);
    }
  };

  for (const idx of order) {
    const jobs: RasterJobSpec[] = [];
    visitTree(topIds[idx], jobs);
    for (const job of jobs) {
      if (!isCached(job.kind, job.key)) {
        if (pool.submit(job, JobPriority.PRELOAD)) submitted++;
      }
    }
  }
  return submitted;
}
