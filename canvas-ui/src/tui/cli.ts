import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { JsonPatch, Spec } from "@json-render/core";
import { runTui } from "@json-render/tui";
import { applyPatches, panelsToSpec, type LegacyPanel } from "../catalog";
import { handleCommentsKey, handleOverlayKey } from "./chrome";
import {
  attachBridge,
  wrapWithChrome,
  wwTuiComponents,
  type CommentEntry,
  type DraftSelection,
  type TuiInteractionBridge,
} from "./components";
import { renderMathImage, renderSvgImage, setPreferKittyPng } from "./math";
import { detectTuiThemeMode, getTuiPalette, getTuiThemeMode, setTuiThemeMode } from "./theme";

interface Credentials {
  baseUrl: string;
  endpoint: string;
  token: string;
  theme?: string;
}

interface WireMessage {
  id: string;
  from: string;
  type: string;
  sequence: number;
  reply_to?: string | null;
  payload?: Record<string, unknown>;
}

function parseArgs(argv: string[]): Credentials {
  let urlArg = "";
  let baseUrl = process.env.WW_URL || "http://127.0.0.1:7420";
  let endpoint = process.env.WW_ENDPOINT || "";
  let token = process.env.WW_TOKEN || "";
  let theme: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--url" && argv[i + 1]) baseUrl = argv[++i];
    else if (arg === "--endpoint" && argv[i + 1]) endpoint = argv[++i];
    else if (arg === "--token" && argv[i + 1]) token = argv[++i];
    else if (arg === "--theme" && argv[i + 1]) theme = argv[++i];
    else if (arg === "-h" || arg === "--help") {
      console.error(
        "Usage: ww canvas view <canvas-url | endpoint-id> [--theme light|dark] | --endpoint <id> --token <token> [--url <base-url>]",
      );
      process.exit(0);
    } else if (!arg.startsWith("-")) {
      urlArg = arg;
    }
  }

  if (urlArg && !urlArg.includes("://") && /^[A-Za-z0-9_-]+$/.test(urlArg)) {
    const cachePath = join(homedir(), ".cache", "ww", "canvases", `${urlArg}.url`);
    try {
      urlArg = readFileSync(cachePath, "utf8").trim();
    } catch {
      console.error(`ww canvas view: no cached canvas URL for ${urlArg} (${cachePath}); pass the full URL instead`);
      process.exit(1);
    }
  }

  if (urlArg) {
    let parsed: URL;
    try {
      parsed = new URL(urlArg);
    } catch {
      console.error(`ww canvas view: invalid canvas URL "${urlArg}"`);
      console.error("Usage: ww canvas view <canvas-url | endpoint-id> | --endpoint <id> --token <token> [--url <base-url>]");
      process.exit(1);
    }
    const hash = new URLSearchParams(parsed.hash.replace(/^#/, ""));
    baseUrl = parsed.origin;
    endpoint = hash.get("endpoint") || endpoint;
    token = hash.get("token") || token;
  }

  if (!endpoint || !token) {
    console.error("ww canvas view: canvas URL or --endpoint and --token are required");
    process.exit(1);
  }
  return { baseUrl: baseUrl.replace(/\/$/, ""), endpoint, token, theme };
}

function applyLegacyPanelPatch(panels: LegacyPanel[], payload: Record<string, unknown>): LegacyPanel[] {
  let next = [...panels];
  if (Array.isArray(payload.remove)) {
    const removed = new Set(payload.remove);
    next = next.filter((p) => !removed.has(p.id));
  }
  if (Array.isArray(payload.panels)) {
    for (const panel of payload.panels as LegacyPanel[]) {
      if (!panel || typeof panel.id !== "string") continue;
      const idx = next.findIndex((p) => p.id === panel.id);
      if (idx === -1) next.push(panel);
      else next[idx] = panel;
    }
  }
  if (Array.isArray(payload.append)) {
    for (const item of payload.append as Array<{ panel: string; series: string; points: Array<[number, number]>; max?: number }>) {
      const limit = Math.min(Number(item.max) || 500, 500);
      next = next.map((p) => {
        if (p.id !== item.panel || p.kind !== "line" || !Array.isArray(item.points)) return p;
        const series = p.series || [];
        const existing = series.find((s) => s.name === item.series);
        const updated = existing
          ? series.map((s) => (s === existing ? { ...s, points: [...s.points, ...item.points].slice(-limit) } : s))
          : [...series, { name: item.series, points: item.points.slice(-limit) }];
        return { ...p, series: updated };
      });
    }
  }
  return next;
}

async function main() {
  const creds = parseArgs(process.argv.slice(2));
  const detectedMode = await detectTuiThemeMode(creds.theme);
  setTuiThemeMode(detectedMode);
  let title = "Waterworks canvas";
  let status = "connecting";
  let source: string | null = null;
  let sequence = 0;
  let version = 0;
  let currentSpec: Spec | null = null;
  let legacyPanels: LegacyPanel[] = [];
  let comments: CommentEntry[] = [];
  let socket: WebSocket | null = null;
  let stopped = false;

  const sendOverSocket = (to: string, type: string, payload: Record<string, unknown>, id = `msg_${randomUUID()}`) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify({ op: "send", id, to, type, payload }));
    return true;
  };

  let app!: ReturnType<typeof runTui>;
  let bridge!: TuiInteractionBridge;

  const refresh = () => {
    const prev = (app.session.state || {}) as Record<string, unknown>;
    const selectedComment = String(prev.__wwSelectedComment || "");
    const wrapped = wrapWithChrome(currentSpec, {
      title,
      status,
      comments,
      draftLabel: bridge.draft?.label,
    });
    // Only carry TUI chrome keys across spec.set so agent /state/* patches always take effect.
    wrapped.state = {
      ...(wrapped.state || {}),
      __wwComposerOpen: Boolean(prev.__wwComposerOpen),
      __wwCommentsOpen: Boolean(prev.__wwCommentsOpen),
      __wwCommentText: String(prev.__wwCommentText || ""),
      __wwSelectedComment:
        selectedComment && comments.some((c) => c.id === selectedComment)
          ? selectedComment
          : comments.length > 0
            ? comments[comments.length - 1].id
            : "",
      __wwCommentDetailOpen: Boolean(prev.__wwCommentDetailOpen),
      __wwCommentDetailScroll: Number(prev.__wwCommentDetailScroll || 0),
      ...(prev.__wwScrollIdx !== undefined ? { __wwScrollIdx: prev.__wwScrollIdx } : {}),
    };
    app.session.dispatch({ type: "spec.set", spec: wrapped });
    app.tui.redraw();
  };

  bridge = {
    mode: null,
    hoveredKey: null,
    dragStart: null,
    dragCurrent: null,
    bodyRect: { x: 0, y: 0, columns: 80, rows: 23 },
    hits: [],
    comments,
    draft: null,
    onSetMode: (nextMode) => {
      bridge.mode = nextMode;
      bridge.dragStart = null;
      bridge.dragCurrent = null;
      if (nextMode === "element" && !bridge.hoveredKey && bridge.hits.length > 0) {
        bridge.hoveredKey = bridge.hits[0].key;
      }
      if (nextMode) {
        app.session.setValue("/__wwComposerOpen", false);
        app.session.setValue("/__wwCommentsOpen", false);
        app.tui.frame.focused = "__ww_overlay/surface";
      }
      app.tui.redraw();
    },
    onToggleComments: () => {
      bridge.mode = null;
      const next = !Boolean(app.session.getValue("/__wwCommentsOpen"));
      app.session.setValue("/__wwComposerOpen", false);
      app.session.setValue("/__wwCommentDetailOpen", false);
      app.session.setValue("/__wwCommentsOpen", next);
      if (next) {
        app.tui.frame.focused = "__ww_comments_modal/surface";
      }
      app.tui.redraw();
    },
    onPickComplete: (draft: DraftSelection) => {
      bridge.mode = null;
      bridge.draft = draft;
      app.session.setValue("/__wwCommentsOpen", false);
      app.session.setValue("/__wwCommentText", "");
      app.session.setValue("/__wwComposerOpen", true);
      refresh();
    },
    onQuit: () => {
      app.stop(undefined, 0);
    },
  };

  app = runTui({
    spec: wrapWithChrome(null, { title, status }),
    components: wwTuiComponents,
    theme: getTuiPalette().theme,
    mouse: true,
    keys: (key) => {
      if (key.name === "mouse" && key.mouse) {
        if (
          !app.session.getValue("/__wwComposerOpen") &&
          !app.session.getValue("/__wwCommentsOpen") &&
          !bridge.mode
        ) {
          const cur = Number(app.session.getValue("/__wwScrollIdx") ?? 0);
          const max = Number(app.session.getValue("/__wwScrollMax") ?? 0);
          if (key.mouse.action === "scroll-down" || key.mouse.action === "scroll-up") {
            const delta = key.mouse.action === "scroll-down" ? 1 : -1;
            const next = Math.max(0, Math.min(max, cur + delta));
            if (next !== cur) {
              app.session.setValue("/__wwScrollIdx", next);
              app.tui.redraw();
            }
            return true;
          }
        }
        return false;
      }
      if (!key.alone) return false;
      if (app.session.getValue("/__wwComposerOpen")) return false;
      if (app.session.getValue("/__wwCommentsOpen")) {
        return handleCommentsKey(key, comments, app.session, () => app.tui.redraw());
      }
      if (bridge.mode) {
        return handleOverlayKey(key, bridge, () => app.tui.redraw());
      }
      if (key.name === "escape" || (key.name === "char" && key.text === "q")) {
        app.stop(undefined, 0);
        return true;
      }
      if (key.name === "char" && key.text === "c") {
        bridge.onSetMode("area");
        return true;
      }
      if (key.name === "char" && key.text === "e") {
        bridge.onSetMode("element");
        return true;
      }
      if (key.name === "char" && key.text === "m") {
        bridge.onToggleComments();
        return true;
      }
      if (key.name === "char" && key.text === "t") {
        const next = setTuiThemeMode(getTuiThemeMode() === "light" ? "dark" : "light");
        Object.assign(app.tui.frame.theme, next.theme);
        app.tui.redraw();
        schedulePrewarm(currentSpec);
        return true;
      }
      const cur = Number(app.session.getValue("/__wwScrollIdx") ?? 0);
      const max = Number(app.session.getValue("/__wwScrollMax") ?? 0);
      const setScroll = (next: number) => {
        const clamped = Math.max(0, Math.min(max, next));
        if (clamped !== cur) {
          app.session.setValue("/__wwScrollIdx", clamped);
          app.tui.redraw();
        }
        return true;
      };
      if ((key.name === "char" && key.text === "j") || key.name === "down") return setScroll(cur + 1);
      if ((key.name === "char" && key.text === "k") || key.name === "up") return setScroll(cur - 1);
      if (key.name === "pagedown" || (key.name === "char" && key.text === " ")) return setScroll(cur + 3);
      if (key.name === "pageup") return setScroll(cur - 3);
      if (key.name === "char" && key.text === "g") return setScroll(0);
      if (key.name === "char" && key.text === "G") return setScroll(max);
      return false;
    },
    actions: {
      canvasAction: (params, ctx) => {
        const { action, to, data, ...rest } = params;
        const target = typeof to === "string" && to ? to : source;
        if (!target) return;
        sendOverSocket(target, "canvas.action.v1", {
          ...(data && typeof data === "object" ? data : {}),
          ...rest,
          action: typeof action === "string" ? action : "action",
          state: ctx.state,
          canvas: { title, sequence, version },
        });
      },
      wwCancelComposer: (_params, ctx) => {
        bridge.draft = null;
        ctx.setState("/__wwComposerOpen", false);
        ctx.setState("/__wwCommentText", "");
        refresh();
      },
      wwSendComment: (_params, ctx) => {
        const textVal = String(ctx.state.__wwCommentText ?? "").trim();
        const draft = bridge.draft;
        bridge.draft = null;
        ctx.setState("/__wwComposerOpen", false);
        ctx.setState("/__wwCommentText", "");
        if (!textVal || !source || !draft) {
          refresh();
          return;
        }
        const id = `msg_${randomUUID()}`;
        sendOverSocket(
          source,
          "canvas.comment.v1",
          {
            text: textVal,
            region: draft.region,
            panels: draft.panels,
            selection: "",
            ...(draft.element ? { element: draft.element } : {}),
            canvas: { title, sequence, version },
          },
          id,
        );
        const anchor = draft.element?.id || draft.panels.map((p) => p.id).join(", ") || "area";
        const rawKeys = draft.element?.id ? [draft.element.id] : draft.panels.map((p) => p.id);
        const contentKeys = rawKeys.filter((k) => k !== "header");
        const anchorKeys = contentKeys.length > 0 ? contentKeys : rawKeys;
        const scrollIdx = Number(ctx.state.__wwScrollIdx ?? 0);
        comments = [
          ...comments,
          { id, target: anchor, text: textVal, region: draft.region, replies: [], anchorKeys, scrollIdx },
        ];
        bridge.comments = comments;
        refresh();
      },
    },
  });

  attachBridge(app.session, bridge);
  // Enable Kitty graphics protocol on Rex, Ghostty, and Kitty for crisp MathJax SVG rendering.
  if (
    process.env.TERM === "xterm-rex" ||
    process.env.TERM_PROGRAM === "rex" ||
    process.env.TERM === "xterm-kitty" ||
    process.env.TERM === "xterm-ghostty" ||
    process.env.KITTY_WINDOW_ID
  ) {
    app.tui.frame.graphics = true;
    setPreferKittyPng(true);
  }

  let prewarmTimer: ReturnType<typeof setTimeout> | undefined;
  let prewarmGen = 0;
  const cancelPrewarm = () => {
    prewarmGen++;
    if (prewarmTimer) {
      clearTimeout(prewarmTimer);
      prewarmTimer = undefined;
    }
  };
  const schedulePrewarm = (spec: Spec | null) => {
    cancelPrewarm();
    if (!spec?.elements || stopped) return;
    const gen = prewarmGen;
    const tasks: Array<() => void> = [];
    const seen = new Set<string>();
    const mathColor = getTuiPalette().mathColor;
    const inlineRe = /(\\\(.+?\\\)|\$[^$\n]+\$)/g;
    const queueInline = (str: unknown) => {
      if (typeof str !== "string" || (!str.includes("$") && !str.includes("\\("))) return;
      inlineRe.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = inlineRe.exec(str)) !== null) {
        const tok = m[0];
        const latex = tok.startsWith("\\(") ? tok.slice(2, -2) : tok.slice(1, -1);
        const k = `i\0${latex}`;
        if (!seen.has(k)) {
          seen.add(k);
          tasks.push(() => { renderMathImage(latex, { display: false, color: mathColor, maxWidthPx: 960 }); });
        }
      }
    };
    for (const el of Object.values(spec.elements)) {
      const p = (el.props || {}) as Record<string, unknown>;
      if (el.type === "Equation" && typeof p.latex === "string") {
        const k = `d\0${p.latex}`;
        if (!seen.has(k)) {
          seen.add(k);
          tasks.push(() => { renderMathImage(p.latex as string, { display: true, color: mathColor, maxWidthPx: 2600 }); });
        }
        queueInline(p.prose);
        if (Array.isArray(p.vars)) {
          for (const v of p.vars as Array<{ sym?: string; desc?: string }>) {
            if (typeof v.sym === "string") queueInline(`$${v.sym}$`);
            queueInline(v.desc);
          }
        }
      } else if (el.type === "Markdown" || el.type === "Callout") {
        queueInline(p.content);
      } else if (el.type === "Figure" && typeof p.svg === "string") {
        const k = `s\0${p.svg.slice(0, 128)}\0${p.svg.length}`;
        if (!seen.has(k)) {
          seen.add(k);
          tasks.push(() => { renderSvgImage(p.svg as string, { maxWidthPx: 3000 }); });
        }
      }
    }
    let idx = 0;
    const step = () => {
      if (stopped || gen !== prewarmGen || idx >= tasks.length) return;
      tasks[idx++]();
      if (idx < tasks.length) {
        prewarmTimer = setTimeout(step, 16);
        prewarmTimer.unref?.();
      }
    };
    if (tasks.length > 0) {
      prewarmTimer = setTimeout(step, 80);
      prewarmTimer.unref?.();
    }
  };

  const applyMessage = (msg: WireMessage) => {
    if (msg.sequence <= sequence) return;
    sequence = msg.sequence;
    const payload = msg.payload || {};

    switch (msg.type) {
      case "canvas.render.v1": {
        source = msg.from;
        if (typeof payload.title === "string") title = payload.title;
        if (payload.spec && typeof payload.spec === "object") {
          version += 1;
          legacyPanels = [];
          currentSpec = payload.spec as Spec;
        } else if (Array.isArray(payload.panels)) {
          legacyPanels = payload.panels as LegacyPanel[];
          currentSpec = panelsToSpec(legacyPanels, title);
        } else if (typeof payload.html === "string") {
          version += 1;
          legacyPanels = [];
          currentSpec = {
            root: "html_notice",
            elements: {
              html_notice: {
                type: "Callout",
                props: {
                  tone: "amber",
                  title: "HTML Page Mode",
                  content: "This canvas is in HTML page mode (browser only). Send a json-render spec or panels to view in TUI.",
                },
                children: [],
              },
            },
          };
        }
        refresh();
        schedulePrewarm(currentSpec);
        break;
      }

      case "canvas.patch.v1": {
        source = msg.from;
        if (typeof payload.title === "string") title = payload.title;
        if (Array.isArray(payload.patches) && currentSpec) {
          currentSpec = applyPatches(currentSpec, payload.patches as JsonPatch[]);
          refresh();
        } else if (payload.panels || payload.remove || payload.append) {
          legacyPanels = applyLegacyPanelPatch(legacyPanels, payload);
          currentSpec = panelsToSpec(legacyPanels, title);
          refresh();
        }
        break;
      }

      case "canvas.data.v1": {
        if (Array.isArray(payload.patches) && currentSpec) {
          currentSpec = applyPatches(currentSpec, payload.patches as JsonPatch[]);
          refresh();
        } else if (payload.state && typeof payload.state === "object") {
          for (const [k, v] of Object.entries(payload.state as Record<string, unknown>)) {
            app.session.setValue(k.startsWith("/") ? k : `/${k}`, v);
          }
        }
        break;
      }

      case "canvas.comment.v1": {
        const cid = msg.reply_to || msg.id;
        if (typeof payload.text === "string") {
          const existingIdx = comments.findIndex((c) => c.id === cid);
          if (existingIdx < 0) {
            const rawPanels = Array.isArray(payload.panels) ? (payload.panels as Array<{ id?: string; title?: string }>) : [];
            const elem = payload.element && typeof payload.element === "object"
              ? (payload.element as { id?: string; panel?: string })
              : undefined;
            const anchor = elem?.id || elem?.panel || rawPanels.map((p) => p.id || p.title).filter(Boolean).join(", ") || "area";
            const rawKeys = elem?.id ? [elem.id] : rawPanels.map((p) => p.id).filter((x): x is string => Boolean(x));
            const contentKeys = rawKeys.filter((k) => k !== "header");
            const anchorKeys = contentKeys.length > 0 ? contentKeys : rawKeys;
            const reg = payload.region && typeof payload.region === "object"
              ? (payload.region as { x: number; y: number; width: number; height: number })
              : { x: 0, y: 0, width: 0, height: 0 };
            comments = [
              ...comments,
              { id: cid, target: anchor, text: payload.text, region: reg, replies: [], anchorKeys },
            ];
            bridge.comments = comments;
            refresh();
          }
        }
        break;
      }

      case "canvas.reply.v1": {
        if (typeof payload.text === "string") {
          const targetId = msg.reply_to || msg.id;
          const idx = comments.findIndex((c) => c.id === targetId);
          if (idx >= 0) {
            comments = comments.map((c, i) => (i === idx ? { ...c, replies: [...c.replies, payload.text as string] } : c));
          } else {
            comments = [
              ...comments,
              {
                id: targetId,
                target: "prior session",
                text: "(from prior session)",
                region: { x: 0, y: 0, width: 0, height: 0 },
                replies: [payload.text],
              },
            ];
          }
          bridge.comments = comments;
          refresh();
        }
        break;
      }

      case "canvas.clear.v1": {
        const ids = Array.isArray(payload.comments) ? new Set(payload.comments) : new Set();
        const all = payload.all === true;
        comments = comments.map((c) => (all || ids.has(c.id) ? { ...c, cleared: true } : c));
        bridge.comments = comments;
        refresh();
        break;
      }

      case "core.shutdown.v1": {
        status = `shut down by ${msg.from}`;
        refresh();
        stopped = true;
        app.stop(undefined, 0);
        break;
      }
    }
  };

  const connect = async () => {
    if (stopped) return;
    status = "connecting";
    refresh();
    try {
      const res = await fetch(`${creds.baseUrl}/v1/endpoints/${creds.endpoint}/history`, {
        headers: { authorization: `Bearer ${creds.token}` },
      });
      if (res.status === 401) {
        status = "removed";
        refresh();
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { messages: WireMessage[] };
      for (const msg of data.messages) applyMessage(msg);
    } catch (err) {
      status = `error: ${(err as Error).message}; retrying`;
      refresh();
      setTimeout(connect, 2000);
      return;
    }

    const wsUrl = `${creds.baseUrl.replace(/^http/, "ws")}/v1/endpoints/${creds.endpoint}/socket`;
    const ws = new WebSocket(wsUrl, ["ww", `ww-token.${creds.token}`]);
    socket = ws;

    ws.onopen = async () => {
      status = "live";
      // Re-sync history after socket subscribes so messages acked by a sibling viewer mid-handshake are never missed.
      try {
        const res = await fetch(`${creds.baseUrl}/v1/endpoints/${creds.endpoint}/history`, {
          headers: { authorization: `Bearer ${creds.token}` },
        });
        if (res.ok) {
          const data = (await res.json()) as { messages: WireMessage[] };
          for (const msg of data.messages) applyMessage(msg);
        }
      } catch {}
      refresh();
    };
    ws.onmessage = (event) => {
      const frame = JSON.parse(String(event.data));
      if (frame.op === "message") {
        applyMessage(frame.message);
        ws.send(JSON.stringify({ op: "ack", id: frame.message.id }));
      }
    };
    ws.onclose = () => {
      if (stopped || socket !== ws) return;
      socket = null;
      status = "offline; reconnecting";
      refresh();
      setTimeout(connect, 1000);
    };
  };

  void connect();
  const outcome = await app.done();
  stopped = true;
  const currentSocket = socket as WebSocket | null;
  currentSocket?.close();
  process.exit(outcome.exitCode);
}

void main();
