import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { jiti, source, root, theme, plain, visibleWidth } from "./host.mjs";
const { ActivityBlocks, toolLocation } = await jiti.import(join(source, "activity-blocks.ts"));
const { copyProjectionOf } = await jiti.import(join(source, "native/copy-projection.ts"));
const { SentMessageFrames } = await jiti.import(join(source, "sent-messages.ts"));
const { placeWidth, railRows } = await jiti.import(join(source, "../../lib/frame.ts"));
const { composerFrame, composerRail, composerSurface } = await jiti.import(join(source, "composer-style.ts"));
const { DEFAULTS, RunClock } = await jiti.import(join(source, "state.ts"));
const { AssistantMessageComponent, ToolExecutionComponent } = await import(pathToFileURL(join(root, "@earendil-works/pi-coding-agent/dist/index.js")));
const { Container, Text, TuiMainScreen, TuiAltScreen, CURSOR_MARKER } = await import(pathToFileURL(join(root, "@earendil-works/pi-tui/dist/index.js")));
const ui = { requestRender() {} };
let id = 0;
function tool(name, args = {}, definition) { return new ToolExecutionComponent(name, `call-${++id}`, args, { showImages: false }, definition, ui, "/tmp"); }
function result(node, text, error = false, partial = false) { node.updateResult({ content: [{ type: "text", text }], isError: error }, partial); }
const text = rows => rows.map(plain).join("\n");
function click(node, rows, y = 0, x = 2, width = 90) { return node.handleMouse({ type: "click", button: "left", x, y, width, height: rows.length, screenX: x, screenY: y, shift: false, alt: false, ctrl: false }); }
const assistant = (content, hide = false) => new AssistantMessageComponent({ role: "assistant", content, stopReason: "stop", model: "test", provider: "test", timestamp: 1 }, hide);

test("a still tool card republishes neither its rows nor its copy projection", () => {
  // Pi renders every transcript child on every animated frame, so a card that re-projects
  // unchanged rows makes a still screen cost grow with the transcript (measured: 55 ms/frame
  // at 249 children, one core while idle). Painting is per change, not per frame.
  const root = new Container(), node = tool("read", { path: "a.ts" }), blocks = new ActivityBlocks(() => theme, () => {});
  // Asking the native card what it draws is part of a paint, not of every frame's check.
  let nativeDraws = 0;
  const native = node.render.bind(node);
  node.render = width => { nativeDraws++; return native(width); };
  try {
    node.markExecutionStarted(); result(node, "line 1\nline 2");
    root.addChild(node);
    blocks.sync(root);
    const rows = node.render(90), projection = copyProjectionOf(node);
    assert.equal(nativeDraws, 1, "the paint asks the native card once");
    assert.ok(projection, "the painted card publishes its copyable cells");
    assert.equal(node.render(90), rows, "an unchanged card returns the rows it already painted");
    assert.equal(copyProjectionOf(node), projection, "and keeps the projection that describes them");
    assert.equal(nativeDraws, 1, "an unchanged frame never asks the native card to draw again");
    result(node, "line 1\nline 2\nline 3");
    const changed = node.render(90);
    assert.notEqual(changed, rows, "a real change repaints");
    assert.notEqual(copyProjectionOf(node), projection, "and republishes its projection");
    assert.match(text(changed), /Read/);
    node.setExpanded(true);
    assert.match(text(node.render(90)), /line 2/, "expansion still paints on demand");
  } finally { blocks.dispose(); }
});

test("adjacent tool calls are one run of rows: identity, counts, live output, expansion", () => {
  const root = new Container(), a = tool("read", { path: "a.ts" }), b = tool("bash", { command: "cargo fmt" });
  root.addChild(a); root.addChild(b);
  const original = [a.render, b.render], blocks = new ActivityBlocks(() => theme, () => {});
  try {
    a.markExecutionStarted(); b.markExecutionStarted();
    result(a, Array.from({ length: 20 }, (_, i) => "line " + i).join("\n")); result(b, "Exact edit result");
    blocks.sync(root);
    const rows = root.render(90);
    assert.match(text(rows), /┃ ✓ Read +a.ts +20 lines/); assert.match(text(rows), /┃ ✓ Bash +cargo fmt +1 line/);
    assert.doesNotMatch(text(rows), /Working|operations|Click heading|line 19|Exact edit result/);
    assert.equal(rows.length, 4, "one run: spacer, two rows, spacer");
    assert.equal(rows.filter(row => plain(row).trimStart().startsWith("┃")).length, 2);
    assert.deepEqual(root.children, [a, b]); assert.ok(b.render(90).length);
    assert.equal(click(a, a.render(90))?.handled, true);
    assert.match(text(root.render(90)), /line 19/);
    result(b, "Updated streamed output", false, true);
    assert.match(text(root.render(90)), /Updated streamed output/); assert.match(text(b.render(90)), /running/);
    for (const width of [24, 38, 60, 90, 140]) for (const row of root.render(width)) assert.ok(visibleWidth(row) <= width);
    a.setExpanded(false); assert.doesNotMatch(text(a.render(90)), /line 19/);
    a.setExpanded(true); assert.match(text(a.render(90)), /line 19/, "native keyboard expansion works");
  } finally { blocks.dispose(); }
  assert.equal(a.render, original[0]); assert.equal(b.render, original[1]);
});

test("a drawn assistant frame separates tool runs whatever its first block is", () => {
  const cases = [
    ["thinking only", [{ type: "thinking", thinking: "Let me think about this." }], false],
    ["thinking then text", [{ type: "thinking", thinking: "Let me think." }, { type: "text", text: "Here is the answer." }], false],
    ["hidden thinking label", [{ type: "thinking", thinking: "Let me think." }], true],
    ["text only", [{ type: "text", text: "Here is the answer." }], false],
  ];
  for (const density of ["spaced", "compact"]) for (const [label, content, hide] of cases) {
    const root = new Container(), a = tool("read", { path: "a.ts" }), b = tool("edit", { path: "b.ts" }), message = assistant(content, hide);
    root.addChild(a); root.addChild(message); root.addChild(b);
    a.markExecutionStarted(); b.markExecutionStarted(); result(a, "one\ntwo"); result(b, "ok");
    const prefs = { density, messageTime: "off", timestamps: "24h" };
    const blocks = new ActivityBlocks(() => theme, () => {}, () => "semantic", () => undefined, () => density), frames = new SentMessageFrames();
    try {
      blocks.sync(root); frames.sync(root, () => theme, undefined, () => ({ prefs }));
      const rows = root.render(60).map(plain).map(row => row.trimEnd());
      const top = rows.findIndex(row => row.trimStart().startsWith("┏ Assistant")), bottom = rows.findIndex(row => row.trimStart().startsWith("┗"));
      assert.ok(top > 1 && bottom > top, `${label}/${density}: the assistant frame is drawn`);
      assert.equal(rows[top - 1].trim(), "", `${label}/${density}: a blank row separates the run from the frame`);
      assert.match(rows[top - 2], /Read/, `${label}/${density}: the preceding tool row is intact`);
      assert.equal(rows[bottom + 1].trim(), "", `${label}/${density}: a blank row separates the frame from the next run`);
      assert.match(rows[bottom + 2], /Edit/, `${label}/${density}: the following tool row is intact`);
    } finally { frames.dispose(); blocks.dispose(); }
  }
});

test("an assistant turn that draws no rows still stays inside one tool run", () => {
  const root = new Container(), a = tool("read", { path: "a.ts" }), b = tool("edit", { path: "b.ts" });
  const message = assistant([{ type: "toolCall", id: "call-tool-only", name: "read", arguments: { path: "a.ts" } }]);
  root.addChild(a); root.addChild(message); root.addChild(b);
  a.markExecutionStarted(); b.markExecutionStarted(); result(a, "one\ntwo"); result(b, "ok");
  const blocks = new ActivityBlocks(() => theme, () => {}), frames = new SentMessageFrames();
  try {
    blocks.sync(root); frames.sync(root, () => theme);
    const rows = root.render(90).map(plain);
    // One run: a spacer, the Read row, the Edit row, then the closing spacer.
    assert.equal(rows.length, 4);
    assert.equal(rows[0].trim(), ""); assert.match(rows[1], /┃ ✓ Read/); assert.match(rows[2], /┃ ✓ Edit/);
    assert.equal(rows[3].trim(), "");
    assert.doesNotMatch(rows.join("\n"), /Assistant/);
  } finally { frames.dispose(); blocks.dispose(); }
});

test("short output needs no expansion hint; full commands and Unicode targets survive expansion", () => {
  const root = new Container(), a = tool("read", { path: "/tmp/界面.ts", offset: 12, limit: 2 });
  root.addChild(a); result(a, "first\nsecond");
  const blocks = new ActivityBlocks(() => theme, () => {});
  try {
    blocks.sync(root);
    assert.match(text(a.render(90)), /Read +界面.ts:12–13 +2 lines/);
    assert.doesNotMatch(text(a.render(90)), /expand|operation/);
    for (const modifier of ["shift", "alt", "ctrl"]) {
      assert.equal(a.handleMouse({ type: "click", button: "left", x: 2, y: 1, width: 90, height: a.render(90).length, screenX: 2, screenY: 1, [modifier]: true }), undefined);
      assert.doesNotMatch(text(a.render(90)), /Arguments/);
    }
    assert.equal(click(a, a.render(90), 1)?.handled, true, "body click expands even a short card to show its arguments");
    assert.match(text(a.render(90)), /Arguments/);
    const expandedRows = a.render(90), heading = expandedRows.findIndex(line => plain(line).includes("┏"));
    assert.equal(heading, 1, "a first-in-run expanded card places its heading below the leading spacer");
    assert.equal(click(a, expandedRows, 0), undefined, "leading spacer does not collapse the card");
    assert.equal(click(a, expandedRows, heading + 1)?.handled, true, "expanded body click collapses the card");
    assert.doesNotMatch(text(a.render(90)), /Arguments/);
    assert.equal(click(a, a.render(90), heading)?.handled, true, "collapsed row expands again");
    assert.equal(click(a, a.render(90), heading)?.handled, true, "heading collapses");
    assert.doesNotMatch(text(a.render(90)), /Arguments/);
    a.updateArgs({ path: "/tmp/" + "very-long-界面/".repeat(20) + "end.ts" });
    assert.match(text(a.render(40)), /…/);
    click(a, a.render(40), 0, 2, 40);
    assert.match(text(a.render(40)), /end.ts/);
    for (const w of [24, 30, 80, 140]) for (const row of a.render(w)) assert.ok(visibleWidth(row) <= w, `width ${w}: ${visibleWidth(row)}`);
  } finally { blocks.dispose(); }
  assert.equal(toolLocation("read", { path: "/tmp/a" }, "/tmp"), "Read  a");
});

test("nested observed calls retain names and states, not inferred activity labels", () => {
  const root = new Container(), a = tool("codemode", { code: "tools.read({ path: 'a' })" }), b = tool("bash", { command: "node --test a" });
  root.addChild(a); root.addChild(new Text("Assistant explanation")); root.addChild(b);
  const blocks = new ActivityBlocks(() => theme, () => {});
  try {
    blocks.record("read", { path: "a" }, a.toolCallId, "child-1"); blocks.sync(root);
    assert.match(text(root.render(90)), /┃ +◉ Read +a/);
    blocks.finish("child-1", a.toolCallId, false);
    a.setExpanded(true); assert.match(text(root.render(90)), /✓ Read  a/); a.setExpanded(false);
    for (let i = 0; i < 6; i++) { blocks.record("edit", { path: "file" + i }, a.toolCallId, "edit-" + i); blocks.finish("edit-" + i, a.toolCallId, i === 5); }
    assert.match(text(root.render(90)), /× Edit +file5 +failed/);
    assert.match(text(root.render(90)), /Assistant explanation/);
    a.setExpanded(true); assert.match(text(a.render(90)), /Edit  file5 · failed/);
    const adapter = b.render; root.removeChild(b); blocks.sync(root); assert.notEqual(b.render, adapter);
  } finally { blocks.dispose(); }
});

test("error preview stays visible even after collapse; structured cancellation is not success", () => {
  const root = new Container(), a = tool("bash", { command: "false" }); root.addChild(a);
  const blocks = new ActivityBlocks(() => theme, () => {});
  try {
    a.markExecutionStarted(); result(a, "Exact error details\n" + "context\n".repeat(20), true); blocks.sync(root);
    assert.match(text(a.render(90)), /failed/); assert.match(text(a.render(90)), /Exact error details/);
    a.setExpanded(true); a.setExpanded(false); assert.match(text(a.render(90)), /Exact error details/);
    a.updateResult({ content: [{ type: "text", text: "Stopped" }], details: { cancelled: true }, isError: true });
    assert.match(text(a.render(90)), /cancelled/); assert.doesNotMatch(text(a.render(90)), /returned/);
  } finally { blocks.dispose(); }
});

test("custom interfaces, images, hidden tools, narrow views and later decorators retain native behavior", () => {
  const root = new Container(), a = tool("special", {}, { renderShell: "self", renderCall: () => new Text("╭ CUSTOM ╮") }), b = tool("read", { path: "image.png" });
  root.addChild(a); root.addChild(b);
  const blocks = new ActivityBlocks(() => theme, () => {});
  const rawA = a.render, rawB = b.render;
  // A surface that keeps its native renderer still draws inside the place: one column
  // narrower than its own width, with the rail padded blank.
  const placed = (node, raw, width) => railRows(raw.call(node, placeWidth(width)), width);
  try {
    blocks.sync(root); assert.deepEqual(a.render(90), placed(a, rawA, 90)); assert.deepEqual(b.render(20), placed(b, rawB, 20));
    b.updateResult({ content: [{ type: "image", data: "AAAA", mimeType: "image/png" }] });
    assert.deepEqual(b.render(90), placed(b, rawB, 90));
    blocks.dispose();
    b.render = () => ["\x1b_Ga=T;AAAA\x1b\\"];
    blocks.sync(root); assert.deepEqual(b.render(90), ["\x1b_Ga=T;AAAA\x1b\\"]);
    blocks.dispose(); b.render = () => []; blocks.sync(root); assert.deepEqual(b.render(90), []);
    const later = () => ["later decorator"]; b.render = later; blocks.dispose(); assert.equal(b.render, later);
  } finally { blocks.dispose(); }
});

test("Composer perimeter stays still without changing draft, cursor, menu or dimensions", () => {
  const egregore = { prefs: { ...DEFAULTS, look: "composer" }, clock: new RunClock(), tools: new Map(), phase: "thinking", promptDepth: 0, compacting: false, lastInputAt: 0 };
  egregore.clock.begin(1000);
  for (const width of [8, 24, 90, 140]) {
    const rows = [composerRail(theme, width, " Composer "), composerSurface(theme, "┃" + "x".repeat(width - 2) + "┃", width), composerSurface(theme, "┃" + CURSOR_MARKER + " ".repeat(width - 2) + "┃", width), composerRail(theme, width, "", "", false), "completion menu"];
    const frames = Array.from({ length: 30 }, (_, i) => composerFrame(theme, rows, width, egregore, 4000 + i * 100, 3));
    assert.equal(new Set(frames.map(f => f[0])).size, 1); assert.equal(new Set(frames.map(f => f[3])).size, 1);
    assert.equal(new Set(frames.map(f => f[1])).size, 1, "motion is confined to the status marker, not side edges");
    for (const frame of frames) {
      assert.deepEqual(frame.map(plain), rows.map(plain)); assert.equal(frame[4], rows[4]);
      assert.equal(frame.join("").split(CURSOR_MARKER).length - 1, 1);
      for (const row of frame.slice(0, 4)) assert.equal(visibleWidth(row), width);
    }
    egregore.prefs.motion = "off";
    assert.deepEqual(composerFrame(theme, rows, width, egregore, 4100, 3), composerFrame(theme, rows, width, egregore, 4700, 3));
    egregore.prefs.motion = "work"; egregore.promptDepth = 1;
    assert.deepEqual(composerFrame(theme, rows, width, egregore, 4100, 3), composerFrame(theme, rows, width, egregore, 4700, 3));
    egregore.promptDepth = 0;
  }
});

for (const Renderer of [TuiMainScreen, TuiAltScreen]) test(`${Renderer.name}: native tool cards retain click routing and reversible cleanup`, () => {
  const terminal = { columns: 90, rows: 40, kittyProtocolActive: false, start() {}, stop() {}, async drainInput() {}, write() {}, moveBy() {}, hideCursor() {}, showCursor() {}, clearLine() {}, clearFromCursor() {}, clearScreen() {}, setTitle() {}, setProgress() {} };
  const tui = new Renderer(terminal, false), root = new Container(), a = tool("read", { path: "a" }), b = tool("read", { path: "b" });
  const native = a.render;
  root.addChild(a); root.addChild(b); tui.addChild(root);
  const blocks = new ActivityBlocks(() => theme, () => tui.requestRender());
  try {
    result(a, "First exact result"); result(b, "Second exact result");
    tui.start(); blocks.sync(tui); tui.renderNow(true);
    const rows = tui.render(90); assert.match(text(rows), /┃ ✓ Read +a/); assert.match(text(rows), /┃ ✓ Read +b/);
    assert.equal(click(root, rows, 1)?.handled, true, "collapsed body click is routed to the card");
    tui.renderNow(true); assert.match(text(tui.render(90)), /First exact result/); assert.match(text(tui.render(90)), /┃ ✓ Read +b/);
    blocks.dispose(); assert.equal(a.render, native); assert.ok(b.render(90).length);
  } finally { blocks.dispose(); tui.stop(); }
});
