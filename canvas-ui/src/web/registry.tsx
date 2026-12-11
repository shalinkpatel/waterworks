import React, { useEffect, useRef, useState } from "react";
import { mathjax } from "mathjax-full/js/mathjax.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { AllPackages } from "mathjax-full/js/input/tex/AllPackages.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import { SafeHandler } from "mathjax-full/js/ui/safe/SafeHandler.js";
import {
  useBoundProp,
  type ComponentRegistry,
  type ComponentRenderProps,
} from "@json-render/react";
import { computeLinePaths, formatNumber } from "../catalog";

// Real MathJax v3 SVG typesetting (self-contained TeX vector glyphs, zero external fonts/CDN).
const mjAdaptor = liteAdaptor();
SafeHandler(RegisterHTMLHandler(mjAdaptor));
const mjDisabled = new Set(["html", "noerrors", "noundefined"]);
const mjPackages = (AllPackages as string[]).filter((n) => !mjDisabled.has(n));
const mjInput = new TeX({ packages: mjPackages, maxBuffer: 20_000, maxMacros: 1_000, tags: "none" });
const mjOutput = new SVG({ fontCache: "none", mtextInheritFont: false });
const mjDoc = mathjax.document("", {
  InputJax: mjInput,
  OutputJax: mjOutput,
  safeOptions: { allow: { URLs: "none", classes: "safe", cssIDs: "safe", styles: "none" } },
});
const mathSvgCache = new Map<string, string>();

function renderMathJaxSvg(latex: string, display: boolean): string {
  const key = `${display ? 1 : 0}\0${latex}`;
  const cached = mathSvgCache.get(key);
  if (cached !== undefined) return cached;
  let out = "";
  try {
    mjInput.reset();
    const node = mjDoc.convert(latex, { display });
    const html = mjAdaptor.outerHTML(node);
    // Greedy match so nested <svg> elements (e.g. \underbrace, \xrightarrow) never truncate early.
    const m = /<svg\b[\s\S]*<\/svg>/.exec(html);
    if (m) {
      out = display ? m[0].replace(/\sstyle="vertical-align:[^"]*"/, "") : m[0];
    } else {
      out = latex;
    }
  } catch {
    out = latex;
  }
  if (mathSvgCache.size > 512) mathSvgCache.clear();
  mathSvgCache.set(key, out);
  return out;
}

function MathHtml({ latex, display = false }: { latex: string; display?: boolean }) {
  const html = renderMathJaxSvg(latex, display);
  return <span className={display ? "ww-math-display" : "ww-math-inline"} dangerouslySetInnerHTML={{ __html: html }} />;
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

function sanitizeSvg(raw: string): string {
  const m = /<svg\b[\s\S]*<\/svg>/i.exec(raw);
  if (!m) return "";
  return m[0]
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(?:xlink:)?href\s*=\s*["']\s*(?:javascript:|data:text\/html)[^"']*["']/gi, "");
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
};
