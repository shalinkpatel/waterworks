import type { ComponentRenderContext } from "@json-render/tui";
import { estimateNodeRows } from "./text";

export interface CumulativeLayout {
  readonly offsets: number[];
  readonly heights: number[];
  readonly totalRows: number;
}

export interface VisibleSliceItem {
  readonly index: number;
  readonly fullHeight: number;
  readonly srcRowOffset: number;
  readonly destOffsetY: number;
  readonly visibleRows: number;
}

/**
 * Computes cumulative Y offsets for every top-level vertical stack item (like `MeowPDF`).
 */
export function computeCumulativeLayout(
  items: ReadonlyArray<ComponentRenderContext["node"]>,
  cols: number,
  session: ComponentRenderContext["session"],
  gap = 1,
): CumulativeLayout {
  const offsets: number[] = new Array(items.length);
  const heights: number[] = new Array(items.length);
  let y = 0;
  for (let i = 0; i < items.length; i++) {
    offsets[i] = y;
    const h = Math.max(1, estimateNodeRows(items[i], cols, session));
    heights[i] = h;
    y += h + (i + 1 < items.length ? gap : 0);
  }
  return { offsets, heights, totalRows: y };
}

/**
 * Binary-searches `layout.offsets` to return only blocks overlapping `[scrollRow, scrollRow + viewportRows)`.
 */
export function computeVisibleSlice(
  layout: CumulativeLayout,
  scrollRow: number,
  viewportRows: number,
): VisibleSliceItem[] {
  const n = layout.offsets.length;
  if (n === 0 || viewportRows <= 0) return [];
  const viewTop = Math.max(0, scrollRow);
  const viewBot = viewTop + viewportRows;

  // Binary search for first item whose bottom > viewTop
  let lo = 0;
  let hi = n - 1;
  let first = n;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (layout.offsets[mid] + layout.heights[mid] > viewTop) {
      first = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  const out: VisibleSliceItem[] = [];
  for (let i = first; i < n; i++) {
    const top = layout.offsets[i];
    if (top >= viewBot) break;
    const fullHeight = layout.heights[i];
    const bot = top + fullHeight;
    const visTop = Math.max(viewTop, top);
    const visBot = Math.min(viewBot, bot);
    const visibleRows = visBot - visTop;
    if (visibleRows <= 0) continue;
    out.push({
      index: i,
      fullHeight,
      srcRowOffset: visTop - top,
      destOffsetY: visTop - viewTop,
      visibleRows,
    });
  }
  return out;
}

/** Active vertical clip state passed to partially visible components (e.g. tall Figures/Plots). */
export interface BlockClipContext {
  readonly fullHeight: number;
  readonly srcRowOffset: number;
  readonly visibleRows: number;
}

let activeBlockClip: BlockClipContext | null = null;

export function setActiveBlockClip(clip: BlockClipContext | null): void {
  activeBlockClip = clip;
}

export function getActiveBlockClip(): BlockClipContext | null {
  return activeBlockClip;
}
