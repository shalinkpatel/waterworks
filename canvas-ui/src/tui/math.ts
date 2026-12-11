import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { createImage, drawImage, type Frame, type Image, type Rect } from "tui";
import { extractSvgMathSymbols, type SvgMathSymbol } from "../glossary";
import { getTuiPalette } from "./theme";

const requireEngine = createRequire(import.meta.url);

// When true (Kitty PNG mode), skip retaining 20-30MB uncompressed RGBA buffers in JS caches.
let preferKittyPng = false;
export function setPreferKittyPng(enabled: boolean): void {
  preferKittyPng = enabled;
}

const FONT_SEARCH_DIRS = ["/usr/share/fonts/truetype/dejavu", "/usr/share/fonts/dejavu", "/usr/share/fonts"];
let cachedFontFiles: string[] | null = null;
function getDejaVuFontFiles(): string[] {
  if (cachedFontFiles !== null) return cachedFontFiles;
  for (const dir of FONT_SEARCH_DIRS) {
    try {
      const files = readdirSync(dir)
        .filter((f) => /dejavu.*sans.*\.ttf$/i.test(f))
        .map((f) => `${dir}/${f}`);
      if (files.length > 0) {
        cachedFontFiles = files;
        return files;
      }
    } catch {}
  }
  cachedFontFiles = [];
  return cachedFontFiles;
}

function makeTuiImage(rendered: { pixels: Buffer; width: number; height: number }): { image: Image; pixelBytes: number } {
  if (preferKittyPng) {
    // Kitty f=100 transmits `png` and sets `img.sent = true`, never reading `image.pixels`.
    return { image: createImage(new Uint8Array(4), rendered.width, rendered.height), pixelBytes: 0 };
  }
  const pixels = new Uint8Array(rendered.pixels.buffer, rendered.pixels.byteOffset, rendered.pixels.byteLength);
  return { image: createImage(pixels, rendered.width, rendered.height), pixelBytes: pixels.byteLength };
}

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
  const packages = [
    "base", "ams", "newcommand", "boldsymbol", "mathtools", "textmacros",
    "color", "braket", "cancel", "cases", "empheq", "extpfeil",
    "unicode", "upgreek", "bbox", "enclose",
  ];
  requireEngine("mathjax-full/js/input/tex/base/BaseConfiguration.js");
  requireEngine("mathjax-full/js/input/tex/ams/AmsConfiguration.js");
  requireEngine("mathjax-full/js/input/tex/newcommand/NewcommandConfiguration.js");
  requireEngine("mathjax-full/js/input/tex/boldsymbol/BoldsymbolConfiguration.js");
  requireEngine("mathjax-full/js/input/tex/mathtools/MathtoolsConfiguration.js");
  requireEngine("mathjax-full/js/input/tex/textmacros/TextMacrosConfiguration.js");
  requireEngine("mathjax-full/js/input/tex/color/ColorConfiguration.js");
  requireEngine("mathjax-full/js/input/tex/braket/BraketConfiguration.js");
  requireEngine("mathjax-full/js/input/tex/cancel/CancelConfiguration.js");
  requireEngine("mathjax-full/js/input/tex/cases/CasesConfiguration.js");
  requireEngine("mathjax-full/js/input/tex/empheq/EmpheqConfiguration.js");
  requireEngine("mathjax-full/js/input/tex/extpfeil/ExtpfeilConfiguration.js");
  requireEngine("mathjax-full/js/input/tex/unicode/UnicodeConfiguration.js");
  requireEngine("mathjax-full/js/input/tex/upgreek/UpgreekConfiguration.js");
  requireEngine("mathjax-full/js/input/tex/bbox/BboxConfiguration.js");
  requireEngine("mathjax-full/js/input/tex/enclose/EncloseConfiguration.js");
  const { mathjax } = requireEngine("mathjax-full/js/mathjax.js");
  const { SVG } = requireEngine("mathjax-full/js/output/svg.js");
  const { SafeHandler } = requireEngine("mathjax-full/js/ui/safe/SafeHandler.js");

  const adaptor = liteAdaptor({ cjkCharWidth: 1, unknownCharWidth: 0.6, unknownCharHeight: 0.8 });
  SafeHandler(RegisterHTMLHandler(adaptor));
  const input = new TeX({ packages, maxBuffer: 20_000, maxMacros: 1_000, tags: "none" });
  const output = new SVG({ fontCache: "none", mtextInheritFont: false, unknownFamily: "serif" });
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
  png: Uint8Array;
  widthEx: number;
  heightEx: number;
  symbols: SvgMathSymbol[];
}

export interface RenderedMathHit {
  rect: Rect;
  symbols: SvgMathSymbol[];
  rawLatex: string;
}

let activeMathHitSink: ((hit: RenderedMathHit) => void) | null = null;

export function setActiveMathHitSink(sink: ((hit: RenderedMathHit) => void) | null): void {
  activeMathHitSink = sink;
}

export function recordMathHit(rect: Rect, raster: MathRaster, rawLatex: string): void {
  if (activeMathHitSink && rect.columns > 0 && rect.rows > 0) {
    activeMathHitSink({ rect, symbols: raster.symbols, rawLatex });
  }
}

const imageCache = new Map<string, MathRaster | null>();
const MAX_CACHE = 2048;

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

export const DISPLAY_MATH_EX_PER_ROW = 1.65;

/** Pads a display SVG viewBox symmetrically to an exact target heightEx so every display equation renders at the exact same font size (constant ex/row). */
function padDisplayViewBox(svg: string, widthEx: number, heightEx: number, exPerRow = DISPLAY_MATH_EX_PER_ROW): { svg: string; widthEx: number; heightEx: number } {
  const vb = /\bviewBox="([^"]+)"/.exec(svg);
  if (!vb) return { svg, widthEx, heightEx };
  const parts = vb[1].trim().split(/\s+/).map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return { svg, widthEx, heightEx };
  const [vx, vy, vw, vh] = parts;
  const rows = Math.max(1, Math.ceil((heightEx + 0.3) / exPerRow));
  const targetHeightEx = rows * exPerRow;
  const newVh = vh * (targetHeightEx / Math.max(0.1, heightEx));
  const padY = (newVh - vh) / 2;
  const padX = vw * 0.015;
  const newVw = vw + padX * 2;
  const scaleX = newVw / vw;
  const patched = svg
    .replace(/\bviewBox="[^"]+"/, `viewBox="${(vx - padX).toFixed(1)} ${(vy - padY).toFixed(1)} ${newVw.toFixed(1)} ${newVh.toFixed(1)}"`)
    .replace(/\bwidth="[0-9.]+ex"/, `width="${(widthEx * scaleX).toFixed(3)}ex"`)
    .replace(/\bheight="[0-9.]+ex"/, `height="${targetHeightEx.toFixed(3)}ex"`);
  return { svg: patched, widthEx: widthEx * scaleX, heightEx: targetHeightEx };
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
  const color = opts.color ?? getTuiPalette().mathColor;
  const maxWidthPx = Math.max(160, Math.min(5500, Math.round(opts.maxWidthPx ?? 3000)));
  const key = `${display ? 1 : 0}\0${color}\0${maxWidthPx}\0${trimmed}`;
  if (imageCache.has(key)) {
    const hit = imageCache.get(key) ?? null;
    imageCache.delete(key);
    imageCache.set(key, hit);
    return hit;
  }

  try {
    const { adaptor, input, document } = getConverter();
    input.reset();
    const node = document.convert(trimmed, { display });
    const html = adaptor.outerHTML(node);
    // Greedy match so nested stretchy <svg>s (\underbrace, \xrightarrow) never truncate early.
    const match = /<svg\b[\s\S]*<\/svg>/.exec(html);
    if (!match || match[0].includes('data-mml-node="merror"')) {
      cacheSet(key, null);
      return null;
    }
    const rawSvg = match[0].replace(/currentColor/g, color);
    const rawWidthEx = parseEx(rawSvg, "width") || 12;
    const rawHeightEx = parseEx(rawSvg, "height") || 3;
    // Pad inline SVG viewBox to 2.15ex so short symbols match terminal x-height without shrinking glyphs;
    // add gentle breathing room around display equations.
    const normalized = display
      ? padDisplayViewBox(rawSvg, rawWidthEx, rawHeightEx)
      : normalizeInlineViewBox(rawSvg, rawWidthEx, rawHeightEx, 2.15);
    const { svg, widthEx, heightEx } = normalized;
    const { Resvg } = getResvg();
    const resvg = new Resvg(svg, {
      fitTo: { mode: "width", value: Math.min(maxWidthPx, Math.max(64, Math.round(widthEx * 105))) },
      font: { loadSystemFonts: false },
    });
    const rendered = resvg.render();
    const { image } = makeTuiImage(rendered);
    const png = new Uint8Array(rendered.asPng());
    const raster: MathRaster = {
      image,
      png,
      widthEx,
      heightEx,
      symbols: extractSvgMathSymbols(svg),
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
  png: Uint8Array;
  widthPx: number;
  heightPx: number;
  aspect: number;
}

const svgCache = new Map<string, { raster: SvgRaster | null; bytes: number }>();
const MAX_SVG_CACHE = 128;
const MAX_SVG_CACHE_BYTES = 256 * 1024 * 1024;
const MAX_SVG_HEIGHT_PX = 5200;
let svgCacheBytes = 0;

/**
 * Rasterizes an arbitrary self-contained SVG string into a transparent-background Kitty-graphics `tui` Image via resvg.
 */
export function renderSvgImage(
  rawSvg: string,
  opts: { maxWidthPx?: number } = {},
): SvgRaster | null {
  const pal = getTuiPalette();
  const maxWidthPx = Math.max(320, Math.min(5200, Math.round(opts.maxWidthPx ?? 3750)));
  // Check cache BEFORE running regexes over large SVG strings.
  const key = `${pal.mode}\0${maxWidthPx}\0${rawSvg}`;
  const cached = svgCache.get(key);
  if (cached !== undefined) {
    svgCache.delete(key);
    svgCache.set(key, cached);
    return cached.raster;
  }

  const m = /<svg\b[\s\S]*<\/svg>/i.exec(rawSvg);
  if (!m) return null;
  let svg = m[0]
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/var\((--[a-z0-9-]+)(?:,\s*([^)]+))?\)/gi, (_, name: string, fb?: string) => pal.svgVars[name] ?? fb ?? pal.mutedFg)
    .replace(/class="mono"/g, 'font-family="DejaVu Sans Mono, monospace"');
  if (!/xmlns=/.test(svg.slice(0, 200))) {
    svg = svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }

  try {
    const { Resvg } = getResvg();
    // Clamp absurdly tall viewBoxes so an adversarial SVG cannot allocate huge RGBA buffers.
    const vbMatch = /\bviewBox="([^"]+)"/i.exec(svg);
    let fitTo: { mode: "width" | "height"; value: number } = { mode: "width", value: maxWidthPx };
    if (vbMatch) {
      const p = vbMatch[1].trim().split(/[\s,]+/).map(Number);
      if (p.length === 4 && p[2] > 0 && p[3] > 0 && (maxWidthPx * p[3]) / p[2] > MAX_SVG_HEIGHT_PX) {
        fitTo = { mode: "height", value: MAX_SVG_HEIGHT_PX };
      }
    }
    const fontFiles = getDejaVuFontFiles();
    const resvg = new Resvg(svg, {
      fitTo,
      font: fontFiles.length > 0
        ? { loadSystemFonts: false, fontFiles, defaultFontFamily: "DejaVu Sans" }
        : { loadSystemFonts: true, defaultFontFamily: "DejaVu Sans" },
    });
    const rendered = resvg.render();
    const { image, pixelBytes } = makeTuiImage(rendered);
    const png = new Uint8Array(rendered.asPng());
    const raster: SvgRaster = {
      image,
      png,
      widthPx: rendered.width,
      heightPx: rendered.height,
      aspect: rendered.width / Math.max(1, rendered.height),
    };
    const entryBytes = pixelBytes + png.byteLength;
    while (svgCache.size > 0 && (svgCache.size >= MAX_SVG_CACHE || svgCacheBytes + entryBytes > MAX_SVG_CACHE_BYTES)) {
      const oldestKey = svgCache.keys().next().value;
      if (oldestKey === undefined) break;
      const old = svgCache.get(oldestKey)!;
      svgCache.delete(oldestKey);
      svgCacheBytes = Math.max(0, svgCacheBytes - old.bytes);
    }
    svgCache.set(key, { raster, bytes: entryBytes });
    svgCacheBytes += entryBytes;
    return raster;
  } catch {
    if (svgCache.size < MAX_SVG_CACHE) svgCache.set(key, { raster: null, bytes: 0 });
    return null;
  }
}

const KITTY_CHUNK = 4096;
// Keep terminal GPU texture footprint strictly below any terminal's Kitty quota (~128-320MB)
// so the terminal never silently evicts earlier images behind JS's back when scrolling down & up.
const MAX_TERMINAL_IMG_BYTES = 96 * 1024 * 1024;
const MAX_TERMINAL_IMG_COUNT = 180;
const terminalResident = new Map<number, { img: Image & { id: number; sent: boolean; columns: number; rows: number }; bytes: number }>();
const kittyWireCache = new WeakMap<Image, string>();
let terminalResidentBytes = 0;

function encodeKittyPng(id: number, png: Uint8Array): string {
  const b64 = Buffer.from(png.buffer, png.byteOffset, png.byteLength).toString("base64");
  const chunks: string[] = [];
  for (let at = 0; at === 0 || at < b64.length; at += KITTY_CHUNK) {
    const more = at + KITTY_CHUNK < b64.length ? 1 : 0;
    const keys = at === 0 ? `a=t,f=100,i=${id},q=2,m=${more}` : `m=${more}`;
    chunks.push(`\x1b_G${keys};${b64.slice(at, at + KITTY_CHUNK)}\x1b\\`);
  }
  return chunks.join("");
}

/**
 * Transmits an image via Kitty Graphics PNG (`f=100`, ~300x smaller than raw `f=32` RGBA),
 * managing a bounded terminal-VRAM LRU so scrolling down and back up never loses images.
 */
export function drawCachedImage(frame: Frame, rect: Rect, image: Image, png?: Uint8Array): void {
  const img = image as Image & { id: number; sent: boolean; columns: number; rows: number };
  const f = frame as Frame & { graphics?: boolean; graphicsOut?: string[] };
  if (f.graphics && f.graphicsOut && png && png.length > 0) {
    const imgBytes = Math.max(4096, img.width * img.height * 4);
    if (img.sent && terminalResident.has(img.id)) {
      const entry = terminalResident.get(img.id)!;
      terminalResident.delete(img.id);
      terminalResident.set(img.id, entry);
    } else {
      while (
        terminalResident.size > 0 &&
        (terminalResidentBytes + imgBytes > MAX_TERMINAL_IMG_BYTES || terminalResident.size >= MAX_TERMINAL_IMG_COUNT)
      ) {
        const oldestKey = terminalResident.keys().next().value;
        if (oldestKey === undefined) break;
        const old = terminalResident.get(oldestKey)!;
        terminalResident.delete(oldestKey);
        terminalResidentBytes = Math.max(0, terminalResidentBytes - old.bytes);
        old.img.sent = false;
        old.img.columns = 0;
        old.img.rows = 0;
        // Uppercase d=I frees stored image data in the terminal (lowercase d=i only deletes placements).
        f.graphicsOut.push(`\x1b_Ga=d,d=I,i=${old.img.id},q=2\x1b\\`);
      }
      let wire = kittyWireCache.get(image);
      if (!wire) {
        wire = encodeKittyPng(img.id, png);
        kittyWireCache.set(image, wire);
      }
      f.graphicsOut.push(wire);
      img.sent = true;
      terminalResident.set(img.id, { img, bytes: imgBytes });
      terminalResidentBytes += imgBytes;
    }
  }
  drawImage(frame, rect, image);
}
