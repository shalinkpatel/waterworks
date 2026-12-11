// Shared weighted s-t flow / min-cut solver & SVG renderer for the interactive `FlowGraph` component.

export interface FlowNode {
  id: string;
  label: string;
  sub?: string;
  x: number;
  y: number;
  role?: "source" | "sink" | "var" | "aux";
  movable?: boolean;
}

export interface FlowEdge {
  from: string;
  to: string;
  cap: number | "inf";
  label?: string;
}

export interface FlowGraphProps {
  title?: string;
  subtitle?: string;
  tag?: string;
  tagTone?: "accent" | "amber" | "muted";
  nodes: FlowNode[];
  edges: FlowEdge[];
  /** Optional signed unary relief per movable node: positive favors moving to T (sink), negative favors staying in S (source). */
  unaryRelief?: Record<string, number>;
  /** Shared cold hyperedge weight w_e (when modeling an alpha-expansion hyperedge gadget). */
  sharedWeight?: number;
  caption?: string;
  size?: number;
}

export interface CutResult {
  inT: Set<string>;
  cutCap: number;
  cutEdges: Set<number>;
  optInT: Set<string>;
  optCap: number;
  summary: string;
}

const INF_CAP = 1e9;

/** Exact minimum s-t cut via exhaustive enumeration for <=12 non-terminal nodes (instant, zero numerical drift). */
export function solveExactMinCut(nodes: FlowNode[], edges: FlowEdge[]): { optInT: Set<string>; optCap: number } {
  const src = nodes.find((n) => n.role === "source")?.id ?? "s";
  const snk = nodes.find((n) => n.role === "sink")?.id ?? "t";
  const free = nodes.filter((n) => n.id !== src && n.id !== snk).map((n) => n.id);
  const k = Math.min(free.length, 12);

  let bestCap = Infinity;
  let bestMask = 0;

  for (let mask = 0; mask < (1 << k); mask++) {
    let cap = 0;
    let valid = true;
    for (const e of edges) {
      const fromT = e.from === snk ? true : e.from === src ? false : ((mask >> free.indexOf(e.from)) & 1) === 1;
      const toT = e.to === snk ? true : e.to === src ? false : ((mask >> free.indexOf(e.to)) & 1) === 1;
      if (!fromT && toT) {
        if (e.cap === "inf") {
          valid = false;
          break;
        }
        cap += Math.max(0, Number(e.cap) || 0);
        if (cap >= bestCap) {
          valid = false;
          break;
        }
      }
    }
    if (valid && cap < bestCap) {
      bestCap = cap;
      bestMask = mask;
    }
  }

  const optInT = new Set<string>([snk]);
  for (let i = 0; i < k; i++) {
    if ((bestMask >> i) & 1) optInT.add(free[i]);
  }
  return { optInT, optCap: Number.isFinite(bestCap) ? bestCap : 0 };
}

/** Given chosen variable assignments inT (movable vars), optimally places auxiliary nodes and evaluates cut capacity. */
export function evaluatePartition(
  nodes: FlowNode[],
  edges: FlowEdge[],
  varInT: ReadonlySet<string>,
): CutResult {
  const src = nodes.find((n) => n.role === "source")?.id ?? "s";
  const snk = nodes.find((n) => n.role === "sink")?.id ?? "t";
  const auxIds = nodes.filter((n) => n.role === "aux").map((n) => n.id);

  // Optimize aux node sides (typically 2 aux nodes: a_e and b_{e,v}) given fixed movable vars
  let bestCap = Infinity;
  let bestInT = new Set<string>([snk, ...varInT]);
  const ak = Math.min(auxIds.length, 6);
  for (let am = 0; am < (1 << ak); am++) {
    const cand = new Set<string>([snk, ...varInT]);
    for (let i = 0; i < ak; i++) if ((am >> i) & 1) cand.add(auxIds[i]);
    let cap = 0;
    let ok = true;
    for (const e of edges) {
      if (!cand.has(e.from) && cand.has(e.to)) {
        if (e.cap === "inf") { ok = false; break; }
        cap += Math.max(0, Number(e.cap) || 0);
      }
    }
    if (ok && cap < bestCap) {
      bestCap = cap;
      bestInT = cand;
    }
  }

  const cutEdges = new Set<number>();
  edges.forEach((e, idx) => {
    if (!bestInT.has(e.from) && bestInT.has(e.to)) cutEdges.add(idx);
  });

  const { optInT, optCap } = solveExactMinCut(nodes, edges);
  const vars = nodes.filter((n) => n.movable);
  const movedVars = vars.filter((v) => bestInT.has(v.id)).map((v) => v.label);
  const stayedVars = vars.filter((v) => !bestInT.has(v.id)).map((v) => v.label);
  const isOpt = Math.abs(bestCap - optCap) < 1e-6;
  const copyCount = movedVars.length > 0 && stayedVars.length > 0 ? 2 : 1;
  const summary =
    `Cut capacity = ${bestCap.toFixed(0)} (exact optimum = ${optCap.toFixed(0)}${isOpt ? " · OPTIMAL" : ""}) · ` +
    `Stay in S (${stayedVars.join(", ") || "none"}) | Move to T (${movedVars.join(", ") || "none"}) · ` +
    `Cold copies = ${copyCount}`;
  return { inT: bestInT, cutCap: bestCap, cutEdges, optInT, optCap, summary };
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Pure SVG renderer for TUI (supports optional manual node partition override, else exact optimal min-cut). */
export function renderFlowGraphSvg(props: FlowGraphProps, manualVarInT?: ReadonlySet<string> | null): string {
  const { optInT } = solveExactMinCut(props.nodes, props.edges);
  const varsInT = manualVarInT ?? new Set(props.nodes.filter((n) => n.movable && optInT.has(n.id)).map((n) => n.id));
  const res = evaluatePartition(props.nodes, props.edges, varsInT);
  const byId = new Map(props.nodes.map((n) => [n.id, n]));
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 920 310" font-family="DejaVu Sans, sans-serif">`);
  props.edges.forEach((e, idx) => {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b) return;
    const isCut = res.cutEdges.has(idx);
    const isInf = e.cap === "inf";
    const col = isCut ? "var(--danger)" : isInf ? "var(--svg-axis)" : "var(--blue)";
    const dash = isCut ? ' stroke-dasharray="6,4"' : isInf ? ' stroke-dasharray="3,4"' : "";
    const sw = isCut ? 2.6 : 1.7;
    out.push(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${col}" stroke-width="${sw}"${dash}/>`);
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2 - 7;
    const lbl = e.label ?? (isInf ? "∞" : String(e.cap));
    out.push(`<rect x="${(mx - 22).toFixed(1)}" y="${(my - 10).toFixed(1)}" width="44" height="16" rx="4" fill="var(--svg-badge)" stroke="${col}" stroke-width="0.9"/>`);
    out.push(`<text x="${mx.toFixed(1)}" y="${(my + 2).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="700" fill="${col}">${esc(lbl)}</text>`);
  });
  for (const n of props.nodes) {
    const inT = res.inT.has(n.id);
    const fill = n.role === "source" ? "var(--pill-node-A)" : n.role === "sink" ? "var(--pill-node-T)" : inT ? "var(--teal-bg)" : "var(--blue-bg)";
    const stroke = n.role === "source" ? "var(--blue)" : n.role === "sink" ? "var(--teal)" : inT ? "var(--teal)" : "var(--blue)";
    const txt = n.role === "source" || n.role === "sink" ? "#ffffff" : inT ? "var(--teal-ink)" : "var(--blue-ink)";
    if (n.role === "aux") {
      out.push(`<rect x="${n.x - 44}" y="${n.y - 21}" width="88" height="42" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/>`);
    } else {
      out.push(`<circle cx="${n.x}" cy="${n.y}" r="29" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`);
    }
    out.push(`<text x="${n.x}" y="${n.y + (n.sub ? -2 : 4)}" text-anchor="middle" font-size="12" font-weight="700" fill="${txt}">${esc(n.label)}</text>`);
    if (n.sub) out.push(`<text x="${n.x}" y="${n.y + 12}" text-anchor="middle" font-size="9.5" fill="var(--svg-muted)">${esc(n.sub)}</text>`);
  }
  out.push(`<text x="460" y="298" text-anchor="middle" font-size="11" font-weight="600" fill="var(--svg-sub)">${esc(res.summary)}</text>`);
  out.push("</svg>");
  return out.join("");
}

/** Convenience builder for the 3-user shared-hyperedge alpha-expansion gadget parameterized by (w_e, l1, l2). */
export function buildHyperedgeGadget(w_e: number, l1: number, l2: number): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const nodes: FlowNode[] = [
    { id: "s",  label: "s",  sub: "keep v₀", x: 70,  y: 145, role: "source" },
    { id: "ae", label: "a_e", sub: "aux α",  x: 245, y: 65,  role: "aux" },
    { id: "u1", label: "u₁", sub: l1 >= 0 ? `Δ+${l1}` : `Δ${l1}`, x: 460, y: 58,  role: "var", movable: true },
    { id: "u2", label: "u₂", sub: l2 >= 0 ? `Δ+${l2}` : `Δ${l2}`, x: 460, y: 145, role: "var", movable: true },
    { id: "u3", label: "u₃", sub: l2 >= 0 ? `Δ+${l2}` : `Δ${l2}`, x: 460, y: 232, role: "var", movable: true },
    { id: "bv", label: "b_e,v", sub: "aux v₀", x: 675, y: 225, role: "aux" },
    { id: "t",  label: "t",  sub: "move α",  x: 850, y: 145, role: "sink" },
  ];
  const edges: FlowEdge[] = [
    { from: "s", to: "ae", cap: w_e, label: `w_e=${w_e}` },
    { from: "ae", to: "u1", cap: "inf", label: "∞" },
    { from: "ae", to: "u2", cap: "inf", label: "∞" },
    { from: "ae", to: "u3", cap: "inf", label: "∞" },
    { from: "u1", to: "bv", cap: "inf", label: "∞" },
    { from: "u2", to: "bv", cap: "inf", label: "∞" },
    { from: "u3", to: "bv", cap: "inf", label: "∞" },
    { from: "bv", to: "t",  cap: w_e, label: `w_e=${w_e}` },
  ];
  // Unary load relief: positive relief l > 0 means staying in S costs +l (edge u -> t cap l);
  // negative relief l < 0 means moving to T costs +|l| (edge s -> u cap |l|).
  for (const [id, r] of [["u1", l1], ["u2", l2], ["u3", l2]] as const) {
    if (r > 0) edges.push({ from: id, to: "t", cap: r, label: `+${r}` });
    else if (r < 0) edges.push({ from: "s", to: id, cap: -r, label: `${-r}` });
  }
  return { nodes, edges };
}
