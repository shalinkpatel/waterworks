import { applySpecPatch, type JsonPatch, type Spec } from "@json-render/core";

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
