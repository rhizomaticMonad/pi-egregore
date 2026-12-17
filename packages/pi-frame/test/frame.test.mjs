import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import { hostModules } from "../../../tests/host-modules.mjs";
const root = hostModules();
const { createJiti } = await import(pathToFileURL(join(root, "jiti/lib/jiti.mjs")));
const jiti = createJiti(import.meta.url, { alias: { "@earendil-works/pi-tui": join(root, "@earendil-works/pi-tui/dist/index.js") } });
const { frameRail, frameRows, paintFramePerimeter, statusPreset, frameGlyphs, toolRows, fitLabel, FRAME_SWEEP_SPEED, RAIL, placeWidth, railRows } = await jiti.import(fileURLToPath(new URL("../index.js", import.meta.url)));
const { visibleWidth, CURSOR_MARKER, colorToRgb } = await import(pathToFileURL(join(root, "@earendil-works/pi-tui/dist/index.js")));
const theme = { style: (text, { fg }) => `\x1b[38;2;100;120;180m${text}\x1b[39m` };
const plain = text => text.replace(/\x1b\[[0-9;]*m/g, "");

test("dedicated primitive entry preserves the public root API and ships its declarations", async () => {
  const direct = await jiti.import("pi-embeddable-frame/primitives");
  for (const [name, fn] of Object.entries({ frameRail, frameRows, paintFramePerimeter, statusPreset })) assert.equal(direct[name], fn);
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const entry = manifest.exports["./primitives"];
  assert.equal(entry.types, "./primitives.d.ts");
  assert.equal(entry.default, "./primitives.js");
  for (const path of Object.values(entry)) {
    assert.ok(manifest.files.includes(path.replace(/^\.\//, "")));
    assert.ok(readFileSync(new URL(`../${path}`, import.meta.url), "utf8").length);
  }
});

test("the place keeps a rail free at each side: the scrollbar's column and its mirror", () => {
  // A surface draws inside the place and pads both rails blank, so the host's
  // scrollbar column is its own and no frame rule is ever repainted by it. The
  // left rail mirrors that column, so the frame sits between equal margins.
  assert.equal(RAIL, 1);
  assert.equal(placeWidth(80), 78);
  assert.equal(placeWidth(2), 1);
  assert.equal(placeWidth(0), 0, "a zero-width place stays zero");
  assert.equal(placeWidth(-4), 0);
  const place = placeWidth(20);
  const framed = frameRows({ theme, width: place, rows: ["alpha"], color: "#445566" });
  const painted = railRows(framed, 20);
  assert.ok(painted.every(row => visibleWidth(row) === 20));
  assert.equal(plain(framed[0]).at(-1), "┓");
  assert.equal(plain(painted[0]).at(0), " ", "the left rail is blank");
  assert.equal(plain(painted[0]).at(1), "┏", "the top-left corner sits one column in");
  assert.equal(plain(painted[0]).at(-1), " ");
  assert.equal(plain(painted[0]).at(-2), "┓", "the top-right corner sits one column in");
  assert.equal(plain(painted.at(-1)).at(0), " ", "the bottom-left rail is blank");
  assert.equal(plain(painted.at(-1)).at(1), "┗");
  assert.equal(plain(painted.at(-1)).at(-2), "┛");
  for (const row of painted.slice(1, -1)) {
    assert.equal(plain(row).at(0), " ", "the left rail stays blank");
    assert.equal(plain(row).at(1), "┃", "the left rule sits one column in");
    assert.equal(plain(row).at(-2), "┃", "the right rule sits one column in");
  }
  // Padding never trims a row that is already wide enough, and never adds one to an image row.
  assert.deepEqual(railRows(["x".repeat(25)], 20), ["x".repeat(25)]);
  assert.deepEqual(railRows([], 20), []);
  assert.equal(plain(railRows(["x"], 20)[0]).at(0), " ", "a short row gains the left rail");
  assert.equal(visibleWidth(railRows(["x"], 20)[0]), 20);
});

test("rail labels own one blank cell beside them, however the caller writes them", () => {
  // The gap belongs to the frame: a corner caption never runs into a rule or a corner,
  // and a caller that pads its own label (or forgets to) gets the same rail.
  const bare = frameRail({ width: 30, left: "Changes", right: "3/5" });
  assert.equal(bare, frameRail({ width: 30, left: " Changes ", right: " 3/5 " }));
  assert.equal(plain(bare), "┏ Changes ━━━━━━━━━━━━━━ 3/5 ┓");
  // An absent or blank label takes no room at all.
  assert.equal(frameRail({ width: 20, left: "", right: "  " }), frameRail({ width: 20 }));
  // A styled label keeps its colour and still gains the room around it.
  const styled = frameRail({ width: 24, right: "\x1b[2m3\x1b[22m" });
  assert.match(plain(styled), /━ 3 ┓$/);
  assert.match(styled, /\x1b\[2m3/);
  // No label ever loses both its corner and its gap: every visible row is exactly the width.
  for (const width of [6, 9, 24, 60]) {
    for (const row of frameRows({ width, rows: ["body"], corners: { topLeft: "A", bottomRight: "B" } })) {
      assert.equal(visibleWidth(row), width);
    }
  }
});

test("four independent optional corners, ANSI labels, CJK and input cursor", () => {
  for (const width of [4, 8, 24, 60]) {
    const rows = frameRows({ theme, width, rows: [`hello 界面${CURSOR_MARKER}界`], color: "#445566", inset: 1,
      corners: { topLeft: " one ", topRight: " two ", bottomLeft: " three ", bottomRight: " four " } });
    assert.equal(rows.length, 3);
    assert.ok(rows.every(row => visibleWidth(row) === width));
    assert.equal(rows.join("").split(CURSOR_MARKER).length - 1, width >= 24 ? 1 : 0);
    if (width >= 60) for (const label of ["one", "two", "three", "four"]) assert.match(plain(rows.join("")), new RegExp(label));
  }
  assert.match(plain(frameRows({ width: 10, rows: ["body"] })[1]), /^┃body\s+┃$/);
  assert.equal(plain(frameRail({ width: 9, left: " much-too-long ", right: " x " })).length, 9);
});

test("center labels stay centered and optional side labels yield at narrow widths", () => {
  for (const width of [8, 17, 42, 70]) {
    const row = frameRail({ width, left: " state ", center: " 聊天 ", right: " Next: tests " });
    const content = plain(row);
    assert.equal(visibleWidth(row), width);
    const start = content.indexOf("聊天");
    assert.ok(start >= 0);
    // The center is anchored by terminal cells, not by unequal side labels.
    const before = visibleWidth(content.slice(0, start));
    assert.ok(Math.abs(before + visibleWidth("聊天") / 2 - width / 2) <= 1);
    if (width >= 42) assert.match(content, /state.*聊天.*Next: tests/);
  }
  const rows = frameRows({ width: 36, rows: ["body"], corners: { topCenter: " Name ", bottomCenter: " NORMAL " } });
  assert.match(rows[0], /Name/); assert.match(rows.at(-1), /NORMAL/);
  assert.ok(rows.every(row => visibleWidth(row) === 36));
});

test("status preset is pure, optional and allows independent color, icon and label overrides", () => {
  const markers = { preparing: "·", running: "◉", returned: "✓", failed: "×", cancelled: "■", observed: "·" };
  for (const appearance of ["dark", "light"]) for (const [state, marker] of Object.entries(markers)) {
    const result = statusPreset({ state, appearance });
    assert.equal(result.marker, marker);
    assert.match(result.color, /^#[0-9a-f]{6}$/i);
    assert.equal(result.label, state);
  }
  assert.equal(statusPreset({ state: "returned", attention: true }).marker, "!");
  assert.equal(statusPreset({ state: "failed", attention: true }).marker, "×");
  assert.deepEqual(statusPreset({ state: "running", markers: { running: "↻" }, colors: { running: "#123456" }, labels: { running: "working" } }),
    { marker: "↻", color: "#123456", label: "working" });
  const decorated = statusPreset({ state: "returned" });
  const row = frameRows({ width: 28, rows: ["unchanged"], corners: { topLeft: ` ${decorated.marker} Task ` } });
  assert.match(plain(row[0]), /✓ Task/);
  assert.match(plain(row[1]), /unchanged/);
});

test("narrow fallback never produces overflowing rows", () => {
  for (const width of [0, 1, 2, 3, 7]) {
    const rows = frameRows({ width, rows: ["wide 界面 input"], minWidth: 8 });
    assert.equal(rows.length, 1);
    assert.ok(visibleWidth(rows[0]) <= width);
  }
});

test("perimeter paint preserves styled border-shaped labels, ANSI context and unknown rails", () => {
  const label = "\x1b[1;38;2;234;127;129mA─╭界面🌈B\x1b[0m";
  for (const position of ["topLeft", "topCenter", "topRight", "bottomLeft", "bottomCenter", "bottomRight"]) {
    const fixed = frameRows({ width: 52, rows: ["body"], corners: { [position]: label }, color: "#333333" });
    const moving = paintFramePerimeter(fixed, { theme, width: 52, color: "#333333", accent: "#ffffff", active: true, now: 500 });
    assert.ok(moving.join("").includes(label));
    assert.deepEqual(moving.map(plain), fixed.map(plain)); assert.deepEqual(moving.map(visibleWidth), fixed.map(visibleWidth));
  }
  const unknown = ["╭ " + label + " ───────────╮", "│body│", "╰────────────────╯"];
  const width = visibleWidth(unknown[0]);
  const moving = paintFramePerimeter(unknown, { theme, width, accent: "#ffffff", active: true, now: 500 });
  assert.ok(moving[0].includes(label), "unknown rails do not guess ownership inside labels");
  const ambiguous = frameRail({ width: 20 });
  // Even a label that repeats the rule glyph is set off by the frame's own room, so no
  // rail label is indistinguishable from the rule it sits on.
  const glyphLabel = frameRail({ width: 20, left: "━" });
  assert.notEqual(glyphLabel, ambiguous, "a border-shaped label is still a label");
  assert.equal(plain(glyphLabel), "┏ ━ ━━━━━━━━━━━━━━━┓");
  const painted = paintFramePerimeter([ambiguous, frameRail({ width: 20, side: "bottom" })],
    { theme, width: 20, accent: "#ffffff", active: true, now: 500 });
  assert.deepEqual(painted.map(plain), [ambiguous, frameRail({ width: 20, side: "bottom" })].map(plain));
});

test("motion is opt-in, stable in geometry and never paints content", () => {
  const fixed = frameRows({ width: 36, rows: ["editor content"], color: "#333333", corners: { topLeft: " Header " } });
  const moving = paintFramePerimeter(fixed, { theme, width: 36, bottom: 2, color: "#333333", accent: "#ffffff", active: true, now: 500 });
  assert.deepEqual(moving.map(visibleWidth), fixed.map(visibleWidth));
  assert.equal(moving[1].includes("editor content"), true);
  assert.equal(plain(moving[1]), plain(fixed[1]));
  // A shade-sensitive theme proves the horizontal rails still carry the travelling light.
  const channels = color => color?.kind === "rgb" ? `${color.r},${color.g},${color.b}`
    : color?.kind === "indexed" ? `i${color.index}` : `o${color.l},${color.c},${color.h}`;
  const shade = { style: (text, { fg, bold }) => `\x1b[38;2;${channels(fg)};${bold ? 1 : 0}m${text}\x1b[39m` };
  const first = paintFramePerimeter(fixed, { theme: shade, width: 36, bottom: 2, color: "#333333", accent: "#ffffff", active: true, now: 500 });
  const later = paintFramePerimeter(fixed, { theme: shade, width: 36, bottom: 2, color: "#333333", accent: "#ffffff", active: true, now: 900 });
  assert.notEqual(later[0], first[0], "the top rail still travels");
  assert.notEqual(later.at(-1), first.at(-1), "the bottom rail still travels");
  assert.deepEqual(paintFramePerimeter(fixed, { theme, width: 36, active: false, accent: "#ffffff" }), fixed);
});

test("heavy weight swaps every perimeter glyph and keeps geometry; perimeter motion still paints it", () => {
  const light = frameRows({ theme, width: 30, rows: ["body"], corners: { topLeft: " Title " } });
  const heavy = frameRows({ theme, width: 30, rows: ["body"], corners: { topLeft: " Title " }, weight: "heavy" });
  assert.deepEqual(heavy.map(row => visibleWidth(row)), light.map(row => visibleWidth(row)));
  assert.match(plain(heavy[0]), /^┏ Title ━+┓$/); assert.match(plain(heavy[1]), /^┃body +┃$/); assert.match(plain(heavy[2]), /^┗━+┛$/);
  assert.equal(frameGlyphs().vertical, "┃");
  assert.deepEqual(frameGlyphs("heavy"), frameGlyphs("light"), "every frame is drawn heavy; weight marks attention, not line thickness");
  const painted = paintFramePerimeter(heavy, { theme, width: 30, color: "#334455", accent: "#aabbcc", active: true, now: 500 });
  assert.notEqual(painted[0], heavy[0], "heavy rails are perimeter cells too");
  assert.equal(plain(painted[1]), plain(heavy[1]), "side rows keep their text");
});

const rgbShade = { style: (text, { fg, bold }) => { const { r, g, b } = colorToRgb(fg);
  return `\x1b[38;2;${Math.round(r)};${Math.round(g)};${Math.round(b)}${bold ? ";1" : ""}m${text}\x1b[39;22m`; } };

test("the light travels down the side edges beside text, touching only edge cells near it", () => {
  const body = Array.from({ length: 30 }, (_, i) => `\x1b[3mline ${i} of reply text\x1b[0m`);
  const fixed = frameRows({ theme: rgbShade, width: 40, rows: body, color: "#333333" });
  const motion = { theme: rgbShade, width: 40, color: "#333333", accent: "#ffffff", active: true };
  // 39 columns across, then 2 columns per row: at 1.5 s (90 columns) the head is 25 rows down the right side.
  const moving = paintFramePerimeter(fixed, { ...motion, now: 1500 });
  assert.deepEqual(moving.map(stripVTControlCharacters), fixed.map(stripVTControlCharacters), "text and geometry are untouched");
  assert.deepEqual(moving.map(visibleWidth), fixed.map(visibleWidth));
  const touched = moving.map((row, y) => row !== fixed[y]);
  assert.ok(touched[26], "the side edge beside a text row carries the light");
  assert.ok(!touched[0] && !touched[3], "rows the light has not reached keep their bytes");
  assert.ok(touched.filter(Boolean).length < 24, "only rows near the light change on a tick");
  for (const [y, changed] of touched.entries()) if (changed && y > 0 && y < moving.length - 1) {
    // Content between the edges is byte-identical; only the two edge cells may be repainted.
    assert.ok(moving[y].includes("line " + (y - 1) + " of reply text"));
    assert.equal(stripVTControlCharacters(moving[y]).length, 40);
  }
});

test("every frame moves at one pace, whatever its size or period", () => {
  const head = (width, rows, periodMs) => {
    const fixed = frameRows({ theme: rgbShade, width, rows: Array(rows).fill("x"), color: "#000000" });
    const painted = paintFramePerimeter(fixed, { theme: rgbShade, width, color: "#000000", accent: "#ffffff", active: true, now: 400, periodMs });
    const top = stripVTControlCharacters(painted[0]);
    let best = -1, x = 0, max = -1;
    for (const cell of painted[0].split(/(?=\x1b\[38;2;)/)) {
      const m = cell.match(/^\x1b\[38;2;(\d+);/); const glyph = stripVTControlCharacters(cell);
      if (m && Number(m[1]) > max) { max = Number(m[1]); best = x; }
      x += glyph.length;
    }
    assert.equal(top.length, width);
    return best;
  };
  const small = head(60, 2, 1200), large = head(160, 40, 8000);
  assert.equal(small, large, "the brightest cell is the same distance along the rail");
  assert.equal(small, Math.round(FRAME_SWEEP_SPEED * .4));
});

test("a truncated label keeps its ellipsis in the label's own color", () => {
  const label = "\x1b[1;38;2;200;100;50m Photos for Mom and Dad \x1b[0m";
  const cut = fitLabel(label, 10);
  assert.equal(visibleWidth(cut), 10);
  assert.match(cut, /\x1b\[1;38;2;200;100;50m…\x1b\[0m$/);
  assert.equal(fitLabel("plain session name", 8), "plain s…", "unstyled text needs no reset, so an outer style covers the ellipsis");
  assert.equal(fitLabel(label, 40), label);
  const rail = frameRail({ width: 16, left: label, color: "#333333" });
  assert.match(rail, /\x1b\[1;38;2;200;100;50m…/);
});

test("toolRows lays out marker, name, target and right-aligned detail at every width", () => {
  for (const width of [0, 4, 8, 12, 24, 40, 90]) {
    const rows = toolRows({ theme, width, marker: "✓", name: "Read", target: "extensions/pi-tasks/typography.ts", detail: "53 lines", notes: ["a note that is long enough to be clipped at narrow widths"] });
    for (const row of rows) assert.ok(visibleWidth(row) <= Math.max(width, 0) || width === 0, `width ${width}`);
  }
  const [row, note] = toolRows({ theme, width: 60, marker: "✓", name: "Read", target: "a.ts", detail: "3 lines", notes: ["warning"] });
  assert.match(plain(row), /^┃ ✓ Read +a.ts +3 lines$/); assert.equal(visibleWidth(row), 60);
  assert.match(plain(note), /^┃   warning/);
  const tight = plain(toolRows({ theme, width: 30, marker: "✓", name: "Bash", target: "a very long command that cannot fit beside its detail", detail: "21 lines" })[0]);
  assert.match(tight, /…\s+21 lines$/, "the target yields before the detail");
  const child = plain(toolRows({ theme, width: 40, indent: 2, marker: "×", name: "Read", nameWidth: 6, target: "file5", detail: "failed" })[0]);
  assert.match(child, /^┃ {3}× Read +file5 +failed$/);
});

test("toolRows wraps a prose target and its notes on a phone instead of ending them in ellipses", () => {
  const target = "Which release boundary keeps the handoff local, or sends it to the studio today?";
  const note = "A long answer note that must stay whole when the pane is narrow and the text needs several rows.";
  for (const width of [32, 40, 48]) {
    const rows = toolRows({ theme, width, marker: "?", markerColor: "accent", railColor: "accent", name: "Asked",
      target, detail: "waiting on you", notes: [note], wrapTarget: true });
    for (const row of rows) assert.ok(visibleWidth(row) <= width, `width ${width}`);
    const flat = plain(rows.map(row => row.replace(/┃/g, " ")).join(" ")).replace(/\s+/g, " ");
    assert.ok(flat.includes(target), `width ${width}: the full question survives`);
    assert.ok(flat.includes(note), `width ${width}: the full note survives`);
    assert.ok(flat.includes("waiting on you"), `width ${width}: the detail is kept on a wrapped row`);
    assert.doesNotMatch(plain(rows.join("\n")), /…/, `width ${width}: no ellipsis cuts the prose`);
  }
  const [wide] = toolRows({ theme, width: 120, marker: "?", name: "Asked", target, detail: "waiting on you", wrapTarget: true });
  assert.match(plain(wide), /^┃ \? Asked +Which release boundary.*waiting on you$/);
});

test("placements give each kind of surface one weight, one mounting style and a bounded height", async () => {
  const { framePlacement, FRAME_PLACEMENTS } = await jiti.import(fileURLToPath(new URL("../index.js", import.meta.url)));
  assert.deepEqual(Object.keys(FRAME_PLACEMENTS), ["input", "panel", "dock", "transcript"]);
  assert.equal(framePlacement("panel").custom.overlay, true, "panels float over the transcript");
  assert.deepEqual(framePlacement("panel").custom.overlayOptions, { anchor: "bottom-center", width: "100%", maxHeight: "85%" }, "panels share the composer edge");
  assert.equal(framePlacement("input").custom.overlay, undefined, "input surfaces take the composer's place");
  assert.equal(framePlacement("transcript").weight, "light");
  assert.equal(framePlacement("input").rows(40), 19); assert.equal(framePlacement("panel").rows(40), 31);
  assert.equal(framePlacement("dock").rows(8), 4, "never fewer than four rows");
  assert.equal(framePlacement("unknown").share, FRAME_PLACEMENTS.panel.share);
});

test("the right edge never inherits text attributes a full-width row leaves open", () => {
  // Pi pads thinking text in italics to the full width without closing the run.
  const row = "\x1b[3m" + "x".repeat(16);
  const [, content] = frameRows({ theme, width: 20, rows: [row], color: "#6478b4" });
  const edgeAt = content.lastIndexOf("┃");
  const before = content.slice(0, edgeAt);
  const lastItalicOn = before.lastIndexOf("\x1b[3m"), italicOff = before.search(/\x1b\[[0-9;]*\b23\b[0-9;]*m(?!.*\x1b\[3m)/s);
  assert.ok(italicOff > lastItalicOn, JSON.stringify(content));
  assert.equal(visibleWidth(content), 20);
  assert.equal(plain(content), "┃" + "x".repeat(16) + "  ┃");
});

test("with labels, the light passes through rail label text and leaves it as it was", () => {
  const label = "\x1b[1;38;2;200;100;50m Photos for Mom \x1b[22;39m";
  const fixed = frameRows({ theme: rgbShade, width: 60, rows: ["body text"], color: "#333333", corners: { topLeft: label } });
  const motion = { theme: rgbShade, width: 60, color: "#333333", accent: "#ffffff", active: true };
  // At 0.15 s the head is 9 columns along: inside the label.
  const lit = paintFramePerimeter(fixed, { ...motion, now: 150, labels: true });
  assert.deepEqual(lit.map(stripVTControlCharacters), fixed.map(stripVTControlCharacters));
  assert.deepEqual(lit.map(visibleWidth), fixed.map(visibleWidth));
  assert.ok(!lit[0].includes(label), "label cells near the light are tinted");
  assert.match(lit[0], /\x1b\[38;2;\d+;\d+;\d+;1m[a-z]/, "tinted label cells keep their bold weight");
  const brightest = Math.max(...[...lit[0].matchAll(/\x1b\[38;2;(\d+);\d+;\d+(?:;1)?m[A-Za-z]/g)].map(m => Number(m[1])));
  assert.ok(brightest > 200, "label text brightens from its own color toward the light");
  assert.ok(lit[1].includes("body text" + " ".repeat(49)), "body text is never tinted");
  assert.ok(paintFramePerimeter(fixed, { ...motion, now: 150 })[0].includes(label), "labels stay untouched unless asked");
  // Once the light has moved far on, the label is byte-identical again.
  const later = paintFramePerimeter(fixed, { ...motion, now: 1600, labels: true });
  assert.ok(later[0].includes(label));
});

test("phone-friendly primitives: placeFrame, viewportMode, hintBar, scrollWindow, paintBorder, sectionHeader", async () => {
  const { placeFrame, viewportMode, isPhoneWidth, hintBar, scrollWindow, frameDivider, sectionHeader, inheritSurface } =
    await jiti.import(fileURLToPath(new URL("../index.js", import.meta.url)));

  assert.equal(viewportMode(38, 24), "phone");
  assert.equal(isPhoneWidth(42), true);
  assert.equal(viewportMode(76, 30), "compact");
  assert.equal(viewportMode(120, 36), "wide");
  assert.equal(viewportMode(120, 16), "phone", "short landscape phone height counts as phone");

  // placeFrame preserves rails at both phone (36) and desktop (80) widths.
  for (const width of [20, 36, 80]) {
    const rows = placeFrame({ width, rows: ["hello"], corners: { topLeft: "Plan", bottomLeft: "Esc close" } });
    assert.ok(rows.every(r => visibleWidth(r) === width), `width ${width}`);
    assert.equal(plain(rows[0])[0], " ");
    assert.equal(plain(rows[0]).at(-1), " ");
  }

  // hintBar drops low-priority items first on phone widths while preserving pinned actions in order.
  const hints = [
    { key: "Enter", label: "open", pin: true },
    { key: "a", label: "add", priority: 2 },
    { key: "h", label: "history", priority: 3 },
    { key: "Esc", label: "close", pin: true },
  ];
  assert.equal(hintBar(hints, 60), "Enter open · a add · h history · Esc close");
  assert.equal(hintBar(hints, 26), "Enter open · Esc close");
  assert.equal(visibleWidth(hintBar(hints, 12)) <= 12, true);

  // scrollWindow always keeps cursor inside [start, end).
  const w1 = scrollWindow(20, 0, 5, 0);
  assert.deepEqual(w1, { start: 0, end: 5, offset: 0, above: 0, below: 15, position: "1/20" });
  const w2 = scrollWindow(20, 7, 5, 0);
  assert.equal(w2.start <= 7 && 7 < w2.end, true);
  assert.equal(w2.position, "8/20");
  assert.equal(scrollWindow(3, 1, 5, 0).position, "");

  // paintBorder paints every border cell with coordinates without touching body content.
  const coords = [];
  const painted = frameRows({
    width: 16,
    rows: ["body"],
    corners: { topLeft: "T" },
    paintBorder: (glyph, x, y) => { coords.push(`${glyph}@${x},${y}`); return `[${glyph}]`; },
  });
  assert.ok(coords.some(c => c.startsWith("┏@0,0")));
  assert.ok(coords.some(c => c.startsWith("┃@0,1")));
  assert.ok(coords.some(c => c.startsWith("┛@15,2")));
  assert.ok(painted[1].includes("body"));

  assert.equal(visibleWidth(frameDivider(20)), 20);
  assert.equal(visibleWidth(sectionHeader("Steps", 20)), 20);
  assert.equal(visibleWidth(inheritSurface(undefined, "abc", 10)), 10);
});
