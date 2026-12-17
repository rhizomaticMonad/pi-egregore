import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { jiti, source, root, kb, theme, plain, visibleWidth, CURSOR_MARKER } from "./host.mjs";
const { ModalEditor } = await jiti.import(join(source, "../../node_modules/pi-vim/index.ts"));
const { dressComposerEditor } = await jiti.import(join(source, "composer-editor.ts"));
const { composerPadding, composerMessageRail, composerBottomRail, composerFrame, composerRail, composerSurface, composerThemeColors, userFrameColor } = await jiti.import(join(source, "composer-style.ts"));
const { ComposerEditor } = await jiti.import(join(source, "ui.ts"));
const { COMPOSER_ICONS } = await jiti.import(join(source, "composer-icons.ts"));
const { DEFAULTS, RunClock } = await jiti.import(join(source, "state.ts"));
const { FOOTER_DEFAULTS, ActivityClock } = await jiti.import(join(source, "footer-state.ts"));
const { composerStatus, composerStatusRows } = await jiti.import(join(source, "composer-live.ts"));
const { placeWidth } = await jiti.import(join(source, "../../lib/frame.ts"));
const { createDock } = await jiti.import(join(source, "dock.ts"));
const { appearanceBorder, appearanceColor, appearanceRow } = await jiti.import(join(source, "appearance-render.ts"));
const { appearanceDefaults } = await jiti.import(join(source, "appearance.ts"));
const { energyAt } = await jiti.import(join(source, "energy.ts"));
const { TuiMainScreen, TuiAltScreen, colorToHex, parseColor } = await import(pathToFileURL(join(root, "@earendil-works/pi-tui/dist/index.js")));
const { getEditorTheme } = await import(pathToFileURL(join(root, "@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js")));
function state() { return { prefs: { ...DEFAULTS, look: "composer" }, clock: new RunClock(), tools: new Map(), phase: "working", promptDepth: 0, compacting: false, lastInputAt: 0, editorFocused: () => true }; }
const ctx = { ui: { theme }, sessionManager: { getSessionId: () => "a real session", getSessionName: () => "Alchemy" } };

test("Pi accent stays on the composer border while model and selected thinking level share the bottom-right", () => {
  const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
  const palette = composerThemeColors(false);
  const roleTheme = { ...theme, colors: { ...theme.colors, ...Object.fromEntries(Object.entries(palette).map(([role, hex]) => [role, hex ? parseColor(hex) : theme.colors[role]])) } };
  for (const thinkingLevel of levels) assert.equal(colorToHex(appearanceBorder(roleTheme, { ...state(), thinkingLevel: () => thinkingLevel })), palette.accent);
  let level = "off";
  const egregore = state(); egregore.prefs.motion = "off"; egregore.thinkingLevel = () => level;
  const tui = { terminal: { rows: 40 }, requestRender() {} };
  const fullCtx = { ...ctx, cwd: "/tmp", model: { id: "test-model" }, getContextUsage: () => ({ percent: 24, contextWindow: 200000 }) };
  const native = new ComposerEditor(tui, getEditorTheme(), kb, () => fullCtx, egregore, () => level, () => 10000);
  native.focused = true; native.setText("draft 界面");
  const vim = new ModalEditor(tui, getEditorTheme(), kb); vim.focused = true; vim.setText("draft 界面");
  const cleanup = dressComposerEditor(vim, () => fullCtx, egregore, () => 10000, () => 40);
  try {
    for (const editor of [native, vim]) {
      const rendered = levels.map(current => { level = current; return editor.render(85); });
      assert.equal(new Set(rendered.map(rows => rows[0])).size, 1, "top rail retains a fixed accent");
      assert.equal(new Set(rendered.map(rows => rows.find(row => plain(row).trimStart().startsWith("┗")))).size, levels.length, rendered.map(rows => plain(rows.find(row => plain(row).trimStart().startsWith("┗")))).join("\n"));
      assert.ok(rendered.every((rows, i) => plain(rows.find(row => plain(row).trimStart().startsWith("┗"))).includes(`test-model · ${levels[i]}`)));
      assert.deepEqual(rendered.map(rows => rows.slice(0, -1).map(plain)), Array(levels.length).fill(rendered[0].slice(0, -1).map(plain)), "input geometry and content stay unchanged");
      assert.ok(rendered.every(rows => rows.join("").split(CURSOR_MARKER).length - 1 === 1), "IME cursor survives");
      assert.equal(editor.getText(), "draft 界面");
      for (const icons of ["plain", "nerd"]) {
        egregore.layout = { ...FOOTER_DEFAULTS, icons };
        for (const width of [24, 40, 90, 140]) {
          const rail = editor.render(width).map(plain).find(row => row.trimStart().startsWith("┗"));
          assert.ok(rail, `bottom rail renders at ${width} columns`);
          assert.doesNotMatch(rail, /\b(?:mic|REC)\b|\u{f036c}/u);
        }
      }
      egregore.layout = undefined;
    }
    egregore.prefs.motion = "work"; egregore.clock.begin(1000); egregore.lastInputAt = 0;
    level = "low"; const movingLow = vim.render(85);
    level = "high"; const movingHigh = vim.render(85);
    assert.equal(movingLow[0], movingHigh[0], "motion stays on the same accent regardless of thinking level");
    assert.notEqual(plain(movingLow.at(-1)), plain(movingHigh.at(-1)), "level changes only its bottom-right text");
  } finally { cleanup(); }
});

test("the composer's side edges and rails wear one energy in both editor paths", () => {
  const sgr = (row, at) => {
    // The color in effect where the border glyph at visible column `at` is drawn.
    let col = 0, color = "";
    // Pi's zero-width APC markers (cursor, focus) are not cells.
    for (const part of row.replace(/\x1b_[^\x07]*\x07/g, "").split(/(\x1b\[[0-9;]*m)/)) {
      if (part.startsWith("\x1b[")) { const m = /38;2;(\d+);(\d+);(\d+)/.exec(part); if (m) color = m.slice(1).join(","); else if (part === "\x1b[0m" || part === "\x1b[39m") color = ""; continue; }
      for (const ch of Array.from(part.replace(CURSOR_MARKER, ""))) { if (col === at) return color; col += visibleWidth(ch); }
    }
    return color;
  };
  const egregore = state(); egregore.prefs.motion = "off"; egregore.thinkingLevel = () => "medium";
  egregore.layout = { ...FOOTER_DEFAULTS, appearance: appearanceDefaults(FOOTER_DEFAULTS) };
  assert.equal(colorToHex(appearanceBorder(theme, egregore)), colorToHex(theme.colors.accent), "the Composer frame is the user's accent");
  const tui = { terminal: { rows: 40 }, requestRender() {} };
  const fullCtx = { ...ctx, cwd: "/tmp", model: { id: "test-model" }, getContextUsage: () => ({ percent: 24, contextWindow: 200000 }) };
  const native = new ComposerEditor(tui, getEditorTheme(), kb, () => fullCtx, egregore, () => "medium", () => 10000);
  native.focused = true; native.setText("draft");
  const vim = new ModalEditor(tui, getEditorTheme(), kb); vim.focused = true; vim.setText("draft");
  const cleanup = dressComposerEditor(vim, () => fullCtx, egregore, () => 10000, () => 40);
  try {
    for (const editor of [native, vim]) {
      const rows = editor.render(60);
      // Motion off: the energy stands at turn 0, where every still window's does.
      const box = visibleWidth(rows[0]), w = placeWidth(box), h = rows.findIndex(row => plain(row).trimStart().startsWith("┗")) + 1;
      const energy = (x, y) => energyAt(x, y, w, h, 0).join(",");
      assert.equal(sgr(rows[0], 1), energy(0, 0), "top-left corner sits one column in");
      assert.equal(sgr(rows[h - 1], w), energy(w - 1, h - 1), "bottom-right corner sits one column in");
      const sides = rows.filter(row => plain(row).trimStart().startsWith("┃"));
      assert.ok(sides.length > 0);
      for (const row of sides) {
        const y = rows.indexOf(row);
        assert.equal(sgr(row, 1), energy(0, y), `left edge: ${JSON.stringify(row)}`);
        // The place keeps the last cell blank for the host's scrollbar, so the
        // right rule is one cell in from the row's own width.
        assert.equal(plain(row).at(-1), " ", `rail stays blank: ${JSON.stringify(row)}`);
        assert.equal(sgr(row, w), energy(w - 1, y), `right edge: ${JSON.stringify(row)}`);
      }
    }
  } finally { cleanup(); }
});

for (const Renderer of [TuiMainScreen, TuiAltScreen]) test(`${Renderer.name}: decorate real pi-vim in place; motion, Unicode, native cursor and undo survive`, () => {
  let input = () => {}, now = 10000;
  const writes = [];
  const terminal = { columns: 100, rows: 40, kittyProtocolActive: false, start(fn) { input = fn; }, stop() {}, async drainInput() {}, write(text) { writes.push(text); }, moveBy() {}, hideCursor() {}, showCursor() {}, clearLine() {}, clearFromCursor() {}, clearScreen() {}, setTitle() {}, setProgress() {} };
  const tui = new Renderer(terminal, false), egregore = state();
  const editor = new ModalEditor(tui, getEditorTheme(), kb);
  editor.setClipboardMirrorPolicy("never");
  tui.addChild(editor); tui.setFocus(editor);
  const original = editor.render;
  let cleanup;
  try {
    tui.start();
    editor.setText("one two 界面");
    input("\x1b"); input("0"); input("x");
    assert.equal(editor.getText(), "ne two 界面");
    const cursor = editor.getCursor();
    cleanup = dressComposerEditor(editor, () => ctx, egregore, () => now, () => terminal.rows);
    assert.deepEqual(editor.getCursor(), cursor);
    input("u"); assert.equal(editor.getText(), "one two 界面", "undo made before decoration survives");
    input("x"); const beforeQuestion = editor.getText(), beforeCursor = editor.getCursor();
    egregore.promptDepth++;
    // Exactly the native custom-screen restoration call, before ui_prompt_end.
    editor.setText(beforeQuestion);
    egregore.promptDepth--;
    assert.deepEqual(editor.getCursor(), beforeCursor);
    input("u"); assert.equal(editor.getText(), "one two 界面", "question restoration does not erase Vim undo");
    // The composer frame replaces pi-vim's own mode border and does not print the mode;
    // pi-vim keeps its own mode state, and the optional `vim` element is where it can appear.
    const composerText = () => editor.render(100).map(plain).join("\n");
    assert.doesNotMatch(composerText(), /NORMAL/);
    input("i");
    assert.match(String(editor.getModeLabel()), /INSERT/);
    assert.doesNotMatch(composerText(), /INSERT/);
    for (const width of [1, 2, 7, 8, 12, 20, 38, 58, 100, 160]) {
      const lines = editor.render(width);
      for (const line of lines) assert.ok(visibleWidth(line) <= width, `${width}: ${visibleWidth(line)}`);
      if (width >= 20) {
        assert.match(plain(lines[0]), width >= 50 ? /┏.*Alchemy/ : /┏.*What’s next/);
        assert.equal(lines.join("").split(CURSOR_MARKER).length - 1, 1);
      }
    }
    const draft = editor.getText();
    egregore.clock.begin(1000); egregore.lastInputAt = 0; // agent_start clears the typing hold.
    const start = editor.render(100)[0];
    tui.renderNow(true); writes.length = 0;
    now += 420; // Sample across the glint bloom, not its intentionally quiet trough.
    const next = editor.render(100)[0];
    assert.notEqual(start, next, "actual decorated Vim rail moves, not just preview artwork");
    tui.renderNow(); assert.ok(writes.length > 0);
    assert.equal(editor.getText(), draft);
    egregore.prefs.motion = "off";
    const still = editor.render(100); now += 500;
    assert.deepEqual(editor.render(100).slice(1), still.slice(1), "draft and bottom rail stay still while elapsed status advances");
    egregore.prefs.motion = "work"; egregore.promptDepth = 1;
    const waiting = editor.render(100); now += 500;
    assert.deepEqual(editor.render(100).slice(1), waiting.slice(1), "dialog pauses motion, not the elapsed time label");
    cleanup(); cleanup();
    assert.equal(editor.render, original);
    assert.equal(editor.getText(), draft);
  } finally { cleanup?.(); tui.stop(); }
});

test("decorated Vim retains literal rules, scroll hints, large paste storage and mouse completion", async () => {
  const egregore = state(), tui = { terminal: { rows: 40 }, requestRender() {} };
  const editor = new ModalEditor(tui, getEditorTheme(), kb);
  editor.setClipboardMirrorPolicy("never"); editor.focused = true;
  const cleanup = dressComposerEditor(editor, () => ctx, egregore, () => 10000, () => tui.terminal.rows);
  try {
    editor.setText("━━━━ literal rule\nfollowing line");
    const rows = editor.render(90).map(plain);
    assert.match(rows.join("\n"), /┃.*━━━━ literal rule/);
    assert.match(rows.join("\n"), /┃.*following line/);
    assert.equal(rows.filter(row => row.trimStart().startsWith("┗")).length, 1);
    assert.match(rows[1], /^ ┃\s+┃ $/);
    const cursor = editor.getCursor();
    editor.handleMouse({ type: "click", button: "left", x: 5, y: 1, width: 90, height: rows.length });
    assert.deepEqual(editor.getCursor(), cursor, "padding does not move the cursor");
    tui.terminal.rows = 22;
    assert.equal(editor.render(90).length, rows.length - 2, "padding yields in short panes");
    tui.terminal.rows = 40;
    editor.setText("row 界面\n".repeat(40));
    assert.match(plain(editor.render(90)[0]), /↑ \d+ more/);
    editor.setText("");
    const paste = "界面 word ".repeat(400);
    editor.handleInput("\x1b[200~" + paste + "\x1b[201~");
    assert.equal(editor.getExpandedText(), paste);
    egregore.promptDepth = 1; editor.setText(editor.getText()); egregore.promptDepth = 0;
    assert.equal(editor.getExpandedText(), paste);
    editor.setText("");
    editor.setAutocompleteProvider({ triggerCharacters: ["/"],
      async getSuggestions() { return { prefix: "/", items: [{ value: "/hello", label: "hello" }, { value: "/composer", label: "egregore" }] }; },
      applyCompletion(_lines, _row, _col, item) { return { lines: [item.value], cursorLine: 0, cursorCol: item.value.length }; },
    });
    editor.handleInput("/"); await new Promise(resolve => setTimeout(resolve, 100));
    const lines = editor.render(90), bottom = lines.findIndex(row => plain(row).trimStart().startsWith("┗"));
    const item = lines.findIndex((row, i) => i > bottom && plain(row).includes("egregore"));
    assert.ok(item > bottom);
    editor.handleMouse({ type: "click", button: "left", x: 6, y: item, screenX: 6, screenY: item, width: 90, height: lines.length, shift: false, alt: false, ctrl: false });
    assert.equal(editor.getText(), "/composer");
  } finally { cleanup(); }
});

test("live ember moves during work and typing; pauses for dialogs/off; stops without fake progress", () => {
  const egregore = state(), clock = new ActivityClock();
  egregore.clock.begin(1000); clock.begin(1000);
  const render = time => composerStatusRows(egregore, clock, FOOTER_DEFAULTS, time, theme, 100);
  assert.notEqual(render(10000)[0], render(10400)[0]);
  egregore.editorFocused = () => false;
  assert.notEqual(render(10000)[0], render(10400)[0], "work is not coupled to editor/transcript focus");
  egregore.promptDepth = 1; assert.match(plain(render(10100)[0]), /Waiting for you/);
  egregore.tools.set("question", "ask_questions");
  assert.deepEqual(render(10100), [], "the question frame owns the only heading");
  egregore.tools.delete("question");
  assert.deepEqual(render(10000), render(10100));
  egregore.promptDepth = 0; egregore.lastInputAt = 9900;
  assert.notDeepEqual(render(10000), render(10400), "typing does not freeze activity");
  egregore.lastInputAt = 0; egregore.prefs.motion = "off";
  assert.deepEqual(render(10000), render(10100));
  assert.equal(composerPadding(90, 40), 1);
  assert.equal(composerPadding(90, 24), 0);
  assert.equal(composerPadding(30, 40), 0);
  egregore.prefs.motion = "work"; egregore.clock.settle(11000, "done");
  // A successful run plays one short settle (SETTLE_MS = 700), then holds still.
  assert.notEqual(composerMessageRail(theme, 100, egregore, 11100, "a real session"), composerMessageRail(theme, 100, egregore, 11500, "a real session"), "the finish settles in");
  const arrival = composerMessageRail(theme, 100, egregore, 11800, "a real session");
  assert.match(plain(arrival), /a real session/);
  assert.doesNotMatch(plain(arrival), /[✧✦⋆·]/);
  assert.equal(arrival, composerMessageRail(theme, 100, egregore, 12500, "a real session"), "finished state is static after the settle");
  assert.equal(composerMessageRail(theme, 100, egregore, 12000, "a real session"), composerMessageRail(theme, 100, egregore, 13000, "a real session"));
  egregore.clock.begin(11100); egregore.clock.settle(11200, "error");
  const failed = composerMessageRail(theme, 100, egregore, 11200, "a real session");
  assert.equal(failed, composerMessageRail(theme, 100, egregore, 11400, "a real session"));
  assert.equal(COMPOSER_ICONS.context, "");
  assert.equal(new Set(Object.values(COMPOSER_ICONS)).size, Object.values(COMPOSER_ICONS).length);
});

test("bottom rail keeps thinking visible with a long model name and gives native scroll indicators priority", () => {
  const egregore = state(); egregore.layout = { ...FOOTER_DEFAULTS }; egregore.thinkingLevel = () => "xhigh";
  const context = { cwd: "/tmp/project", model: { name: "provider/model-with-an-exceptionally-long-name" } };
  const rail = composerBottomRail(theme, 58, egregore, context);
  assert.ok(visibleWidth(rail) <= 58);
  assert.match(plain(rail), /project/);
  assert.match(plain(rail), /xhigh/);
  const scroll = composerBottomRail(theme, 58, egregore, context, "↓ 3 more");
  assert.match(plain(scroll), /↓ 3 more/);
  assert.doesNotMatch(plain(scroll), /xhigh/);
});

test("the Vim mode element is off by default and appears only when a person turns it on", () => {
  const egregore = state(); egregore.layout = { ...FOOTER_DEFAULTS }; egregore.appearanceMode = "NORMAL";
  assert.equal(appearanceDefaults(egregore.layout).elements.vim.visible, false, "a Vim editor does not add a rail label by itself");
  egregore.layout.appearance = appearanceDefaults(egregore.layout);
  assert.doesNotMatch(plain(composerBottomRail(theme, 100, egregore, ctx)), /NORMAL/);
  egregore.layout.appearance.elements.vim.visible = true;
  assert.match(plain(composerBottomRail(theme, 100, egregore, ctx)), /NORMAL/);
});

test("session title remains centered at mid-width without displacing run state or native scroll", () => {
  const egregore = state(); egregore.prefs.motion = "off"; egregore.layout = { ...FOOTER_DEFAULTS };
  egregore.lastUserSentAt = () => new Date(2025, 4, 8, 12, 30).getTime();
  for (const width of [40, 42, 48, 50, 80]) {
    const row = plain(composerMessageRail(theme, width, egregore, egregore.lastUserSentAt() + 1000, "Alchemy"));
    assert.match(row, /What’s next/);
    assert.match(row, /Alch/, `title missing at ${width}: ${row}`);
    assert.ok(visibleWidth(row) <= width);
  }
  const scroll = plain(composerMessageRail(theme, 80, egregore, egregore.lastUserSentAt() + 1000, "Alchemy", "↑ 2 more"));
  assert.match(scroll, /Alchemy/);
  assert.match(scroll, /↑ 2 more/);
  egregore.layout.railTitle = "off";
  assert.doesNotMatch(plain(composerMessageRail(theme, 80, egregore, egregore.lastUserSentAt() + 1000, "Alchemy")), /Alchemy/);
});

test("composer top-right shows only a recorded user-send time in user red, with native scroll priority", () => {
  const egregore = state(); egregore.prefs.motion = "off"; egregore.layout = { ...FOOTER_DEFAULTS };
  egregore.nextHint = () => "review tests";
  const at = new Date(2025, 4, 8, 12, 30).getTime(), now = at + 60_000;
  assert.match(plain(composerMessageRail(theme, 100, egregore, now, "Alchemy")), /Next: review tests/);
  egregore.lastUserSentAt = () => at;
  const sent = composerMessageRail(theme, 100, egregore, now, "Alchemy");
  const minutes = new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  assert.ok(plain(sent).includes(minutes));
  assert.doesNotMatch(plain(sent), new RegExp(COMPOSER_ICONS.sent), "the sent time carries no send glyph");
  assert.ok(sent.includes(theme.style(` ${minutes} `, { fg: userFrameColor(theme), bold: true })), "time uses the user identity color");
  assert.doesNotMatch(plain(sent), /Next: review tests/);
  assert.equal(sent, composerMessageRail(theme, 100, egregore, now + 20_000, "Alchemy"), "recorded time does not tick");
  assert.match(plain(composerMessageRail(theme, 100, egregore, now, "Alchemy", "↑ 3 more")), /↑ 3 more/);
  assert.doesNotMatch(plain(composerMessageRail(theme, 100, egregore, now, "Alchemy", "↑ 3 more")), /Sent/);
  assert.doesNotMatch(plain(composerMessageRail(theme, 38, egregore, now, "Alchemy")), /Sent/);
  egregore.lastUserSentAt = () => undefined;
  assert.doesNotMatch(plain(composerMessageRail(theme, 100, egregore, now, "Alchemy")), /Sent/);
});

test("cross-agent attention takes the top-right while the local status keeps its word", () => {
  const at = new Date(2025, 4, 8, 12, 30).getTime();
  const egregore = state(); egregore.railStatus = () => ({ text: "your turn", tone: "success" });
  egregore.lastUserSentAt = () => at;
  egregore.attention = { version: 1, sessionId: "a real session", available: true, at,
    agents: [], counts: { waiting: 0, unread: 2, read: 0, working: 0, failed: 0, idle: 0 } };
  const rail = plain(composerMessageRail(theme, 100, egregore, at, "Alchemy"));
  assert.match(rail, /your turn/);
  assert.match(rail, /2 unread/);
  assert.match(rail, /Alchemy/);
  assert.doesNotMatch(rail, /Sent/, "attention outranks the round's own send time");

  egregore.attention = { ...egregore.attention, counts: { ...egregore.attention.counts, waiting: 1, unread: 0 } };
  assert.match(plain(composerMessageRail(theme, 100, egregore, at, "Alchemy")), /1 waiting/);
  assert.doesNotMatch(plain(composerMessageRail(theme, 100, egregore, at, "Alchemy")), /unread/);

  egregore.attention = { ...egregore.attention, available: false };
  assert.doesNotMatch(plain(composerMessageRail(theme, 100, egregore, at, "Alchemy")), /waiting|unread/);
});

test("appearance layout can show Agent attention without inventing it", () => {
  const at = new Date(2025, 4, 8, 12, 30).getTime();
  const egregore = state(); egregore.prefs.motion = "off";
  egregore.layout = { ...FOOTER_DEFAULTS, appearance: appearanceDefaults(FOOTER_DEFAULTS) };
  const empty = plain(appearanceRow(theme, 100, egregore, "top", at));
  assert.doesNotMatch(empty, /unread|waiting|read/);
  egregore.attention = { version: 1, sessionId: "a real session", available: true, at,
    agents: [], counts: { waiting: 0, unread: 1, read: 0, working: 0, failed: 0, idle: 0 } };
  const shown = plain(appearanceRow(theme, 100, egregore, "top", at));
  assert.match(shown, /1 unread/);
  assert.ok(egregore.appearanceHits.some(hit => hit.id === "attention"), "the label has a selectable hit rectangle");
});

test("Chronomancer hides run-state rail without hiding session title or changing normal mode", () => {
  const egregore = state(); egregore.prefs.motion = "off"; egregore.layout = { ...FOOTER_DEFAULTS };
  egregore.railStatus = () => ({ text: "your turn", tone: "success" });
  const at = new Date(2025, 4, 8, 12, 30).getTime();
  egregore.lastUserSentAt = () => at;
  assert.match(plain(composerMessageRail(theme, 110, egregore, at, "Alchemy")), /your turn/);
  egregore.chronomancerDay = "2025-05-01";
  const inMode = plain(composerMessageRail(theme, 110, egregore, at, "Alchemy"));
  assert.doesNotMatch(inMode, /your turn/);
  assert.match(inMode, /Alchemy/);
  assert.match(inMode, /2025-05-08/);
  egregore.chronomancerDay = undefined;
  assert.match(plain(composerMessageRail(theme, 110, egregore, at, "Alchemy")), /your turn/);
});

test("Chronomancer makes the native composer frame red and preserves Vim; stale saved frame colors are ignored", () => {
  const egregore = state(); egregore.prefs.motion = "off"; egregore.layout = { ...FOOTER_DEFAULTS };
  const tui = { terminal: { rows: 40 }, requestRender() {} };
  const vim = new ModalEditor(tui, getEditorTheme(), kb);
  vim.setText("unsent red draft");
  const cleanup = dressComposerEditor(vim, () => ctx, egregore, () => 10000, () => 40);
  const rgbAnsi = color => `\x1b[38;2;${[1, 3, 5].map(i => parseInt(colorToHex(color).slice(i, i + 2), 16)).join(";")}m`;
  try {
    const normal = vim.render(90);
    egregore.chronomancerDay = "2025-05-01";
    const red = vim.render(90), redAnsi = rgbAnsi(appearanceColor(theme, "red"));
    assert.notEqual(normal[0], red[0], "active mode changes the existing frame");
    assert.equal(colorToHex(appearanceBorder(theme, egregore)), colorToHex(appearanceColor(theme, "red")));
    assert.ok(red[0].includes(redAnsi), "top rail is red");
    assert.ok(red[1].includes(redAnsi), "composer side is red");
    assert.ok(red.find(row => plain(row).trimStart().startsWith("┗"))?.includes(redAnsi), "bottom rail is red");
    assert.equal(vim.getText(), "unsent red draft");
    assert.doesNotMatch(plain(red.join("\n")), /INSERT/, "the composer does not repeat the editor's mode");
    egregore.layout.appearance = appearanceDefaults(egregore.layout);
    assert.ok(vim.render(90)[0].includes(redAnsi), "the default /egregore layout is red in mode too");
    // Older saved layouts may still carry frame colors; the Composer frame has no such setting now.
    egregore.layout.appearance.frameColor = "blue";
    egregore.layout.appearance.states = { idle: { frameColor: "green" } };
    assert.equal(colorToHex(appearanceBorder(theme, egregore)), colorToHex(appearanceColor(theme, "red")), "mode red still wins");
    egregore.chronomancerDay = undefined;
    assert.equal(colorToHex(appearanceBorder(theme, egregore)), colorToHex(theme.colors.accent), "otherwise always the user's accent");
    egregore.chronomancerDay = "2025-05-01";
    egregore.layout.appearance = undefined;
    egregore.chronomancerDay = undefined;
    assert.equal(vim.render(90)[0], normal[0], "normal accent returns on exit");
    assert.equal(vim.getText(), "unsent red draft");
    for (const appearance of ["dark", "light"]) {
      const current = { ...theme, colors: theme.colors, appearance };
      egregore.chronomancerDay = "2025-05-01";
      assert.equal(colorToHex(appearanceBorder(current, egregore)), colorToHex(appearanceColor(current, "red")));
    }
  } finally { cleanup(); }
});

test("ember changes shape without moving text or border geometry, and obeys motion gates", () => {
  const egregore = state(); egregore.clock.begin(1000);
  for (const width of [1, 3, 8, 20, 44, 90, 160]) {
    for (const time of [7200, 7500, 7800, 8100, 8700, 9000]) {
      const frame = composerMessageRail(theme, width, egregore, time, "unused");
      assert.ok(visibleWidth(frame) <= width);
      assert.doesNotMatch(plain(frame), /[✧✦⋆·]/);
    }
  }
  const frame = time => composerFrame(theme, [composerMessageRail(theme, 90, egregore, time, "unused"),
    composerRail(theme, 90, "", "", false)], 90, egregore, time, 1)[0];
  const a = frame(7800);
  const b = frame(8100);
  assert.notEqual(a, b, "bloom changes its brightness");
  assert.equal(plain(a).slice(8).replace(/\d+s/, "time"), plain(b).slice(8).replace(/\d+s/, "time"), "only the fixed marker and elapsed time change");
  assert.equal(visibleWidth(a), visibleWidth(b));
  assert.match(plain(a), /━{8}/, "the Composer rail draws in heavy lines");
  for (const gate of ["off", "dialog"]) {
    egregore.prefs.motion = gate === "off" ? "off" : "work";
    egregore.lastInputAt = gate === "typing" ? 7700 : 0;
    egregore.promptDepth = gate === "dialog" ? 1 : 0;
    assert.equal(plain(frame(7800)).replace(/\d+s/, "time"), plain(frame(8100)).replace(/\d+s/, "time"));
  }
});

test("composer uses the terminal background and interrupts effects on real state changes", () => {
  for (const light of [false, true]) {
    const colors = composerThemeColors(light);
    for (const token of ["selectedBg", "userMessageBg", "customMessageBg", "toolPendingBg", "toolSuccessBg", "toolErrorBg"]) assert.equal(colors[token], "");
  }
  for (const input of [false, true]) {
    const row = composerSurface(theme, "draft" + CURSOR_MARKER, 30, input);
    assert.ok(row.includes("\x1b[49m"));
    assert.ok(row.includes(CURSOR_MARKER));
    assert.doesNotMatch(row, /\x1b\[(?:48[;:]|4[0-7]m|10[0-7]m)/);
  }
  const egregore = state(); egregore.clock.begin(1000);
  const render = time => composerFrame(theme, [composerMessageRail(theme, 90, egregore, time, ""),
    composerRail(theme, 90, "", "", false)], 90, egregore, time, 1)[0];
  const start = render(1100), next = render(1400);
  assert.notEqual(start, next, "start sweep advances");
  assert.equal(plain(start).slice(8), plain(next).slice(8), "status stays still beside the marker");
  assert.match(plain(start), /^┏.*┓$/);
  egregore.clock.settle(1400, "error");
  assert.equal(render(1400), render(1700), "failed run cancels motion immediately");
  egregore.clock.begin(1800); egregore.clock.settle(2000, "done");
  assert.notEqual(render(2100), render(2500), "a successful run settles in once");
  assert.equal(render(2800), render(3000), "then the settlement is static");
  assert.equal(render(2800), render(3200), "completed transitions do not linger");
});

test("run state moves into the composer rail below Tasks and timing across widths and states", () => {
  const egregore = state(), clock = new ActivityClock(1000);
  egregore.railStatus = () => composerStatus(egregore, clock);
  egregore.activityRows = () => ["TIMING"];
  const dock = { id: "pi-tasks", title: "Plan", rows: [{ text: "Current task", tone: "accent" }] };
  const tui = { terminal: { rows: 40 }, requestRender() {} };
  const dockView = createDock(tui, () => ctx, egregore, new Map([["pi-tasks", dock]]), () => false, () => 5000);
  const editor = new ModalEditor(tui, getEditorTheme(), kb);
  const cleanup = dressComposerEditor(editor, () => ctx, egregore, () => 5000, () => tui.terminal.rows);
  try {
    for (const width of [24, 38, 100]) for (const rows of [22, 40]) {
      tui.terminal.rows = rows;
      for (const phase of ["ready", "thinking", "done", "error", "stopped"]) {
        clock.restore(undefined, 1000); egregore.clock.restore(undefined); egregore.phase = "thinking";
        if (phase !== "ready") { clock.begin(1000); egregore.clock.begin(1000); }
        if (["done", "error", "stopped"].includes(phase)) { clock.settle(4000, phase); egregore.clock.settle(4000, phase); }
        const raw = [...dockView.render(width), ...editor.render(width)];
        const lines = raw.map(plain);
        raw.forEach(line => assert.ok(visibleWidth(line) <= width));
        const composer = lines.findIndex((line, index) => index > lines.findIndex(row => /TIMING/.test(row)) && line.trimStart().startsWith("┏"));
        assert.ok(composer > lines.findIndex(line => /TASKS/.test(line)));
        assert.ok(composer > lines.findIndex(line => /TIMING/.test(line)));
        assert.ok(lines[composer].includes(phase === "thinking" ? "Thinking" : phase === "ready" ? "What’s next?"
          : phase === "done" ? "your turn" : phase === "error" ? "Run failed" : "Run stopped"));
        assert.equal(lines.slice(0, composer).filter(line => /your turn|Run failed|Run stopped|What’s next\?/.test(line)).length, 0);
      }
    }
  } finally { cleanup(); }
});

test("the dock shows the plan title, open work and one summary without changing task data", () => {
  const egregore = state();
  const snapshot = { id: "pi-tasks", title: "Real plan", summary: "1 of 3 done · 1 blocked",
    rows: [{ text: "● Working · Current step", tone: "accent" }, { text: "! Needs approval · waiting for a decision", tone: "warning" }] };
  const saved = structuredClone(snapshot);
  const dockView = createDock({ terminal: { rows: 40 } }, () => ctx, egregore, new Map([["pi-tasks", snapshot]]), () => true);
  const text = dockView.render(100).map(plain).join("\n");
  assert.match(text, /┏ Real plan .*1 of 3 done · 1 blocked/);
  assert.match(text, /● Working · Current step/);
  assert.match(text, /Needs approval/);
  assert.doesNotMatch(text, /Done step|Tasks/);
  assert.deepEqual(dockView.render(100).map(plain), text.split("\n"), "a steady dock does not reorder or rewrite rows");
  assert.deepEqual(snapshot, saved);
});

test("a phone keeps the checklist and yields every row while a question waits", () => {
  const egregore = state();
  const snapshot = { id: "pi-tasks", title: "Phone work", summary: "1 waiting on you · 0 of 4 done", hint: "Alt+A answer",
    rows: [{ text: "? Which boundary?", tone: "warning", kind: "question", ref: "q1" },
      { text: "○ First task", tone: "muted", kind: "task" }] };
  const tui = { terminal: { rows: 44 }, requestRender() {} };
  const opened = [];
  const dock = () => createDock(tui, () => ctx, egregore, new Map([["pi-tasks", snapshot]]), () => false, () => 5000, id => opened.push(id));

  // A narrow pane never hides the work behind a summary line: the checklist keeps its
  // frame and rows at any size, and the chat keeps what is left.
  const phone = dock().render(48).map(plain).filter(row => row.trim());
  assert.match(phone[0], /┏ Phone work/, "a narrow pane keeps the plan rail");
  assert.match(phone[1], /\? Which boundary\?/, "the waiting question leads the list");
  assert.ok(phone.some(row => row.includes("○ First task")), "and the tasks stay visible");
  // The question row stays a tap target for the sheet it names.
  const view = dock();
  view.render(48);
  view.handleMouse({ type: "press", button: "left", y: 1, x: 3, width: 48, height: 5 });
  view.handleMouse({ type: "click", button: "left", y: 1, x: 3, width: 48, height: 5 });
  assert.deepEqual(opened, ["q1"]);

  tui.terminal.rows = 40;
  const roomy = dock().render(120).map(plain);
  assert.ok(roomy.some(row => row.includes("┏ Phone work")), "wide terminals keep the framed checklist");
  assert.ok(roomy.some(row => row.includes("○ First task")), "and its rows");

  egregore.promptDepth = 1; egregore.tools.set("call-1", "consult");
  assert.deepEqual(dock().render(120), [], "a waiting question owns the screen");
  assert.deepEqual(dock().render(48), []);
  egregore.promptDepth = 0; egregore.tools.clear();
  const resumed = dock().render(48).map(plain).filter(row => row.trim());
  assert.match(resumed[0], /┏ Phone work/, "the checklist returns after the question closes");
  assert.match(resumed[1], /Which boundary\?/, "and still leads with the waiting question");
});

test("a keystroke wakes the idle energy through both editor paths", () => {
  let woke = 0, now = 10000;
  const egregore = state(); egregore.onInput = () => woke++;
  const tui = { terminal: { rows: 40 }, requestRender() {} };
  const fullCtx = { ...ctx, cwd: "/tmp", model: { id: "test-model" }, getContextUsage: () => ({ percent: 24, contextWindow: 200000 }) };
  const native = new ComposerEditor(tui, getEditorTheme(), kb, () => fullCtx, egregore, () => "medium", () => now);
  const vim = new ModalEditor(tui, getEditorTheme(), kb);
  const cleanup = dressComposerEditor(vim, () => fullCtx, egregore, () => now, () => 40);
  try {
    for (const editor of [native, vim]) {
      now += 1000; const before = woke;
      editor.handleInput("a");
      assert.equal(egregore.lastInputAt, now);
      assert.equal(woke, before + 1, "an input event tells the live loop at once");
    }
  } finally { cleanup(); }
});

test("a quick double Escape on an empty, idle Composer opens /paths; the first Escape still reaches Pi", () => {
  const egregore = state(); let opened = 0, now = 10000, escapes = 0;
  egregore.openPaths = () => { opened++; };
  const tui = { terminal: { rows: 40 }, requestRender() {} };
  const editor = new ComposerEditor(tui, getEditorTheme(), kb, () => ({ ...ctx, cwd: "/tmp", model: { id: "m" } }), egregore, () => "medium", () => now);
  editor.onEscape = () => { escapes++; };
  editor.handleInput("\x1b"); now += 200; editor.handleInput("\x1b");
  assert.equal(opened, 1); assert.equal(escapes, 1, "only the first Escape goes to Pi");
  now += 2000; editor.handleInput("\x1b"); now += 900; editor.handleInput("\x1b");
  assert.equal(opened, 1, "slow presses do not count");
  editor.setText("draft"); now += 2000; editor.handleInput("\x1b"); now += 100; editor.handleInput("\x1b");
  assert.equal(opened, 1, "a draft keeps Escape native");
  editor.setText(""); egregore.clock.begin(now); now += 2000; editor.handleInput("\x1b"); now += 100; editor.handleInput("\x1b");
  assert.equal(opened, 1, "a running agent keeps Escape as interrupt");
});
