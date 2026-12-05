import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { jiti, source, root, theme, plain, visibleWidth } from "./host.mjs";
const { SentMessageFrames, terminalBackground } = await jiti.import(join(source, "sent-messages.ts"));
const { copyProjectionOf } = await jiti.import(join(source, "native/copy-projection.ts"));
const { placeWidth, railRows } = await jiti.import(join(source, "../../lib/frame.ts"));
const { assistantFrameColor, composerBorder, userFrameColor } = await jiti.import(join(source, "composer-style.ts"));
const { taskFrameColor } = await jiti.import(join(source, "../../lib/task-frame.ts"));
const { sentTime, calendarDay } = await jiti.import(join(source, "sent-metadata.ts"));
const { COMPOSER_ICONS } = await jiti.import(join(source, "composer-icons.ts"));
const { AssistantMessageComponent, UserMessageComponent } = await import(pathToFileURL(join(root, "@earendil-works/pi-coding-agent/dist/index.js")));
const { Container, Text, TuiMainScreen, TuiAltScreen, colorToHex, parseColor } = await import(pathToFileURL(join(root, "@earendil-works/pi-tui/dist/index.js")));

test("the user owns the accent (composer, their frames, Tasks); the assistant speaks in plain text color", () => {
  for (const appearance of ["dark", "light"]) {
    const accent = parseColor(appearance === "light" ? "#6546aa" : "#bbadff");
    const current = { ...theme, appearance, colors: { ...theme.colors, accent },
      style: theme.style.bind(theme), getColorMode: theme.getColorMode.bind(theme) };
    assert.equal(colorToHex(composerBorder(current)), colorToHex(accent));
    assert.equal(colorToHex(taskFrameColor(current)), colorToHex(accent));
    assert.equal(colorToHex(userFrameColor(current)), colorToHex(accent));
    assert.equal(colorToHex(assistantFrameColor(current)), colorToHex(current.colors.text));
    const root = new Container(), frames = new SentMessageFrames();
    const assistant = new AssistantMessageComponent({ role: "assistant", content: [{ type: "text", text: "Reply" }],
      stopReason: "stop", model: "test", provider: "test", timestamp: 1 });
    root.addChild(assistant);
    try {
      frames.sync(root, () => current);
      const top = assistant.render(80)[0];
      const text = current.colors.text;
      assert.ok(top.includes(current.style("┏", { fg: text })), "assistant frame is plain text color");
      assert.ok(!top.includes(current.style("┏", { fg: accent })), "assistant frame doesn't use the user's accent");
      assert.ok(top.includes(current.style(" Assistant ", { fg: text, bold: true })), "assistant label is plain text color");
    } finally { frames.dispose(); }
  }
});

test("sent-message frames wrap only native user messages, preserving content, wrapping and terminal zones", () => {
  const root = new Container(), chat = new Container(), frames = new SentMessageFrames();
  root.addChild(chat);
  const user = new UserMessageComponent("My words 界面 👩‍💻\n\n**Important** and [link](https://example.org).\n\n```ts\nconst x = 1;\n```"), assistant = new Text("Assistant text");
  chat.addChild(user); chat.addChild(assistant);
  const original = user.render, before = original.call(user, 90), other = assistant.render;
  try {
    assert.equal(frames.sync(root, () => theme), true);
    assert.equal(frames.sync(root, () => theme), false, "idempotent: never nests boxes");
    assert.equal(assistant.render, other);
    for (const width of [12, 20, 38, 60, 90, 160]) {
      const rows = user.render(width), text = rows.map(plain).join("\n");
      assert.match(text, /^ ┏ jordan /);
      for (const row of rows) assert.ok(visibleWidth(row) <= width);
      assert.equal(rows.join("").split("\x1b]133;A\x07").length - 1, 1);
      assert.equal(rows.join("").split("\x1b]133;B\x07").length - 1, 1);
      assert.equal(rows.join("").split("\x1b]133;C\x07").length - 1, 1);
      assert.doesNotMatch(rows.join(""), /\x1b\[(?:48[;:]|4[0-7]m|10[0-7]m)/);
      if (width >= 60) { assert.match(text, /My words/); assert.match(text, /Important/); assert.match(text, /const x = 1/); }
    }
    assert.deepEqual(user.render(8), railRows(original.call(user, placeWidth(8)), 8), "tiny windows keep the native renderer");
    frames.dispose(); frames.dispose();
    assert.equal(user.render, original);
    assert.deepEqual(user.render(90), before, "cleanup leaves native content exactly unchanged");
  } finally { frames.dispose(); }
});

test("zone markers stay at column 0 of the frame edges, never inside a content row", () => {
  const root = new Container(), frames = new SentMessageFrames();
  const text = "it does not have to be only one you tell me, but a synthesization explaining all that i have learned";
  const user = new UserMessageComponent(text);
  const assistant = new AssistantMessageComponent({ role: "assistant", content: [{ type: "text", text: "A reply that also wraps once it is narrow enough to do so" }],
    stopReason: "stop", model: "test", provider: "test", timestamp: 1 });
  root.addChild(user); root.addChild(assistant);
  const prefs = { density: "spaced", messageTime: "off", timestamps: "24h" };
  try {
    frames.sync(root, () => theme, () => "Assistant", undefined, () => ({ prefs }));
    for (const density of ["spaced", "compact"]) {
      prefs.density = density;
      for (const width of [40, 69, 76, 120]) {
        const rows = user.render(width);
        // Pi's prompt protocol is start-anchored: a marker mid-row is invisible to
        // Pi's own prompt jump and is treated by terminals as a prompt start, so a
        // prompt-aware redraw can wipe the row that carries it.
        assert.ok(rows[0].startsWith("\x1b]133;A\x07"), `${density} ${width}: prompt start anchors the first frame row`);
        assert.ok(rows.at(-1).startsWith("\x1b]133;B\x07\x1b]133;C\x07"), `${density} ${width}: prompt end anchors the last frame row`);
        for (const row of rows.slice(1, -1)) assert.doesNotMatch(row, /\x1b\]133;[A-Z]\x07/, `${density} ${width}: no zone marker inside the framed body`);
        assert.match(plain(rows.slice(1, -1).join("\n")), /it does not have to be/);
        assert.match(plain(rows.slice(1, -1).join("\n")), /explaining all that i have learned/);
      }
    }
    // Assistant frames carry the same start marker and keep their first content line.
    prefs.density = "spaced";
    const reply = assistant.render(76);
    assert.ok(reply[0].startsWith("\x1b]133;A\x07"), "assistant prompt start anchors the first frame row");
    assert.doesNotMatch(reply[1], /\x1b\]133;[A-Z]\x07/, "assistant first content row stays free of zone markers");
    assert.match(plain(reply.slice(1, -1).join("\n")), /A reply that also wraps/);
    for (const row of reply) assert.ok(visibleWidth(row) <= 76);
  } finally { frames.dispose(); }
});

test("a message frame ends one column inside the pane, leaving the scrollbar's rail blank", () => {
  // Pi's fullscreen transcript paints its transient scrollbar in the last column
  // of the scroll view. A frame drawn there loses its right rule while scrolling.
  const root = new Container(), frames = new SentMessageFrames(), user = new UserMessageComponent("rail");
  root.addChild(user);
  try {
    frames.sync(root, () => theme);
    for (const width of [20, 60, 120]) {
      const rows = user.render(width).map(plain);
      assert.ok(rows.every(row => visibleWidth(row) === width), `row width ${width}`);
      for (const row of rows) assert.equal(row.at(-1), " ", "the rail cell stays blank");
      assert.equal(rows[0].at(-2), "┓", "the top-right corner sits one column in");
      assert.equal(rows.at(-1).at(-2), "┛", "the bottom-right corner sits one column in");
      for (const row of rows.slice(1, -1)) assert.equal(row.at(-2), "┃", "the right rule sits one column in");
    }
  } finally { frames.dispose(); }
});

test("live Egregore identity and density balance the user and assistant frame interiors", () => {
  const root = new Container(), frames = new SentMessageFrames();
  const user = new UserMessageComponent("hello");
  const assistant = new AssistantMessageComponent({ role: "assistant", content: [{ type: "text", text: "reply" }],
    stopReason: "stop", model: "test", provider: "test", timestamp: 1 });
  root.addChild(user); root.addChild(assistant);
  const prefs = { displayName: "Alex 界面", density: "spaced", messageTime: "off", timestamps: "24h" };
  try {
    frames.sync(root, () => theme, () => "Assistant", undefined, () => ({ prefs }));
    const spacedUser = user.render(70).map(plain), spacedAssistant = assistant.render(70).map(plain);
    assert.match(spacedUser[0], /Alex 界面/);
    assert.equal(spacedUser.length, spacedAssistant.length);
    prefs.density = "compact";
    assert.equal(user.render(70).length, spacedUser.length - 2);
    assert.equal(assistant.render(70).length, spacedAssistant.length - 2);
    for (const rows of [spacedUser, spacedAssistant]) {
      assert.equal(rows[1].slice(2, -2).trim(), "", "Spaced has a top interior padding row");
      assert.equal(rows.at(-2).slice(2, -2).trim(), "", "Spaced has a matching bottom interior padding row");
    }
    for (const node of [user, assistant]) {
      const compact = node.render(70).map(plain);
      assert.ok(compact[1].slice(2, -2).trim(), "Compact begins with content");
      assert.ok(compact.at(-2).slice(2, -2).trim(), "Compact ends with content");
    }
    assert.equal(user.render(70).join("").split("\x1b]133;C\x07").length - 1, 1);
  } finally { frames.dispose(); }
});

test("chat frames show only sourced times: user send times and reply finish times; repeated user text maps in order", () => {
  const root = new Container(), frames = new SentMessageFrames();
  const first = new UserMessageComponent("again"), second = new UserMessageComponent("again"), synthetic = new UserMessageComponent("synthetic");
  const assistant = new AssistantMessageComponent({ role: "assistant", content: [{ type: "text", text: "Reply" }],
    stopReason: "stop", model: "test", provider: "test", timestamp: Date.UTC(2024, 0, 2, 15, 42) });
  for (const node of [first, second, synthetic, assistant]) root.addChild(node);
  const prefs = { messageTime: "on", timestamps: "24h", icons: "nerd" };
  const users = [Date.UTC(2024, 0, 2, 10, 1), Date.UTC(2024, 0, 2, 10, 2)]
    .map(timestamp => ({ text: "again", timestamp }));
  // The reply started at 15:42:00 and its session entry was saved when it finished, at 15:43:07.
  const started = Date.UTC(2024, 0, 2, 15, 42), finished = Date.UTC(2024, 0, 2, 15, 43, 7);
  const replies = new Map([[started, finished]]);
  try {
    frames.sync(root, () => theme, () => "Assistant", undefined, () => ({ prefs, users, replies }));
    const firstTime = sentTime(users[0].timestamp, prefs, Date.now());
    const secondTime = sentTime(users[1].timestamp, prefs, Date.now());
    const label = time => time;
    assert.ok(plain(first.render(70).at(-1)).includes(label(firstTime)));
    assert.ok(first.render(70).at(-1).includes(theme.style(` ${label(firstTime)} `, { fg: userFrameColor(theme), bold: true })), "user timestamp matches the user frame red");
    assert.ok(plain(second.render(70).at(-1)).includes(label(secondTime)));
    assert.doesNotMatch(plain(synthetic.render(70).at(-1)), /Sent |\u{f10dd}/u, "unsourced user messages have no invented time");
    const assistantTime = sentTime(finished, prefs, Date.now());
    assert.ok(plain(assistant.render(70).at(-1)).includes(label(assistantTime)), "a reply shows when it finished");
    assert.ok(!plain(assistant.render(70).at(-1)).includes(sentTime(started, prefs, Date.now())), "never when it started");
    assert.ok(assistant.render(70).at(-1).includes(theme.style(` ${label(assistantTime)} `, { fg: assistantFrameColor(theme), bold: true })),
      "assistant timestamp matches the plain assistant frame");
    frames.sync(root, () => theme, () => "Assistant", undefined, () => ({ prefs, users, replies, chronomancerDay: "2024-01-01" }));
    const actualDay = calendarDay(users[0].timestamp);
    assert.ok(plain(first.render(90).at(-1)).includes(actualDay), "past-day mode shows the real send date");
    assert.ok(!plain(synthetic.render(90).at(-1)).includes(actualDay), "no date is fabricated for unsourced messages");
    frames.sync(root, () => theme, () => "Assistant", undefined, () => ({ prefs, users, replies }));
    assert.ok(plain(first.render(90).at(-1)).includes(label(firstTime)), "normal mode restores its original formatting");
    prefs.transcript = { version: 1, chat: { assistantLabel: "quiet", showSent: true, sentPosition: "bottomLeft" }, tools: { identity: "quiet", status: "semantic" } };
    frames.sync(root, () => theme, () => "Assistant", undefined, () => ({ prefs, users, replies }));
    assert.ok(plain(first.render(70).at(-1)).startsWith(` ┗ ${label(firstTime)}`), "user creation time moves left without losing its red identity");
    assert.ok(first.render(70).at(-1).includes(theme.style(` ${label(firstTime)} `, { fg: userFrameColor(theme), bold: true })));
    assert.ok(plain(assistant.render(70).at(-1)).includes(label(assistantTime)));
    assert.ok(assistant.render(70).at(-1).includes(theme.style(` ${label(assistantTime)} `, { fg: assistantFrameColor(theme), bold: true })),
      "moving the label and quieting the assistant identity do not mute the timestamp");
    assert.doesNotMatch(plain(synthetic.render(70).at(-1)), /Sent /);
    prefs.icons = "plain";
    assert.ok(plain(first.render(70).at(-1)).includes(firstTime), "the icon preference never changes the time itself");
    assert.doesNotMatch(plain(first.render(70).at(-1)), new RegExp(COMPOSER_ICONS.sent));
    prefs.transcript.chat.showSent = false;
    assert.ok(!plain(first.render(70).at(-1)).includes(firstTime), "saved transcript section takes precedence over legacy field");
    delete prefs.transcript;
    prefs.messageTime = "off";
    frames.sync(root, () => theme, () => "Assistant", undefined, () => ({ prefs, users, replies }));
    assert.ok(!plain(first.render(70).at(-1)).includes(firstTime));
  } finally { frames.dispose(); }
});

test("new messages are adopted; detached instances restore; later decorators are not overwritten", () => {
  const root = new Container(), frames = new SentMessageFrames();
  const first = new UserMessageComponent("first"), second = new UserMessageComponent("second");
  const original = first.render;
  root.addChild(first); frames.sync(root, () => theme);
  root.removeChild(first); root.addChild(second); frames.sync(root, () => theme);
  assert.equal(first.render, original);
  assert.match(plain(second.render(60)[0]), /jordan/);
  const decorated = second.render, later = width => decorated(width);
  second.render = later;
  frames.dispose();
  assert.equal(second.render, later);
  assert.doesNotMatch(second.render(60).map(plain).join("\n"), /┏ jordan/);
});

test("assistant frames follow current model, streaming, errors, hidden thinking mouse and cleanup", () => {
  const root = new Container(), frames = new SentMessageFrames(), assistant = new AssistantMessageComponent(undefined, true);
  root.addChild(assistant); const original = assistant.render, originalMouse = assistant.handleMouse;
  let name = "Current Model";
  const message = (content, stopReason = "stop") => ({ role: "assistant", content, stopReason, errorMessage: "An explicit failure", model: "old-model", provider: "test", timestamp: 1 });
  frames.sync(root, () => theme, () => name);
  try {
    assert.deepEqual(assistant.render(90), [], "empty streaming message creates no empty box");
    assistant.updateContent(message([{ type: "toolCall", id: "call", name: "bash", arguments: {} }]), true);
    assert.deepEqual(assistant.render(90), [], "tool-only message creates no box");
    assistant.updateContent(message([{ type: "text", text: "Streaming 界面" }]), true);
    assert.match(plain(assistant.render(90)[0]), /Current Model/);
    name = "Another Model with a very long name 界面";
    for (const width of [12, 20, 38, 90]) for (const line of assistant.render(width)) assert.ok(visibleWidth(line) <= width);
    assert.match(plain(assistant.render(90)[0]), /Another Model/);
    assistant.updateContent(message([{ type: "text", text: "**Complete** reply" }]), false);
    assert.match(assistant.render(90).map(plain).join("\n"), /Complete/);
    assistant.updateContent(message([], "error"), false);
    assert.match(assistant.render(90).map(plain).join("\n"), /An explicit failure/);
    assistant.updateContent(message([{ type: "thinking", thinking: "Hidden thought" }, { type: "text", text: "Reply" }]), false);
    assert.equal(plain(original.call(assistant, 88)[0]).trim(), "", "Pi's native thinking message begins with a spacer");
    let rows = assistant.render(90), y = rows.findIndex(line => plain(line).includes("Thinking"));
    assert.equal(y, 2, "Spaced uses one top padding row even for a thinking-first frame");
    assert.equal(rows.join("").split("\x1b]133;A\x07").length - 1, 1, "terminal zone marker survives trimming");
    assistant.handleMouse({ type: "click", button: "left", x: 5, y, screenX: 5, screenY: y, width: 90, height: rows.length, ctrl: false, alt: false, shift: false });
    assert.match(assistant.render(90).map(plain).join("\n"), /Hidden thought/, "frame offsets retain native thinking toggle");
  } finally { frames.dispose(); }
  assert.equal(assistant.render, original); assert.equal(assistant.handleMouse, originalMouse);
});

test("only the active streaming assistant frame animates, without modifying its text", () => {
  const root = new Container(), frames = new SentMessageFrames(), assistant = new AssistantMessageComponent(undefined, true);
  root.addChild(assistant);
  let now = 100;
  frames.sync(root, () => theme, () => "Assistant", () => ({ active: true, now, startAt: 0 }));
  try {
    const message = { role: "assistant", content: [{ type: "thinking", thinking: "Checking sources" }], stopReason: "stop", model: "test", provider: "test", timestamp: 1 };
    assistant.updateContent(message, true);
    const first = assistant.render(70);
    now = 1700;
    const second = assistant.render(70);
    assert.notEqual(first[0], second[0]);
    assert.deepEqual(first.map(plain), second.map(plain));
    assistant.updateContent(message, false);
    const settled = assistant.render(70);
    assert.ok(settled[0].includes(theme.style("┏", { fg: theme.colors.text })), "a finished reply keeps the plain text frame");
    now = 2100;
    assert.deepEqual(assistant.render(70), settled);
  } finally { frames.dispose(); }
});

test("background clearing preserves truecolor foreground payloads, links, and attributes", () => {
  const input = "\x1b[1;38;2;48;40;105;48;2;22;33;44mwords\x1b[0m\x1b]8;;https://example.org\x07link\x1b]8;;\x07";
  const output = terminalBackground(input);
  assert.ok(output.includes("1;38;2;48;40;105;49m"));
  assert.ok(output.includes("\x1b]8;;https://example.org\x07"));
  assert.equal(terminalBackground("\x1b[48:2::22:33:44mtext"), "\x1b[49mtext");
  assert.equal(terminalBackground("\x1b[48;5;121mtext"), "\x1b[49mtext");
});

for (const Renderer of [TuiMainScreen, TuiAltScreen]) test(`${Renderer.name}: mounted native transcript renders the rounded user outline`, () => {
  const writes = [], terminal = { columns: 90, rows: 30, kittyProtocolActive: false, start() {}, stop() {}, async drainInput() {}, write(text) { writes.push(text); }, moveBy() {}, hideCursor() {}, showCursor() {}, clearLine() {}, clearFromCursor() {}, clearScreen() {}, setTitle() {}, setProgress() {} };
  const tui = new Renderer(terminal, false), document = new Container(), chat = new Container(), frames = new SentMessageFrames();
  tui.addChild(document); document.addChild(chat); chat.addChild(new UserMessageComponent("A real native user message"));
  try {
    tui.start(); frames.sync(tui, () => theme); tui.renderNow(true);
    assert.match(writes.join(""), /jordan/);
    assert.match(tui.render(90).map(plain).join("\n"), /A real native user message/);
    assert.match(plain(tui.render(90)[0]), /^ ┏ jordan /);
    frames.dispose();
    assert.doesNotMatch(tui.render(90).map(plain).join("\n"), /┏ jordan/);
  } finally { frames.dispose(); tui.stop(); }
});

test("a reply without a recorded finish shows no time rather than its start", () => {
  const root = new Container(), frames = new SentMessageFrames();
  const assistant = new AssistantMessageComponent({ role: "assistant", content: [{ type: "text", text: "Reply" }],
    stopReason: "stop", model: "test", provider: "test", timestamp: Date.UTC(2024, 0, 2, 15, 42) });
  root.addChild(assistant);
  const prefs = { messageTime: "on", timestamps: "24h", icons: "nerd" };
  try {
    frames.sync(root, () => theme, () => "Assistant", undefined, () => ({ prefs, users: [], replies: new Map() }));
    assert.doesNotMatch(plain(assistant.render(70).at(-1)), /\d{2}:\d{2}/, 'no invented minute-precision time either');
  } finally { frames.dispose(); }
});

test("a still message is re-framed only when something its paint reads changes", () => {
  // Pi's Container re-renders every child on every frame, so an uncached decorator makes
  // each animated tick cost the whole transcript (measured ~0.8 ms per message pair).
  const root = new Container(), frames = new SentMessageFrames(), user = new UserMessageComponent("steady words");
  root.addChild(user);
  try {
    frames.sync(root, () => theme);
    const first = user.render(80);
    assert.equal(user.render(80), first, "unchanged content and width reuse the painted rows");
    assert.ok(copyProjectionOf(user), "a reused frame keeps the copy projection selection reads");
    assert.notEqual(user.render(60), first, "a width change repaints");
    user.text = "latent words";
    user.rebuild();
    const relaid = user.render(80);
    assert.notEqual(relaid, first, "a host relayout repaints even without invalidate()");
    assert.match(plain(relaid.join("\n")), /latent words/);
  } finally { frames.dispose(); }
});

test("a theme or density change repaints a still message; a streaming reply is never reused", () => {
  const root = new Container(), frames = new SentMessageFrames(), user = new UserMessageComponent("steady words");
  const assistant = new AssistantMessageComponent({ role: "assistant", content: [{ type: "text", text: "Reply" }],
    stopReason: "stop", model: "test", provider: "test", timestamp: 1 });
  root.addChild(user); root.addChild(assistant);
  const prefs = { density: "spaced", messageTime: "off", timestamps: "24h", displayName: "jordan" };
  let current = theme, now = 100;
  const worn = accent => ({ ...theme, colors: { ...theme.colors, accent }, style: theme.style.bind(theme),
    getColorMode: theme.getColorMode.bind(theme) });
  try {
    frames.sync(root, () => current, () => "Assistant", () => ({ active: true, now, startAt: 0 }), () => ({ prefs }));
    const spaced = user.render(70);
    prefs.density = "compact";
    assert.equal(user.render(70).length, spaced.length - 2, "density repaints the interior padding");
    prefs.density = "spaced";
    const accent = parseColor("#ff0000"), other = worn(accent);
    current = other;
    const repainted = user.render(70);
    assert.notEqual(repainted, spaced, "a theme change repaints");
    assert.ok(repainted[0].includes(other.style("┏", { fg: accent })), "the repaint uses the new accent, not the cached one");
    current = theme;
    assistant.updateContent({ role: "assistant", content: [{ type: "text", text: "Streaming" }], stopReason: "stop",
      model: "test", provider: "test", timestamp: 1 }, true);
    const sweep = assistant.render(70);
    now = 1700;
    assert.notEqual(assistant.render(70)[0], sweep[0], "the streaming sweep still moves on every frame");
  } finally { frames.dispose(); }
});

test("a still frame's sent time follows the clock rather than staying cached", (t) => {
  // `sentTime` uses the clock only to decide "today, so time alone" versus another
  // day, which also carries its date. That is a local-day boundary, not a tick.
  const sent = new Date(2024, 0, 2, 9, 58).getTime();
  const sameDay = new Date(2024, 0, 2, 18, 0).getTime();
  const nextDay = new Date(2024, 0, 3, 0, 0, 10).getTime();
  t.mock.timers.enable({ apis: ["Date"] });
  t.mock.timers.setTime(sameDay);
  const root = new Container(), frames = new SentMessageFrames(), user = new UserMessageComponent("timed");
  root.addChild(user);
  const prefs = { messageTime: "on", timestamps: "24h" };
  try {
    frames.sync(root, () => theme, () => "Assistant", undefined, () => ({ prefs, users: [{ text: "timed", timestamp: sent }] }));
    const today = sentTime(sent, prefs, sameDay);
    const dated = new Date(sent).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    const first = user.render(70);
    assert.ok(plain(first.at(-1)).includes(today), "the same day shows the time alone");
    assert.ok(!plain(first.at(-1)).includes(dated), "no date while the message is from today");
    assert.equal(calendarDay(sent), calendarDay(sameDay), "fixture: the message is from today");
    t.mock.timers.setTime(nextDay);
    const later = user.render(70);
    assert.notEqual(sentTime(sent, prefs, nextDay), today, "fixture: the label changes across the day");
    assert.ok(plain(later.at(-1)).includes(sentTime(sent, prefs, nextDay)), "the day rolls over into the dated label");
    assert.ok(plain(later.at(-1)).includes(dated), "another day carries its date");
    assert.notDeepEqual(later.map(plain), first.map(plain), "the still frame is repainted, not reused");
  } finally { frames.dispose(); }
});
