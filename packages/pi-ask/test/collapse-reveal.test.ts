import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { getKeybindings } from "@earendil-works/pi-tui";
import { TabbedQuestions } from "../extensions/ask-user-question/batch-ui.ts";
import { frameQuestion, questionViewport, REVEAL_MS, revealRows } from "../extensions/ask-user-question/question-surface.ts";
import type { QuestionDef } from "../extensions/ask-user-question/domain.ts";

/** One clock for the whole file: a per-test mock clock drifts, and these tests read the same
 * easing through several reveals. `clock.tick` is the only thing that moves it. */
const clock = mock.timers;
clock.enable({ apis: ["setInterval", "Date"] });

const theme = { fg: (_role: string, text: string) => text, bg: (_role: string, text: string) => text, bold: (text: string) => text };
const questions: QuestionDef[] = [
	{ question: "Which release boundary?", label: "Boundary", mode: "single-select",
		options: [{ label: "Keep it local", value: "local" }, { label: "Send it to the studio", value: "studio" }] },
	{ question: "What should the notes say?", label: "Notes", mode: "text", options: [] },
];

/** The frame with a still or moving box edge, driven one tick at a time. */
function mount(options: any = {}, rows = 40) {
	let paints = 0;
	const tui: any = { terminal: { rows }, requestRender() { paints++; }, scrollBy() {} };
	const form = new TabbedQuestions(questions, questionViewport(tui), theme, getKeybindings(), () => {});
	const shell = frameQuestion(form, theme, tui, options);
	shell.focused = true;
	const view = (width = 80) => shell.render(width).map((row: string) => stripVTControlCharacters(row));
	return { shell, form, view, height: (width = 80) => view(width).length, text: (width = 80) => view(width).join("\n"),
		paints: () => paints };
}

/** A host repaints between ticks; a reveal lands on the render that reaches its target. */
function advance(h: ReturnType<typeof mount>, ticks = 30) {
	const heights = [h.height()];
	for (let tick = 0; tick < ticks; tick++) { clock.tick(16); heights.push(h.height()); }
	return heights;
}

function click(shell: any, text: string, width = 80) {
	const rows = shell.render(width).map((row: string) => stripVTControlCharacters(row));
	const y = rows.findIndex((row: string) => row.includes(text));
	assert.ok(y >= 0, `no row contains ${text.trim()}`);
	return shell.handleMouse({ type: "click", button: "left", x: rows[y].indexOf(text), y, width, height: rows.length,
		screenX: rows[y].indexOf(text), screenY: y, shift: false, alt: false, ctrl: false });
}

test("the reveal eases between two heights and lands on them exactly", () => {
	assert.equal(revealRows(20, 3, 0), 20, "a reveal starts where the box is");
	assert.equal(revealRows(20, 3, REVEAL_MS), 3, "and ends on the summary");
	assert.equal(revealRows(3, 20, REVEAL_MS), 20, "expansion lands on the whole panel");
	assert.equal(revealRows(20, 3, 4, 0), 3, "no duration means no transition");
	let last = 20;
	for (let elapsed = 0; elapsed <= REVEAL_MS; elapsed += 4) {
		const rows = revealRows(20, 3, elapsed);
		assert.ok(rows <= last && rows >= 3, `${elapsed}ms: ${rows} continues down from ${last}`);
		last = rows;
	}
	assert.ok(revealRows(20, 3, 20) < 20, "the box moves before the end, not only at it");
	assert.ok(revealRows(20, 3, 20) > 3, "and it is still moving, not already landed");
});

test("collapsing eases the box edge down to the summary instead of jumping", () => {
	const h = mount({ motion: "work" });
	const open = h.height();
	assert.ok(open > 6, "the panel starts open");
	assert.match(h.text(), /Collapse/);
	click(h.shell, "Collapse");
	const heights = advance(h);
	assert.ok(heights[1]! < open, "the first frame after the click is already shorter");
	assert.ok(heights.some(height => height > 3 && height < open), `an intermediate box is drawn: ${heights.join(",")}`);
	for (let index = 1; index < heights.length; index++) assert.ok(heights[index]! <= heights[index - 1]!, "the edge only descends");
	assert.equal(heights.at(-1), 3, "the surface settles on the summary box");
	assert.match(h.text(), /Expand/);
	assert.doesNotMatch(h.text(), /Collapse/);
	h.shell.dispose();
});

test("expanding grows the same edge back to the whole panel", () => {
	const h = mount({ motion: "work" });
	const open = h.height();
	click(h.shell, "Collapse");
	assert.equal(advance(h).at(-1), 3, "collapsed first");
	click(h.shell, "Expand");
	const heights = advance(h);
	assert.ok(heights.some(height => height > 3 && height < open), `an intermediate box is drawn: ${heights.join(",")}`);
	for (let index = 1; index < heights.length; index++) assert.ok(heights[index]! >= heights[index - 1]!, "the edge only rises");
	assert.equal(heights.at(-1), open, "the panel comes back whole");
	assert.match(h.text(), /Collapse/);
	h.shell.dispose();
});

test("motion off settles at once", () => {
	const still = mount({ motion: "off" });
	click(still.shell, "Collapse");
	assert.equal(still.height(), 3, "a still surface is collapsed on the click, not after it");
	assert.match(still.text(), /Expand/);
	still.shell.dispose();
});

test("a host-owned collapse lands on the summary only after the edge reaches it", () => {
	let collapses = 0;
	const h = mount({ motion: "work", onCollapse: () => collapses++ });
	click(h.shell, "Collapse");
	advance(h, 2);
	assert.equal(collapses, 0, "the host keeps the sheet until the box has moved");
	assert.ok(h.height() > 3, "the box is still open while it shrinks");
	for (let tick = 0; tick < 30 && !collapses; tick++) { clock.tick(16); h.height(); }
	assert.equal(collapses, 1, "the host is asked to show its summary once the box has landed");
	h.shell.dispose();
});

test("opening a handed-over surface grows it from the summary the host just left", () => {
	const h = mount({ motion: "work", startCollapsed: true, expandOnMount: true });
	assert.equal(h.height(), 3, "the first frame is the summary the rail was showing");
	assert.match(h.text(), /Expand/);
	const heights = advance(h);
	assert.ok(heights.some(height => height > 3), "the panel grows open");
	assert.ok(heights.at(-1)! > 6, "and lands on the whole panel");
	assert.match(h.text(), /Collapse/);
	h.shell.dispose();
});

test("a key lands a moving box instead of acting on a half-drawn frame", () => {
	const h = mount({ motion: "work" });
	click(h.shell, "Collapse");
	clock.tick(16);
	assert.ok(h.height() > 3, "the box is mid-slide");
	h.shell.handleInput("\x1b");
	assert.equal(h.height(), 3, "the key settles the surface where it was going");
	h.shell.dispose();
});

test("disposing stops a reveal instead of leaving it to paint", () => {
	const h = mount({ motion: "work" });
	click(h.shell, "Collapse");
	advance(h, 2);
	h.shell.dispose();
	const painted = h.paints();
	for (let tick = 0; tick < 20; tick++) clock.tick(16);
	assert.equal(h.paints(), painted, "no frame is requested after disposal");
});

/** One pointer event on the frame, in the frame's own coordinates. */
function pointer(shell: any, type: "press" | "click", x: number, y: number, width = 80, height = 20) {
	return shell.handleMouse({ type, button: "left", x, y, width, height, screenX: x, screenY: y,
		shift: false, alt: false, ctrl: false, wheelDelta: 0 });
}

test("the whole title row folds the panel, so the label does not have to be hit to the cell", () => {
	const h = mount({ motion: "off" });
	const open = h.height();
	const rows = h.view();
	const titleAt = rows[0]!.indexOf("Questions");
	assert.ok(titleAt > 0, "the title is on the top row");
	pointer(h.shell, "click", titleAt, 0);
	assert.equal(h.height(), 3, "a click on the title folds the panel");
	assert.match(h.text(), /Expand/);
	h.shell.dispose();

	const content = mount({ motion: "off" });
	const panel = content.height();
	const wrong = content.view().findIndex((row: string, index: number) => index > 0 && /○ 1\./.test(row));
	assert.ok(wrong > 0, "the panel has content rows below the title");
	pointer(content.shell, "click", 20, wrong);
	assert.equal(content.height(), panel, "a content click does not fold the panel");
	assert.match(content.text(), /Collapse/, "the panel is still open");
	content.shell.dispose();
});

test("a gesture that began on the panel cannot open the summary it just revealed", () => {
	const h = mount({ motion: "work" });
	assert.ok(h.height() > 3, "the host draws the panel before anyone clicks it");
	// The press that lands the fold begins on the panel; its release must not open the summary.
	pointer(h.shell, "press", 10, 0);
	pointer(h.shell, "click", 10, 0);
	advance(h);
	assert.equal(h.height(), 3, "the panel folded");
	pointer(h.shell, "press", 10, 0); // still pointing at the title row it used to have
	clock.tick(16); h.height();
	assert.equal(h.height(), 3, "the surface stays folded under a gesture that began on the panel");
	// A deliberate press on the summary itself opens it.
	pointer(h.shell, "press", 10, 1);
	pointer(h.shell, "click", 10, 1);
	advance(h);
	assert.ok(h.height() > 3, "a press on the summary opens the panel");
	h.shell.dispose();
});
