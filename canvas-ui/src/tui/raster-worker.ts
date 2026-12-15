import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import v8 from "node:v8";
import vm from "node:vm";
import { parentPort } from "node:worker_threads";
import { deflateSync } from "node:zlib";
import { extractSvgMathSymbols } from "../glossary";
import { readDiskCache, writeDiskCache } from "./disk-cache";
import type { RasterJobResult, RasterJobSpec } from "./worker-pool";

// `@resvg/resvg-js` does not report its 20-50MB native Rust Pixmaps to V8 external memory,
// so V8 rarely triggers GC in workers. Track native bytes and run GC on a bounded threshold
// (deferred to setImmediate so napi finalizers actually drop the Rust buffers).
let triggerGc: (() => void) | null = null;
try {
  v8.setFlagsFromString("--expose_gc");
  triggerGc = vm.runInNewContext("gc") as () => void;
} catch {}

const NATIVE_GC_THRESHOLD_BYTES = 48 * 1024 * 1024;
let nativeBytesSinceGc = 0;
let gcScheduled = false;

function noteNativeAllocation(bytes: number): void {
  if (!triggerGc) return;
  nativeBytesSinceGc += bytes;
  if (nativeBytesSinceGc >= NATIVE_GC_THRESHOLD_BYTES && !gcScheduled) {
    nativeBytesSinceGc = 0;
    gcScheduled = true;
    setImmediate(() => {
      gcScheduled = false;
      try { triggerGc?.(); } catch {}
    });
  }
}

const requireEngine = createRequire(import.meta.url);
const DISPLAY_MATH_EX_PER_ROW = 1.65;
const MAX_SVG_HEIGHT_PX = 5200;

interface MathConverter {
  adaptor: { outerHTML: (node: unknown) => string };
  input: { reset: () => void };
  document: { convert: (latex: string, opts: { display: boolean }) => unknown };
}

let converter: MathConverter | undefined;
let resvgMod: typeof import("@resvg/resvg-js") | undefined;
let cachedFontFiles: string[] | null = null;

function getDejaVuFontFiles(): string[] {
  if (cachedFontFiles !== null) return cachedFontFiles;
  for (const dir of ["/usr/share/fonts/truetype/dejavu", "/usr/share/fonts/dejavu", "/usr/share/fonts"]) {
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

function parseEx(svg: string, attr: "width" | "height"): number {
  const m = new RegExp(`\\b${attr}="([0-9.]+)ex"`).exec(svg);
  const val = m ? Number(m[1]) : NaN;
  return Number.isFinite(val) && val > 0 ? val : 0;
}

function normalizeInlineViewBox(svg: string, widthEx: number, heightEx: number, minHeightEx: number) {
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

function padDisplayViewBox(svg: string, widthEx: number, heightEx: number) {
  const vb = /\bviewBox="([^"]+)"/.exec(svg);
  if (!vb) return { svg, widthEx, heightEx };
  const parts = vb[1].trim().split(/\s+/).map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return { svg, widthEx, heightEx };
  const [vx, vy, vw, vh] = parts;
  const rows = Math.max(1, Math.ceil((heightEx + 0.3) / DISPLAY_MATH_EX_PER_ROW));
  const targetHeightEx = rows * DISPLAY_MATH_EX_PER_ROW;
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

function encodeRendered(
  rendered: { pixels: Buffer; width: number; height: number; asPng: () => Buffer },
  encoding: "rgba" | "zlib" | "png",
): Uint8Array {
  if (encoding === "rgba") {
    const out = new Uint8Array(rendered.pixels.byteLength);
    out.set(rendered.pixels);
    return out;
  }
  if (encoding === "zlib") {
    const z = deflateSync(rendered.pixels, { level: 1 });
    const out = new Uint8Array(z.byteLength);
    out.set(z);
    return out;
  }
  const png = rendered.asPng();
  const out = new Uint8Array(png.byteLength);
  out.set(png);
  return out;
}

function handleJob(job: RasterJobSpec & { generation: number }): RasterJobResult {
  const diskKey = `${job.kind}\0${job.encoding}\0${job.key}`;
  const diskHit = readDiskCache(diskKey);
  if (diskHit) {
    const m = diskHit.meta;
    const copy = new Uint8Array(diskHit.payload.byteLength);
    copy.set(diskHit.payload);
    return {
      kind: job.kind,
      key: job.key,
      generation: job.generation,
      ok: true,
      width: Number(m.width),
      height: Number(m.height),
      widthEx: typeof m.widthEx === "number" ? m.widthEx : undefined,
      heightEx: typeof m.heightEx === "number" ? m.heightEx : undefined,
      aspect: typeof m.aspect === "number" ? m.aspect : undefined,
      encoding: job.encoding,
      data: copy,
      symbols: Array.isArray(m.symbols) ? (m.symbols as RasterJobResult["symbols"]) : undefined,
    };
  }

  try {
    if (job.kind === "math") {
      const { adaptor, input, document } = getConverter();
      input.reset();
      const node = document.convert(job.latex, { display: job.display });
      const html = adaptor.outerHTML(node);
      const match = /<svg\b[\s\S]*<\/svg>/.exec(html);
      if (!match || match[0].includes('data-mml-node="merror"')) {
        return { kind: "math", key: job.key, generation: job.generation, ok: false };
      }
      const rawSvg = match[0].replace(/currentColor/g, job.color);
      const rawWidthEx = parseEx(rawSvg, "width") || 12;
      const rawHeightEx = parseEx(rawSvg, "height") || 3;
      const { svg, widthEx, heightEx } = job.display
        ? padDisplayViewBox(rawSvg, rawWidthEx, rawHeightEx)
        : normalizeInlineViewBox(rawSvg, rawWidthEx, rawHeightEx, 2.15);
      const { Resvg } = getResvg();
      const resvg = new Resvg(svg, {
        fitTo: { mode: "width", value: Math.min(job.maxWidthPx, Math.max(64, Math.round(widthEx * 105))) },
        font: { loadSystemFonts: false },
      });
      const rendered = resvg.render();
      const data = encodeRendered(rendered, job.encoding);
      noteNativeAllocation(rendered.width * rendered.height * 8);
      const symbols = extractSvgMathSymbols(svg);
      writeDiskCache(diskKey, { width: rendered.width, height: rendered.height, widthEx, heightEx, symbols }, data);
      return {
        kind: "math",
        key: job.key,
        generation: job.generation,
        ok: true,
        width: rendered.width,
        height: rendered.height,
        widthEx,
        heightEx,
        encoding: job.encoding,
        data,
        symbols,
      };
    }

    const m = /<svg\b[\s\S]*<\/svg>/i.exec(job.rawSvg);
    if (!m) return { kind: "svg", key: job.key, generation: job.generation, ok: false };
    let svg = m[0]
      .replace(/<script\b[\s\S]*?<\/script>/gi, "")
      .replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, "")
      .replace(/var\((--[a-z0-9-]+)(?:,\s*([^)]+))?\)/gi, (_, name: string, fb?: string) => job.svgVars[name] ?? fb ?? job.mutedFg)
      .replace(/class="mono"/g, 'font-family="DejaVu Sans Mono, monospace"');
    if (!/xmlns=/.test(svg.slice(0, 200))) {
      svg = svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    }
    const vbMatch = /\bviewBox="([^"]+)"/i.exec(svg);
    let fitTo: { mode: "width" | "height"; value: number } = { mode: "width", value: job.maxWidthPx };
    if (vbMatch) {
      const p = vbMatch[1].trim().split(/[\s,]+/).map(Number);
      if (p.length === 4 && p[2] > 0 && p[3] > 0 && (job.maxWidthPx * p[3]) / p[2] > MAX_SVG_HEIGHT_PX) {
        fitTo = { mode: "height", value: MAX_SVG_HEIGHT_PX };
      }
    }
    const { Resvg } = getResvg();
    const fontFiles = getDejaVuFontFiles();
    const resvg = new Resvg(svg, {
      fitTo,
      font: fontFiles.length > 0
        ? { loadSystemFonts: false, fontFiles, defaultFontFamily: "DejaVu Sans" }
        : { loadSystemFonts: true, defaultFontFamily: "DejaVu Sans" },
    });
    const rendered = resvg.render();
    const data = encodeRendered(rendered, job.encoding);
    noteNativeAllocation(rendered.width * rendered.height * 8);
    const aspect = rendered.width / Math.max(1, rendered.height);
    writeDiskCache(diskKey, { width: rendered.width, height: rendered.height, aspect }, data);
    return {
      kind: "svg",
      key: job.key,
      generation: job.generation,
      ok: true,
      width: rendered.width,
      height: rendered.height,
      aspect,
      encoding: job.encoding,
      data,
    };
  } catch {
    return { kind: job.kind, key: job.key, generation: job.generation, ok: false };
  }
}

parentPort?.on("message", (job: RasterJobSpec & { generation: number }) => {
  const result = handleJob(job);
  if (result.data) {
    parentPort!.postMessage(result, [result.data.buffer as ArrayBuffer]);
  } else {
    parentPort!.postMessage(result);
  }
});
