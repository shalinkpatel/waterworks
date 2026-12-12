import React, { useEffect, useMemo, useRef, useState } from "react";
import { mathjax } from "mathjax-full/js/mathjax.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import "mathjax-full/js/input/tex/base/BaseConfiguration.js";
import "mathjax-full/js/input/tex/ams/AmsConfiguration.js";
import "mathjax-full/js/input/tex/newcommand/NewcommandConfiguration.js";
import "mathjax-full/js/input/tex/boldsymbol/BoldsymbolConfiguration.js";
import "mathjax-full/js/input/tex/mathtools/MathtoolsConfiguration.js";
import "mathjax-full/js/input/tex/textmacros/TextMacrosConfiguration.js";
import "mathjax-full/js/input/tex/color/ColorConfiguration.js";
import "mathjax-full/js/input/tex/braket/BraketConfiguration.js";
import "mathjax-full/js/input/tex/cancel/CancelConfiguration.js";
import "mathjax-full/js/input/tex/cases/CasesConfiguration.js";
import "mathjax-full/js/input/tex/empheq/EmpheqConfiguration.js";
import "mathjax-full/js/input/tex/extpfeil/ExtpfeilConfiguration.js";
import "mathjax-full/js/input/tex/unicode/UnicodeConfiguration.js";
import "mathjax-full/js/input/tex/upgreek/UpgreekConfiguration.js";
import "mathjax-full/js/input/tex/bbox/BboxConfiguration.js";
import "mathjax-full/js/input/tex/enclose/EncloseConfiguration.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import { SafeHandler } from "mathjax-full/js/ui/safe/SafeHandler.js";
import {
  useBoundProp,
  type ComponentRegistry,
  type ComponentRenderProps,
} from "@json-render/react";
import { computeLinePaths, formatNumber } from "../utils";
import {
  extractSvgMathSymbols,
  hitTestSvgSymbols,
  lookupGlossary,
  normalizeSymbolKey,
  type Glossary,
  type GlossaryEntry,
  type SvgMathSymbol,
} from "../glossary";
import { buildHyperedgeGadget, evaluatePartition, solveExactMinCut, type FlowGraphProps } from "../flow";
import { computePlotLayout, placePlotLabels, resolveHiddenSeries, seriesColor, type PlotProps } from "../plot";

// Real MathJax v3 SVG typesetting (self-contained TeX vector glyphs, zero external fonts/CDN).
const mjAdaptor = liteAdaptor();
SafeHandler(RegisterHTMLHandler(mjAdaptor));
const mjPackages = [
  "base", "ams", "newcommand", "boldsymbol", "mathtools", "textmacros",
  "color", "braket", "cancel", "cases", "empheq", "extpfeil",
  "unicode", "upgreek", "bbox", "enclose",
];
const mjInput = new TeX({ packages: mjPackages, maxBuffer: 20_000, maxMacros: 1_000, tags: "none" });
const mjOutput = new SVG({ fontCache: "none", mtextInheritFont: false });
const mjDoc = mathjax.document("", {
  InputJax: mjInput,
  OutputJax: mjOutput,
  safeOptions: { allow: { URLs: "none", classes: "safe", cssIDs: "safe", styles: "none" } },
});
const mathSvgCache = new Map<string, string>();

export function mathJaxCss(): string {
  return mjAdaptor.textContent(mjOutput.styleSheet(mjDoc) as never);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function renderMathJaxSvg(latex: string, display: boolean): string {
  const key = `${display ? 1 : 0}\0${latex}`;
  const cached = mathSvgCache.get(key);
  if (cached !== undefined) {
    mathSvgCache.delete(key);
    mathSvgCache.set(key, cached);
    return cached;
  }
  let out = "";
  try {
    mjInput.reset();
    const node = mjDoc.convert(latex, { display });
    // Emit official MathJax <mjx-container jax="SVG"> verbatim (zero regex slicing, zero attribute stripping).
    out = mjAdaptor.outerHTML(node);
  } catch {
    out = escapeHtml(latex);
  }
  if (mathSvgCache.size >= 1024) {
    const oldest = mathSvgCache.keys().next().value;
    if (oldest !== undefined) mathSvgCache.delete(oldest);
  }
  mathSvgCache.set(key, out);
  return out;
}

export const GlossaryContext = React.createContext<Glossary>(new Map());
const mathSymbolCache = new Map<string, SvgMathSymbol[]>();

function getMathSymbols(key: string, html: string): SvgMathSymbol[] {
  const hit = mathSymbolCache.get(key);
  if (hit) return hit;
  const syms = extractSvgMathSymbols(html);
  if (mathSymbolCache.size >= 1024) {
    const oldest = mathSymbolCache.keys().next().value;
    if (oldest !== undefined) mathSymbolCache.delete(oldest);
  }
  mathSymbolCache.set(key, syms);
  return syms;
}

function MathHtml({ latex, display = false }: { latex: string; display?: boolean }) {
  const glossary = React.useContext(GlossaryContext);
  const [tip, setTip] = useState<{ x: number; y: number; entry: GlossaryEntry } | null>(null);
  const html = useMemo(() => renderMathJaxSvg(latex, display), [latex, display]);
  const syms = useMemo(
    () => (glossary.size > 0 ? getMathSymbols(`${display ? 1 : 0}\0${latex}`, html) : []),
    [glossary, display, latex, html],
  );
  const hasAnyMatch = useMemo(() => {
    if (glossary.size === 0) return false;
    if (syms.some((s) => lookupGlossary(s.key, glossary))) return true;
    return !display && Boolean(lookupGlossary(normalizeSymbolKey(latex), glossary));
  }, [glossary, syms, display, latex]);

  const onMove = React.useCallback(
    (e: React.MouseEvent<HTMLSpanElement>) => {
      if (!hasAnyMatch) return;
      const svgEl = e.currentTarget.querySelector("svg");
      const rect = (svgEl ?? e.currentTarget).getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = (e.clientY - rect.top) / rect.height;
      let entry = hitTestSvgSymbols(syms, glossary, nx, ny, display ? 0.02 : 0.08, display ? 0.06 : 0.35);
      if (!entry && !display) entry = lookupGlossary(normalizeSymbolKey(latex), glossary);
      if (entry) setTip({ x: e.clientX, y: e.clientY, entry });
      else setTip(null);
    },
    [hasAnyMatch, syms, glossary, display, latex],
  );

  return (
    <span
      className={`${display ? "ww-math-display" : "ww-math-inline"}${hasAnyMatch ? " ww-var-hoverable" : ""}`}
      onMouseMove={hasAnyMatch ? onMove : undefined}
      onMouseLeave={hasAnyMatch ? () => setTip(null) : undefined}
    >
      <span dangerouslySetInnerHTML={{ __html: html }} />
      {tip ? (
        <span className="ww-plot-tip ww-var-tip" style={{ left: `${tip.x}px`, top: `${tip.y}px` }}>
          <strong>{tip.entry.sym}</strong>
          {"\n"}
          {tip.entry.desc}
        </span>
      ) : null}
    </span>
  );
}

// Editorial report palette matching deep-mesa-a3tm (teal primary, slate baseline, amber highlight).
const SERIES_COLORS = [
  "var(--ww-accent)",
  "var(--ww-slate)",
  "var(--ww-amber)",
  "#6366f1",
  "#ec4899",
  "#10b981",
];

const TONE_COLORS: Record<string, string> = {
  primary: "var(--ww-accent)",
  success: "var(--ww-accent)",
  destructive: "#dc2626",
  muted: "var(--ww-faint)",
  highlight: "var(--ww-amber)",
  selected: "var(--ww-accent)",
  code: "var(--ww-amber)",
  link: "var(--ww-accent)",
  heading: "var(--ww-text)",
  border: "var(--ww-border)",
  match: "var(--ww-amber)",
};

function toneColor(tone?: string): string | undefined {
  return tone && tone !== "default" ? TONE_COLORS[tone] : undefined;
}

function cssColor(color?: string | number): string | undefined {
  if (typeof color === "number") return `#${(color & 0xffffff).toString(16).padStart(6, "0")}`;
  if (typeof color === "string" && color !== "default") return color;
  return undefined;
}

function highlightText(text: string, query?: string): React.ReactNode {
  if (!query) return text;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  return parts.map((part, i) =>
    part.toLowerCase() === query.toLowerCase() ? (
      <mark key={i} className="ww-mark">{part}</mark>
    ) : (
      part
    ),
  );
}

function renderInlineMarkdown(line: string): React.ReactNode {
  const tokens: React.ReactNode[] = [];
  // Match math and inline code BEFORE bold/italic so `*` inside LaTeX (e.g. x^*) never breaks math,
  // and recurse inside bold/italic so **$x$** and **`code`** render properly.
  const regex = /(`[^`]+`|\\\(.+?\\\)|\$[^$\n]+\$|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\(https?:\/\/[^)]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = regex.exec(line)) !== null) {
    if (match.index > last) tokens.push(line.slice(last, match.index));
    const tok = match[0];
    if (tok.startsWith("`")) {
      tokens.push(<code key={idx++}>{tok.slice(1, -1)}</code>);
    } else if (tok.startsWith("\\(")) {
      tokens.push(<MathHtml key={idx++} latex={tok.slice(2, -2)} />);
    } else if (tok.startsWith("$")) {
      tokens.push(<MathHtml key={idx++} latex={tok.slice(1, -1)} />);
    } else if (tok.startsWith("**")) {
      tokens.push(<strong key={idx++}>{renderInlineMarkdown(tok.slice(2, -2))}</strong>);
    } else if (tok.startsWith("*")) {
      tokens.push(<em key={idx++}>{renderInlineMarkdown(tok.slice(1, -1))}</em>);
    } else if (tok.startsWith("[")) {
      const sep = tok.indexOf("](");
      const label = tok.slice(1, sep);
      const href = tok.slice(sep + 2, -1);
      tokens.push(
        <a key={idx++} href={href} target="_blank" rel="noopener noreferrer">
          {label}
        </a>,
      );
    }
    last = match.index + tok.length;
  }
  if (last < line.length) tokens.push(line.slice(last));
  return tokens;
}

function renderMarkdownBlocks(content: string): React.ReactNode {
  const lines = content.split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      blocks.push(<pre key={blocks.length} className="ww-code"><code>{codeLines.join("\n")}</code></pre>);
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const Tag = (`h${Math.min(4, level)}` as "h1" | "h2" | "h3" | "h4");
      blocks.push(<Tag key={blocks.length}>{renderInlineMarkdown(heading[2])}</Tag>);
      i++;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: React.ReactNode[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(<li key={items.length}>{renderInlineMarkdown(lines[i].replace(/^\s*[-*]\s+/, ""))}</li>);
        i++;
      }
      blocks.push(<ul key={blocks.length}>{items}</ul>);
      continue;
    }
    if (line.trim() === "") {
      i++;
      continue;
    }
    blocks.push(<p key={blocks.length}>{renderInlineMarkdown(line)}</p>);
    i++;
  }
  return blocks;
}

const SAFE_SVG_TAGS = new Set([
  "svg", "g", "defs", "marker", "clippath", "lineargradient", "radialgradient", "stop", "title", "desc",
  "rect", "circle", "ellipse", "line", "polyline", "polygon", "path", "text", "tspan",
]);
const SAFE_SVG_ATTRS = new Set([
  "xmlns", "viewbox", "width", "height", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry",
  "d", "points", "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity",
  "stroke-dasharray", "stroke-linecap", "stroke-linejoin", "opacity", "transform", "style",
  "font-family", "font-size", "font-weight", "font-style", "text-anchor", "dominant-baseline",
  "letter-spacing", "dx", "dy", "id", "class", "marker-end", "marker-start", "marker-mid",
  "markerwidth", "markerheight", "refx", "refy", "orient", "markerunits", "offset", "stop-color", "stop-opacity",
  "clip-path", "preserveaspectratio", "role", "aria-label",
]);

function sanitizeSvg(raw: string): string {
  const m = /<svg\b[\s\S]*<\/svg>/i.exec(raw);
  if (!m) return "";
  if (typeof DOMParser !== "undefined" && typeof XMLSerializer !== "undefined") {
    try {
      const doc = new DOMParser().parseFromString(m[0], "image/svg+xml");
      const root = doc.documentElement;
      if (!root || root.tagName.toLowerCase() !== "svg" || doc.querySelector("parsererror")) return "";
      const walk = (el: Element) => {
        for (const child of Array.from(el.children)) {
          if (!SAFE_SVG_TAGS.has(child.tagName.toLowerCase())) {
            child.remove();
            continue;
          }
          walk(child);
        }
        for (const attr of Array.from(el.attributes)) {
          const name = attr.name.toLowerCase();
          if (name.startsWith("on") || !SAFE_SVG_ATTRS.has(name)) {
            el.removeAttribute(attr.name);
            continue;
          }
          if (name === "style" && /url\s*\(|expression\s*\(|@import/i.test(attr.value)) {
            el.removeAttribute(attr.name);
          }
        }
      };
      walk(root);
      return new XMLSerializer().serializeToString(root);
    } catch {
      return "";
    }
  }
  // SSR fallback (no DOMParser in Node)
  return m[0]
    .replace(/<(script|style|foreignObject|iframe|object|embed|a|use|animate|set)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<(script|style|foreignObject|iframe|object|embed|a|use|animate|set)\b[^>]*\/?>/gi, "")
    .replace(/[\s/]+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(?:xlink:)?href\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
}

function TagBadge({ tag, tone }: { tag?: string; tone?: string }) {
  if (!tag) return null;
  const cls = tone === "amber" ? "ww-tag ww-tag-amber" : tone === "muted" ? "ww-tag ww-tag-muted" : "ww-tag";
  return <span className={cls}>{tag}</span>;
}

type P<T = Record<string, unknown>> = ComponentRenderProps<T>;

export const webRegistry: ComponentRegistry = {
  Header({ element }: P<any>) {
    const { kicker, title = "", subtitle, pills = [] } = element.props || {};
    return (
      <div className="ww-report-header" data-spec-type="Header">
        {kicker ? <div className="ww-kicker">{kicker}</div> : null}
        <h1 className="ww-display-title">{renderInlineMarkdown(String(title))}</h1>
        {subtitle ? <p className="ww-subtitle">{renderInlineMarkdown(String(subtitle))}</p> : null}
        {Array.isArray(pills) && pills.length > 0 ? (
          <div className="ww-meta-row">
            {pills.map((pill: { label: string; value: string }, i: number) => (
              <span key={i} className="ww-pill">
                {pill.label}: <strong>{pill.value}</strong>
              </span>
            ))}
          </div>
        ) : null}
      </div>
    );
  },

  Grid({ element, children }: P<any>) {
    const { columns = 2, gap } = element.props || {};
    const cols = Math.min(6, Math.max(1, Number(columns) || 2));
    return (
      <div
        className={`ww-grid ww-grid-${cols}`}
        data-spec-type="Grid"
        style={{ gap: gap !== undefined ? `${gap * 0.85}rem` : "14px" }}
      >
        {children}
      </div>
    );
  },

  Callout({ element }: P<any>) {
    const { title, content = "", tone = "accent" } = element.props || {};
    return (
      <div className={`ww-callout ww-callout-${tone}`} data-spec-type="Callout">
        {title ? <div className="ww-callout-title">{title}</div> : null}
        <div className="ww-callout-body">{renderInlineMarkdown(String(content))}</div>
      </div>
    );
  },

  Equation({ element }: P<any>) {
    const { label, prose, latex = "", vars = [], note, tag, tagTone } = element.props || {};
    return (
      <section className="ww-card ww-eq-box" data-spec-type="Equation">
        {label || tag ? (
          <div className="ww-kpi-top">
            <div className="ww-kpi-label">{label || ""}</div>
            <TagBadge tag={tag} tone={tagTone} />
          </div>
        ) : null}
        {prose ? <p className="ww-eq-prose">{renderInlineMarkdown(String(prose))}</p> : null}
        <div className="ww-eq-math">
          <MathHtml latex={String(latex)} display />
        </div>
        {Array.isArray(vars) && vars.length > 0 ? (
          <div className="ww-var-grid">
            {vars.map((v: { sym: string; desc: string }, i: number) => (
              <div key={i}>
                <MathHtml latex={String(v.sym)} /> — {v.desc}
              </div>
            ))}
          </div>
        ) : null}
        {note ? <div className="ww-eq-note">{note}</div> : null}
      </section>
    );
  },

  Stack({ element, children }: P<any>) {
    const { direction = "vertical", gap, padding, border, title, tag, tagTone, tone, bg, size } = element.props || {};
    const isCard = Boolean(border || title);
    const style: React.CSSProperties = {
      display: "flex",
      flexDirection: direction === "horizontal" ? "row" : "column",
      flexWrap: direction === "horizontal" ? "wrap" : undefined,
      gap: gap !== undefined ? `${gap * 0.85}rem` : "14px",
      padding: Array.isArray(padding)
        ? `${padding[0] * 10}px ${padding[1] * 14}px`
        : padding !== undefined
          ? `${padding * 16}px`
          : undefined,
      backgroundColor: cssColor(bg),
      borderColor: toneColor(tone),
      flex: size !== undefined ? `${size} 1 0` : undefined,
    };
    return (
      <section
        className={`ww-stack${isCard ? " ww-card" : ""}${border ? ` ww-border-${border}` : ""}`}
        data-spec-type="Stack"
        style={style}
      >
        {title ? (
          <h3 className="ww-card-head">
            <span>{renderInlineMarkdown(String(title))}</span>
            <TagBadge tag={tag} tone={tagTone} />
          </h3>
        ) : null}
        {children}
      </section>
    );
  },

  Text({ element }: P<any>) {
    const {
      content = "",
      tone,
      bold,
      dim,
      italic,
      underline,
      strikethrough,
      fg,
      bg,
      link,
      wrap = true,
      highlightQuery,
    } = element.props || {};
    const style: React.CSSProperties = {
      color: cssColor(fg) ?? toneColor(tone),
      backgroundColor: cssColor(bg),
      fontWeight: bold || tone === "heading" ? 650 : undefined,
      opacity: dim ? 0.65 : undefined,
      fontStyle: italic ? "italic" : undefined,
      textDecoration: [underline ? "underline" : "", strikethrough ? "line-through" : ""].filter(Boolean).join(" ") || undefined,
      whiteSpace: wrap ? "pre-wrap" : "pre",
      fontFamily: tone === "code" ? "var(--ww-mono)" : undefined,
    };
    const body = highlightText(String(content), highlightQuery);
    if (link && /^https?:\/\//i.test(String(link))) {
      return (
        <a className="ww-text" data-spec-type="Text" href={String(link)} target="_blank" rel="noopener noreferrer" style={style}>
          {body}
        </a>
      );
    }
    return (
      <div className="ww-text" data-spec-type="Text" style={style}>
        {body}
      </div>
    );
  },

  Markdown({ element }: P<any>) {
    return (
      <div className="ww-markdown" data-spec-type="Markdown">
        {renderMarkdownBlocks(String(element.props?.content ?? ""))}
      </div>
    );
  },

  Listbox({ element, emit, bindings }: P<any>) {
    const items: Array<{ value: string; label: string }> = element.props?.items || [];
    const [boundValue, setBoundValue] = useBoundProp<string>(element.props?.value, bindings?.value);
    const [localValue, setLocalValue] = useState<string | undefined>(element.props?.value);
    const current = bindings?.value ? boundValue : localValue ?? element.props?.value;
    const select = (value: string) => {
      if (bindings?.value) setBoundValue(value);
      else setLocalValue(value);
      emit("change");
      emit("select");
    };
    return (
      <div className="ww-card ww-listbox" data-spec-type="Listbox" role="listbox" aria-label={element.props?.label}>
        {element.props?.label ? <div className="ww-label">{element.props.label}</div> : null}
        {items.map((item) => {
          const active = item.value === current;
          return (
            <button
              key={item.value}
              type="button"
              role="option"
              aria-selected={active}
              className={`ww-list-item${active ? " active" : ""}`}
              onClick={() => select(item.value)}
            >
              {item.label}
            </button>
          );
        })}
      </div>
    );
  },

  Table({ element, emit, bindings }: P<any>) {
    const columns: Array<{ label: string; width?: number; align?: "left" | "right" }> = element.props?.columns || [];
    const rows: Array<{ value: string; cells: string[] }> = element.props?.rows || [];
    const [boundValue, setBoundValue] = useBoundProp<string>(element.props?.value, bindings?.value);
    const [localValue, setLocalValue] = useState<string | undefined>(element.props?.value);
    const current = bindings?.value ? boundValue : localValue ?? element.props?.value;
    const select = (value: string) => {
      if (bindings?.value) setBoundValue(value);
      else setLocalValue(value);
      emit("change");
      emit("select");
    };
    return (
      <div className="ww-card ww-table-wrap" data-spec-type="Table">
        {element.props?.label ? <h3 className="ww-card-head"><span>{element.props.label}</span></h3> : null}
        <table className="ww-table">
          <thead>
            <tr>
              {columns.map((col, i) => (
                <th key={i} className={col.align === "right" ? "num" : undefined}>
                  {renderInlineMarkdown(String(col.label ?? ""))}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const active = row.value === current;
              return (
                <tr
                  key={row.value}
                  className={active ? "active" : undefined}
                  onClick={() => select(row.value)}
                >
                  {row.cells.map((cell, j) => (
                    <td key={j} className={columns[j]?.align === "right" ? "num" : undefined}>
                      {renderInlineMarkdown(String(cell ?? ""))}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  },

  Dialog({ element, children, emit, bindings }: P<any>) {
    const { open = false, title, dismissible = true } = element.props || {};
    const [boundOpen, setBoundOpen] = useBoundProp<boolean>(open, bindings?.open);
    const [localOpen, setLocalOpen] = useState<boolean>(Boolean(open));
    useEffect(() => {
      if (!bindings?.open) setLocalOpen(Boolean(open));
    }, [open, bindings?.open]);
    const isOpen = bindings?.open ? Boolean(boundOpen) : localOpen;
    if (!isOpen) return null;
    const close = () => {
      if (!dismissible) return;
      if (bindings?.open) setBoundOpen(false);
      else setLocalOpen(false);
      emit("close");
    };
    return (
      <div className="ww-dialog-backdrop" data-spec-type="Dialog" onClick={close}>
        <div className="ww-dialog" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
          <div className="ww-dialog-head">
            <strong>{title || "Dialog"}</strong>
            {dismissible ? (
              <button type="button" onClick={close} aria-label="Close">
                ×
              </button>
            ) : null}
          </div>
          <div className="ww-dialog-body">{children}</div>
        </div>
      </div>
    );
  },

  Input({ element, emit, bindings }: P<any>) {
    const { placeholder, label } = element.props || {};
    const [boundValue, setBoundValue] = useBoundProp<string>(element.props?.value, bindings?.value);
    const [localValue, setLocalValue] = useState<string>(String(element.props?.value ?? ""));
    const value = bindings?.value ? String(boundValue ?? "") : localValue;
    return (
      <label className="ww-field" data-spec-type="Input">
        {label ? <span className="ww-label">{label}</span> : null}
        <input
          type="text"
          className="ww-input"
          value={value}
          placeholder={placeholder}
          onChange={(e) => {
            if (bindings?.value) setBoundValue(e.target.value);
            else setLocalValue(e.target.value);
            emit("change");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") emit("submit");
          }}
        />
      </label>
    );
  },

  Textarea({ element, emit, bindings }: P<any>) {
    const { placeholder, label, submitShortcut = "mod+enter" } = element.props || {};
    const [boundValue, setBoundValue] = useBoundProp<string>(element.props?.value, bindings?.value);
    const [localValue, setLocalValue] = useState<string>(String(element.props?.value ?? ""));
    const value = bindings?.value ? String(boundValue ?? "") : localValue;
    return (
      <label className="ww-field" data-spec-type="Textarea">
        {label ? <span className="ww-label">{label}</span> : null}
        <textarea
          className="ww-textarea"
          value={value}
          placeholder={placeholder}
          rows={4}
          onChange={(e) => {
            if (bindings?.value) setBoundValue(e.target.value);
            else setLocalValue(e.target.value);
            emit("change");
          }}
          onKeyDown={(e) => {
            if (submitShortcut === "enter" && e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              emit("submit");
            } else if (submitShortcut === "mod+enter" && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              emit("submit");
            }
          }}
        />
      </label>
    );
  },

  CheckboxGroup({ element, emit, bindings }: P<any>) {
    const items: Array<{ value: string; label: string }> = element.props?.items || [];
    const [boundValue, setBoundValue] = useBoundProp<string[]>(element.props?.value, bindings?.value);
    const [localValue, setLocalValue] = useState<string[]>(Array.isArray(element.props?.value) ? element.props.value : []);
    const selected = new Set(bindings?.value ? boundValue || [] : localValue);
    const toggle = (val: string) => {
      const next = new Set(selected);
      if (next.has(val)) next.delete(val);
      else next.add(val);
      const arr = [...next];
      if (bindings?.value) setBoundValue(arr);
      else setLocalValue(arr);
      emit("change");
    };
    return (
      <fieldset className="ww-card ww-checkboxes" data-spec-type="CheckboxGroup">
        {element.props?.label ? <legend className="ww-label">{element.props.label}</legend> : null}
        <div className="ww-check-row">
          {items.map((item) => (
            <label key={item.value} className="ww-check-item">
              <input type="checkbox" checked={selected.has(item.value)} onChange={() => toggle(item.value)} />
              <span>{item.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
    );
  },

  Tabs({ element, children, emit, bindings }: P<any>) {
    const items: Array<{ value: string; label: string }> = element.props?.items || [];
    const [boundValue, setBoundValue] = useBoundProp<string>(element.props?.value, bindings?.value);
    const [localValue, setLocalValue] = useState<string>(element.props?.value ?? items[0]?.value ?? "");
    const activeValue = bindings?.value ? boundValue ?? items[0]?.value ?? "" : localValue;
    const activeIndex = Math.max(0, items.findIndex((item) => item.value === activeValue));
    const childArray = React.Children.toArray(children);
    return (
      <div className="ww-tabs" data-spec-type="Tabs">
        <div className="ww-tab-bar" role="tablist" aria-label={element.props?.label}>
          {items.map((item) => {
            const active = item.value === (items[activeIndex]?.value ?? "");
            return (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={active}
                className={`ww-tab${active ? " active" : ""}`}
                onClick={() => {
                  if (bindings?.value) setBoundValue(item.value);
                  else setLocalValue(item.value);
                  emit("change");
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>
        <div className="ww-tab-panel" role="tabpanel">
          {childArray.length > 0 ? childArray[Math.min(activeIndex, childArray.length - 1)] : null}
        </div>
      </div>
    );
  },

  ScrollArea({ element }: P<any>) {
    const { lines, content, mode = "plain", stickToEnd, highlightQuery, label } = element.props || {};
    const ref = useRef<HTMLDivElement>(null);
    const textLines: string[] = Array.isArray(lines) ? lines : String(content ?? "").split("\n");
    useEffect(() => {
      if (stickToEnd && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
    }, [stickToEnd, textLines.length]);
    return (
      <div className="ww-card ww-scroll-wrap" data-spec-type="ScrollArea">
        {label ? <h3 className="ww-card-head"><span>{label}</span></h3> : null}
        <div ref={ref} className={`ww-scroll ww-scroll-${mode}`}>
          {mode === "markdown" ? (
            renderMarkdownBlocks(textLines.join("\n"))
          ) : mode === "diff" ? (
            <pre className="ww-diff">
              {textLines.map((line, i) => {
                const cls = line.startsWith("+")
                  ? "diff-add"
                  : line.startsWith("-")
                    ? "diff-del"
                    : line.startsWith("@@")
                      ? "diff-hunk"
                      : "";
                return (
                  <div key={i} className={cls}>
                    {highlightText(line, highlightQuery)}
                  </div>
                );
              })}
            </pre>
          ) : (
            <pre className="ww-plain">
              {textLines.map((line, i) => (
                <div key={i}>{highlightText(line, highlightQuery)}</div>
              ))}
            </pre>
          )}
        </div>
      </div>
    );
  },

  Button({ element, emit }: P<any>) {
    const { label = "Button", tone, disabled } = element.props || {};
    const cls = tone === "primary" ? "ww-btn ww-btn-primary" : tone === "destructive" ? "ww-btn ww-btn-destructive" : "ww-btn";
    return (
      <button
        type="button"
        className={cls}
        data-spec-type="Button"
        disabled={Boolean(disabled)}
        onClick={() => emit("press")}
      >
        {label}
      </button>
    );
  },

  Meter({ element }: P<any>) {
    const { value = 0, label, tone } = element.props || {};
    const clamped = Math.max(0, Math.min(1, Number(value) || 0));
    return (
      <div className="ww-card ww-meter" data-spec-type="Meter">
        <div className="ww-meter-head">
          <span className="ww-label">{label || ""}</span>
          <span className="ww-mono-val">{Math.round(clamped * 100)}%</span>
        </div>
        <div className="ww-meter-track">
          <div
            className="ww-meter-fill"
            style={{ width: `${clamped * 100}%`, background: toneColor(tone) ?? "var(--ww-accent)" }}
          />
        </div>
      </div>
    );
  },

  Sparkline({ element }: P<any>) {
    const { values = [], label, min, max, tone } = element.props || {};
    const nums: number[] = Array.isArray(values) ? values.map(Number) : [];
    const points: Array<[number, number]> = nums.map((v, i) => [i, v]);
    const { paths } = computeLinePaths([{ name: label || "spark", points }], 240, 44, min, max);
    return (
      <div className="ww-card ww-sparkline" data-spec-type="Sparkline">
        {label ? <div className="ww-label">{label}</div> : null}
        <svg viewBox="0 0 240 44" preserveAspectRatio="none" className="ww-spark-svg">
          {paths[0] ? (
            <path
              d={paths[0].d}
              fill="none"
              stroke={toneColor(tone) ?? SERIES_COLORS[0]}
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
        </svg>
      </div>
    );
  },

  Chart({ element }: P<any>) {
    const rawSeries: Array<{ values: number[]; tone?: string }> = element.props?.series || [];
    const mapped = rawSeries.map((s, idx) => ({
      name: `Series ${idx + 1}`,
      points: (s.values || []).map((v, i): [number, number] => [i, Number(v)]),
      tone: s.tone,
    }));
    const { paths, min, max } = computeLinePaths(mapped, 400, 140, element.props?.min, element.props?.max);
    return (
      <div className="ww-card ww-chart" data-spec-type="Chart">
        <svg viewBox="0 0 400 140" preserveAspectRatio="none" role="img" aria-label="Chart">
          {[35, 70, 105].map((y) => (
            <line key={y} x1="0" y1={y} x2="400" y2={y} stroke="var(--ww-border)" strokeDasharray="3 3" />
          ))}
          {paths.map((p, i) => (
            <path
              key={i}
              d={p.d}
              fill="none"
              stroke={toneColor(mapped[i]?.tone) ?? SERIES_COLORS[i % SERIES_COLORS.length]}
              strokeWidth={2.2}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        <div className="ww-range">range {formatNumber(min)} – {formatNumber(max)}</div>
      </div>
    );
  },

  Canvas({ element }: P<any>) {
    const shapes: Array<any> = element.props?.shapes || [];
    let maxX = 10;
    let maxY = 10;
    for (const s of shapes) {
      if (s.kind === "point") {
        maxX = Math.max(maxX, s.x + 1);
        maxY = Math.max(maxY, s.y + 1);
      } else if (s.kind === "line") {
        maxX = Math.max(maxX, s.x0 + 1, s.x1 + 1);
        maxY = Math.max(maxY, s.y0 + 1, s.y1 + 1);
      } else if (s.kind === "rect") {
        maxX = Math.max(maxX, s.x + s.width + 1);
        maxY = Math.max(maxY, s.y + s.height + 1);
      } else if (s.kind === "circle") {
        maxX = Math.max(maxX, s.x + s.radius + 1);
        maxY = Math.max(maxY, s.y + s.radius + 1);
      }
    }
    return (
      <svg
        className="ww-card ww-draw-canvas"
        data-spec-type="Canvas"
        viewBox={`0 0 ${maxX} ${maxY}`}
        preserveAspectRatio="xMidYMid meet"
      >
        {shapes.map((s, i) => {
          const color = cssColor(s.color) ?? SERIES_COLORS[0];
          if (s.kind === "point") return <circle key={i} cx={s.x} cy={s.y} r={0.4} fill={color} />;
          if (s.kind === "line") return <line key={i} x1={s.x0} y1={s.y0} x2={s.x1} y2={s.y1} stroke={color} strokeWidth={0.4} />;
          if (s.kind === "rect") return <rect key={i} x={s.x} y={s.y} width={s.width} height={s.height} fill="none" stroke={color} strokeWidth={0.4} />;
          if (s.kind === "circle") return <circle key={i} cx={s.x} cy={s.y} r={s.radius} fill="none" stroke={color} strokeWidth={0.4} />;
          return null;
        })}
      </svg>
    );
  },

  Stat({ element }: P<any>) {
    const { title, value, unit, delta, tag, tagTone, tone } = element.props || {};
    return (
      <section className="ww-kpi" data-spec-type="Stat">
        <div className="ww-kpi-top">
          <div className="ww-kpi-label">{title || ""}</div>
          <TagBadge tag={tag} tone={tagTone} />
        </div>
        <div className="ww-kpi-val" style={{ color: toneColor(tone) ?? "var(--ww-accent)" }}>
          {formatNumber(value)}
          {unit ? <span className="ww-kpi-unit"> {unit}</span> : null}
        </div>
        {delta !== undefined ? <div className="ww-kpi-sub">{formatNumber(delta)}</div> : null}
      </section>
    );
  },

  BarChart({ element }: P<any>) {
    const { title, subtitle, tag, tagTone, bars = [], max: fixedMax } = element.props || {};
    const max = fixedMax ?? (Math.max(0, ...bars.map((b: any) => Number(b.value) || 0)) || 1);
    return (
      <section className="ww-card ww-barchart" data-spec-type="BarChart">
        {title ? (
          <h3 className="ww-card-head">
            <span>{title}</span>
            <TagBadge tag={tag} tone={tagTone} />
          </h3>
        ) : null}
        {subtitle ? <p className="ww-card-sub">{subtitle}</p> : null}
        <div className="ww-bars">
          {bars.map((b: any, i: number) => {
            const pct = Math.max(0, Math.min(100, ((Number(b.value) || 0) / max) * 100));
            return (
              <div key={i} className="ww-bar-row">
                <span className="ww-bar-label">{b.label}</span>
                <span className="ww-bar-track">
                  <span
                    className="ww-bar-fill"
                    style={{ width: `${pct}%`, background: toneColor(b.tone) ?? SERIES_COLORS[i % SERIES_COLORS.length] }}
                  />
                </span>
                <span className="ww-bar-val">{formatNumber(b.value)}</span>
              </div>
            );
          })}
        </div>
      </section>
    );
  },

  LineChart({ element }: P<any>) {
    const { title, subtitle, tag, tagTone, series = [], min: fixedMin, max: fixedMax } = element.props || {};
    const { paths, min, max } = computeLinePaths(series, 400, 140, fixedMin, fixedMax);
    return (
      <section className="ww-card ww-linechart" data-spec-type="LineChart">
        {title ? (
          <h3 className="ww-card-head">
            <span>{title}</span>
            <TagBadge tag={tag} tone={tagTone} />
          </h3>
        ) : null}
        {subtitle ? <p className="ww-card-sub">{subtitle}</p> : null}
        <svg viewBox="0 0 400 140" preserveAspectRatio="none" role="img" aria-label={title || "Line chart"}>
          {[35, 70, 105].map((y) => (
            <line key={y} x1="0" y1={y} x2="400" y2={y} stroke="var(--ww-border)" strokeDasharray="3 3" />
          ))}
          {paths.map((p, i) => (
            <path
              key={i}
              d={p.d}
              fill="none"
              stroke={toneColor(series[i]?.tone) ?? SERIES_COLORS[i % SERIES_COLORS.length]}
              strokeWidth={2.2}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        <div className="ww-legend">
          {series.map((s: any, i: number) => (
            <span key={i}>
              <i className="ww-dot" style={{ background: toneColor(s.tone) ?? SERIES_COLORS[i % SERIES_COLORS.length] }} />
              {s.name}: <strong>{formatNumber(s.points?.at(-1)?.[1])}</strong>
            </span>
          ))}
          <span className="ww-range">range {formatNumber(min)} – {formatNumber(max)}</span>
        </div>
      </section>
    );
  },

  Figure({ element }: P<any>) {
    const { title, subtitle, svg = "", caption, tag, tagTone } = element.props || {};
    const safeSvg = sanitizeSvg(String(svg));
    return (
      <figure className="ww-card ww-figure" data-spec-type="Figure">
        {title || tag ? (
          <div className="ww-card-head">
            <span>{title ? renderInlineMarkdown(String(title)) : ""}</span>
            <TagBadge tag={tag} tone={tagTone} />
          </div>
        ) : null}
        {subtitle ? <p className="ww-card-sub">{renderInlineMarkdown(String(subtitle))}</p> : null}
        <div className="ww-figure-svg" dangerouslySetInnerHTML={{ __html: safeSvg }} />
        {caption ? <figcaption className="ww-figure-cap">{renderInlineMarkdown(String(caption))}</figcaption> : null}
      </figure>
    );
  },

  Details({ element, children }: P<any>) {
    const { summary = "Details", open = false } = element.props || {};
    return (
      <details className="ww-details" data-spec-type="Details" open={Boolean(open)}>
        <summary className="ww-details-summary">{renderInlineMarkdown(String(summary))}</summary>
        <div className="ww-details-body">{children}</div>
      </details>
    );
  },

  Plot({ element }: P<any>) {
    const props = (element.props || {}) as PlotProps;
    const allSeries = props.series || [];
    const [manualHidden, setManualHidden] = useState<Set<string>>(() => new Set());
    const [disabledTags, setDisabledTags] = useState<Set<string>>(() => new Set());
    const [zoomQuadrant, setZoomQuadrant] = useState<boolean>(false);
    const [tip, setTip] = useState<{ xPct: number; yPct: number; head: string; body: string; color: string } | null>(null);
    const clipId = useMemo(() => `ww-pc-${Math.random().toString(36).slice(2, 9)}`, []);

    const hidden = useMemo(
      () => resolveHiddenSeries(props, manualHidden, disabledTags),
      [props, manualHidden, disabledTags],
    );

    const toggleSeries = (id: string) => {
      setManualHidden((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      setTip(null);
    };

    const toggleTag = (tagId: string) => {
      setDisabledTags((prev) => {
        const next = new Set(prev);
        if (next.has(tagId)) next.delete(tagId);
        else next.add(tagId);
        if (resolveHiddenSeries(props, manualHidden, next).size >= allSeries.length) return prev;
        return next;
      });
      setTip(null);
    };

    const { lay, placedLabels } = useMemo(() => {
      const computed = computePlotLayout(props, hidden, zoomQuadrant);
      const labelItems: Array<{ key: string; cx: number; cy: number; text: string }> = [];
      for (const s of allSeries) {
        if (hidden.has(s.id)) continue;
        const kind = s.kind ?? "line+points";
        if (kind === "bar" || kind === "line") continue;
        const ax = s.axis ?? "left";
        s.points.forEach((p, pi) => {
          if (p.label) labelItems.push({ key: `${s.id}:${pi}`, cx: computed.sx(p.x), cy: computed.sy(p.y, ax), text: p.label });
        });
      }
      const placedIdx = placePlotLabels(labelItems, { L: computed.L, R: computed.R, T: computed.T, B: computed.B });
      const labels = new Map<string, { x: number; y: number; anchor: "start" | "end"; text: string }>();
      placedIdx.forEach((pl, i) => labels.set(labelItems[i].key, pl));
      return { lay: computed, placedLabels: labels };
    }, [props, hidden, zoomQuadrant, allSeries]);
    const { W, H, L, R, T, B, sx, sy, barSeriesIds } = lay;
    const nBars = Math.max(1, barSeriesIds.length);
    const catStep = lay.categories.length > 0 ? (R - L) / lay.categories.length : 60;
    const barW = Math.min(44, (catStep * 0.68) / nBars);

    return (
      <section className="ww-card ww-plot" data-spec-type="Plot">
        {props.title || props.tag ? (
          <div className="ww-card-head">
            <span>{props.title ? renderInlineMarkdown(String(props.title)) : ""}</span>
            <TagBadge tag={props.tag} tone={props.tagTone} />
          </div>
        ) : null}
        {props.subtitle ? <p className="ww-card-sub">{renderInlineMarkdown(String(props.subtitle))}</p> : null}
        {Array.isArray(props.filters) && props.filters.length > 0 ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 4 }}>
            {props.filters.map((fg) => (
              <div key={fg.id} className="ww-plot-legend" role="group" aria-label={fg.label} style={{ alignItems: "center" }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--ww-muted)", marginRight: 2 }}>{fg.label}:</span>
                {fg.items.map((it) => {
                  const isOff = disabledTags.has(it.id);
                  return (
                    <button
                      key={it.id}
                      type="button"
                      className={`ww-plot-pill${isOff ? " is-hidden" : ""}`}
                      aria-pressed={!isOff}
                      onClick={() => toggleTag(it.id)}
                    >
                      <span>{isOff ? "○" : "●"} {it.label}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        ) : null}
        {allSeries.length > 1 || props.quadrant ? (
          <div className="ww-plot-legend" role="group" aria-label="Toggle series">
            {allSeries.map((s, si) => {
              const isHidden = hidden.has(s.id);
              const col = seriesColor(s, si, false);
              return (
                <button
                  key={s.id}
                  type="button"
                  className={`ww-plot-pill${isHidden ? " is-hidden" : ""}`}
                  aria-pressed={!isHidden}
                  onClick={() => toggleSeries(s.id)}
                  title={isHidden ? `Show ${s.name}` : `Hide ${s.name}`}
                >
                  <span className="ww-plot-swatch" style={{ background: col }} />
                  <span>{s.name}</span>
                </button>
              );
            })}
            {props.quadrant ? (
              <button
                type="button"
                className="ww-plot-pill"
                aria-pressed={zoomQuadrant}
                style={zoomQuadrant ? { borderColor: "var(--ww-accent)", background: "var(--ww-accent-bg)", color: "var(--ww-accent-text)" } : undefined}
                onClick={() => { setZoomQuadrant((z) => !z); setTip(null); }}
                title="Zoom strictly into the positive strict-dominance quadrant"
              >
                <span>{zoomQuadrant ? "⊖ Full View" : "⊕ Zoom Quadrant"}</span>
              </button>
            ) : null}
          </div>
        ) : null}
        <div className="ww-plot-svg-wrap" onMouseLeave={() => setTip(null)}>
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={props.title || "Interactive Plot"}>
            <defs>
              <clipPath id={clipId}><rect x={L} y={T} width={Math.max(0, R - L)} height={Math.max(0, B - T)} /></clipPath>
            </defs>
            {props.quadrant ? (() => {
              const qx = Math.max(L, Math.min(R, sx(props.quadrant.x0)));
              const qy = Math.max(T, Math.min(B, sy(props.quadrant.y0, "left")));
              return (
                <g>
                  <rect x={qx} y={T} width={Math.max(0, R - qx)} height={Math.max(0, qy - T)} fill="var(--teal)" fillOpacity={0.08} />
                  {props.quadrant.label ? (
                    <text x={R - 8} y={T + 15} textAnchor="end" fontSize={10.5} fontWeight={600} fill="var(--teal)">
                      {props.quadrant.label}
                    </text>
                  ) : null}
                </g>
              );
            })() : null}

            {lay.yTicks.map((tk, i) => (
              <g key={`yl${i}`}>
                <line x1={L} y1={tk.pos} x2={R} y2={tk.pos} stroke="var(--svg-grid)" strokeWidth={1} />
                <text x={L - 8} y={tk.pos + 4} textAnchor="end" fontSize={12} fill="var(--svg-muted)">{tk.label}</text>
              </g>
            ))}
            {lay.xTicks.map((tk, i) => (
              <g key={`x${i}`}>
                <line x1={tk.pos} y1={T} x2={tk.pos} y2={B} stroke="var(--svg-grid)" strokeWidth={0.8} />
                <text x={tk.pos} y={B + 18} textAnchor="middle" fontSize={12} fill="var(--svg-muted)">{tk.label}</text>
              </g>
            ))}
            {lay.yRightTicks.map((tk, i) => (
              <text key={`yr${i}`} x={R + 8} y={tk.pos + 4} textAnchor="start" fontSize={12} fill="var(--amber)">{tk.label}</text>
            ))}
            <line x1={L} y1={B} x2={R} y2={B} stroke="var(--svg-axis)" strokeWidth={1.2} />
            <line x1={L} y1={T} x2={L} y2={B} stroke="var(--svg-axis)" strokeWidth={1.2} />

            {(props.refLines || []).map((rl, i) => {
              const col = rl.color || "var(--amber)";
              const dash = rl.dashed !== false ? "5 4" : undefined;
              if (rl.axis === "x") {
                const px = sx(rl.value);
                if (px < L - 1 || px > R + 1) return null;
                return (
                  <g key={`rl${i}`}>
                    <line x1={px} y1={T} x2={px} y2={B} stroke={col} strokeWidth={1.4} strokeDasharray={dash} />
                    {rl.label ? <text x={px - 6} y={B - 8} textAnchor="end" fontSize={11} fontWeight={600} fill={col}>{rl.label}</text> : null}
                  </g>
                );
              }
              const py = sy(rl.value, "left");
              if (py < T - 1 || py > B + 1) return null;
              return (
                <g key={`rl${i}`}>
                  <line x1={L} y1={py} x2={R} y2={py} stroke={col} strokeWidth={1.2} strokeDasharray={dash} />
                  {rl.label ? <text x={R - 6} y={py - 5} textAnchor="end" fontSize={10} fill={col}>{rl.label}</text> : null}
                </g>
              );
            })}

            <g clipPath={`url(#${clipId})`}>
            {allSeries.map((s, si) => {
              if (hidden.has(s.id)) return null;
              const col = seriesColor(s, si, false);
              const kind = s.kind ?? "line+points";
              const ax = s.axis ?? "left";
              if (kind === "bar") {
                const bi = barSeriesIds.indexOf(s.id);
                const off = (bi - (nBars - 1) / 2) * (barW + 3);
                const seriesZeroY = Math.min(B, Math.max(T, sy(0, ax)));
                return (
                  <g key={s.id}>
                    {s.points.map((p, pi) => {
                      const cx = sx(p.x) + off;
                      const py = sy(p.y, ax);
                      const top = Math.min(py, seriesZeroY);
                      const bh = Math.max(2, Math.abs(seriesZeroY - py));
                      const body = p.tooltip || `${p.x}: ${formatNumber(p.y)}${ax === "right" ? props.yRightSuffix ?? "" : props.ySuffix ?? ""}`;
                      const bcol = p.color || col;
                      return (
                        <g
                          key={pi}
                          style={{ cursor: "pointer" }}
                          onMouseEnter={() => setTip({ xPct: (cx / W) * 100, yPct: (top / H) * 100, head: `${s.name} · ${p.label || p.x}`, body, color: bcol })}
                        >
                          <rect x={cx - barW / 2} y={top} width={barW} height={bh} rx={3} fill={bcol} fillOpacity={0.84} />
                          {p.yMin !== undefined && p.yMax !== undefined ? (
                            <g stroke="var(--svg-ink)" strokeWidth={1.6}>
                              <line x1={cx} y1={sy(p.yMax, ax)} x2={cx} y2={sy(p.yMin, ax)} />
                              <line x1={cx - 5} y1={sy(p.yMax, ax)} x2={cx + 5} y2={sy(p.yMax, ax)} />
                              <line x1={cx - 5} y1={sy(p.yMin, ax)} x2={cx + 5} y2={sy(p.yMin, ax)} />
                            </g>
                          ) : null}
                        </g>
                      );
                    })}
                  </g>
                );
              }
              const pathD = kind !== "scatter" && s.points.length >= 2
                ? s.points.map((p, i) => `${i ? "L" : "M"}${sx(p.x).toFixed(1)},${sy(p.y, ax).toFixed(1)}`).join(" ")
                : "";
              return (
                <g key={s.id}>
                  {pathD ? (
                    <path d={pathD} fill="none" stroke={col} strokeWidth={2.2} strokeDasharray={s.dashed ? "6 4" : undefined} />
                  ) : null}
                  {kind !== "line" ? s.points.map((p, pi) => {
                    const cx = sx(p.x);
                    const cy = sy(p.y, ax);
                    const rad = p.r ?? (kind === "scatter" ? 5.5 : 4.2);
                    const body = p.tooltip || `x=${p.x}${props.xSuffix ?? ""}, y=${formatNumber(p.y)}${ax === "right" ? props.yRightSuffix ?? "" : props.ySuffix ?? ""}`;
                    return (
                      <g
                        key={pi}
                        style={{ cursor: "pointer" }}
                        onMouseEnter={() => setTip({ xPct: (cx / W) * 100, yPct: (cy / H) * 100, head: p.label ? `${p.label} (${s.name})` : s.name, body, color: col })}
                      >
                        <circle cx={cx} cy={cy} r={rad + 5} fill="transparent" />
                        <circle cx={cx} cy={cy} r={rad} fill={col} stroke="var(--dot-ring)" strokeWidth={1.5} />
                        {(() => {
                          const pl = placedLabels.get(`${s.id}:${pi}`);
                          return pl ? (
                            <text x={pl.x} y={pl.y} textAnchor={pl.anchor} fontSize={11} fontWeight={600} fill="var(--svg-sub)">{pl.text}</text>
                          ) : null;
                        })()}
                      </g>
                    );
                  }) : null}
                </g>
              );
            })}
            </g>

            {props.xLabel ? (
              <text x={(L + R) / 2} y={H - 8} textAnchor="middle" fontSize={12.5} fontWeight={600} fill="var(--svg-sub)">{props.xLabel}</text>
            ) : null}
            {props.yLabel ? (
              <text x={16} y={(T + B) / 2} textAnchor="middle" fontSize={12.5} fontWeight={600} fill="var(--svg-sub)" transform={`rotate(-90 16 ${(T + B) / 2})`}>{props.yLabel}</text>
            ) : null}
            {props.yRightLabel && lay.hasRight ? (
              <text x={W - 14} y={(T + B) / 2} textAnchor="middle" fontSize={12} fontWeight={600} fill="var(--amber)" transform={`rotate(90 ${W - 14} ${(T + B) / 2})`}>{props.yRightLabel}</text>
            ) : null}
          </svg>
          {tip ? (
            <div className="ww-plot-tip" style={{ left: `${Math.max(14, Math.min(86, tip.xPct))}%`, top: `${Math.max(12, tip.yPct)}%` }}>
              <strong style={{ color: tip.color }}>{tip.head}</strong>
              {"\n"}
              {tip.body}
            </div>
          ) : null}
        </div>
        {props.caption ? <div className="ww-figure-cap">{renderInlineMarkdown(String(props.caption))}</div> : null}
      </section>
    );
  },

  Slider({ element, emit, bindings }: P<any>) {
    const { label = "Value", min = 0, max = 100, step = 1, unit = "", showSign = false } = element.props || {};
    const [boundValue, setBoundValue] = useBoundProp<number>(element.props?.value, bindings?.value);
    const [localValue, setLocalValue] = useState<number>(Number(element.props?.value ?? min));
    const val = bindings?.value ? Number(boundValue ?? min) : localValue;
    const sign = showSign && val > 0 ? "+" : "";
    return (
      <label className="ww-slider" data-spec-type="Slider">
        <div className="ww-slider-top">
          <span>{renderInlineMarkdown(String(label))}</span>
          <span className="ww-slider-val">{`${sign}${val}${unit}`}</span>
        </div>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={val}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (bindings?.value) setBoundValue(n);
            else setLocalValue(n);
            emit("change");
          }}
        />
      </label>
    );
  },

  FlowGraph({ element }: P<any>) {
    const props = (element.props || {}) as FlowGraphProps & { hyperedge?: { w_e: number; l1: number; l2: number } };
    const built = props.hyperedge
      ? buildHyperedgeGadget(Number(props.hyperedge.w_e), Number(props.hyperedge.l1), Number(props.hyperedge.l2))
      : { nodes: props.nodes || [], edges: props.edges || [] };
    const { nodes, edges } = built;

    // Track manual node toggles; auto-snap to exact min-cut whenever capacities change unless user clicked a node
    const capSig = `${props.hyperedge?.w_e ?? ""}|${props.hyperedge?.l1 ?? ""}|${props.hyperedge?.l2 ?? ""}`;
    const [manualVarInT, setManualVarInT] = useState<Set<string> | null>(null);
    const [lastSig, setLastSig] = useState<string>(capSig);
    const [tip, setTip] = useState<{ xPct: number; yPct: number; text: string } | null>(null);

    if (capSig !== lastSig) {
      setLastSig(capSig);
      setManualVarInT(null);
    }

    const opt = solveExactMinCut(nodes, edges);
    const activeVarsInT = manualVarInT ?? new Set(nodes.filter((n) => n.movable && opt.optInT.has(n.id)).map((n) => n.id));
    const res = evaluatePartition(nodes, edges, activeVarsInT, opt);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const vars = nodes.filter((n) => n.movable);
    const movedVars = vars.filter((v) => res.inT.has(v.id)).map((v) => v.label);
    const stayedVars = vars.filter((v) => !res.inT.has(v.id)).map((v) => v.label);
    const isOpt = Math.abs(res.cutCap - res.optCap) < 1e-6;
    const copyCount = movedVars.length > 0 && stayedVars.length > 0 ? 2 : 1;

    const toggleVar = (id: string) => {
      const next = new Set(activeVarsInT);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      setManualVarInT(next);
    };

    return (
      <section className="ww-card ww-flow" data-spec-type="FlowGraph">
        {props.title || props.tag || manualVarInT ? (
          <div className="ww-card-head">
            <span>{props.title ? renderInlineMarkdown(String(props.title)) : ""}</span>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              {manualVarInT ? (
                <button type="button" className="ww-btn ww-btn-primary" onClick={() => setManualVarInT(null)}>
                  Snap to Exact Min-Cut
                </button>
              ) : null}
              <TagBadge tag={props.tag} tone={props.tagTone} />
            </div>
          </div>
        ) : null}
        <div className="ww-plot-svg-wrap" onMouseLeave={() => setTip(null)}>
          <svg viewBox="0 0 920 290" role="img" aria-label={props.title || "Flow Graph"}>
            {edges.map((e, idx) => {
              const a = byId.get(e.from);
              const b = byId.get(e.to);
              if (!a || !b) return null;
              const isCut = res.cutEdges.has(idx);
              const isInf = e.cap === "inf";
              const col = isCut ? "var(--danger)" : isInf ? "var(--svg-axis)" : "var(--blue)";
              const mx = (a.x + b.x) / 2;
              const my = (a.y + b.y) / 2 - 7;
              const lbl = e.label ?? (isInf ? "∞" : String(e.cap));
              return (
                <g
                  key={idx}
                  style={{ cursor: "pointer" }}
                  onMouseEnter={() => setTip({ xPct: (mx / 920) * 100, yPct: (my / 290) * 100, text: `${e.from} → ${e.to}: cap ${lbl}${isCut ? " (CUT!)" : ""}` })}
                >
                  <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={col} strokeWidth={isCut ? 2.8 : 1.7} strokeDasharray={isCut ? "6 4" : isInf ? "3 4" : undefined} />
                  <rect x={mx - 26} y={my - 10} width={52} height={17} rx={4} fill="var(--svg-badge)" stroke={col} strokeWidth={0.9} />
                  <text x={mx} y={my + 2} textAnchor="middle" fontSize={10} fontWeight={700} fill={col}>{lbl}</text>
                </g>
              );
            })}
            {nodes.map((n) => {
              const inT = res.inT.has(n.id);
              const fill = n.role === "source" ? "var(--pill-node-A)" : n.role === "sink" ? "var(--pill-node-T)" : inT ? "var(--teal-bg)" : "var(--blue-bg)";
              const stroke = n.role === "source" ? "var(--blue)" : n.role === "sink" ? "var(--teal)" : inT ? "var(--teal)" : "var(--blue)";
              const txt = n.role === "source" || n.role === "sink" ? "#ffffff" : inT ? "var(--teal-ink)" : "var(--blue-ink)";
              return (
                <g
                  key={n.id}
                  className={n.movable ? "ww-flow-node" : undefined}
                  onClick={n.movable ? () => toggleVar(n.id) : undefined}
                  onMouseEnter={() => setTip({ xPct: (n.x / 920) * 100, yPct: ((n.y - 24) / 290) * 100, text: `${n.label} (${inT ? "in T · move to α" : "in S · keep v0"})${n.movable ? " — click to toggle" : ""}` })}
                >
                  {n.role === "aux" ? (
                    <rect x={n.x - 44} y={n.y - 21} width={88} height={42} rx={8} fill={fill} stroke={stroke} strokeWidth={1.8} />
                  ) : (
                    <circle cx={n.x} cy={n.y} r={29} fill={fill} stroke={stroke} strokeWidth={2} />
                  )}
                  <text x={n.x} y={n.y + (n.sub ? -2 : 4)} textAnchor="middle" fontSize={12} fontWeight={700} fill={txt}>{n.label}</text>
                  {n.sub ? <text x={n.x} y={n.y + 12} textAnchor="middle" fontSize={9.5} fill={n.role === "source" || n.role === "sink" ? "rgba(255,255,255,0.85)" : "var(--svg-muted)"}>{n.sub}</text> : null}
                </g>
              );
            })}
          </svg>
          {tip ? (
            <div className="ww-plot-tip" style={{ left: `${Math.max(12, Math.min(88, tip.xPct))}%`, top: `${Math.max(14, tip.yPct)}%` }}>
              {tip.text}
            </div>
          ) : null}
        </div>
        <div className="ww-flow-metrics">
          <div className={`ww-flow-pill${isOpt ? " good" : " warn"}`}>
            <span className="ww-flow-pill-lbl">Cut Capacity</span>
            <span className="ww-flow-pill-val">{res.cutCap.toFixed(0)} {isOpt ? "· OPTIMAL" : `(opt ${res.optCap.toFixed(0)})`}</span>
          </div>
          <div className="ww-flow-pill">
            <span className="ww-flow-pill-lbl">Stay in S (v₀)</span>
            <span className="ww-flow-pill-val">{stayedVars.join(", ") || "none"}</span>
          </div>
          <div className="ww-flow-pill">
            <span className="ww-flow-pill-lbl">Move to T (α)</span>
            <span className="ww-flow-pill-val">{movedVars.join(", ") || "none"}</span>
          </div>
          <div className={`ww-flow-pill${copyCount === 1 ? " good" : " warn"}`}>
            <span className="ww-flow-pill-lbl">Cold Copies</span>
            <span className="ww-flow-pill-val">{copyCount === 1 ? "1 × w_e" : "2 × w_e (split)"}</span>
          </div>
        </div>
        {props.caption ? <div className="ww-figure-cap">{renderInlineMarkdown(String(props.caption))}</div> : null}
      </section>
    );
  },
};
