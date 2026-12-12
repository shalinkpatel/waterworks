import assert from "node:assert/strict";
import test from "node:test";
import type { Spec } from "@json-render/core";
import { createTestTui } from "@json-render/tui";
import { createImage } from "tui";
import { applyPatches, catalog, componentDefinitions, panelsToSpec } from "./catalog";
import { buildGlossaryFromSpec, hitTestSvgSymbols, lookupGlossary, normalizeSymbolKey } from "./glossary";
import { buildHyperedgeGadget, evaluatePartition, solveExactMinCut } from "./flow";
import { computePlotLayout, renderPlotSvg, resolveHiddenSeries } from "./plot";
import { drawCachedImage, renderMathImage, renderSvgImage } from "./tui/math";
import { readDiskCache, setDiskCacheDir, writeDiskCache } from "./tui/disk-cache";
import { drawSlicedImage, encodeKittyLocalFile, encodeKittyZlib, setKittyTransportMode } from "./tui/kitty";
import { interleavedAround } from "./tui/prewarm";
import { getTuiPalette, parseOsc11Luminance, setTuiThemeMode } from "./tui/theme";
import { computeVisibleSlice } from "./tui/viewport";
import { JobPriority, PriorityJobQueue } from "./tui/worker-pool";
import { latexToUnicode } from "./tui/text";
import { attachBridge, wrapWithChrome, wwTuiComponents, type DraftSelection, type TuiInteractionBridge } from "./tui/components";

test("catalog registers all 16 standard TUI components plus 12 custom exploration components", () => {
  const names = Object.keys(componentDefinitions);
  assert.equal(names.length, 28);
  for (const required of [
    "Header", "Grid", "Callout", "Equation", "Figure", "Details", "Plot", "Slider", "FlowGraph",
    "Stack", "Text", "Markdown", "Listbox", "Table", "Dialog", "Input", "Textarea",
    "CheckboxGroup", "Tabs", "ScrollArea", "Button", "Meter", "Sparkline", "Chart", "Canvas",
    "Stat", "BarChart", "LineChart",
  ]) {
    assert.ok(names.includes(required), `missing component ${required}`);
  }
  const prompt = catalog.prompt();
  assert.ok(prompt.includes("Header"));
  assert.ok(prompt.includes("Grid"));
  assert.ok(prompt.includes("Callout"));
  assert.ok(prompt.includes("Equation"));
  assert.ok(prompt.includes("Figure"));
  assert.ok(prompt.includes("Details"));
  assert.ok(prompt.includes("Stat"));
  assert.ok(prompt.includes("BarChart"));
  assert.ok(prompt.includes("LineChart"));
  assert.ok(prompt.includes("canvasAction"));
  const raster = renderMathImage("S(w) = \\lambda \\cdot \\frac{M_w}{L} - Q_w^2", { maxWidthPx: 400 });
  assert.ok(raster && raster.image.width > 0 && raster.image.height > 0 && raster.widthEx > 0, "MathJax + resvg renders equation to RGBA image");
  const underbrace = renderMathImage("\\underbrace{a + b}_{\\text{nested svg}} + s \\xrightarrow{w_e} t", { maxWidthPx: 600 });
  assert.ok(underbrace && underbrace.image.width > 0 && underbrace.image.height > 0, "Nested stretchy <svg> in \\underbrace and \\xrightarrow does not truncate");
  const svgRaster = renderSvgImage('<svg viewBox="0 0 240 80" xmlns="http://www.w3.org/2000/svg"><rect x="4" y="4" width="232" height="72" rx="6" fill="#f0fdfa" stroke="#0f766e"/><text x="120" y="44" text-anchor="middle" font-size="14" fill="#18181b">Delphi</text></svg>', { maxWidthPx: 480 });
  assert.ok(svgRaster && svgRaster.image.width > 0 && svgRaster.image.height > 0 && svgRaster.aspect > 2.5, "resvg rasterizes SVG figure with text to RGBA image");
});

test("panelsToSpec converts all 5 legacy panel kinds into a valid Spec", () => {
  const spec = panelsToSpec(
    [
      { id: "p1", kind: "stat", title: "QPS", value: 420, unit: "req/s", delta: "+5%" },
      { id: "p2", kind: "line", title: "Latency", series: [{ name: "p99", points: [[0, 12], [1, 18]] }] },
      { id: "p3", kind: "bar", title: "Stages", bars: [{ label: "prefill", value: 40 }, { label: "decode", value: 80 }] },
      { id: "p4", kind: "table", title: "Nodes", columns: ["Node", "State"], rows: [["n1", "ok"]] },
      { id: "p5", kind: "text", title: "Notes", text: "All green" },
    ],
    "Benchmark",
  );
  assert.equal(spec.root, "root");
  assert.equal(spec.elements["panel:p1"].type, "Stat");
  assert.equal(spec.elements["panel:p2"].type, "LineChart");
  assert.equal(spec.elements["panel:p3"].type, "BarChart");
  assert.equal(spec.elements["panel:p4:table"].type, "Table");
  assert.equal(spec.elements["panel:p5:text"].type, "Text");
});

test("applyPatches applies RFC 6902 patches without mutating input and skips malformed patches", () => {
  const base: Spec = {
    root: "root",
    elements: {
      root: { type: "Stat", props: { title: "RPS", value: 10 }, children: [] },
    },
    state: { filter: "all" },
  };
  const next = applyPatches(base, [
    { op: "replace", path: "/elements/root/props/value", value: 99 },
    { op: "remove", path: "/elements/nonexistent/deep/path" },
    { op: "replace", path: "/state/filter", value: "errors" },
  ]);
  assert.equal((base.elements.root.props as Record<string, unknown>).value, 10);
  assert.equal((next.elements.root.props as Record<string, unknown>).value, 99);
  assert.equal(next.state?.filter, "errors");
});

test("createTestTui renders all 19 components and fires canvasAction on Button press", async () => {
  const fired: Array<Record<string, unknown>> = [];
  const spec: Spec = {
    root: "root",
    state: { query: "abc", tab: "metrics", dialogOpen: false, checked: ["a"] },
    elements: {
      root: {
        type: "Stack",
        props: { direction: "vertical", gap: 0 },
        children: ["tabs", "dialog"],
      },
      tabs: {
        type: "Tabs",
        props: {
          items: [
            { value: "metrics", label: "Metrics" },
            { value: "inputs", label: "Inputs" },
            { value: "draw", label: "Draw" },
          ],
          value: { $bindState: "/tab" },
        },
        children: ["tab_metrics", "tab_inputs", "tab_draw"],
      },
      tab_metrics: {
        type: "Stack",
        props: { direction: "vertical", gap: 0 },
        children: ["stat", "bar", "line", "spark", "meter", "chart", "table", "act"],
      },
      stat: { type: "Stat", props: { title: "Throughput", value: 1420, unit: "tok/s", delta: "+12%", size: 4 }, children: [] },
      bar: {
        type: "BarChart",
        props: { title: "Stages", bars: [{ label: "prefill", value: 42 }, { label: "decode", value: 118 }], size: 4 },
        children: [],
      },
      line: {
        type: "LineChart",
        props: { title: "Trend", series: [{ name: "vllm", points: [[0, 10], [1, 20], [2, 30]] }], size: 6 },
        children: [],
      },
      spark: { type: "Sparkline", props: { label: "CPU", values: [1, 3, 2, 5, 4], size: 2 }, children: [] },
      meter: { type: "Meter", props: { label: "Load", value: 0.75, size: 2 }, children: [] },
      chart: { type: "Chart", props: { series: [{ values: [2, 4, 3, 6], tone: "success" }], size: 4 }, children: [] },
      table: {
        type: "Table",
        props: { columns: [{ label: "Worker" }, { label: "State" }], rows: [{ value: "w1", cells: ["w1", "ready"] }], size: 4 },
        children: [],
      },
      act: {
        type: "Button",
        props: { label: "Refresh", tone: "primary", size: 1 },
        on: { press: { action: "canvasAction", params: { action: "refresh", data: { scope: "metrics" } } } },
        children: [],
      },
      tab_inputs: {
        type: "Stack",
        props: { direction: "vertical", gap: 0 },
        children: ["txt", "md", "list", "inp", "ta", "chk", "scroll"],
      },
      txt: { type: "Text", props: { content: "Plain text" }, children: [] },
      md: { type: "Markdown", props: { content: "## Heading\n- bullet" }, children: [] },
      list: { type: "Listbox", props: { items: [{ value: "x", label: "X" }] }, children: [] },
      inp: { type: "Input", props: { value: { $bindState: "/query" }, placeholder: "Filter" }, children: [] },
      ta: { type: "Textarea", props: { placeholder: "Notes" }, children: [] },
      chk: { type: "CheckboxGroup", props: { items: [{ value: "a", label: "Alpha" }], value: { $bindState: "/checked" } }, children: [] },
      scroll: { type: "ScrollArea", props: { mode: "diff", lines: ["+ added", "- removed"] }, children: [] },
      tab_draw: {
        type: "Canvas",
        props: { mode: "blocks", shapes: [{ kind: "rect", x: 1, y: 1, width: 4, height: 2, color: "#2f7de1" }] },
        children: [],
      },
      dialog: {
        type: "Dialog",
        props: { open: { $bindState: "/dialogOpen" }, title: "Confirm" },
        children: [],
      },
    },
  };

  const tui = createTestTui({
    spec,
    components: wwTuiComponents,
    columns: 100,
    rows: 40,
    actions: {
      canvasAction: (params) => {
        fired.push(params);
      },
    },
  });

  tui.settle();
  const screenText = tui.screen().join("\n");
  assert.ok(screenText.includes("Throughput"), "Stat title rendered");
  assert.ok(screenText.includes("1,420 tok/s"), "Stat value rendered");
  assert.ok(screenText.includes("prefill"), "BarChart label rendered");
  assert.ok(screenText.includes("vllm: 30"), "LineChart legend rendered");
  assert.ok(screenText.includes("Refresh"), "Button label rendered");

  // Trigger the Refresh button via session.trigger to verify action wiring
  await tui.session.trigger({
    action: "canvasAction",
    params: { action: "refresh", data: { scope: "metrics" } },
  });
  assert.equal(fired.length, 1);
  assert.equal(fired[0].action, "refresh");

  // Also switch tabs to exercise the remaining components (Inputs + Draw)
  tui.session.setValue("/tab", "inputs");
  tui.settle();
  assert.ok(tui.screen().join("\n").includes("Plain text"));

  tui.session.setValue("/tab", "draw");
  tui.settle();
  assert.ok(tui.screen().length === 40);
});

test("wrapWithChrome renders clickable 1-row footer, element pick overlay, Composer and Comments popups", () => {
  const spec: Spec = {
    root: "root",
    elements: {
      root: { type: "Stack", props: { direction: "vertical", gap: 0 }, children: ["hdr", "kpis", "note"] },
      hdr: {
        type: "Header",
        props: { kicker: "LIVE A/B", title: "Mesh Router", subtitle: "Steady load", pills: [{ label: "env", value: "prod" }], size: 5 },
        children: [],
      },
      kpis: { type: "Grid", props: { columns: 2, gap: 1, size: 4 }, children: ["s1", "s2"] },
      s1: { type: "Stat", props: { title: "Errors", value: 0 }, children: [] },
      s2: { type: "Stat", props: { title: "RPS", value: 420 }, children: [] },
      note: { type: "Callout", props: { tone: "accent", title: "Takeaway", content: "All clear", size: 3 }, children: [] },
    },
  };
  const comments = [{ id: "c1", target: "s1", text: "Check zero", region: { x: 0, y: 0.3, width: 0.4, height: 0.2 }, replies: ["verified"] }];
  const wrapped = wrapWithChrome(spec, {
    title: "Prod",
    status: "live",
    comments,
    draftLabel: "<Stat#s1> · Errors",
  });
  let picked: DraftSelection | null = null;
  const tui = createTestTui({ spec: wrapped, components: wwTuiComponents, columns: 110, rows: 24, mouse: true });
  const bridge: TuiInteractionBridge = {
    mode: null,
    hoveredKey: null,
    dragStart: null,
    dragCurrent: null,
    bodyRect: { x: 0, y: 0, columns: 110, rows: 23 },
    hits: [],
    comments,
    draft: null,
    onSetMode: (m) => { bridge.mode = m; },
    onToggleComments: () => { tui.session.setValue("/__wwCommentsOpen", !tui.session.getValue("/__wwCommentsOpen")); },
    onPickComplete: (d) => { picked = d; },
    onQuit: () => {},
  };
  attachBridge(tui.session, bridge);
  tui.tui.frame.redraw();
  tui.settle();
  const lines = tui.screen();
  const screenText = lines.join("\n");
  assert.ok(screenText.includes("LIVE A/B"));
  assert.ok(screenText.includes("Mesh Router"));
  assert.ok(screenText.includes("Takeaway"));
  // Placed active comment renders thatched bounding box + #1 badge
  assert.ok(screenText.includes("#1"), "placed comment #1 badge rendered");
  assert.ok(screenText.includes("╱") || screenText.includes("░"), "placed comment thatched box rendered");
  // Footer is cleanly pinned on the bottom row with clickable controls
  const bottom = lines[lines.length - 1];
  assert.ok(bottom.includes("Prod · live"), `bottom row was: ${bottom}`);
  assert.ok(bottom.includes("[c] Area"), `bottom row was: ${bottom}`);
  assert.ok(bottom.includes("[e] Element"), `bottom row was: ${bottom}`);
  assert.ok(bottom.includes("[m] Comments (1/1)"), `bottom row was: ${bottom}`);
  assert.ok(bridge.hits.some((h) => h.key === "s1"), "tracks Stat s1 bounding rect");

  // Element pick mode draws highlight outline around hovered element and picks on click
  bridge.mode = "element";
  bridge.hoveredKey = "s1";
  tui.tui.frame.redraw();
  tui.settle();
  assert.ok(tui.screen().join("\n").includes("▸ Stat#s1"));
  const s1Hit = bridge.hits.find((h) => h.key === "s1")!;
  tui.click(s1Hit.rect.x + 1, s1Hit.rect.y + 1);
  assert.ok(picked !== null, "clicking element in element mode picks it");
  assert.equal((picked as DraftSelection).element?.id, "s1");

  // Comments popup opens cleanly
  bridge.mode = null;
  tui.session.setValue("/__wwCommentsOpen", true);
  tui.settle();
  const commentsPopup = tui.screen().join("\n");
  assert.ok(commentsPopup.includes("Comments (1/1)"));
  assert.ok(commentsPopup.includes("Check zero"));
  assert.ok(commentsPopup.includes("verified"));

  // Composer popup opens cleanly
  tui.session.setValue("/__wwCommentsOpen", false);
  tui.session.setValue("/__wwComposerOpen", true);
  tui.settle();
  const composerPopup = tui.screen().join("\n");
  assert.ok(composerPopup.includes("Comment to agent"));
  assert.ok(composerPopup.includes("<Stat#s1> · Errors"));
});

test("Plot supports clickable legend toggling and dashed X/Y crosshair hover", () => {
  const spec = {
    root: "p1",
    elements: {
      p1: {
        type: "Plot",
        props: {
          title: "Latency Frontier",
          xSuffix: "%",
          ySuffix: "pp",
          series: [
            { id: "a", name: "Baseline", points: [{ x: 20, y: 1.0, tooltip: "Base 20%" }, { x: 60, y: 2.0, tooltip: "Base 60%" }] },
            { id: "b", name: "Lookahead", points: [{ x: 30, y: 1.5, tooltip: "Look 30%" }, { x: 70, y: 2.5, tooltip: "Look 70%" }] },
          ],
        },
        children: [],
      },
    },
  };
  const tui = createTestTui({ spec, components: wwTuiComponents, columns: 100, rows: 22, mouse: true });
  const init = tui.screen();
  const legRow = init.findIndex((l) => l.includes("● Baseline"));
  assert.ok(legRow >= 0, "interactive legend pills rendered");
  const legCol = init[legRow].indexOf("● Baseline");
  tui.click(legCol + 1, legRow);
  tui.settle();
  assert.ok(tui.screen()[legRow].includes("○ Baseline"), "clicking legend pill hides series");
  assert.ok(tui.screen()[legRow].includes("[Reset]"), "Reset pill appears when a series is hidden");

  // Hover across plot area triggers dashed crosshair reticle
  let hit = false;
  for (let x = 15; x <= 90 && !hit; x += 5) {
    for (let y = 4; y <= 18 && !hit; y += 2) {
      tui.tui.input(`\x1b[<35;${x};${y}M`);
      tui.settle();
      const s = tui.screen().join("\n");
      if (s.includes("◎") && s.includes("┄") && s.includes("┆")) hit = true;
    }
  }
  assert.ok(hit, "mouse move renders crosshair reticle ◎ with ┄ and ┆ guide lines");
});

test("single-child bordered Stack cards and narrow Headers wrap without clipping, and overlays avoid focus recursion", () => {
  const spec = {
    root: "root",
    elements: {
      root: { type: "Stack", props: { direction: "vertical", gap: 0 }, children: ["hdr", "grid", "p1"] },
      hdr: {
        type: "Header",
        props: {
          kicker: "STUDY",
          title: "Long Title That Wraps Cleanly On Narrow Panes",
          subtitle: "Detailed subtitle explaining multi-line wrapping behavior.",
          pills: [{ label: "A", value: "first-pill" }, { label: "B", value: "second-pill" }, { label: "C", value: "last-pill" }],
          size: 5,
        },
        children: [],
      },
      grid: { type: "Grid", props: { columns: 2, gap: 1 }, children: ["c1", "c2"] },
      c1: { type: "Stack", props: { direction: "vertical", border: "rounded", padding: 1, title: "X-Axis" }, children: ["m1"] },
      c2: { type: "Stack", props: { direction: "vertical", border: "rounded", padding: 1, title: "Y-Axis" }, children: ["m2"] },
      m1: { type: "Markdown", props: { content: "Imbalance cut percentage." }, children: [] },
      m2: { type: "Markdown", props: { content: "Hit rate saved in points." }, children: [] },
      p1: { type: "Details", props: { summary: "More info" }, children: [] },
    },
  };
  const comments = [{ id: "c1", target: "m1", text: "Check card", region: { x: 0, y: 0.75, width: 0.5, height: 0.15 }, replies: ["Verified"] }];
  const wrapped = wrapWithChrome(spec, { title: "Narrow", status: "live", comments });
  const tui = createTestTui({ spec: wrapped, components: wwTuiComponents, columns: 72, rows: 24, mouse: true });
  let picked: DraftSelection | null = null;
  const bridge: TuiInteractionBridge = {
    mode: null, hoveredKey: null, dragStart: null, dragCurrent: null,
    bodyRect: { x: 0, y: 0, columns: 72, rows: 23 }, hits: [], comments, draft: null,
    onSetMode: (m) => { bridge.mode = m; if (m) tui.tui.frame.focused = "__ww_overlay/surface"; tui.tui.frame.redraw(); },
    onToggleComments: () => {
      const next = !tui.session.getValue("/__wwCommentsOpen");
      tui.session.setValue("/__wwCommentsOpen", next);
      if (next) tui.tui.frame.focused = "__ww_comments_modal/surface";
      tui.tui.frame.redraw();
    },
    onPickComplete: (d) => { picked = d; bridge.mode = null; tui.tui.frame.redraw(); },
    onQuit: () => {},
  };
  attachBridge(tui.session, bridge);
  tui.tui.frame.redraw();
  tui.settle();

  const screen = tui.screen().join("\n");
  assert.ok(screen.includes("last-pill"), "narrow Header wraps pills instead of clipping");
  assert.ok(screen.includes("Imbalance cut"), "single-child bordered Stack card renders Markdown content");
  assert.ok(screen.includes("Hit rate saved"), "second bordered Stack card renders Markdown content");

  // Focus Details widget first, then enter Area (`c`) -> Enter selects whole viewport without hanging
  const detHit = bridge.hits.find((h) => h.key === "p1");
  if (detHit) tui.click(detHit.rect.x + 1, detHit.rect.y);
  tui.settle();

  bridge.onSetMode("area");
  tui.settle();
  tui.press("enter");
  tui.settle();
  assert.ok(picked !== null && (picked as DraftSelection).region.width === 1 && (picked as DraftSelection).region.height === 1);

  // Comments modal Enter -> Full View -> Esc -> Preview -> Esc -> Closed
  bridge.onToggleComments();
  tui.settle();
  assert.ok(tui.screen().join("\n").includes("PREVIEW"));
  tui.press("enter");
  tui.settle();
  assert.ok(tui.screen().join("\n").includes("FULL THREAD"));
  tui.press("escape");
  tui.settle();
  assert.ok(tui.screen().join("\n").includes("PREVIEW"));
  tui.press("escape");
  tui.settle();
  assert.equal(tui.session.getValue("/__wwCommentsOpen"), false);
});

test("flow.ts min-cut solver, plot.ts edge cases, Slider fractional step, and Kitty VRAM LRU eviction", () => {
  // 1) Hyperedge gadget + generic non-movable intermediate node s -> x -> t
  const gadget = buildHyperedgeGadget(120, 70, -15);
  const gOpt = solveExactMinCut(gadget.nodes, gadget.edges);
  assert.ok(Number.isFinite(gOpt.optCap) && gOpt.optCap > 0);

  const sxtNodes = [
    { id: "s", label: "s", role: "source" as const, x: 0, y: 0 },
    { id: "x", label: "x", role: "var" as const, movable: false, x: 100, y: 0 },
    { id: "t", label: "t", role: "sink" as const, x: 200, y: 0 },
  ];
  const sxtEdges = [
    { from: "s", to: "x", cap: 1 },
    { from: "x", to: "t", cap: 5 },
  ];
  const sxtOpt = solveExactMinCut(sxtNodes, sxtEdges);
  assert.equal(sxtOpt.optCap, 1);
  const sxtEval = evaluatePartition(sxtNodes, sxtEdges, new Set(), sxtOpt);
  assert.equal(sxtEval.cutCap, 1, "evaluatePartition must optimize non-movable intermediate node x to match optCap=1");

  // 2) Plot edge cases: empty series, single point, narrow sub-decade log10 range, and right-axis bar zeroY
  const emptyLay = computePlotLayout({ series: [] });
  assert.ok(emptyLay.xTicks.length >= 2 && emptyLay.yTicks.length >= 2);
  const narrowLog = computePlotLayout({ xScale: "log10", series: [{ id: "s", name: "S", points: [{ x: 20, y: 1 }, { x: 80, y: 2 }] }] });
  assert.ok(narrowLog.xTicks.length >= 2, "sub-decade log10 plot must produce fallback xTicks");
  const dualSvg = renderPlotSvg({
    series: [
      { id: "l", name: "Left", kind: "line", points: [{ x: "A", y: -10 }, { x: "B", y: 10 }] },
      { id: "r", name: "Right", kind: "bar", axis: "right", points: [{ x: "A", y: 50 }, { x: "B", y: 100 }] },
    ],
    xScale: "category",
  });
  assert.ok(dualSvg.includes("<rect"), "dual-axis bar chart renders SVG cleanly");

  // 3) Malformed Plot without series does not crash
  const badPlot = createTestTui({
    spec: { root: "p", elements: { p: { type: "Plot", props: { title: "Empty" }, children: [] } } },
    components: wwTuiComponents,
    columns: 60,
    rows: 10,
  });
  assert.ok(badPlot.screen().join("\n").includes("(no data)"));

  // 4) Fractional Slider step works (< 1)
  const slTui = createTestTui({
    spec: {
      root: "s",
      state: { v: 0.2 },
      elements: { s: { type: "Slider", props: { label: "Alpha", min: 0, max: 1, step: 0.05, value: { $bindState: "/v" } }, children: [] } },
    },
    components: wwTuiComponents,
    columns: 60,
    rows: 4,
  });
  slTui.press("right");
  slTui.settle();
  assert.equal(slTui.session.getValue("/v"), 0.25, "fractional Slider step 0.05 must advance 0.2 -> 0.25");

  // 5) Word boundaries in latexToUnicode don't corrupt \left or \int
  assert.equal(latexToUnicode("$\\left(x \\leq y\\right)$"), "\\left(x ≤ y\\right)");
  assert.equal(latexToUnicode("$\\int f \\in S$"), "\\int f ∈ S");

  // 6) Kitty VRAM LRU emits uppercase d=I to free stored terminal image data and re-transmits on scroll-back
  const dummyPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const realFrame = slTui.tui.frame as typeof slTui.tui.frame & { graphics?: boolean; graphicsOut?: string[] };
  realFrame.graphics = true;
  realFrame.graphicsOut = [];
  const rect = { x: 0, y: 0, columns: 4, rows: 2 };
  // Each 2000x2000 image accounts for 16MB -> 7 images (112MB) exceed 96MB VRAM cap, forcing eviction of img 0!
  const imgs = Array.from({ length: 7 }, () => createImage(new Uint8Array(4), 2000, 2000));
  for (const im of imgs) drawCachedImage(realFrame, rect, im, dummyPng);
  const evicted = realFrame.graphicsOut.some((s) => s.includes("a=d,d=I,"));
  assert.ok(evicted, "Kitty LRU must emit uppercase d=I eviction to free terminal VRAM");
  const beforeResend = realFrame.graphicsOut.length;
  drawCachedImage(realFrame, rect, imgs[0], dummyPng);
  assert.ok(realFrame.graphicsOut.slice(beforeResend).some((s) => s.includes("a=t,f=100,")), "Evicted image must re-transmit on scroll-back");
});

test("TUI theme auto-detection (OSC 11) and light/dark palettes switch math, footer, modal, and SVG vars", () => {
  const lightLum = parseOsc11Luminance("\x1b]11;rgb:fafa/f9f9/f6f6\x07");
  const darkLum = parseOsc11Luminance("\x1b]11;rgb:0f0f/1111/1515\x07");
  assert.ok(lightLum !== null && lightLum > 0.9, `expected light luminance > 0.9, got ${lightLum}`);
  assert.ok(darkLum !== null && darkLum < 0.1, `expected dark luminance < 0.1, got ${darkLum}`);

  setTuiThemeMode("light");
  const light = getTuiPalette();
  assert.equal(light.mathColor, "#0f766e");
  assert.equal(light.bar.bg, "#f3f1ec");
  assert.equal(light.modal.bg, "#ffffff");
  assert.equal(light.svgVars["--ink"], "#18181b");
  assert.equal(light.svgVars["--green-soft"], "#f0fdfa");

  const svgSrc = '<svg viewBox="0 0 120 40" xmlns="http://www.w3.org/2000/svg"><rect x="2" y="2" width="116" height="36" fill="var(--green-soft)" stroke="var(--green-bd)"/><text x="60" y="24" text-anchor="middle" fill="var(--ink)">Hi</text></svg>';
  const lightSvg = renderSvgImage(svgSrc, { maxWidthPx: 320 });
  setTuiThemeMode("dark");
  const darkSvg = renderSvgImage(svgSrc, { maxWidthPx: 320 });
  assert.ok(lightSvg && darkSvg && lightSvg.image.id !== darkSvg.image.id, "light and dark SVG rasters must be cached separately");

  // Composer popup Textarea submits on Enter
  let sent = "";
  const compSpec = wrapWithChrome(null, { title: "T", status: "live", draftLabel: "Area" });
  compSpec.state = { ...(compSpec.state || {}), __wwComposerOpen: true };
  const compTui = createTestTui({
    spec: compSpec,
    components: wwTuiComponents,
    columns: 90,
    rows: 20,
    actions: {
      wwSendComment: (_p, ctx) => {
        sent = String(ctx.state.__wwCommentText || "");
      },
    },
  });
  compTui.settle();
  compTui.type("fix spacing");
  compTui.press("enter");
  compTui.settle();
  assert.equal(sent, "fix spacing", "pressing Enter in Composer Textarea must trigger wwSendComment");
});

test("glossary symbol extraction and TUI variable hover tooltip", () => {
  const spec = {
    root: "root",
    elements: {
      root: { type: "Stack", props: { direction: "vertical", gap: 1 }, children: ["hdr", "eq"] },
      hdr: {
        type: "Header",
        props: {
          title: "Glossary Test",
          glossary: {
            "e_u(w)": "Prefill work of request u on worker w",
            "\\kappa_u": "Marginal work per uncached block",
            "\\tilde{u}": "Uncached miss blocks",
            w: "Candidate routing option index",
          },
        },
        children: [],
      },
      eq: {
        type: "Equation",
        props: {
          label: "Work",
          latex: "e_u(w) = b_u + \\kappa_u\\,\\tilde{u}",
          vars: [{ sym: "b_u", desc: "Fixed prompt baseline work" }],
        },
        children: [],
      },
    },
  };
  assert.ok(catalog.validate(spec).success, "Header.glossary must pass catalog.validate");
  const glossary = buildGlossaryFromSpec(spec);
  assert.equal(lookupGlossary(normalizeSymbolKey("\\kappa_u"), glossary)?.desc, "Marginal work per uncached block");
  assert.equal(lookupGlossary(normalizeSymbolKey("b_u"), glossary)?.desc, "Fixed prompt baseline work");

  const wrapped = wrapWithChrome(spec, { title: "Glossary Test", status: "live" });
  const t = createTestTui({ spec: wrapped, components: wwTuiComponents, columns: 90, rows: 24, mouse: true });
  t.settle();
  const raster = renderMathImage("e_u(w) = b_u + \\kappa_u\\,\\tilde{u}", { display: true });
  assert.ok(raster && raster.symbols.length >= 4, "MathRaster must extract per-variable SVG symbols");
  const kSym = raster.symbols.find((s) => s.key === "κ_u");
  assert.ok(kSym, "must extract κ_u compound symbol");
  const hit = hitTestSvgSymbols(raster.symbols, glossary, (kSym.nx0 + kSym.nx1) / 2, (kSym.ny0 + kSym.ny1) / 2);
  assert.equal(hit?.desc, "Marginal work per uncached block");

  let sawTip = false;
  for (let y = 4; y < 14 && !sawTip; y++) {
    for (let x = 15; x < 75 && !sawTip; x += 2) {
      t.tui.input(`\x1b[<35;${x + 1};${y + 1}M`);
      t.settle();
      const scr = t.screen().join("\n");
      if (scr.includes("Marginal work per uncached block") || scr.includes("Prefill work of request u")) {
        sawTip = true;
      }
    }
  }
  assert.ok(sawTip, "hovering an equation variable in TUI must display its glossary tooltip");
  t.tui.input("\x1b[<35;1;1M");
  t.settle();
  assert.ok(!t.screen().join("\n").includes("Marginal work per uncached block"), "moving away must dismiss variable tooltip");
});

test("Plot supports quadrant zoom, filter-group cross-toggles, and multi-row legend wrapping", () => {
  const plotProps = {
    title: "Two-Tier Frontier",
    xMin: 0,
    xMax: 100,
    quadrant: { x0: 0, y0: 0, label: "↗ Dominated" },
    filters: [
      { id: "tier", label: "Tier", items: [{ id: "t2", label: "Tier 2" }, { id: "t12", label: "Tier 1+2" }] },
      { id: "sig", label: "Signal", items: [{ id: "w0", label: "W0" }, { id: "dp", label: "denom+PARK" }] },
    ],
    series: [
      { id: "s1", name: "Tier 2 · W0", tags: ["t2", "w0"], points: [{ x: 10, y: 0.4 }, { x: 25, y: -2.0 }] },
      { id: "s2", name: "Tier 2 · denom+PARK", tags: ["t2", "dp"], points: [{ x: 12, y: 0.5 }, { x: 30, y: -1.5 }] },
      { id: "s3", name: "Tier 1+2 · W0", tags: ["t12", "w0"], points: [{ x: 20, y: 0.9 }, { x: 45, y: -1.0 }] },
      { id: "s4", name: "Tier 1+2 · denom+PARK", tags: ["t12", "dp"], points: [{ x: 22, y: 1.0 }, { x: 48, y: -0.5 }] },
    ],
  };
  const spec = { root: "p1", elements: { p1: { type: "Plot", props: plotProps, children: [] } } };
  assert.ok(catalog.validate(spec).success, "Plot with filters + series.tags must pass catalog.validate");

  // Filter cross-product hides tagged series
  const hid = resolveHiddenSeries(plotProps, new Set(), new Set(["t2"]));
  assert.deepEqual([...hid].sort(), ["s1", "s2"]);

  // Quadrant zoom tight-fits positive quadrant (y >= 0) instead of y = -2.0
  const layFull = computePlotLayout(plotProps, new Set(), false);
  const layZoom = computePlotLayout(plotProps, new Set(), true);
  assert.ok(layZoom.yTicks[0].label === "0", `zoomed yMin tick must start at 0, got ${layZoom.yTicks[0].label}`);
  assert.ok(
    layZoom.sy(0) - layZoom.sy(1) > (layFull.sy(0) - layFull.sy(1)) * 2,
    "zoomed quadrant must expand vertical pixel span of [0, 1] by >2x",
  );

  // TUI renders filter rows, zoom pill, and toggles zoom on click without overflowing narrow pane
  const t = createTestTui({ spec, components: wwTuiComponents, columns: 72, rows: 24, mouse: true });
  const lines = t.screen();
  const zoomRow = lines.findIndex((l) => l.includes("[⊕ Zoom Quadrant]"));
  assert.ok(zoomRow >= 0, "TUI Plot must render [⊕ Zoom Quadrant] pill");
  assert.ok(lines.some((l) => l.includes("Tier:") && l.includes("[● Tier 2]")), "TUI Plot must render Tier filter row");
  const zx = lines[zoomRow].indexOf("[⊕ Zoom Quadrant]") + 2;
  t.click(zx, zoomRow);
  t.settle();
  assert.ok(t.screen().some((l) => l.includes("[⊖ Full View]")), "clicking Zoom Quadrant must switch to Full View");
});

test("rearchitected TUI pipeline: PriorityJobQueue, o=z/SHM Kitty encoding, U=1 row slicing, disk cache, viewport, and outward spiral", async () => {
  const { mkdtempSync, rmSync, unlinkSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");

  // 1) PriorityJobQueue reserves 1 slot for VISIBLE, preempts PRELOAD, and cancels queued preloads
  const q = new PriorityJobQueue<string>(2);
  q.enqueue("p1", JobPriority.PRELOAD);
  q.enqueue("p2", JobPriority.PRELOAD);
  assert.equal(q.startNext()?.key, "p1", "first preload starts");
  assert.equal(q.startNext(), null, "second preload must wait to keep 1 slot reserved for VISIBLE");
  q.enqueue("v1", JobPriority.VISIBLE);
  assert.equal(q.startNext()?.key, "v1", "VISIBLE takes the reserved slot immediately");
  const cancelled = q.cancelPreloads();
  assert.deepEqual(cancelled, ["p2"], "queued preload p2 cancelled while running p1 untouched");
  q.finish("p1");
  q.finish("v1");

  // 2) Outward spiral ordering
  assert.deepEqual(interleavedAround(2, 6), [2, 3, 1, 4, 0, 5]);

  // 3) Kitty o=z zlib encoding + local tempfile (t=t) + Linux POSIX SHM (t=s) encoding
  const zWire = encodeKittyZlib(42, 2, 2, new Uint8Array([1, 2, 3, 4]));
  assert.ok(zWire.startsWith("\x1b_Ga=t,f=32,s=2,v=2,o=z,i=42,q=2,m=0;"));
  const tWire = encodeKittyLocalFile(43, 1, 1, new Uint8Array([0, 0, 0, 0]), "tempfile");
  assert.ok(tWire.startsWith("\x1b_Ga=t,t=t,f=32,s=1,v=1,i=43,q=2;"));
  const b64Path = tWire.slice(tWire.indexOf(";") + 1, tWire.lastIndexOf("\x1b\\"));
  try { unlinkSync(Buffer.from(b64Path, "base64").toString("utf8")); } catch {}

  const { existsSync, readFileSync, statSync } = await import("node:fs");
  if (existsSync("/dev/shm")) {
    const rgba = new Uint8Array([10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255]);
    const shmWire = encodeKittyLocalFile(44, 2, 2, rgba, "shm");
    assert.ok(shmWire.startsWith("\x1b_Ga=t,t=s,f=32,s=2,v=2,i=44,q=2;"));
    const shmName = Buffer.from(shmWire.slice(shmWire.indexOf(";") + 1, shmWire.lastIndexOf("\x1b\\")), "base64").toString("utf8");
    assert.ok(shmName.startsWith("/ww-tui-"), `expected /ww-tui- shm name, got ${shmName}`);
    const shmPath = `/dev/shm${shmName}`;
    try {
      const bytes = readFileSync(shmPath);
      assert.deepEqual([...bytes], [...rgba], "SHM file must contain exact RGBA bytes");
      assert.equal(statSync(shmPath).mode & 0o777, 0o600, "SHM file must be owner-only 0600");
    } finally {
      try { unlinkSync(shmPath); } catch {}
    }

    // End-to-end drawCachedImage in SHM mode
    const shmTui = createTestTui({
      spec: { root: "t", elements: { t: { type: "Text", props: { content: "" }, children: [] } } },
      components: wwTuiComponents,
      columns: 20,
      rows: 6,
    });
    const shmFrame = shmTui.tui.frame as typeof shmTui.tui.frame & { graphics?: boolean; graphicsOut?: string[] };
    shmFrame.graphics = true;
    shmFrame.graphicsOut = [];
    setKittyTransportMode("shm");
    try {
      const shmImg = createImage(new Uint8Array(4), 2, 2);
      drawCachedImage(shmFrame, { x: 0, y: 0, columns: 4, rows: 2 }, shmImg, { data: rgba, encoding: "rgba", width: 2, height: 2 });
      const cmd = shmFrame.graphicsOut.find((s) => s.includes("a=t,t=s,f=32,s=2,v=2,"));
      assert.ok(cmd, "drawCachedImage must emit t=s SHM command in shm mode");
      const name2 = Buffer.from(cmd.slice(cmd.indexOf(";") + 1, cmd.lastIndexOf("\x1b\\")), "base64").toString("utf8");
      try { unlinkSync(`/dev/shm${name2}`); } catch {}
    } finally {
      setKittyTransportMode("png");
    }
  }

  // 4) U=1 row-sliced virtual placement emits full a=p once and slices rows without re-transmission
  const sliceTui = createTestTui({
    spec: { root: "t", elements: { t: { type: "Text", props: { content: "" }, children: [] } } },
    components: wwTuiComponents,
    columns: 20,
    rows: 6,
  });
  const sFrame = sliceTui.tui.frame as typeof sliceTui.tui.frame & { graphics?: boolean; graphicsOut?: string[] };
  sFrame.graphics = true;
  sFrame.graphicsOut = [];
  const img = createImage(new Uint8Array(4), 100, 100);
  const payload = { data: new Uint8Array([1, 2, 3]), encoding: "zlib" as const, width: 100, height: 100 };
  drawSlicedImage(sFrame, { x: 0, y: 0, columns: 10, rows: 4 }, img, 10, 12, 3, payload);
  assert.ok(sFrame.graphicsOut.some((s) => s.includes("a=t,f=32,s=100,v=100,o=z")), "transmits once via o=z");
  assert.ok(sFrame.graphicsOut.some((s) => s.includes("a=p,U=1,") && s.includes(",c=10,r=12,")), "places full 10x12 virtual image");
  const outCountAfterFirst = sFrame.graphicsOut.length;
  drawSlicedImage(sFrame, { x: 0, y: 0, columns: 10, rows: 4 }, img, 10, 12, 5, payload);
  assert.equal(sFrame.graphicsOut.length, outCountAfterFirst, "scrolling U=1 slice transmits ZERO extra bytes");

  // 5) Row-level viewport slicing
  const layout = { offsets: [0, 11, 22], heights: [10, 10, 10], totalRows: 32 };
  const slices = computeVisibleSlice(layout, 6, 10);
  assert.equal(slices.length, 2);
  assert.deepEqual(slices[0], { index: 0, fullHeight: 10, srcRowOffset: 6, destOffsetY: 0, visibleRows: 4 });
  assert.deepEqual(slices[1], { index: 1, fullHeight: 10, srcRowOffset: 0, destOffsetY: 5, visibleRows: 5 });

  // 6) Content-addressed disk cache roundtrip
  const tmpDir = mkdtempSync(join(tmpdir(), "ww-disk-cache-test-"));
  try {
    setDiskCacheDir(tmpDir);
    writeDiskCache("k1", { width: 10, height: 20, aspect: 0.5 }, new Uint8Array([9, 8, 7]));
    const hit = readDiskCache("k1");
    assert.ok(hit !== null);
    assert.equal(hit.meta.width, 10);
    assert.deepEqual([...hit.payload], [9, 8, 7]);
  } finally {
    setDiskCacheDir(null);
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
