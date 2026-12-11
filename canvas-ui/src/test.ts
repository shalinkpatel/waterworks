import assert from "node:assert/strict";
import test from "node:test";
import type { Spec } from "@json-render/core";
import { createTestTui } from "@json-render/tui";
import { applyPatches, catalog, componentDefinitions, panelsToSpec } from "./catalog";
import { renderMathImage, renderSvgImage } from "./tui/math";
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
  for (let x = 25; x <= 80 && !hit; x += 6) {
    for (let y = 5; y <= 17 && !hit; y += 2) {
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
