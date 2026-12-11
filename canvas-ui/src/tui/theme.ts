import { defaultTheme, type Theme } from "tui";

export type TuiThemeMode = "light" | "dark";

export interface TuiPalette {
  readonly mode: TuiThemeMode;
  readonly theme: Theme;
  readonly mathColor: `#${string}`;
  readonly headingFg: `#${string}`;
  readonly bodyFg: `#${string}`;
  readonly mutedFg: `#${string}`;
  readonly faintFg: `#${string}`;
  readonly accentFg: `#${string}`;
  readonly amberFg: `#${string}`;
  readonly borderFg: `#${string}`;
  readonly hatchFg: `#${string}`;
  readonly shadeFg: `#${string}`;
  readonly bar: {
    readonly bg: `#${string}`;
    readonly fg: `#${string}`;
    readonly titleFg: `#${string}`;
    readonly btnBg: `#${string}`;
    readonly btnFg: `#${string}`;
    readonly btnActiveBg: `#${string}`;
    readonly btnActiveFg: `#${string}`;
  };
  readonly modal: {
    readonly bg: `#${string}`;
    readonly fg: `#${string}`;
    readonly muted: `#${string}`;
    readonly faint: `#${string}`;
    readonly border: `#${string}`;
    readonly div: `#${string}`;
    readonly selBg: `#${string}`;
    readonly selFg: `#${string}`;
    readonly replyFg: `#${string}`;
  };
  readonly tooltip: {
    readonly bg: `#${string}`;
    readonly fg: `#${string}`;
    readonly crosshairFg: `#${string}`;
    readonly badgeFg: `#${string}`;
    readonly badgeBg: `#${string}`;
    readonly resetBg: `#${string}`;
  };
  readonly overlay: {
    readonly badgeFg: `#${string}`;
    readonly badgeBg: `#${string}`;
    readonly hintFg: `#${string}`;
    readonly hintBg: `#${string}`;
    readonly warnFg: `#${string}`;
    readonly warnBg: `#${string}`;
  };
  readonly colorVars: Readonly<Record<string, `#${string}`>>;
  readonly svgVars: Readonly<Record<string, string>>;
}

export const LIGHT_PALETTE: TuiPalette = {
  mode: "light",
  theme: {
    ...defaultTheme,
    primary: { fg: "#0f766e", bold: true },
    success: { fg: "#0f766e" },
    highlight: { fg: "#b45309", bold: true },
    heading: { fg: "#18181b", bold: true },
    muted: { fg: "#52525b" },
    border: { fg: "#cfc9bc" },
  },
  mathColor: "#0f766e",
  headingFg: "#18181b",
  bodyFg: "#18181b",
  mutedFg: "#52525b",
  faintFg: "#71717a",
  accentFg: "#0f766e",
  amberFg: "#b45309",
  borderFg: "#cfc9bc",
  hatchFg: "#0f766e",
  shadeFg: "#0d9488",
  bar: {
    bg: "#f3f1ec",
    fg: "#52525b",
    titleFg: "#18181b",
    btnBg: "#e4e0d8",
    btnFg: "#18181b",
    btnActiveBg: "#0f766e",
    btnActiveFg: "#ffffff",
  },
  modal: {
    bg: "#ffffff",
    fg: "#18181b",
    muted: "#52525b",
    faint: "#71717a",
    border: "#0f766e",
    div: "#e4e0d8",
    selBg: "#f0fdfa",
    selFg: "#0f766e",
    replyFg: "#b45309",
  },
  tooltip: {
    bg: "#ffffff",
    fg: "#18181b",
    crosshairFg: "#b45309",
    badgeFg: "#ffffff",
    badgeBg: "#b45309",
    resetBg: "#fef3c7",
  },
  overlay: {
    badgeFg: "#ffffff",
    badgeBg: "#0f766e",
    hintFg: "#ffffff",
    hintBg: "#0f766e",
    warnFg: "#ffffff",
    warnBg: "#b45309",
  },
  colorVars: {
    "var(--teal)": "#0f766e",
    "var(--green)": "#0f766e",
    "var(--blue)": "#1d4ed8",
    "var(--accent)": "#1d4ed8",
    "var(--amber)": "#b45309",
    "var(--red)": "#b91c1c",
    "var(--violet)": "#6d28d9",
    "var(--purple)": "#6d28d9",
    "var(--muted)": "#52525b",
  },
  svgVars: {
    "--bg": "none",
    "--surface": "none",
    "--surface-2": "#f3f1ec",
    "--card": "none",
    "--viz-bg": "none",
    "--border": "#cfc9bc",
    "--code-bd": "#cfc9bc",
    "--ink": "#18181b",
    "--text": "#18181b",
    "--muted": "#52525b",
    "--accent": "#1d4ed8",
    "--accent-soft": "#eff6ff",
    "--accent-bd": "#93c5fd",
    "--green": "#0f766e",
    "--green-soft": "#f0fdfa",
    "--green-bd": "#5eead4",
    "--green-ink": "#134e4a",
    "--red": "#dc2626",
    "--red-soft": "#fef2f2",
    "--amber": "#b45309",
    "--amber-soft": "#fffbeb",
    "--amber-bg": "#fffbeb",
    "--amber-bd": "#fcd34d",
    "--amber-ink": "#78350f",
    "--purple": "#7c3aed",
    "--purple-soft": "#f5f3ff",
    "--purple-bd": "#c4b5fd",
    "--purple-ink": "#5b21b6",
    "--svg-panel": "none",
    "--svg-card": "none",
    "--svg-border": "#cfc9bc",
    "--svg-grid": "#e4e0d8",
    "--svg-axis": "#71717a",
    "--svg-ink": "#18181b",
    "--svg-sub": "#3f3f46",
    "--svg-muted": "#52525b",
    "--svg-faint": "#71717a",
    "--svg-badge": "#f3f1ec",
    "--svg-zero": "#a1a1aa",
    "--blue": "#2563eb",
    "--blue-bg": "#eff6ff",
    "--blue-fill": "#dbeafe",
    "--blue-ink": "#1e40af",
    "--blue-bd": "#2563eb",
    "--violet": "#7c3aed",
    "--violet-bg": "#f5f3ff",
    "--violet-fill": "#ede9fe",
    "--violet-ink": "#5b21b6",
    "--violet-bd": "#7c3aed",
    "--teal": "#0f766e",
    "--teal-bg": "#f0fdfa",
    "--teal-fill": "#ccfbf1",
    "--teal-ink": "#134e4a",
    "--teal-bd": "#0f766e",
    "--danger": "#dc2626",
    "--danger-bg": "#fef2f2",
    "--danger-bd": "#fca5a5",
    "--good": "#0f766e",
    "--warn": "#b45309",
    "--bad": "#dc2626",
    "--solo-bg": "#f3f1ec",
    "--solo-bd": "#cfc9bc",
    "--dot-ring": "#ffffff",
    "--pill-node-A": "#1d4ed8",
    "--pill-node-T": "#0f766e",
  },
};

export const DARK_PALETTE: TuiPalette = {
  mode: "dark",
  theme: {
    ...defaultTheme,
    primary: { fg: "#2dd4bf", bold: true },
    success: { fg: "#2dd4bf" },
    highlight: { fg: "#fbbf24", bold: true },
    heading: { fg: "#f1f5f9", bold: true },
    muted: { fg: "#94a3b8" },
    border: { fg: "#334155" },
  },
  mathColor: "#2dd4bf",
  headingFg: "#f1f5f9",
  bodyFg: "#e2e8f0",
  mutedFg: "#94a3b8",
  faintFg: "#64748b",
  accentFg: "#2dd4bf",
  amberFg: "#fbbf24",
  borderFg: "#334155",
  hatchFg: "#0f766e",
  shadeFg: "#2dd4bf",
  bar: {
    bg: "#111827",
    fg: "#94a3b8",
    titleFg: "#e2e8f0",
    btnBg: "#1f2937",
    btnFg: "#cbd5e1",
    btnActiveBg: "#2dd4bf",
    btnActiveFg: "#0f1115",
  },
  modal: {
    bg: "#0f172a",
    fg: "#f1f5f9",
    muted: "#94a3b8",
    faint: "#64748b",
    border: "#2dd4bf",
    div: "#334155",
    selBg: "#1e293b",
    selFg: "#fbbf24",
    replyFg: "#fbbf24",
  },
  tooltip: {
    bg: "#0f172a",
    fg: "#e2e8f0",
    crosshairFg: "#fbbf24",
    badgeFg: "#0f172a",
    badgeBg: "#fbbf24",
    resetBg: "#1e293b",
  },
  overlay: {
    badgeFg: "#0f1115",
    badgeBg: "#2dd4bf",
    hintFg: "#0f172a",
    hintBg: "#2dd4bf",
    warnFg: "#0f172a",
    warnBg: "#fbbf24",
  },
  colorVars: {
    "var(--teal)": "#2dd4bf",
    "var(--green)": "#2dd4bf",
    "var(--blue)": "#60a5fa",
    "var(--accent)": "#60a5fa",
    "var(--amber)": "#fbbf24",
    "var(--red)": "#f87171",
    "var(--violet)": "#a78bfa",
    "var(--purple)": "#c4b5fd",
    "var(--muted)": "#94a3b8",
  },
  svgVars: {
    "--bg": "none",
    "--surface": "none",
    "--surface-2": "none",
    "--card": "none",
    "--viz-bg": "none",
    "--border": "#334155",
    "--code-bd": "#334155",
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
    "--svg-panel": "none",
    "--svg-card": "none",
    "--svg-border": "#3b475c",
    "--svg-grid": "#273042",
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
    "--dot-ring": "#0f1115",
    "--pill-node-A": "#1d4ed8",
    "--pill-node-T": "#0f766e",
  },
};

let activeMode: TuiThemeMode = "dark";

export function getTuiThemeMode(): TuiThemeMode {
  return activeMode;
}

export function getTuiPalette(): TuiPalette {
  return activeMode === "light" ? LIGHT_PALETTE : DARK_PALETTE;
}

export function setTuiThemeMode(mode: TuiThemeMode): TuiPalette {
  activeMode = mode;
  return getTuiPalette();
}

/** Parses an OSC 11 terminal background reply (`rgb:rrrr/gggg/bbbb`) into relative luminance in [0, 1]. */
export function parseOsc11Luminance(reply: string): number | null {
  const m = /rgb:([0-9a-fA-F]{2,4})\/([0-9a-fA-F]{2,4})\/([0-9a-fA-F]{2,4})/.exec(reply);
  if (!m) return null;
  const norm = (hex: string) => {
    const max = Math.pow(16, hex.length) - 1;
    return parseInt(hex, 16) / max;
  };
  return 0.299 * norm(m[1]) + 0.587 * norm(m[2]) + 0.114 * norm(m[3]);
}

function queryOsc11(timeoutMs = 450): Promise<TuiThemeMode | null> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return Promise.resolve(null);
  return new Promise((resolve) => {
    let buf = "";
    const wasRaw = process.stdin.isRaw;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: TuiThemeMode | null) => {
      clearTimeout(timer);
      if (retryTimer) clearTimeout(retryTimer);
      process.stdin.off("data", onData);
      try {
        if (!wasRaw) process.stdin.setRawMode(false);
      } catch {}
      process.stdin.pause();
      resolve(result);
    };
    const onData = (chunk: Buffer | string) => {
      buf += String(chunk);
      const lum = parseOsc11Luminance(buf);
      if (lum !== null) finish(lum > 0.5 ? "light" : "dark");
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      if (!wasRaw) process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.on("data", onData);
      process.stdout.write("\x1b]11;?\x07");
      // Remote/unfocused split panes (e.g. rex split) may attach after t=0; re-probe once.
      retryTimer = setTimeout(() => {
        try {
          process.stdout.write("\x1b]11;?\x07");
        } catch {}
      }, Math.min(180, Math.floor(timeoutMs / 2)));
    } catch {
      finish(null);
    }
  });
}

/**
 * Detects light vs dark terminal theme from explicit flag, WW_TUI_THEME, COLORFGBG, or OSC 11 query.
 */
export async function detectTuiThemeMode(explicit?: string): Promise<TuiThemeMode> {
  const raw = (explicit || process.env.WW_TUI_THEME || "").trim().toLowerCase();
  if (raw === "light" || raw === "dark") return raw;

  const fgbg = process.env.COLORFGBG;
  if (fgbg) {
    const parts = fgbg.split(";").map(Number);
    const bg = parts[parts.length - 1];
    if (Number.isFinite(bg)) return bg >= 7 ? "light" : "dark";
  }

  const osc = await queryOsc11();
  if (osc) return osc;
  return "dark";
}
