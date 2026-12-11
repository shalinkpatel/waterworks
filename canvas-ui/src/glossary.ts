import type { Spec } from "@json-render/core";

export interface GlossaryEntry {
  sym: string;
  desc: string;
}

export type Glossary = Map<string, GlossaryEntry>;

export interface SvgMathSymbol {
  /** Normalized canonical key (e.g. "κ_u", "Φ_q", "~u", "e_u", "w"). */
  key: string;
  /** Display label for tooltip header (e.g. "κ_u", "Φ_q"). */
  label: string;
  /** Normalized bounding box in [0, 1] x [0, 1] relative to SVG viewBox. */
  nx0: number;
  ny0: number;
  nx1: number;
  ny1: number;
  /** Compound nodes (msub/msup/mover) take precedence over bare leaf symbols when overlapping. */
  specificity: number;
}

// Map Unicode Mathematical Alphanumeric Symbols (U+1D400..U+1D7FF) to base ASCII/Greek letters.
const GREEK_UPPER = "ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΘΣΤΥΦΧΨΩ";
const GREEK_LOWER = "αβγδεζηθικλμνξοπρςστυφχψω";
const MATH_RANGES: Array<[number, number, string, number]> = [
  // Latin uppercase (bold, italic, bold-italic, script, bold-script, fraktur, double-struck, sans, etc.)
  [0x1d400, 0x1d419, "A", 0], [0x1d434, 0x1d44d, "A", 0], [0x1d468, 0x1d481, "A", 0],
  [0x1d49c, 0x1d4b5, "A", 0], [0x1d4d0, 0x1d4e9, "A", 0], [0x1d504, 0x1d51d, "A", 0],
  [0x1d538, 0x1d551, "A", 0], [0x1d56c, 0x1d585, "A", 0], [0x1d5a0, 0x1d5b9, "A", 0],
  [0x1d5d4, 0x1d5ed, "A", 0], [0x1d608, 0x1d621, "A", 0], [0x1d63c, 0x1d655, "A", 0],
  [0x1d670, 0x1d689, "A", 0],
  // Latin lowercase
  [0x1d41a, 0x1d433, "a", 0], [0x1d44e, 0x1d467, "a", 0], [0x1d482, 0x1d49b, "a", 0],
  [0x1d4b6, 0x1d4cf, "a", 0], [0x1d4ea, 0x1d503, "a", 0], [0x1d51e, 0x1d537, "a", 0],
  [0x1d552, 0x1d56b, "a", 0], [0x1d586, 0x1d59f, "a", 0], [0x1d5ba, 0x1d5d3, "a", 0],
  [0x1d5ee, 0x1d607, "a", 0], [0x1d622, 0x1d63b, "a", 0], [0x1d656, 0x1d66f, "a", 0],
  [0x1d68a, 0x1d6a3, "a", 0],
  // Digits
  [0x1d7ce, 0x1d7d7, "0", 0], [0x1d7d8, 0x1d7e1, "0", 0], [0x1d7e2, 0x1d7eb, "0", 0],
  [0x1d7ec, 0x1d7f5, "0", 0], [0x1d7f6, 0x1d7ff, "0", 0],
];

const EXTRA_CODEPOINTS: Record<number, string> = {
  0x210b: "H", 0x210c: "H", 0x210d: "H", 0x210e: "h", 0x2110: "I", 0x2111: "I",
  0x2112: "L", 0x2113: "l", 0x2115: "N", 0x2119: "P", 0x211a: "Q", 0x211b: "R",
  0x211c: "R", 0x211d: "R", 0x2124: "Z", 0x212c: "B", 0x2130: "E", 0x2131: "F",
  0x2133: "M", 0x2134: "o",
  0x1d6fc: "α", 0x1d6fd: "β", 0x1d6fe: "γ", 0x1d6ff: "δ", 0x1d700: "ε", 0x1d701: "ζ",
  0x1d702: "η", 0x1d703: "θ", 0x1d704: "ι", 0x1d705: "κ", 0x1d706: "λ", 0x1d707: "μ",
  0x1d708: "ν", 0x1d709: "ξ", 0x1d70a: "ο", 0x1d70b: "π", 0x1d70c: "ρ", 0x1d70d: "ς",
  0x1d70e: "σ", 0x1d70f: "τ", 0x1d710: "υ", 0x1d711: "φ", 0x1d712: "χ", 0x1d713: "ψ",
  0x1d714: "ω", 0x1d715: "∂", 0x1d716: "ε", 0x1d717: "θ", 0x1d718: "κ", 0x1d719: "φ",
  0x1d71a: "ρ", 0x1d71b: "π",
  // Bold/italic Greek uppercase
  0x1d6a8: "Α", 0x1d6a9: "Β", 0x1d6aa: "Γ", 0x1d6ab: "Δ", 0x1d6ac: "Ε", 0x1d6b2: "Λ",
  0x1d6b7: "Π", 0x1d6ba: "Σ", 0x1d6bd: "Φ", 0x1d6c0: "Ω",
  0x1d6e2: "Α", 0x1d6e3: "Β", 0x1d6e4: "Γ", 0x1d6e5: "Δ", 0x1d6ec: "Λ", 0x1d6f1: "Π",
  0x1d6f4: "Σ", 0x1d6f7: "Φ", 0x1d6fa: "Ω",
  0x03d5: "φ", 0x03f5: "ε", 0x03d1: "θ", 0x03f0: "κ", 0x03f1: "ρ",
  0x007e: "~", 0x02dc: "~", 0x00af: "¯", 0x02c9: "¯", 0x005e: "^", 0x02c6: "^",
  0x2217: "*", 0x002a: "*", 0x2032: "'", 0x00d7: "×",
};

export function codepointToBaseChar(cp: number): string {
  if (EXTRA_CODEPOINTS[cp]) return EXTRA_CODEPOINTS[cp];
  for (const [lo, hi, startChar] of MATH_RANGES) {
    if (cp >= lo && cp <= hi) {
      return String.fromCharCode(startChar.charCodeAt(0) + (cp - lo));
    }
  }
  if (cp >= 0x1d6c2 && cp <= 0x1d6da) return GREEK_LOWER[cp - 0x1d6c2] ?? String.fromCodePoint(cp);
  if (cp >= 0x1d71c && cp <= 0x1d734) return GREEK_UPPER[cp - 0x1d71c] ?? String.fromCodePoint(cp);
  if (cp >= 0x1d736 && cp <= 0x1d74e) return GREEK_LOWER[cp - 0x1d736] ?? String.fromCodePoint(cp);
  return String.fromCodePoint(cp);
}

const LATEX_MACROS: Array<[RegExp, string]> = [
  [/\\(?:text|mathrm|operatorname|mathbf|mathcal|mathit|mathsf|mathtt)\{([^}]*)\}/g, "$1"],
  [/\\(?:tilde|widetilde)\{([^}]*)\}/g, "~$1"],
  [/\\(?:bar|overline)\{([^}]*)\}/g, "¯$1"],
  [/\\(?:hat|widehat)\{([^}]*)\}/g, "^$1"],
  [/\\alpha(?![A-Za-z])/g, "α"], [/\\beta(?![A-Za-z])/g, "β"], [/\\gamma(?![A-Za-z])/g, "γ"], [/\\delta(?![A-Za-z])/g, "δ"],
  [/\\Delta(?![A-Za-z])/g, "Δ"], [/\\varepsilon(?![A-Za-z])|\\epsilon(?![A-Za-z])/g, "ε"], [/\\eta(?![A-Za-z])/g, "η"],
  [/\\theta(?![A-Za-z])/g, "θ"], [/\\kappa(?![A-Za-z])/g, "κ"], [/\\lambda(?![A-Za-z])/g, "λ"], [/\\Lambda(?![A-Za-z])/g, "Λ"],
  [/\\mu(?![A-Za-z])/g, "μ"], [/\\pi(?![A-Za-z])/g, "π"], [/\\Pi(?![A-Za-z])/g, "Π"], [/\\rho(?![A-Za-z])/g, "ρ"],
  [/\\sigma(?![A-Za-z])/g, "σ"], [/\\Sigma(?![A-Za-z])/g, "Σ"], [/\\tau(?![A-Za-z])/g, "τ"], [/\\phi(?![A-Za-z])|\\varphi(?![A-Za-z])/g, "φ"],
  [/\\Phi(?![A-Za-z])/g, "Φ"], [/\\psi(?![A-Za-z])/g, "ψ"], [/\\omega(?![A-Za-z])/g, "ω"], [/\\Omega(?![A-Za-z])/g, "Ω"],
  [/\\times(?![A-Za-z])/g, "×"], [/\\ast(?![A-Za-z])/g, "*"],
  [/\\[,;:!]|\\q?quad(?![A-Za-z])/g, ""],
  [/\\_/g, "_"],
];

/** Canonicalizes a LaTeX or Unicode symbol string into a lookup key (e.g. "\\kappa_u" -> "κ_u", "\\tilde{u}" -> "~u"). */
export function normalizeSymbolKey(raw: string): string {
  let s = raw.trim().replace(/^\$+|\$+$/g, "").replace(/^\\\(|\\\)$/g, "").trim();
  for (let pass = 0; pass < 3; pass++) {
    const prev = s;
    for (const [re, rep] of LATEX_MACROS) s = s.replace(re, rep);
    if (s === prev) break;
  }
  // Map any Unicode math alphanumeric characters to base ASCII/Greek
  let out = "";
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    out += cp > 0x7f ? codepointToBaseChar(cp) : ch;
  }
  return out
    .replace(/[{}]/g, "")
    .replace(/\s+/g, "")
    .replace(/\\left|\\right/g, "")
    .replace(/^\|(.+)\|$/, "$1");
}

function prettySymbolLabel(key: string): string {
  if (key.startsWith("~") && key.length >= 2) return `${key[1]}\u0303${key.slice(2)}`;
  if (key.startsWith("¯") && key.length >= 2) return `${key[1]}\u0304${key.slice(2)}`;
  if (key.startsWith("^") && key.length >= 2) return `${key[1]}\u0302${key.slice(2)}`;
  return key;
}

function addGlossaryEntry(map: Glossary, rawSym: string, desc: string, overwrite = false): void {
  const cleanDesc = desc.trim();
  if (!rawSym.trim() || !cleanDesc) return;
  const key = normalizeSymbolKey(rawSym);
  if (!key) return;
  const label = prettySymbolLabel(key);
  if (overwrite || !map.has(key)) {
    map.set(key, { sym: label, desc: cleanDesc });
  }
  // Also register without trailing function call "(w)", "(u)", "(L_q)", "(u,w)", "(u,i)"
  const stripped = key.replace(/\([^)]*\)$/, "");
  if (stripped && stripped !== key && !map.has(stripped)) {
    map.set(stripped, { sym: label, desc: cleanDesc });
  }
}

/**
 * Collects a symbol -> definition glossary from a Waterworks Spec:
 * 1) Explicit `Header.props.glossary` (highest priority)
 * 2) All `Equation.props.vars` entries across the spec
 * 3) Any 2-column notation `Table` whose first column holds `$...$` symbols
 */
export function buildGlossaryFromSpec(spec: Spec | null | undefined): Glossary {
  const map: Glossary = new Map();
  if (!spec || !spec.elements) return map;

  // Pass 1: Notation tables (lowest priority — gives fallback definitions for §0 tables)
  for (const el of Object.values(spec.elements)) {
    if (!el || el.type !== "Table") continue;
    const props = (el.props || {}) as Record<string, unknown>;
    const cols = Array.isArray(props.columns) ? props.columns : [];
    const rows = Array.isArray(props.rows) ? props.rows : [];
    if (cols.length !== 2) continue;
    const h0 = String((cols[0] as Record<string, unknown>)?.label ?? "").toLowerCase();
    if (!h0.includes("symbol") && !h0.includes("notation") && !h0.includes("var")) continue;
    for (const r of rows) {
      const cells = Array.isArray((r as Record<string, unknown>)?.cells)
        ? ((r as Record<string, unknown>).cells as unknown[])
        : [];
      if (cells.length < 2) continue;
      const c0 = String(cells[0] ?? "").trim();
      const desc = String(cells[1] ?? "").replace(/`/g, "").replace(/\*\*/g, "").trim();
      if (!c0.includes("$") || !desc) continue;
      const inner = c0.replace(/^\$+|\$+$/g, "");
      for (const part of inner.split(/,\\;|,\\,|,(?![^{]*\})/)) {
        const sym = part.replace(/\\in.*$/, "").replace(/=.*$/, "").trim();
        if (sym) addGlossaryEntry(map, sym, desc, false);
      }
    }
  }

  // Pass 2: Equation.props.vars (medium priority)
  for (const el of Object.values(spec.elements)) {
    if (!el || el.type !== "Equation") continue;
    const vars = (el.props as Record<string, unknown>)?.vars;
    if (!Array.isArray(vars)) continue;
    for (const v of vars) {
      const rec = v as Record<string, unknown>;
      if (typeof rec?.sym === "string" && typeof rec?.desc === "string") {
        addGlossaryEntry(map, rec.sym, rec.desc, true);
      }
    }
  }

  // Pass 3: Header.props.glossary (highest priority — crisp per-variable definitions)
  for (const el of Object.values(spec.elements)) {
    if (!el || el.type !== "Header") continue;
    const gl = (el.props as Record<string, unknown>)?.glossary;
    if (!gl || typeof gl !== "object") continue;
    for (const [sym, desc] of Object.entries(gl as Record<string, unknown>)) {
      if (typeof desc === "string") addGlossaryEntry(map, sym, desc, true);
    }
  }

  return map;
}

/** Looks up a normalized symbol key (e.g. "e_u", "L_q,w", "~u", "Φ_q", "w") in the glossary. */
export function lookupGlossary(key: string, glossary: Glossary): GlossaryEntry | null {
  if (!key || glossary.size === 0) return null;
  const direct = glossary.get(key);
  if (direct) return direct;
  const noArgs = key.replace(/\([^)]*\)$/, "");
  if (noArgs !== key && glossary.has(noArgs)) return glossary.get(noArgs)!;
  // Normalize subscript order for common patterns like L^eff_q,i -> L_q,i or Q^prod_w -> Q^prod
  const noSup = noArgs.replace(/\^[^_]+/, "");
  if (noSup !== noArgs && glossary.has(noSup)) return glossary.get(noSup)!;
  const noSub = noArgs.replace(/_[^^]+/, "");
  if (noSub !== noArgs && glossary.has(noSub)) return glossary.get(noSub)!;
  return null;
}

interface FrameNode {
  tag: string;
  mml: string;
  tx: number;
  ty: number;
  sx: number;
  sy: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  children: FrameNode[];
  chars: string[];
}

function parseTransform(attr: string, tx: number, ty: number, sx: number, sy: number) {
  let x = tx, y = ty, ax = sx, ay = sy;
  const re = /(translate|scale)\(([^)]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attr)) !== null) {
    const nums = m[2].trim().split(/[\s,]+/).map(Number);
    if (m[1] === "translate") {
      const dx = nums[0] || 0;
      const dy = nums[1] || 0;
      x += dx * ax;
      y += dy * ay;
    } else if (m[1] === "scale") {
      const fx = Number.isFinite(nums[0]) ? nums[0] : 1;
      const fy = nums.length > 1 && Number.isFinite(nums[1]) ? nums[1] : fx;
      ax *= fx;
      ay *= fy;
    }
  }
  return { tx: x, ty: y, sx: ax, sy: ay };
}

function nodeToKey(n: FrameNode): string {
  const m = n.mml;
  if (m === "mi" || m === "mn" || m === "mo" || m === "mtext") {
    return n.chars.join("");
  }
  if (m === "msub" && n.children.length >= 2) {
    const base = nodeToKey(n.children[0]);
    const sub = nodeToKey(n.children[1]);
    return base && sub ? `${base}_${sub}` : base;
  }
  if (m === "msup" && n.children.length >= 2) {
    const base = nodeToKey(n.children[0]);
    const sup = nodeToKey(n.children[1]);
    return base && sup ? `${base}^${sup}` : base;
  }
  if (m === "msubsup" && n.children.length >= 3) {
    const base = nodeToKey(n.children[0]);
    const sub = nodeToKey(n.children[1]);
    const sup = nodeToKey(n.children[2]);
    return base ? `${base}_${sub}^${sup}` : "";
  }
  if (m === "mover" && n.children.length >= 2) {
    const base = nodeToKey(n.children[0]);
    const over = nodeToKey(n.children[1]);
    if (over === "~" || over === "¯" || over === "^") return `${over}${base}`;
    return base;
  }
  if (m === "munder" && n.children.length >= 1) {
    return nodeToKey(n.children[0]);
  }
  return n.children.map(nodeToKey).join("");
}

/**
 * Extracts exact normalized bounding boxes for every variable / compound symbol
 * inside a MathJax-generated SVG using its `data-mml-node`, `transform`, and `data-c` attributes.
 */
export function extractSvgMathSymbols(svg: string): SvgMathSymbol[] {
  const vbM = /\bviewBox="([^"]+)"/i.exec(svg);
  if (!vbM) return [];
  const vb = vbM[1].trim().split(/[\s,]+/).map(Number);
  if (vb.length !== 4 || vb.some((n) => !Number.isFinite(n)) || vb[2] <= 0 || vb[3] <= 0) return [];
  const [vx, vy, vw, vh] = vb;

  const root: FrameNode = {
    tag: "root", mml: "", tx: 0, ty: 0, sx: 1, sy: 1,
    minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity,
    children: [], chars: [],
  };
  const stack: FrameNode[] = [root];

  const tagRe = /<(\/?)(g|path|rect)\b([^>]*?)(\/?)>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(svg)) !== null) {
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase();
    const attrs = m[3] || "";
    const selfClosing = m[4] === "/";
    const cur = stack[stack.length - 1];

    if (closing) {
      if (tag === "g" && stack.length > 1) {
        const done = stack.pop()!;
        const parent = stack[stack.length - 1];
        if (done.minX < parent.minX) parent.minX = done.minX;
        if (done.minY < parent.minY) parent.minY = done.minY;
        if (done.maxX > parent.maxX) parent.maxX = done.maxX;
        if (done.maxY > parent.maxY) parent.maxY = done.maxY;
      }
      continue;
    }

    if (tag === "path") {
      const cM = /\bdata-c="([0-9a-fA-F]+)"/.exec(attrs);
      if (cM) {
        const cp = parseInt(cM[1], 16);
        if (Number.isFinite(cp)) cur.chars.push(codepointToBaseChar(cp));
      }
      // Approximate glyph bbox in transformed SVG space (MathJax glyphs: ~550u wide, [-150..750]u tall)
      const x0 = cur.tx;
      const x1 = cur.tx + 560 * Math.abs(cur.sx);
      const yA = cur.ty + 750 * cur.sy;
      const yB = cur.ty - 180 * cur.sy;
      const gx0 = Math.min(x0, x1), gx1 = Math.max(x0, x1);
      const gy0 = Math.min(yA, yB), gy1 = Math.max(yA, yB);
      if (gx0 < cur.minX) cur.minX = gx0;
      if (gy0 < cur.minY) cur.minY = gy0;
      if (gx1 > cur.maxX) cur.maxX = gx1;
      if (gy1 > cur.maxY) cur.maxY = gy1;
      continue;
    }

    if (tag === "g") {
      const trM = /\btransform="([^"]+)"/.exec(attrs);
      const t = trM ? parseTransform(trM[1], cur.tx, cur.ty, cur.sx, cur.sy) : { tx: cur.tx, ty: cur.ty, sx: cur.sx, sy: cur.sy };
      const mmlM = /\bdata-mml-node="([^"]+)"/.exec(attrs);
      const node: FrameNode = {
        tag: "g", mml: mmlM ? mmlM[1] : "",
        tx: t.tx, ty: t.ty, sx: t.sx, sy: t.sy,
        minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity,
        children: [], chars: [],
      };
      cur.children.push(node);
      if (!selfClosing) stack.push(node);
    }
  }

  const out: SvgMathSymbol[] = [];
  const COMPOUND = new Set(["msub", "msup", "msubsup", "mover"]);
  const walk = (n: FrameNode) => {
    const isCompound = COMPOUND.has(n.mml);
    const isLeaf = n.mml === "mi" || n.mml === "mtext";
    if ((isCompound || isLeaf) && Number.isFinite(n.minX) && n.maxX > n.minX && n.maxY > n.minY) {
      const key = normalizeSymbolKey(nodeToKey(n));
      if (key && key.length <= 24) {
        out.push({
          key,
          label: prettySymbolLabel(key),
          nx0: Math.max(0, Math.min(1, (n.minX - vx) / vw)),
          ny0: Math.max(0, Math.min(1, (n.minY - vy) / vh)),
          nx1: Math.max(0, Math.min(1, (n.maxX - vx) / vw)),
          ny1: Math.max(0, Math.min(1, (n.maxY - vy) / vh)),
          specificity: isCompound ? 2 : 1,
        });
      }
    }
    for (const ch of n.children) walk(ch);
  };
  walk(root);
  return out;
}

/** Hit-tests fractional `(nx, ny)` in [0, 1] x [0, 1] against extracted SVG symbols, returning best glossary match. */
export function hitTestSvgSymbols(
  symbols: SvgMathSymbol[],
  glossary: Glossary,
  nx: number,
  ny: number,
  padX = 0.015,
  padY = 0.04,
): GlossaryEntry | null {
  if (symbols.length === 0 || glossary.size === 0) return null;
  let best: { entry: GlossaryEntry; specificity: number; area: number } | null = null;
  for (const s of symbols) {
    if (nx < s.nx0 - padX || nx > s.nx1 + padX || ny < s.ny0 - padY || ny > s.ny1 + padY) continue;
    const entry = lookupGlossary(s.key, glossary);
    if (!entry) continue;
    const area = (s.nx1 - s.nx0) * (s.ny1 - s.ny0);
    if (
      !best ||
      s.specificity > best.specificity ||
      (s.specificity === best.specificity && area < best.area)
    ) {
      best = { entry, specificity: s.specificity, area };
    }
  }
  return best ? best.entry : null;
}
