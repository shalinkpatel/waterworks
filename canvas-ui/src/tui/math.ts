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
