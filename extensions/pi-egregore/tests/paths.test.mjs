import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { jiti, source, theme, plain } from "./host.mjs";
const { pathMap, PathsPanel, dayLabel, shortenPaths, pathsColor } = await jiti.import(join(source, "paths.ts"));

const at = minute => `2026-11-21T10:${String(minute).padStart(2, "0")}:00Z`;
const node = (id, entry, children = [], label) => ({ entry: { id, ...entry }, children, ...(label ? { label } : {}) });
const user = (id, text, minute, children, label) => node(id, { type: "message", timestamp: at(minute), message: { role: "user", content: text } }, children, label);
const reply = (id, text, minute, children) => node(id, { type: "message", timestamp: at(minute), message: { role: "assistant", content: [{ type: "text", text }] } }, children);
const custom = (id, minute, children) => node(id, { type: "custom", customType: "pi-footer:timing-v1", timestamp: at(minute) }, children);

// u1 → a1 → custom c1 → u2 → a2 (active)   and a rewind from a1: u2b → a2b   and from c1: u2c
const tree = [user("u1", "Plan the trip", 1, [reply("a1", "Here is a plan.", 2, [
  custom("c1", 3, [user("u2", "Make it cheaper", 10, [reply("a2", "Cheaper plan.", 11)]), user("u2c", "Add a museum", 6)]),
  user("u2b", "Make it longer", 5, [reply("a2b", "Longer plan.", 6)]),
])], "start")];

test("your turns form a spine with the paths you rewound from, even when the fork sits above your message", () => {
  const map = pathMap(tree, "a2");
  assert.deepEqual(map.turns.map(f => f.turn.text), ["Plan the trip", "Make it cheaper"]);
  assert.equal(map.turns[0].turn.label, "start");
  assert.equal(map.turns[0].turn.reply, "Here is a plan.");
  assert.deepEqual(map.turns[1].alternatives.map(a => [a.text, a.leaf]), [["Add a museum", "u2c"], ["Make it longer", "a2b"]], "newest alternative first, each with its own leaf");
  assert.deepEqual(map.path, { index: 3, total: 3 }, "the current path is the newest of three");
  assert.equal(map.turns[1].turn.parentId, "c1");
});

test("an earlier path counts from the start, and a single path has no marker", () => {
  // From the older path, the other branch at the fork is one alternative; its own forks show once you're on it.
  assert.deepEqual(pathMap(tree, "a2b").path, { index: 1, total: 2 });
  assert.equal(pathMap(tree, "a2b").turns[1].alternatives[0].text, "Make it cheaper");
  assert.equal(pathMap([user("x", "Hello", 1, [reply("y", "Hi", 2)])], "y").path, undefined);
  assert.deepEqual(pathMap([], null), { turns: [], leafId: null, path: undefined });
});

test("long file paths keep their last part; days read as Today, Yesterday or a date", () => {
  assert.equal(shortenPaths("From /Users/me/Reading/The Book.pdf read this"), "From …/The Book.pdf read this");
  assert.equal(shortenPaths("see ~/code/pi/paths.ts now"), "see …/paths.ts now");
  assert.equal(shortenPaths("a/b is not a path"), "a/b is not a path");
  const now = Date.parse("2026-11-21T15:00:00");
  assert.equal(dayLabel(Date.parse("2026-11-21T08:00:00"), now), "Today");
  assert.equal(dayLabel(Date.parse("2026-11-20T23:00:00"), now), "Yesterday");
  assert.doesNotMatch(dayLabel(Date.parse("2026-11-18T10:00:00"), now), /Today|Yesterday/);
});

test("the panel is gold, lists messages without a repeated 'you', marks days, highlights the selection and renders the reply", () => {
  const day = (d, h) => `2026-11-${d}T${h}:00:00`;
  const t = [user("u1", "First question", 0, [reply("a1", "A **bold** answer.", 1, [
    node("u2", { type: "message", timestamp: day(20, 9), message: { role: "user", content: "From /Users/me/Reading/Notes.md what now?" } }, [
      node("a2", { type: "message", timestamp: day(20, 9), message: { role: "assistant", content: [{ type: "text", text: "Use **this**." }] } })])])])];
  t[0].entry.timestamp = day(19, 8); t[0].children[0].entry.timestamp = day(19, 8);
  const map = pathMap(t, "a2");
  const panel = new PathsPanel({ terminal: { rows: 40 }, requestRender() {} }, theme, map, () => {});
  const raw = panel.render(80), view = raw.map(plain).join("\n");
  assert.doesNotMatch(view, /\byou\b/, "every row is yours; no column says so");
  const dayLines = view.split("\n").filter(line => /^\s*┃ \S/.test(line) && !/\d\d:\d\d/.test(line) && !/─{5}/.test(line));
  assert.equal(dayLines.length, 3, "a line for each of the two days, plus the preview's first line");
  assert.match(view, /…\/Notes\.md what now\?/);
  assert.doesNotMatch(view, /\*\*/, "the reply preview is rendered, not raw markdown");
  const goldInk = theme.style("X", { fg: pathsColor(theme) }).split("X")[0];
  assert.ok(goldInk && raw[0].includes(goldInk), "the frame is gold");
  const selected = raw.find(line => plain(line).includes("what now?") && plain(line).includes("›"));
  assert.ok(selected && /\x1b\[48;/.test(selected), "the selected row has a background, so it is the most visible row");
  const inkBefore = (line, text) => { const at = line.indexOf(text); return line.slice(Math.max(0, line.lastIndexOf("\x1b[38;", at)), at); };
  assert.ok(inkBefore(selected, "From …/Notes.md").startsWith(goldInk), "the selected message reads in gold");
  const other = raw.find(line => plain(line).includes("First question"));
  assert.ok(!inkBefore(other, "First question").startsWith(goldInk), "other rows stay in the normal text color");
});

test("the reply preview keeps line breaks, so a markdown table renders as a table", () => {
  const t = [user("u1", "Compare them", 1, [reply("a1", "Start small.\n\n| Version | Size |\n|---|---|\n| oQ2 | 10 GiB |", 2)])];
  const panel = new PathsPanel({ terminal: { rows: 40 }, requestRender() {} }, theme, pathMap(t, "a1"), () => {});
  const view = panel.render(80).map(plain).join("\n");
  assert.doesNotMatch(view, /\|---\|/, "no raw table syntax");
  assert.match(view, /Version\s+│?\s*Size|Version.*Size/);
  assert.doesNotMatch(view, /Start small\. \| Version/, "paragraphs are not run together");
});

test("the footer lists the keys that work on the selected row, most important first; → only where there are other versions", () => {
  const panel = new PathsPanel({ terminal: { rows: 40 }, requestRender() {} }, theme, pathMap(tree, "a2"), () => {});
  const foot = () => plain(panel.render(160).at(-1));
  assert.match(foot(), /↵ go back to this message · ↑↓ move · → 2 other versions · c continue after it · l label/);
  panel.handleInput("\x1b[A");
  assert.doesNotMatch(foot(), /→/, "the first message has no other versions, so → is not offered");
  panel.handleInput("\x1b[B"); panel.handleInput("\x1b[C");
  assert.match(foot(), /↑↓ choose · ↵ switch to it · e go back to it · ← back/);
  assert.match(plain(new PathsPanel({ terminal: { rows: 40 }, requestRender() {} }, theme, pathMap(tree, "a2"), () => {}).render(50).at(-1)).trimStart(), /^┗ ↵ go back to this message · ↑↓ move ━/, "narrow: the most important keys stay, nothing is cut mid-word");
});

test("Enter goes back to your message (ready to resend), c continues after its reply, b returns to where you were", () => {
  const picks = [];
  const open = leaf => new PathsPanel({ terminal: { rows: 40 }, requestRender() {} }, theme, pathMap(tree, leaf), pick => picks.push(pick));
  open("a2").handleInput("\r");
  assert.equal(picks.at(-1).action, "rewind"); assert.equal(picks.at(-1).turn.id, "u2");
  open("a2").handleInput("c"); assert.deepEqual(picks.at(-1), { action: "go", target: "a2" });
  const first = open("a2"); first.handleInput("\x1b[A"); first.handleInput("\r");
  assert.equal(picks.at(-1).turn.id, "u1", "the first message can be gone back to too");
  // a2 (minute 11) is the newest point; from the older path, b goes back to it.
  const behind = open("a2b");
  assert.match(plain(behind.render(120).join("\n")), /↩ You are back in time\. b returns to where you were: “Make it cheaper”/);
  behind.handleInput("b"); assert.deepEqual(picks.at(-1), { action: "go", target: "a2" });
  assert.equal(pathMap(tree, "a2").latest, undefined, "at the newest point there is nothing to go back to");
});

test("after going back without sending, the latest version is marked where it branches off", () => {
  // Rewound to just before "Make it cheaper": the leaf is c1, and the newest point a2 sits on another version.
  const map = pathMap(tree, "c1");
  assert.deepEqual(map.latest, { leaf: "a2", text: "Make it cheaper", at: Date.parse(at(10)) });
  const view = plain(new PathsPanel({ terminal: { rows: 40 }, requestRender() {} }, theme, map, () => {}).render(120).join("\n"));
  assert.match(view, /b returns to where you were/);
});

test("settings and model changes written on the current path do not hide where you were", () => {
  // Opening a session can append a model change to the current leaf; it is newer than any message.
  const t2 = structuredClone(tree);
  const longer = t2[0].children[0].children[1]; // u2b
  longer.children[0].children.push(node("mc", { type: "model_change", timestamp: at(59) }));
  const map = pathMap(t2, "mc");
  assert.equal(map.latest?.leaf, "a2", "the newest message (a2) is elsewhere, so you are back in time");
  assert.equal(map.latest?.text, "Make it cheaper");
});

test("the back-in-time line stays visible in a short panel", () => {
  const panel = new PathsPanel({ terminal: { rows: 14 }, requestRender() {} }, theme, pathMap(tree, "a2b"), () => {});
  assert.match(plain(panel.render(100)[1]), /↩ You are back in time/);
});

test("a message with no recorded time (0) is unknown, never shown as 1970", async () => {
  const { recordedTime } = await jiti.import(join(source, "footer-state.ts"));
  assert.equal(recordedTime(0), undefined); assert.equal(recordedTime(undefined), undefined); assert.equal(recordedTime(Number.NaN), undefined);
  assert.equal(recordedTime(1_795_000_000_000), 1_795_000_000_000);
});
