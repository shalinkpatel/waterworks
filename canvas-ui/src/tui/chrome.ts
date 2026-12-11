import type { Spec, UIElement } from "@json-render/core";
import {
  definePrimitive,
  drawBox,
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
} from "tui";
import type { ComponentRenderContext } from "@json-render/tui";
import {
  buildGlossaryFromSpec,
  hitTestSvgSymbols,
  lookupGlossary,
  normalizeSymbolKey,
  type Glossary,
  type GlossaryEntry,
} from "../glossary";
import { setActiveMathHitSink, type RenderedMathHit } from "./math";
import { estimateNodeRows, latexToUnicode, wrapPlain, type Empty } from "./text";
import { getTuiPalette } from "./theme";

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
  /** Spec element keys this comment is anchored to (tracks live scrolled content). */
  anchorKeys?: string[];
  /** Fallback scroll index when no anchor element exists. */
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
  return {
    x: Math.max(0, Math.min(1, (rect.x - bounds.x) / bw)),
    y: Math.max(0, Math.min(1, (rect.y - bounds.y) / bh)),
    width: Math.max(0, Math.min(1, rect.columns / bw)),
    height: Math.max(0, Math.min(1, rect.rows / bh)),
  };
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
  for (const h of hits) {
    if (x >= h.rect.x && x < h.rect.x + h.rect.columns && y >= h.rect.y && y < h.rect.y + h.rect.rows) {
      const area = h.rect.columns * h.rect.rows;
      if (area <= bestArea) {
        best = h;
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
      h.rect.x + h.rect.columns > box.x &&
      h.rect.y < box.y + box.rows &&
      h.rect.y + h.rect.rows > box.y,
  );
}

function hitToDraft(hit: ElementHit, bounds: Rect): DraftSelection {
  return {
    region: rectToRegion(hit.rect, bounds),
    panels: [{ id: hit.key, kind: hit.type, title: hit.title }],
    element: {
      selector: `[data-spec-key="${hit.key}"]`,
      tag: hit.type,
      id: hit.key,
      classes: "",
      text: hit.title.slice(0, 140),
      panel: hit.key,
    },
    label: `<${hit.type}#${hit.key}> · ${hit.title}`,
  };
}

function areaToDraft(box: Rect, hits: ElementHit[], bounds: Rect): DraftSelection {
  const panels = overlappingHits(hits, box).map((h) => ({ id: h.key, kind: h.type, title: h.title }));
  const label = panels.length
    ? `Area (${box.columns}×${box.rows}) · ${panels.map((p) => p.title).join(", ")}`
    : `Area (${box.columns}×${box.rows})`;
  return { region: rectToRegion(box, bounds), panels, label };
}

function clampRect(rect: Rect, bounds: Rect): Rect {
  const x = Math.max(bounds.x, Math.min(bounds.x + bounds.columns - 1, rect.x));
  const y = Math.max(bounds.y, Math.min(bounds.y + bounds.rows - 1, rect.y));
  const x2 = Math.max(x + 1, Math.min(bounds.x + bounds.columns, rect.x + rect.columns));
  const y2 = Math.max(y + 1, Math.min(bounds.y + bounds.rows, rect.y + rect.rows));
  return { x, y, columns: x2 - x, rows: y2 - y };
}

function drawRegionBox(
  frame: Frame,
  rect: Rect,
  bounds: Rect,
  opts: { border: "rounded" | "heavy"; hatch?: boolean; badge?: string; title?: string },
): void {
  const r = clampRect(rect, bounds);
  if (r.columns < 2 || r.rows < 2) return;

  const pal = getTuiPalette();
  const cells = frame.cells;
  const hatchStyle = frame.styles.style({ fg: pal.hatchFg, dim: true });
  const shadeStyle = frame.styles.style({ fg: pal.shadeFg, dim: true });

  // Only fill empty background cells (0 or space) so underlying text stays completely readable.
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
    text(frame, r.x, r.y, ` ${opts.badge} `, { fg: pal.overlay.badgeFg, bg: pal.overlay.badgeBg, bold: true }, bounds);
  }
}

// ── Area / Element picker overlay ────────────────────────────────────────────

interface OverlayProps extends RootProps {
  bridge: TuiInteractionBridge;
}
interface OverlayParts {
  readonly Root: RootFunction<Empty, Empty, OverlayProps>;
  readonly Surface: PartFunction<Empty, Empty, OverlayProps>;
}

export function handleOverlayKey(key: Key, b: TuiInteractionBridge, redraw: () => void): boolean {
  if (!key.alone || !b.mode) return false;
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
    if (key.name === "down" || key.name === "right" || (key.name === "char" && key.text === "j")) {
      if (b.hits.length > 0) {
        const idx = b.hits.findIndex((h) => h.key === b.hoveredKey);
        b.hoveredKey = b.hits[(idx + 1) % b.hits.length].key;
        redraw();
      }
      return true;
    }
    if (key.name === "up" || key.name === "left" || (key.name === "char" && key.text === "k")) {
      if (b.hits.length > 0) {
        const idx = b.hits.findIndex((h) => h.key === b.hoveredKey);
        b.hoveredKey = b.hits[(idx - 1 + b.hits.length) % b.hits.length].key;
        redraw();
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
}

const overlayPrimitive = definePrimitive<Empty, Empty, OverlayProps, OverlayParts>({
  name: "canvas-overlay",
  state: () => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const draw = (part: Part<Empty, Empty, OverlayProps>) => {
      const { frame, rect, props } = part;
      const b = props.bridge;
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
          drawRegionBox(frame, b.bodyRect, b.bodyRect, { border: "rounded", hatch: false });
        }
        const pal = getTuiPalette();
        const hint = " AREA · Drag box, or press Enter for whole viewport · Esc cancel ";
        const hx = Math.max(rect.x, rect.x + rect.columns - hint.length - 1);
        text(frame, hx, rect.y, hint.slice(0, rect.columns), { fg: pal.overlay.hintFg, bg: pal.overlay.hintBg, bold: true }, rect);
      }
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
        const pal = getTuiPalette();
        const idx = target ? b.hits.findIndex((h) => h.key === target!.key) + 1 : 0;
        const hint = ` ELEMENT (${idx}/${b.hits.length}) · ↑/↓/←/→ or hover · Enter/Click pick · Esc cancel `;
        const hx = Math.max(rect.x, rect.x + rect.columns - hint.length - 1);
        text(frame, hx, rect.y, hint.slice(0, rect.columns), { fg: pal.overlay.warnFg, bg: pal.overlay.warnBg, bold: true }, rect);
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
          const box: Rect = w <= 2 && h <= 2 ? b.bodyRect : { x: x1, y: y1, columns: w, rows: h };
          b.onPickComplete(areaToDraft(box, b.hits, b.bodyRect));
          return true;
        }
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

    const keys = (key: Key, part: Part<Empty, Empty, OverlayProps>) =>
      handleOverlayKey(key, part.props.bridge, () => part.frame.redraw());

    const Surface = slot("surface", { focusable: true, keys, mouse, draw });
    return { Root, Surface };
  },
});

// ── Bottom toolbar ───────────────────────────────────────────────────────────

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
  id: "area" | "element" | "comments" | "quit";
  label: string;
  active: boolean;
  start: number;
  end: number;
}

function footerSpans(props: FooterProps, width: number): { left: string; spans: ButtonSpan[] } {
  const mode = props.bridge?.mode ?? null;
  const defs: Array<{ id: ButtonSpan["id"]; label: string; active: boolean }> = [
    { id: "area", label: " [c] Area ", active: mode === "area" },
    { id: "element", label: " [e] Element ", active: mode === "element" },
    { id: "comments", label: ` [m] Comments (${props.commentBadge}) `, active: props.commentsOpen },
    { id: "quit", label: " [q] Quit ", active: false },
  ];
  const buttonsWidth = defs.reduce((acc, d) => acc + d.label.length + 1, 0);
  let cursor = Math.max(0, width - buttonsWidth);
  const spans: ButtonSpan[] = [];
  for (const d of defs) {
    spans.push({ ...d, start: cursor, end: cursor + d.label.length });
    cursor += d.label.length + 1;
  }
  const modeHint =
    mode === "area"
      ? " · Drag area (or Enter = whole view)"
      : mode === "element"
        ? " · Click or ↑/↓ + Enter to pick element"
        : "";
  const leftBudget = Math.max(0, (spans[0]?.start ?? width) - 2);
  const left = `${props.title} · ${props.status}${modeHint}`.slice(0, leftBudget);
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
      const bar = getTuiPalette().bar;
      const barBg: StyleInput = { fg: bar.fg, bg: bar.bg };
      text(frame, rect.x, rect.y, " ".repeat(rect.columns), barBg, rect);
      const { left, spans } = footerSpans(props, rect.columns);
      if (left) {
        text(frame, rect.x, rect.y, left, { fg: bar.titleFg, bg: bar.bg, bold: true }, rect);
      }
      for (const s of spans) {
        const style: StyleInput = s.active
          ? { fg: bar.btnActiveFg, bg: bar.btnActiveBg, bold: true }
          : { fg: bar.btnFg, bg: bar.btnBg };
        text(frame, rect.x + s.start, rect.y, s.label, style, rect);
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

// ── Responsive 80% Master-Detail + Full-Thread Comments modal ────────────────

interface ThreadLine {
  text: string;
  style: StyleInput;
}

function buildThreadLines(c: CommentEntry, idx: number, width: number): ThreadLine[] {
  const m = getTuiPalette().modal;
  const out: ThreadLine[] = [];
  const statusTag = c.cleared ? "✓ Resolved" : c.replies.length > 0 ? "↩ Replied" : "• Pending";
  out.push({
    text: `#${idx + 1} · ${c.target}   [${statusTag}]`,
    style: { fg: m.border, bold: true, bg: m.bg },
  });
  out.push({ text: "", style: { bg: m.bg } });
  out.push({ text: "Comment", style: { fg: m.muted, bold: true, bg: m.bg } });
  for (const l of wrapPlain(c.text, width)) {
    out.push({ text: l, style: { fg: m.fg, bg: m.bg } });
  }
  if (c.replies.length === 0) {
    out.push({ text: "", style: { bg: m.bg } });
    out.push({ text: "Waiting for agent reply…", style: { fg: m.faint, italic: true, bg: m.bg } });
  } else {
    c.replies.forEach((r, ri) => {
      out.push({ text: "", style: { bg: m.bg } });
      out.push({
        text: `Agent Reply${c.replies.length > 1 ? ` ${ri + 1}` : ""}`,
        style: { fg: m.replyFg, bold: true, bg: m.bg },
      });
      for (const l of wrapPlain(r, width)) {
        out.push({ text: l, style: { fg: m.fg, bg: m.bg } });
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

function getSelectedCommentIdx(comments: CommentEntry[], session: ComponentRenderContext["session"]): number {
  if (comments.length === 0) return -1;
  const selId = String(session.getValue("/__wwSelectedComment") ?? "");
  const idx = comments.findIndex((c) => c.id === selId);
  return idx >= 0 ? idx : comments.length - 1;
}

export function handleCommentsKey(
  key: Key,
  comments: CommentEntry[],
  session: ComponentRenderContext["session"],
  redraw: () => void,
): boolean {
  if (!key.alone) return false;
  const detailOpen = Boolean(session.getValue("/__wwCommentDetailOpen"));
  if (key.name === "escape") {
    if (detailOpen) session.setValue("/__wwCommentDetailOpen", false);
    else session.setValue("/__wwCommentsOpen", false);
    redraw();
    return true;
  }
  if (key.name === "char" && (key.text === "m" || key.text === "q")) {
    session.setValue("/__wwCommentDetailOpen", false);
    session.setValue("/__wwCommentsOpen", false);
    redraw();
    return true;
  }
  if (detailOpen) {
    if (key.name === "down" || (key.name === "char" && key.text === "j")) {
      session.setValue("/__wwCommentDetailScroll", Number(session.getValue("/__wwCommentDetailScroll") ?? 0) + 1);
      redraw();
      return true;
    }
    if (key.name === "up" || (key.name === "char" && key.text === "k")) {
      session.setValue("/__wwCommentDetailScroll", Math.max(0, Number(session.getValue("/__wwCommentDetailScroll") ?? 0) - 1));
      redraw();
      return true;
    }
    if (key.name === "pagedown" || (key.name === "char" && key.text === " ")) {
      session.setValue("/__wwCommentDetailScroll", Number(session.getValue("/__wwCommentDetailScroll") ?? 0) + 12);
      redraw();
      return true;
    }
    if (key.name === "pageup") {
      session.setValue("/__wwCommentDetailScroll", Math.max(0, Number(session.getValue("/__wwCommentDetailScroll") ?? 0) - 12));
      redraw();
      return true;
    }
    return true;
  }
  if (comments.length > 0) {
    if (key.name === "down" || (key.name === "char" && key.text === "j")) {
      const idx = getSelectedCommentIdx(comments, session);
      session.setValue("/__wwSelectedComment", comments[(idx + 1) % comments.length].id);
      redraw();
      return true;
    }
    if (key.name === "up" || (key.name === "char" && key.text === "k")) {
      const idx = getSelectedCommentIdx(comments, session);
      session.setValue("/__wwSelectedComment", comments[(idx - 1 + comments.length) % comments.length].id);
      redraw();
      return true;
    }
    if (key.name === "enter") {
      session.setValue("/__wwCommentDetailScroll", 0);
      session.setValue("/__wwCommentDetailOpen", true);
      redraw();
      return true;
    }
  }
  return true;
}

const commentsModalPrimitive = definePrimitive<Empty, Empty, CommentsModalProps, CommentsModalParts>({
  name: "ww-comments-modal",
  state: () => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const computeRect = (viewport: Rect): Rect => {
      const maxW = Math.max(20, viewport.columns - 2);
      const maxH = Math.max(8, viewport.rows - 2);
      const w = Math.min(maxW, Math.max(Math.min(56, maxW), Math.floor(viewport.columns * 0.80)));
      const h = Math.min(maxH, Math.max(Math.min(14, maxH), Math.floor(viewport.rows * 0.80)));
      const x = viewport.x + Math.max(0, Math.floor((viewport.columns - w) / 2));
      const y = viewport.y + Math.max(0, Math.floor((viewport.rows - h) / 2));
      return { x, y, columns: w, rows: h };
    };

    const getSelectedIdx = getSelectedCommentIdx;

    const draw = (part: Part<Empty, Empty, CommentsModalProps>) => {
      const { comments, commentBadge, session } = part.props;
      const frame = part.frame;
      const m = getTuiPalette().modal;
      const modal = computeRect(part.rect);
      const bgStyle: StyleInput = { fg: m.fg, bg: m.bg };
      const blank = " ".repeat(modal.columns);
      for (let r = 0; r < modal.rows; r++) {
        text(frame, modal.x, modal.y + r, blank, bgStyle, modal);
      }

      const detailOpen = Boolean(session.getValue("/__wwCommentDetailOpen"));
      const selIdx = getSelectedIdx(comments, session);
      const title =
        detailOpen && selIdx >= 0
          ? `Comments (${commentBadge}) · Thread #${selIdx + 1} · Full View`
          : `Comments (${commentBadge}) · Master–Detail Preview`;

      const boxInner = drawBox(frame.cells, modal, {
        border: "rounded",
        style: frame.styles.style({ fg: m.border, bg: m.bg }),
        title,
        titleStyle: frame.styles.style({ fg: m.fg, bg: m.bg, bold: true }),
      });
      const inner = inset(boxInner, [0, 1]);
      if (inner.rows < 4 || inner.columns < 20) return;

      const contentH = inner.rows - 2;
      const sepY = inner.y + contentH;
      const hintY = sepY + 1;

      if (comments.length === 0) {
        text(
          frame,
          inner.x,
          inner.y + 1,
          "No comments yet. Press c (drag area) or e (pick element) to leave a comment.",
          { fg: m.muted, bg: m.bg },
          inner,
        );
      } else if (detailOpen && selIdx >= 0) {
        const c = comments[selIdx];
        const lines = buildThreadLines(c, selIdx, inner.columns);
        const bodyRows = Math.max(1, contentH - 1);
        const maxScroll = Math.max(0, lines.length - bodyRows);
        const scroll = Math.max(0, Math.min(maxScroll, Number(session.getValue("/__wwCommentDetailScroll") ?? 0)));
        const endLine = Math.min(lines.length, scroll + bodyRows);
        const hdr = `FULL THREAD  (${scroll + 1}–${endLine} of ${lines.length} lines)`;
        text(frame, inner.x, inner.y, hdr.slice(0, inner.columns), { fg: m.muted, bold: true, bg: m.bg }, inner);
        for (let i = 0; i < bodyRows; i++) {
          const ln = lines[scroll + i];
          if (!ln) break;
          text(frame, inner.x, inner.y + 1 + i, ln.text.slice(0, inner.columns), ln.style, inner);
        }
      } else {
        const listW = Math.max(26, Math.min(50, Math.floor(inner.columns * 0.38)));
        const divX = inner.x + listW + 1;
        const prevX = divX + 2;
        const prevW = Math.max(16, inner.x + inner.columns - prevX);

        const listClip: Rect = { x: inner.x, y: inner.y, columns: listW, rows: contentH };
        text(frame, inner.x, inner.y, `THREADS (${comments.length})`, { fg: m.muted, bold: true, bg: m.bg }, listClip);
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
            ? { fg: m.selFg, bg: m.selBg, bold: true }
            : c.cleared
              ? { fg: m.faint, bg: m.bg }
              : { fg: m.fg, bg: m.bg };
          text(frame, inner.x, inner.y + 1 + r, rowText, style, listClip);
        }

        for (let r = 0; r < contentH; r++) {
          text(frame, divX, inner.y + r, "│", { fg: m.div, bg: m.bg }, inner);
        }

        if (selIdx >= 0) {
          const prevClip: Rect = { x: prevX, y: inner.y, columns: prevW, rows: contentH };
          text(frame, prevX, inner.y, "PREVIEW (Enter to open full thread)", { fg: m.muted, bold: true, bg: m.bg }, prevClip);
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
              { fg: m.border, bold: true, bg: m.bg },
              prevClip,
            );
          }
        }
      }

      text(frame, inner.x, sepY, "─".repeat(inner.columns), { fg: m.div, bg: m.bg }, inner);
      const hint = detailOpen
        ? "↑/↓ or j/k: Scroll   PgUp/PgDn: Page   Esc: Back to list"
        : "↑/↓ or j/k: Select   Enter / Double-click: Open full thread   Esc: Close";
      text(frame, inner.x, hintY, hint.slice(0, inner.columns), { fg: m.muted, bg: m.bg }, inner);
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
          session.setValue("/__wwCommentDetailScroll", 0);
          session.setValue("/__wwCommentDetailOpen", true);
          part.frame.redraw();
        }
        return true;
      }
      return false;
    };

    const keys = (key: Key, part: Part<Empty, Empty, CommentsModalProps>) =>
      handleCommentsKey(key, part.props.comments, part.props.session, () => part.frame.redraw());

    const Surface = slot("surface", { focusable: true, keys, mouse, draw });
    return { Root, Surface };
  },
});

// ── Variable Hover Tooltip (reuses Plot tooltip card style) ──────────────────

interface VarHoverState {
  mathHits: RenderedMathHit[];
  glossary: Glossary;
  glossarySpec: unknown;
  hover: { x: number; y: number; entry: GlossaryEntry } | null;
  lastScrollIdx: number;
}

const varHoverStates = new WeakMap<object, VarHoverState>();

function getVarHoverState(session: object): VarHoverState {
  let st = varHoverStates.get(session);
  if (!st) {
    st = { mathHits: [], glossary: new Map(), glossarySpec: null, hover: null, lastScrollIdx: 0 };
    varHoverStates.set(session, st);
  }
  return st;
}

function buildGlossaryFromNode(node: ComponentRenderContext["node"] | undefined): Glossary {
  if (!node) return new Map();
  const elements: Record<string, UIElement> = {};
  const walk = (n: ComponentRenderContext["node"]) => {
    elements[n.key] = { type: n.type, props: (n.props || {}) as Record<string, unknown>, children: n.children.map((c) => c.key) };
    for (const c of n.children) walk(c);
  };
  walk(node);
  return buildGlossaryFromSpec({ root: node.key, elements });
}

function findHoveredVar(st: VarHoverState, mx: number, my: number): GlossaryEntry | null {
  if (st.glossary.size === 0 || st.mathHits.length === 0) return null;
  for (let i = st.mathHits.length - 1; i >= 0; i--) {
    const h = st.mathHits[i];
    const r = h.rect;
    if (mx < r.x || mx >= r.x + r.columns || my < r.y || my >= r.y + r.rows) continue;
    const nx = (mx + 0.5 - r.x) / Math.max(1, r.columns);
    const ny = (my + 0.5 - r.y) / Math.max(1, r.rows);
    const padX = r.columns <= 4 ? 0.25 : 0.04;
    const padY = r.rows <= 1 ? 0.5 : 0.14;
    const hit = hitTestSvgSymbols(h.symbols, st.glossary, nx, ny, padX, padY);
    if (hit) return hit;
    if (r.rows === 1) {
      const whole = lookupGlossary(normalizeSymbolKey(h.rawLatex), st.glossary);
      if (whole) return whole;
    }
  }
  return null;
}

function drawVarTooltip(frame: Frame, bounds: Rect, hov: { x: number; y: number; entry: GlossaryEntry }): void {
  const pal = getTuiPalette();
  const tip = pal.tooltip;
  const accent = pal.accentFg;
  const maxBodyW = Math.min(54, Math.max(20, bounds.columns - 6));
  const descLines = wrapPlain(hov.entry.desc, maxBodyW - 3).slice(0, 4);
  const head = `● ${hov.entry.sym}`;
  const cardLines = [head, ...descLines];
  const tipW = Math.min(maxBodyW, Math.max(...cardLines.map((l) => l.length)) + 3);
  const tipH = cardLines.length;
  const tipX =
    hov.x + 2 + tipW <= bounds.x + bounds.columns
      ? hov.x + 2
      : Math.max(bounds.x, hov.x - tipW - 1);
  const tipY =
    hov.y - tipH >= bounds.y
      ? hov.y - tipH
      : Math.min(bounds.y + bounds.rows - tipH, hov.y + 1);
  cardLines.forEach((ln, li) => {
    const yRow = tipY + li;
    if (yRow < bounds.y || yRow >= bounds.y + bounds.rows) return;
    const body = ln.length > tipW - 3 ? `${ln.slice(0, tipW - 4)}…` : ln;
    const padded = ` ${body}`.padEnd(tipW - 1, " ");
    text(frame, tipX, yRow, "┃", { fg: accent, bg: tip.bg, bold: true }, bounds);
    text(
      frame,
      tipX + 1,
      yRow,
      padded,
      li === 0 ? { fg: accent, bg: tip.bg, bold: true } : { fg: tip.fg, bg: tip.bg },
      bounds,
    );
  });
}

interface VarHoverProps extends RootProps {
  hoverState: VarHoverState;
}

interface VarHoverParts {
  readonly Root: RootFunction<Empty, Empty, VarHoverProps>;
  readonly Surface: PartFunction<Empty, Empty, VarHoverProps>;
}

const varHoverPrimitive = definePrimitive<Empty, Empty, VarHoverProps, VarHoverParts>({
  name: "ww-var-hover",
  state: () => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const draw = () => {};
    const mouse = (key: Key, part: Part<Empty, Empty, VarHoverProps>) => {
      const m = key.mouse;
      if (!m || m.action !== "move") return false;
      const st = part.props.hoverState;
      const entry = findHoveredVar(st, m.x, m.y);
      if (entry) {
        const prev = st.hover;
        if (!prev || prev.x !== m.x || prev.y !== m.y || prev.entry.sym !== entry.sym) {
          st.hover = { x: m.x, y: m.y, entry };
          return true;
        }
        return false;
      }
      if (st.hover) {
        st.hover = null;
        return true;
      }
      return false;
    };
    const Surface = slot("surface", { focusable: false, mouse, draw });
    return { Root, Surface };
  },
});

// ── ChromeHost (scroll viewport + comment markers + footer + overlays) ───────

const NON_SPLITTABLE = new Set(["Figure", "Plot", "FlowGraph", "Equation", "Tabs", "Grid"]);

export const ChromeHost = (ctx: ComponentRenderContext) => {
  const [body, ...overlays] = ctx.node.children;
  const props = ctx.node.props as Record<string, unknown>;
  const bridge = getBridge(ctx.session);
  const vhState = getVarHoverState(ctx.session);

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
  vhState.mathHits = [];
  if (vhState.glossarySpec !== ctx.session.spec) {
    vhState.glossary = buildGlossaryFromNode(body);
    vhState.glossarySpec = ctx.session.spec;
  }

  // Passive bottom-layer hover listener: receives mouse-move only after Plot/FlowGraph/Footer/Overlay.
  if (!bridge?.mode && !Boolean(ctx.session.getValue("/__wwCommentsOpen"))) {
    varHoverPrimitive.Root(ctx.frame, { id: "__ww_var_hover", hoverState: vhState }, (root) => {
      varHoverPrimitive.Surface(root, bodyRect);
    });
  } else {
    vhState.hover = null;
  }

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
    comp({ ...ctx, node, rect, renderNode: trackingRender });
  };

  let scrollLabel = "";
  let curScrollIdx = 0;
  setActiveMathHitSink((hit) => vhState.mathHits.push(hit));
  try {
  if (body) {
    const rootNode =
      body.type === "Stack" && body.children.length === 1 && body.children[0]?.type === "Stack"
        ? body.children[0]
        : body;
    const bp = (rootNode.props || {}) as Record<string, unknown>;
    const isVertStack = rootNode.type === "Stack" && bp.direction !== "horizontal" && rootNode.children.length > 2;

    // Short-circuit overflow check instead of measuring all children on every frame!
    let overflows = false;
    if (isVertStack) {
      let sum = 0;
      for (const ch of rootNode.children) {
        sum += estimateNodeRows(ch, bodyRect.columns, ctx.session);
        if (sum > bodyRect.rows) {
          overflows = true;
          break;
        }
      }
    }

    if (overflows) {
      const hasPinnedHeader = rootNode.children[0]?.type === "Header";
      let yCur = bodyRect.y;
      if (hasPinnedHeader) {
        const hh = Math.min(
          estimateNodeRows(rootNode.children[0], bodyRect.columns, ctx.session),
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
      for (let i = scrollIdx; i < items.length && yCur < avail; i++) {
        const ch = items[i];
        const rem = avail - yCur;
        const est = estimateNodeRows(ch, bodyRect.columns, ctx.session);
        if (i > scrollIdx && est > rem && (NON_SPLITTABLE.has(ch.type) || rem < 6)) {
          if (rem >= 3) {
            const np = (ch.props || {}) as Record<string, unknown>;
            const nextTitle =
              typeof np.title === "string" && np.title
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
  } finally {
    setActiveMathHitSink(null);
  }
  if (curScrollIdx !== vhState.lastScrollIdx) {
    vhState.lastScrollIdx = curScrollIdx;
    vhState.hover = null;
  }
  if (vhState.hover && !bridge?.mode && !Boolean(ctx.session.getValue("/__wwCommentsOpen"))) {
    drawVarTooltip(ctx.frame, bodyRect, vhState.hover);
  }

  // Draw thatched bounding boxes + numbered badges pinned to live scrolled content rects
  if (bridge && bridge.comments.length > 0) {
    bridge.comments.forEach((c, idx) => {
      if (c.cleared) return;
      if (c.anchorKeys && c.anchorKeys.length > 0) {
        const keySet = new Set(c.anchorKeys);
        const matched = bridge.hits.filter((h) => keySet.has(h.key));
        if (matched.length === 0) return;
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

  if (bridge && bridge.draft) {
    const r = regionToRect(bridge.draft.region, bodyRect);
    drawRegionBox(ctx.frame, r, bodyRect, { border: "heavy", hatch: false, badge: "draft" });
  }

  if (bridge && bridge.mode) {
    overlayPrimitive.Root(ctx.frame, { id: "__ww_overlay", bridge }, (root) => {
      overlayPrimitive.Surface(root, bodyRect);
    });
  }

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

  for (const overlay of overlays) {
    ctx.renderNode(overlay, { x: 0, y: 0, columns: 0, rows: 0 });
  }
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

  elements[`${prefix}composer_meta`] = {
    type: "Text",
    props: { content: meta.draftLabel || "Whole canvas", tone: "primary", size: 1 },
    children: [],
  };
  elements[`${prefix}composer_input`] = {
    type: "Textarea",
    props: {
      placeholder: "Write a comment for the agent… (Enter to send, Esc to cancel)",
      value: { $bindState: "/__wwCommentText" },
      submitShortcut: "enter",
      size: 5,
    },
    on: { submit: { action: "wwSendComment" } },
    children: [],
  };
  elements[`${prefix}composer_cancel`] = {
    type: "Button",
    props: { label: "Cancel", size: 12 },
    on: { press: { action: "wwCancelComposer" } },
    children: [],
  };
  elements[`${prefix}composer_send`] = {
    type: "Button",
    props: { label: "Send", tone: "primary", size: 10 },
    on: { press: { action: "wwSendComment" } },
    children: [],
  };
  elements[`${prefix}composer_actions`] = {
    type: "Stack",
    props: { direction: "horizontal", gap: 1, size: 1 },
    children: [`${prefix}composer_cancel`, `${prefix}composer_send`],
  };
  elements[`${prefix}composer_dialog`] = {
    type: "Dialog",
    props: {
      open: { $bindState: "/__wwComposerOpen" },
      title: "Comment to agent",
      dismissible: true,
      width: 68,
      height: 12,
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
