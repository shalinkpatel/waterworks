import { createRequire } from "node:module";
import { createImage, type Image } from "tui";

const requireEngine = createRequire(import.meta.url);

interface MathConverter {
  adaptor: { outerHTML: (node: unknown) => string };
  input: { reset: () => void };
  document: { convert: (latex: string, opts: { display: boolean }) => unknown };
}

let converter: MathConverter | undefined;
let resvgMod: typeof import("@resvg/resvg-js") | undefined;

function getConverter(): MathConverter {
  if (converter) return converter;
  const { liteAdaptor } = requireEngine("mathjax-full/js/adaptors/liteAdaptor.js");
  const { RegisterHTMLHandler } = requireEngine("mathjax-full/js/handlers/html.js");
  const { TeX } = requireEngine("mathjax-full/js/input/tex.js");
  const { AllPackages } = requireEngine("mathjax-full/js/input/tex/AllPackages.js");
  const { mathjax } = requireEngine("mathjax-full/js/mathjax.js");
  const { SVG } = requireEngine("mathjax-full/js/output/svg.js");
  const { SafeHandler } = requireEngine("mathjax-full/js/ui/safe/SafeHandler.js");

  const adaptor = liteAdaptor({ cjkCharWidth: 1, unknownCharWidth: 0.6, unknownCharHeight: 0.8 });
  SafeHandler(RegisterHTMLHandler(adaptor));
  const disabled = new Set(["html", "noerrors", "noundefined"]);
  const packages = (AllPackages as string[]).filter((name) => !disabled.has(name));
  const input = new TeX({ packages, maxBuffer: 20_000, maxMacros: 1_000, tags: "none" });
  const output = new SVG({ fontCache: "none", mtextInheritFont: true, unknownFamily: "serif" });
  const document = mathjax.document("", {
    InputJax: input,
    OutputJax: output,
    safeOptions: { allow: { URLs: "none", classes: "safe", cssIDs: "safe", styles: "none" } },
  });
  converter = { adaptor, input, document };
  return converter;
}

function getResvg(): typeof import("@resvg/resvg-js") {
  return (resvgMod ??= requireEngine("@resvg/resvg-js"));
}

export interface MathRaster {
  image: Image;
  widthEx: number;
  heightEx: number;
}

const imageCache = new Map<string, MathRaster | null>();
const MAX_CACHE = 128;

function cacheSet(key: string, value: MathRaster | null): void {
  if (imageCache.size >= MAX_CACHE && !imageCache.has(key)) {
    const oldest = imageCache.keys().next().value;
    if (oldest !== undefined) imageCache.delete(oldest);
  }
  imageCache.set(key, value);
}

function parseEx(svg: string, attr: "width" | "height"): number {
  const m = new RegExp(`\\b${attr}="([0-9.]+)ex"`).exec(svg);
  const val = m ? Number(m[1]) : NaN;
  return Number.isFinite(val) && val > 0 ? val : 0;
}

function normalizeInlineViewBox(svg: string, widthEx: number, heightEx: number, minHeightEx: number): { svg: string; widthEx: number; heightEx: number } {
  if (heightEx >= minHeightEx) return { svg, widthEx, heightEx };
  const vb = /\bviewBox="([^"]+)"/.exec(svg);
  if (!vb) return { svg, widthEx, heightEx };
  const parts = vb[1].trim().split(/\s+/).map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return { svg, widthEx, heightEx };
  const [vx, vy, vw, vh] = parts;
  const newVh = vh * (minHeightEx / heightEx);
  const padY = (newVh - vh) / 2;
  const patched = svg
    .replace(/\bviewBox="[^"]+"/, `viewBox="${vx} ${(vy - padY).toFixed(1)} ${vw} ${newVh.toFixed(1)}"`)
    .replace(/\bheight="[0-9.]+ex"/, `height="${minHeightEx.toFixed(3)}ex"`);
  return { svg: patched, widthEx, heightEx: minHeightEx };
}

function padDisplayViewBox(svg: string, widthEx: number, heightEx: number): { svg: string; widthEx: number; heightEx: number } {
  const vb = /\bviewBox="([^"]+)"/.exec(svg);
  if (!vb) return { svg, widthEx, heightEx };
  const parts = vb[1].trim().split(/\s+/).map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return { svg, widthEx, heightEx };
  const [vx, vy, vw, vh] = parts;
  const padY = vh * 0.22;
  const padX = vw * 0.03;
  const newVh = vh + padY * 2;
  const newVw = vw + padX * 2;
  const scaleY = newVh / vh;
  const scaleX = newVw / vw;
  const patched = svg
    .replace(/\bviewBox="[^"]+"/, `viewBox="${(vx - padX).toFixed(1)} ${(vy - padY).toFixed(1)} ${newVw.toFixed(1)} ${newVh.toFixed(1)}"`)
    .replace(/\bwidth="[0-9.]+ex"/, `width="${(widthEx * scaleX).toFixed(3)}ex"`)
    .replace(/\bheight="[0-9.]+ex"/, `height="${(heightEx * scaleY).toFixed(3)}ex"`);
  return { svg: patched, widthEx: widthEx * scaleX, heightEx: heightEx * scaleY };
}

/**
 * Renders LaTeX to a Kitty-graphics-ready `tui` Image via MathJax SVG + resvg (same pipeline as pi-math).
 */
export function renderMathImage(
  latex: string,
  opts: { display?: boolean; color?: string; maxWidthPx?: number } = {},
): MathRaster | null {
  const trimmed = latex.trim();
  if (!trimmed) return null;
  const display = opts.display ?? true;
  const color = opts.color ?? "#0f766e";
  const maxWidthPx = Math.max(120, Math.min(1600, Math.round(opts.maxWidthPx ?? 720)));
  const key = `${display ? 1 : 0}\0${color}\0${maxWidthPx}\0${trimmed}`;
  if (imageCache.has(key)) return imageCache.get(key) ?? null;

  try {
    const { adaptor, input, document } = getConverter();
    input.reset();
    const node = document.convert(trimmed, { display });
    const html = adaptor.outerHTML(node);
    const match = /<svg\b[\s\S]*?<\/svg>/.exec(html);
    if (!match || match[0].includes('data-mml-node="merror"')) {
      cacheSet(key, null);
      return null;
    }
    const rawSvg = match[0].replace(/currentColor/g, color);
    const rawWidthEx = parseEx(rawSvg, "width") || 12;
    const rawHeightEx = parseEx(rawSvg, "height") || 3;
    // Pad inline SVG viewBox to a uniform minimum ex-height so short symbols (\lambda, Q_w, h)
    // don't zoom up to fill the full terminal row height; add breathing room around display equations.
    const normalized = display
      ? padDisplayViewBox(rawSvg, rawWidthEx, rawHeightEx)
      : normalizeInlineViewBox(rawSvg, rawWidthEx, rawHeightEx, 3.0);
    const { svg, widthEx, heightEx } = normalized;
    const { Resvg } = getResvg();
    const resvg = new Resvg(svg, {
      fitTo: { mode: "width", value: Math.min(maxWidthPx, Math.max(24, Math.round(widthEx * 24))) },
      font: { loadSystemFonts: false },
    });
    const rendered = resvg.render();
    const pixels = new Uint8Array(rendered.pixels.buffer, rendered.pixels.byteOffset, rendered.pixels.byteLength);
    const raster: MathRaster = {
      image: createImage(pixels, rendered.width, rendered.height),
      widthEx,
      heightEx,
    };
    cacheSet(key, raster);
    return raster;
  } catch {
    cacheSet(key, null);
    return null;
  }
}

export interface SvgRaster {
  image: Image;
  widthPx: number;
  heightPx: number;
  aspect: number;
}

const svgCache = new Map<string, SvgRaster | null>();
const MAX_SVG_CACHE = 64;

const TUI_SVG_VARS: Record<string, string> = {
  "--bg": "#0f1115",
  "--surface": "#171b22",
  "--surface-2": "#1f2530",
  "--card": "#171b22",
  "--viz-bg": "#13171f",
  "--border": "#2e3748",
  "--code-bd": "#333d50",
  "--ink": "#e6edf3",
  "--text": "#e6edf3",
  "--muted": "#9aa7b8",
  "--accent": "#60a5fa",
  "--accent-soft": "#172554",
  "--accent-bd": "#1e3a8a",
  "--green": "#2dd4bf",
  "--green-soft": "#0f292a",
  "--green-bd": "#115e59",
  "--green-ink": "#99f6e4",
  "--red": "#f87171",
  "--red-soft": "#3b1219",
  "--amber": "#fbbf24",
  "--amber-soft": "#2e2008",
  "--amber-bg": "#2e2008",
  "--amber-bd": "#78350f",
  "--amber-ink": "#fde68a",
  "--purple": "#c4b5fd",
  "--purple-soft": "#231645",
  "--purple-bd": "#4c1d95",
  "--purple-ink": "#ddd6fe",
  "--svg-panel": "#191f2a",
  "--svg-card": "#12161f",
  "--svg-border": "#2e3748",
  "--svg-grid": "#222938",
  "--svg-axis": "#64748b",
  "--svg-ink": "#f1f5f9",
  "--svg-sub": "#cbd5e1",
  "--svg-muted": "#94a3b8",
  "--svg-faint": "#64748b",
  "--svg-badge": "#1f2633",
  "--svg-zero": "#475569",
  "--blue": "#60a5fa",
  "--blue-bg": "#172554",
  "--blue-fill": "#1e3a8a",
  "--blue-ink": "#bfdbfe",
  "--blue-bd": "#2563eb",
  "--violet": "#a78bfa",
  "--violet-bg": "#261649",
  "--violet-fill": "#3b1d70",
  "--violet-ink": "#ddd6fe",
  "--violet-bd": "#7c3aed",
  "--teal": "#2dd4bf",
  "--teal-bg": "#0f292a",
  "--teal-fill": "#134e4a",
  "--teal-ink": "#99f6e4",
  "--teal-bd": "#0d9488",
  "--danger": "#f87171",
  "--danger-bg": "#3b1219",
  "--danger-bd": "#b91c1c",
  "--good": "#2dd4bf",
  "--warn": "#fbbf24",
  "--bad": "#f87171",
  "--solo-bg": "#262e3d",
  "--solo-bd": "#475569",
  "--dot-ring": "#12161f",
  "--pill-node-A": "#1d4ed8",
  "--pill-node-T": "#0f766e",
};

/**
 * Rasterizes an arbitrary self-contained SVG string into a Kitty-graphics `tui` Image via resvg.
 * Resolves CSS custom properties (`var(--...)`) to a dark-terminal palette and honors `.mono` text.
 */
export function renderSvgImage(
  rawSvg: string,
  opts: { maxWidthPx?: number } = {},
): SvgRaster | null {
  const m = /<svg\b[\s\S]*<\/svg>/i.exec(rawSvg);
  if (!m) return null;
  const maxWidthPx = Math.max(160, Math.min(1800, Math.round(opts.maxWidthPx ?? 1100)));
  let svg = m[0]
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/var\((--[a-z0-9-]+)(?:,\s*([^)]+))?\)/gi, (_, name: string, fb?: string) => TUI_SVG_VARS[name] ?? fb ?? "#94a3b8")
    .replace(/class="mono"/g, 'font-family="DejaVu Sans Mono, monospace"');
  if (!/xmlns=/.test(svg.slice(0, 200))) {
    svg = svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  const vb = /\bviewBox="([^"]+)"/.exec(svg);
  if (vb) {
    const p = vb[1].trim().split(/\s+/).map(Number);
    if (p.length === 4 && p.every(Number.isFinite)) {
      svg = svg.replace(/(<svg\b[^>]*>)/i, `$1<rect x="${p[0]}" y="${p[1]}" width="${p[2]}" height="${p[3]}" rx="8" fill="#171a21"/>`);
    }
  }
  const key = `${maxWidthPx}\0${svg}`;
  if (svgCache.has(key)) return svgCache.get(key) ?? null;

  try {
    const { Resvg } = getResvg();
    const resvg = new Resvg(svg, {
      fitTo: { mode: "width", value: maxWidthPx },
      font: { loadSystemFonts: true, defaultFontFamily: "DejaVu Sans" },
    });
    const rendered = resvg.render();
    const pixels = new Uint8Array(rendered.pixels.buffer, rendered.pixels.byteOffset, rendered.pixels.byteLength);
    const raster: SvgRaster = {
      image: createImage(pixels, rendered.width, rendered.height),
      widthPx: rendered.width,
      heightPx: rendered.height,
      aspect: rendered.width / Math.max(1, rendered.height),
    };
    if (svgCache.size >= MAX_SVG_CACHE) {
      const oldest = svgCache.keys().next().value;
      if (oldest !== undefined) svgCache.delete(oldest);
    }
    svgCache.set(key, raster);
    return raster;
  } catch {
    if (svgCache.size < MAX_SVG_CACHE) svgCache.set(key, null);
    return null;
  }
}
