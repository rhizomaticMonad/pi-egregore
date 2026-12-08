import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { jiti, source, root, theme, initTheme, plain, kb, visibleWidth, CURSOR_MARKER } from "./host.mjs";
const { chooseFooter } = await jiti.import(join(source, "footer-settings.ts"));
const { FOOTER_DEFAULTS, footerPrefs } = await jiti.import(join(source, "footer-state.ts"));
const { DEFAULTS, RunClock } = await jiti.import(join(source, "state.ts"));
const { appearanceDefaults, POSITIONS, STATES } = await jiti.import(join(source, "appearance.ts"));
const { appearanceRow, appearanceBorder } = await jiti.import(join(source, "appearance-render.ts"));
const { COMPOSER_ICONS } = await jiti.import(join(source, "composer-icons.ts"));
const { ComposerEditor } = await jiti.import(join(source, "ui.ts"));
const { getEditorTheme } = await import(pathToFileURL(join(root, "@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js")));
import { egregore } from "./egregore-harness.mjs";

test("visual layout migration is optional, validates nested data and never mutates old preferences", () => {
  const old = { ...FOOTER_DEFAULTS, railTitle: "off", composerContext: "off" };
  assert.equal(footerPrefs(old).appearance, undefined);
  const appearance = appearanceDefaults(old);
  assert.equal(appearance.elements.context.visible, false);
  assert.equal(appearance.elements.session.position, "footer1Left");
  appearance.elements.model.text = "\x1b[31mModel\n{value}\u202e";
  appearance.elements.model.position = "not-a-position";
  appearance.elements.model.color = "\x1b[31m";
  appearance.states.done = { text: "Ready\nnow", frameColor: "#123abc", color: "red" };
  const parsed = footerPrefs({ ...old, appearance });
  assert.equal(parsed.appearance.elements.model.text, "Model {value} ");
  assert.equal(parsed.appearance.elements.model.position, "bottomRight");
  assert.equal(parsed.appearance.elements.model.color, "text");
  assert.equal(parsed.appearance.states.done.text, "Ready now");
  assert.equal(parsed.appearance.states.done.frameColor, undefined, "the Composer frame has no per-state color");
  assert.equal(parsed.appearance.frameColor, undefined, "the Composer frame has no color setting");
  const stored = footerPrefs({ ...old, appearance: { ...appearance, frameColor: "blue",
    elements: { ...appearance.elements, model: { ...appearance.elements.model, color: "green" }, sentTime: { ...appearance.elements.sentTime, color: "red" } } } });
  assert.equal(stored.appearance.elements.model.color, "text", "a saved model color is ignored: it is the assistant's");
  assert.equal(stored.appearance.elements.sentTime.color, "accent", "a saved send-time color is ignored: it is the user's");
  assert.deepEqual(footerPrefs(JSON.parse(JSON.stringify(parsed))), parsed);
  assert.equal(footerPrefs({ ...old, appearance: { version: 999 } }).appearance, undefined);
  assert.equal(old.appearance, undefined);
});

test("Tab and Shift-Tab follow the six top sections without entering Input properties", async () => {
  const h = egregore(undefined, 60, 24);
  const section = () => h.rows()[2];
  assert.match(section(), /1\/6 Input/);
  for (const label of ["2/6 Tasks", "3/6 Ask", "4/6 Transcript", "5/6 More settings", "6/6 General", "1/6 Input"]) {
    h.panel.handleInput("\t"); assert.ok(section().includes(label), `${label}: ${section()}`);
  }
  h.panel.handleInput("\x1b[Z"); assert.match(section(), /6\/6 General/);
  h.panel.handleInput("\t"); h.panel.handleInput("\r");
  assert.match(h.rows()[0], /Input & footer · Assistant s/);
  h.panel.handleInput("\x1b[Z"); assert.match(section(), /6\/6 General/);
  h.panel.handleInput("\t"); h.panel.handleInput("\x1b[C");
  assert.match(h.rows()[0], /Input & footer · Assistant s/);
  h.panel.handleInput("\x1b[D"); assert.match(section(), /1\/6 Input/);
  await h.discard();
});

test("clear sections, contextual controls and fixed information preserve settings", async () => {
  const h = egregore(undefined, 120, 40);
  assert.match(h.rows()[1], /\[Input\].*\[More settings\].*\[General\]/);
  assert.doesNotMatch(h.rows()[1], /\[Undo\]/);
  assert.match(h.rows().join("\n"), /\[Undo\] \[Discard\] \[Save\]/);
  h.click("[General]");
  assert.match(h.rows()[0], /Egregore · General/);
  const sample = h.rows().findIndex(row => row.includes("Example messages"));
  assert.ok(sample >= 0 && sample < 18, "General keeps its relevant synthetic message preview close");
  h.click("[Ask]"); h.click("Question frame");
  assert.match(h.rows().join("\n"), /Frame color\s+Pi theme accent · fixed/);
  h.panel.handleInput("\r");
  assert.match(h.rows().join("\n"), /nothing to change here|not a setting/);
  h.click("[Transcript]"); h.click("Chat frame");
  assert.match(h.rows().join("\n"), /Frame colors\s+User red · assistant purple · fixed/);
  h.panel.handleInput("\r");
  assert.equal(h.latest.ask, undefined); assert.equal(h.latest.transcript, undefined);
  await h.discard();
});

test("advanced choices stay available without crowding the first view", async () => {
  const h = egregore();
  h.click("[Tasks]");
  assert.doesNotMatch(h.rows().join("\n"), /Cycle duration/);
  h.click("Advanced settings"); assert.match(h.rows().join("\n"), /Border effect/);
  h.click("Border effect"); h.pick("pulse");
  h.click("Advanced settings");
  assert.doesNotMatch(h.rows().join("\n"), /Border effect/);
  assert.equal(h.latest.tasks.presentation.effect, "pulse");
  h.click("[More settings]");
  assert.doesNotMatch(h.rows().join("\n"), /Git notation/);
  for (let i = 0; i < 4; i++) h.panel.handleInput("\x1b[B");
  assert.match(h.rows().join("\n"), /› Advanced settings\s+Show/);
  h.panel.handleInput("\r");
  assert.match(h.rows().join("\n"), /Git notation/);
  await h.discard();
});

test("Egregore identity and density edit, undo and save transactionally", async () => {
  const h = egregore();
  h.click("[Egregore]"); h.click("Your display name"); h.text("Alex 界面");
  assert.equal(h.latest.displayName, "Alex 界面");
  h.click("Egregore density"); h.pick("Compact");
  assert.equal(h.latest.density, "compact");
  h.click("[Undo]"); assert.equal(h.latest.density, "spaced");
  h.click("Egregore density"); h.pick("Compact"); h.click("[Save]");
  const saved = await h.pending;
  assert.equal(saved.displayName, "Alex 界面"); assert.equal(saved.density, "compact");
});

test("stock Sent and directory rails follow the existing icon preference without rewriting templates", async () => {
  const h = egregore();
  const top = () => plain(appearanceRow(theme, 140, h.egregore, "top", new Date(2026, 9, 8, 12, 31).valueOf()));
  const bottom = () => plain(appearanceRow(theme, 140, h.egregore, "bottom", 0));
  assert.match(top(), /\d{2}:\d{2}/);
  assert.doesNotMatch(top(), new RegExp(COMPOSER_ICONS.sent), "the sent time has no send glyph");
  assert.doesNotMatch(top(), /Sent \d/);
  assert.doesNotMatch(top(), /:\d{2}:\d{2}/, "minute precision only");
  assert.ok(bottom().includes(`${COMPOSER_ICONS.directory} 界面`));
  assert.equal(h.egregore.layout.appearance.elements.model.color, "text");
  h.egregore.layout.icons = "plain";
  assert.match(top(), /Sent \d{2}:\d{2}/);
  assert.doesNotMatch(bottom(), new RegExp(COMPOSER_ICONS.directory));
  assert.ok(bottom().includes("界面"));
  h.egregore.layout.icons = "nerd";
  h.egregore.layout.appearance.elements.sentTime.text = "Posted {value}";
  assert.match(top(), / Posted \d/);
  assert.doesNotMatch(top(), new RegExp(COMPOSER_ICONS.sent), "custom text keeps its own words, not a glyph");
  await h.discard();
});

test("native full-width preview, disabled elements and synced direct/list selection", async () => {
  const h = egregore();
  assert.equal(h.options.overlayOptions.width, "100%");
  assert.match(h.rows().join("\n"), /Unsent native draft 界面/);
  assert.match(h.rows().join("\n"), /Context usage · Off/);
  assert.doesNotMatch(h.rows().join("\n"), /37%|42%|thinking high|Live preview|Waiting for you/);
  const titleY = h.rows().findIndex(row => row.includes("Actual chat 界面"));
  const hit = h.egregore.appearanceHits.find(hit => hit.id === "session");
  h.clickAt(hit.x + 1, titleY);
  assert.equal(h.egregore.appearancePreview.selected, "session");
  assert.match(h.rows().join("\n"), /• Chat title/);
  assert.match(h.rows().join("\n"), /› Visible/);
  h.click("Show this element");
  assert.equal(h.latest.appearance.elements.session.visible, false);
  assert.doesNotMatch(h.rows().join("\n"), /Actual chat 界面/);
  h.click("[Undo]");
  assert.match(h.rows().join("\n"), /Actual chat 界面/);
  assert.equal(h.editor.getText(), "Unsent native draft 界面");
  assert.equal(await h.discard(), undefined);
});

test("change your turn wording and color; the frame has no state color; demonstration never changes clocks", async () => {
  const h = egregore(), before = JSON.stringify(h.egregore.clock);
  h.click("Assistant status"); h.click("Preview appearance"); h.pick("When the assistant finishes");
  h.click("Text for this state"); h.text("Your turn 界面");
  assert.match(h.rows().join("\n"), /Your turn 界面/);
  assert.equal(h.latest.appearance.states.done.text, "Your turn 界面");
  h.click("Text color"); h.pick("Green");
  assert.equal(h.latest.appearance.states.done.color, "green");
  assert.doesNotMatch(h.rows().join("\n"), /Frame color|State border color/, "the Composer frame is always the user's color");
  assert.equal(JSON.stringify(h.egregore.clock), before);
  h.click("Preview appearance"); h.pick("While waiting for your answer");
  assert.match(h.rows().join("\n"), /Waiting for you/);
  assert.equal(h.egregore.clock.active, false);
  h.click("[Save]");
  const saved = await h.pending;
  assert.equal(saved.appearance.states.done.text, "Your turn 界面");
  assert.equal(h.egregore.appearancePreview.state, undefined, "simulation is not saved");
  assert.equal(saved.appearance.states.waiting, undefined);
});

test("move model to footer; edit text; keep thinking level without a thinking prefix", async () => {
  const h = egregore();
  h.click("Model name"); h.click("Position"); h.pick("Footer row 2 · right");
  const rows = h.rows(), modelAt = rows.findIndex(row => row.includes("Model Name")), bottom = rows.findIndex(row => row.trimStart().startsWith("┗") && row.includes("high"));
  assert.ok(modelAt > bottom);
  h.click("Label before value"); h.text("Using ");
  assert.match(h.rows().join("\n"), /Using Model Name/);
  assert.doesNotMatch(h.rows().join("\n"), /thinking high/);
  h.click("[Save]");
  const saved = await h.pending;
  assert.equal(saved.appearance.elements.model.position, "footer2Right");
  assert.equal(saved.appearance.elements.model.text, "Using {value}");
});

test("invalid custom color stays editable; Escape cancels a field; Discard needs confirmation", async () => {
  const h = egregore();
  h.click("Git status"); h.click("Text color"); h.pick("More color options"); h.text("nonsense");
  assert.match(h.rows().join("\n"), /Use # followed by six digits/);
  h.panel.handleInput("\x1b");
  assert.equal(h.latest.appearance.elements.git.color, "auto");
  h.click("Text color"); h.pick("Red");
  h.click("[Discard]"); assert.match(h.rows().join("\n"), /Discard all unsaved changes/);
  h.click("[Keep editing]"); assert.equal(h.latest.appearance.elements.git.color, "red");
  assert.equal(await h.discard(), undefined);
});

test("keyboard search finds hidden fields and editing inputs keep a single IME marker", async () => {
  const h = egregore();
  h.panel.handleInput("/"); h.text("context");
  assert.match(h.rows().join("\n"), /Context usage · Off/);
  h.panel.handleInput("\r"); h.panel.handleInput("\r");
  assert.equal(h.latest.appearance.elements.context.visible, true);
  assert.match(h.rows().join("\n"), /37%/);
  h.click("Label before value");
  assert.equal(h.panel.render(120).join("").split(CURSOR_MARKER).length - 1, 1);
  h.panel.handleInput("\x1b"); await h.discard();
});

test("all placements, light/dark colors and wide Unicode respect width and native scroll priority", async () => {
  const h = egregore();
  for (const name of ["dark", "light"]) {
    initTheme(name, false);
    for (const position of Object.keys(POSITIONS)) {
      h.egregore.layout.appearance.elements.session.position = position;
      h.egregore.layout.appearance.elements.session.text = "界面 🌈 é {value}";
      for (const width of [1, 4, 8, 20, 42, 65, 100, 160]) for (const row of ["top", "bottom", "footer1", "footer2"]) {
        const line = appearanceRow(theme, width, h.egregore, row, 3000);
        assert.ok(visibleWidth(line) <= width, `${row}/${position}/${width}: ${plain(line)}`);
        assert.ok(h.egregore.appearanceHits.every(hit => hit.x >= 0 && hit.width >= 0));
      }
    }
    for (const state of Object.keys(STATES)) {
      h.egregore.appearancePreview.state = state;
      assert.ok(appearanceBorder(theme, h.egregore));
    }
    assert.match(plain(appearanceRow(theme, 100, h.egregore, "top", 3000, "↑ 4 more")), /↑ 4 more/);
  }
  initTheme("dark", false); await h.discard();
});

test("short/narrow settings panels keep Save, Discard and keyboard navigation; one native draft after resize", async () => {
  const h = egregore();
  for (const [width, height] of [[120, 40], [60, 18], [48, 12], [100, 40], [8, 10], [1, 5]]) {
    h.tui.terminal.columns = width; h.tui.terminal.rows = height;
    const rows = h.panel.render(width);
    assert.equal(rows.length, height);
    assert.ok(rows.every(row => visibleWidth(row) <= width));
    if (width >= 48 && height >= 12) {
      assert.match(rows.map(plain).join("\n"), /\[Discard\].*\[Save\]/);
      assert.ok(rows.map(plain).filter(row => row.includes("Unsent native")).length <= 1);
    }
  }
  h.panel.handleInput("\x13"); await h.pending;
  assert.equal(h.editor.getText(), "Unsent native draft 界面");
});

test("temporary Composer preview dresses disabled pi-vim without changing its draft, mode, undo or padding", async () => {
  const { ModalEditor } = await jiti.import(join(source, "../../node_modules/pi-vim/index.ts"));
  const { dressComposerEditor } = await jiti.import(join(source, "composer-editor.ts"));
  const h = egregore();
  h.egregore.prefs.enabled = false; // Preview temporarily dresses the disabled native editor.
  const vim = new ModalEditor(h.tui, getEditorTheme(), kb); vim.setClipboardMirrorPolicy("never");
  vim.setText("one two 界面"); vim.handleInput("\x1b"); vim.handleInput("0"); vim.handleInput("x");
  const draft = vim.getText(), cursor = vim.getCursor(), padding = vim.getPaddingX(), original = vim.render;
  const cleanup = dressComposerEditor(vim, () => ({ ui: { theme }, sessionManager: { getSessionName: () => "Vim preview" } }), h.egregore, () => 3000, () => h.tui.terminal.rows);
  try {
    for (const width of [60, 120]) {
      const lines = vim.render(width).map(plain);
      assert.match(String(vim.getModeLabel()), /NORMAL/, "the editor keeps its own mode");
      assert.doesNotMatch(lines.join("\n"), /NORMAL/, "the preview does not add a mode label of its own");
      assert.match(lines.join("\n"), /ne two 界面/);
      assert.ok(lines.every(line => visibleWidth(line) <= width));
    }
    assert.equal(vim.getText(), draft); assert.deepEqual(vim.getCursor(), cursor);
  } finally { cleanup(); }
  assert.equal(vim.render, original); assert.equal(vim.getPaddingX(), padding);
  vim.handleInput("u"); assert.equal(vim.getText(), "one two 界面");
  await h.discard();
});
test("live activity strip stays above the input and preview label clicks retain correct coordinates", async () => {
  const h = egregore(), render = h.surface.render;
  h.surface.render = width => ({ ...render(width), above: ["Real activity strip"] });
  const rows = h.rows(), strip = rows.findIndex(line => line.includes("Real activity strip"));
  const title = rows.findIndex(line => line.includes("Actual chat 界面"));
  assert.ok(strip > 0 && strip < title);
  const hit = h.egregore.appearanceHits.find(hit => hit.id === "session");
  h.clickAt(hit.x + 1, title);
  assert.equal(h.egregore.appearancePreview.selected, "session");
  await h.discard();
});

test("model · thinking render as one assistant-colored unit; the Composer frame stays the user's accent", () => {
  const h = egregore();
  const bottom = appearanceRow(theme, 140, h.egregore, "bottom", 0);
  const text = theme.colors.text, accent = theme.colors.accent;
  assert.ok(bottom.includes(theme.style(" · ", { fg: text })), "the separator between model and thinking is the assistant's");
  assert.ok(bottom.includes(theme.style(`${COMPOSER_ICONS.directory} 界面`, { fg: text, bold: false })), "the directory and its icon are plain text color");
  assert.deepEqual(appearanceBorder(theme, h.egregore), accent, "the frame is the user's accent");
});
