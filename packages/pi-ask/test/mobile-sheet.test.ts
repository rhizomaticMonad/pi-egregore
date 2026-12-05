import assert from "node:assert/strict";
import { test } from "node:test";
import { TuiMainScreen, getKeybindings } from "@earendil-works/pi-tui";
import { stripVTControlCharacters } from "node:util";
import { TabbedQuestions } from "../extensions/ask-user-question/batch-ui.ts";
import { frameQuestion, questionHeight, questionViewport } from "../extensions/ask-user-question/question-surface.ts";
import { askMultiChoice, askSingleChoice } from "../extensions/ask-user-question/standalone-ui.ts";
import { sanitizeDisplayText } from "../extensions/ask-user-question/tui-primitives.ts";
import type { QuestionDef } from "../extensions/ask-user-question/domain.ts";

/** One phone: 48x22 with the keyboard down, ~48x10 with it up (Rex iOS requests 48x22). */
const theme = { fg(_role: string, text: string) { return text; }, bg(_role: string, text: string) { return text; }, bold(text: string) { return text; } };

const question: QuestionDef = {
	question: "Does the claim as stated need the supporting grounds?",
	label: "Claim",
	mode: "single-select",
	details: "A reviewer asked whether the stated claim as written can stand without the supporting grounds attached to it. The claim bounds what this release may do; the grounds record why that boundary is the right one, and the reviewer read both before answering.",
	options: [
		{ label: "Claim plus grounds", value: "with-grounds", description: "Keep the boundary and the reasoning that produced it." },
		{ label: "Claim only", value: "claim-only", description: "Carry the boundary on its own." },
		{ label: "Claim plus the next question it opens", value: "with-next", description: "Carry the boundary and the question it makes askable." },
	],
};

const plain = (rows: string[]) => rows.map(row => sanitizeDisplayText(stripVTControlCharacters(row)));

function batch(rows: number, questions: QuestionDef[], options: any = {}) {
	const results: any[] = [];
	const tui = { terminal: { rows }, requestRender() {} };
	const form = new TabbedQuestions(questions, questionViewport(tui), theme, getKeybindings(), value => results.push(value), process.cwd(), undefined, true, options);
	const shell = frameQuestion(form, theme, tui, { motion: "off" });
	shell.focused = true;
	return { form, shell, results, render: (width = 48) => plain(shell.render(width)) };
}

/** A click on the frame's own rendered cell, the way the host delivers a tap. */
function tap(shell: any, rows: string[], text: string, width = 48) {
	const y = rows.findIndex(row => row.includes(text));
	assert.ok(y >= 0, `no row shows ${text}: ${JSON.stringify(rows)}`);
	return shell.handleMouse({ type: "click", button: "left", x: 5, y, width, height: rows.length, screenX: 5, screenY: y, shift: false, alt: false, ctrl: false });
}

/** Page the sheet the way a thumb does, until the row asked for arrives. */
function readUntil(shell: any, text: string, width = 48) {
	let rows = plain(shell.render(width));
	for (let page = 0; page < 20 && !rows.some(row => row.includes(text)); page++) {
		assert.ok(tap(shell, rows, "tap/PgDn"), `a counted marker stays reachable on page ${page}`);
		rows = plain(shell.render(width));
	}
	assert.ok(rows.some(row => row.includes(text)), `${text} becomes reachable by paging`);
	return rows;
}

function openConsult(rows: number, make: (panel: any) => void, ask: (ctx: any) => Promise<any>) {
	let panel: any;
	const tui = { terminal: { rows }, requestRender() {} };
	const ctx: any = { cwd: process.cwd(), ui: { custom(create: any) {
		return new Promise(resolve => {
			panel = create(tui, theme, getKeybindings(), resolve);
			panel.focused = true;
			make(panel);
		});
	} } };
	const result = ask(ctx);
	return { panel, result };
}

test("a keyboard-shrunk phone sheet pages to its choices and answers by tapping one", () => {
	const { shell, results, render } = batch(10, [question], { quick: true });
	const first = render();
	assert.ok(first.length <= questionHeight({ terminal: { rows: 10 } } as any), "the sheet fits the screen");
	assert.match(first.join("\n"), /Does the claim as stated/, "the question opens the sheet");
	assert.match(first.join("\n"), /↓ \d+ more · tap\/PgDn/, "hidden rows are counted and the gesture is named");
	const rows = readUntil(shell, "1. Claim plus grounds");
	assert.match(rows.join("\n"), /→ ○ 1\. Claim plus grounds/);
	tap(shell, rows, "1. Claim plus grounds");
	assert.equal(results.length, 1, "a tap answers without Enter");
	assert.equal(results[0][0].answer.value, "with-grounds");
});

test("only the host's left button answers; another button is not a tap", () => {
	const { shell, results, render } = batch(10, [question], { quick: true });
	const rows = readUntil(shell, "1. Claim plus grounds");
	const y = rows.findIndex(row => row.includes("1. Claim plus grounds"));
	// pi-tui names buttons as strings; a right-click is a context gesture, not a choice.
	shell.handleMouse({ type: "click", button: "right", x: 5, y, width: 48, height: rows.length, screenX: 5, screenY: y, shift: false, alt: false, ctrl: false });
	assert.equal(results.length, 0, "a right click does not answer");
	assert.match(render().join("\n"), /1\. Claim plus grounds/, "the sheet stays open");
});

test("a wheel over the phone sheet scrolls the same document the markers page", () => {
	const { shell, render } = batch(10, [question]);
	const before = render().join("\n");
	shell.handleMouse({ type: "wheel", wheelDelta: 2, x: 20, y: 4, width: 48, height: 10 });
	const after = render().join("\n");
	assert.notEqual(after, before, "the wheel moves the sheet");
	assert.match(after, /↑ \d+ more · tap\/PgUp/, "the hidden rows above are counted");
});

test("the roomy split scrolls its clipped question on a marker tap", () => {
	const { shell, render } = batch(22, [question]);
	const before = render();
	assert.match(before.join("\n"), /more lines · Alt\+↓/, "the question names its clipped rows");
	assert.ok(tap(shell, before, "more lines · Alt+↓"), "the marker takes the tap");
	const after = render();
	assert.notDeepEqual(after, before, "the question scrolls");
	assert.match(after.join("\n"), /↑ \d+ more lines · Alt\+↑/, "the rows above the window are counted");
	assert.match(after.join("\n"), /before answering|claim bounds what this release may do/, "the hidden detail arrives");
	assert.ok(after.some(row => row.includes("1. Claim plus grounds")), "the choices stay put");
});

test("a roomy terminal keeps the whole sheet and offers no scroll marker", () => {
	const { render } = batch(40, [question]);
	const rows = render(132);
	assert.equal(rows.filter(row => row.includes("Claim plus grounds") || row.includes("Claim only") || row.includes("next question it opens")).length, 3, "every choice is named");
	assert.doesNotMatch(rows.join("\n"), /more · tap/, "nothing is clipped, so nothing pages");
});

test("a phone consult pages to its choices and answers by tapping one", async () => {
	let panel: any;
	const opened = openConsult(10, (current) => { panel = current; }, (ctx) =>
		askSingleChoice(ctx, question.question, question.details, question.options));
	const first = plain(panel.render(48));
	assert.match(first.join("\n"), /tap\/PgDn/, "the consult names the paging gesture");
	const rows = readUntil(panel, "1. Claim plus grounds");
	tap(panel, rows, "1. Claim plus grounds");
	const value: any = await opened.result;
	assert.equal(value.answer.value, "with-grounds", "a tapped answer is the answer");
});

test("a tapped multi-choice row toggles instead of submitting", async () => {
	let panel: any;
	const opened = openConsult(10, (current) => { panel = current; }, (ctx) =>
		askMultiChoice(ctx, question.question, question.details, question.options));
	/** The selection header sits above the choice window, so read it after paging back. */
	const header = (text: string) => {
		let rows = plain(panel.render(48));
		for (let page = 0; page < 3 && !rows.some(row => row.includes(text)); page++) {
			tap(panel, rows, "tap/PgUp");
			rows = plain(panel.render(48));
		}
		return rows;
	};
	let rows = readUntil(panel, "1. Claim plus grounds");
	tap(panel, rows, "1. Claim plus grounds");
	assert.match(header("1 selected").join("\n"), /1 selected/, "the tap checks the choice");
	rows = readUntil(panel, "1. Claim plus grounds");
	tap(panel, rows, "1. Claim plus grounds");
	assert.match(header("Select options below").join("\n"), /Select options below/, "a second tap clears it");
	panel.handleInput("\x1b");
	assert.equal(await opened.result, null, "toggling never submits on its own");
});

test("a phone consult wheel moves the sheet", () => {
	const opened = openConsult(10, () => {}, (ctx) =>
		askSingleChoice(ctx, question.question, question.details, question.options));
	const before = plain(opened.panel.render(48)).join("\n");
	opened.panel.handleMouse({ type: "wheel", wheelDelta: 2, x: 20, y: 4, width: 48, height: 10 });
	assert.notEqual(plain(opened.panel.render(48)).join("\n"), before, "the wheel scrolls the consult sheet");
	opened.panel.handleInput("\x1b");
});

test("the real Pi screen writes the phone sheet and its counted marker", () => {
	const writes: string[] = [];
	const terminal: any = { columns: 48, rows: 10, kittyProtocolActive: false,
		start() {}, stop() {}, async drainInput() {}, write(data: string) { writes.push(data); },
		moveBy() {}, hideCursor() {}, showCursor() {}, clearLine() {}, clearFromCursor() {}, clearScreen() {}, setTitle() {}, setProgress() {} };
	const tui = new TuiMainScreen(terminal, false);
	const form = new TabbedQuestions([question], tui, theme, getKeybindings(), () => {});
	const shell = frameQuestion(form, theme, tui);
	try {
		tui.addChild(shell);
		tui.setFocus(shell);
		tui.start();
		void shell.render(48);
		writes.length = 0;
		tui.renderNow(true);
		const written = plain([stripVTControlCharacters(writes.join(""))]).join("\n");
		assert.match(written, /Does the claim as stated/, "the question reaches the real screen");
		assert.match(written, /↓ \d+ more · tap\/PgDn/, "the hidden rows are counted on the real screen");
		assert.match(written, /\+ Note/, "the pinned note action stays on screen");
	} finally { tui.stop(); }
});

test("phone-sized sheets never draw past their region", () => {
	for (const [width, rows] of [[48, 10], [48, 12], [101, 10], [48, 22]] as const) {
		const { shell, render } = batch(rows, [question]);
		assert.ok(render(width).length <= questionHeight({ terminal: { rows } } as any), `${width}x${rows}: the batch sheet fits`);
		let panel: any;
		openConsult(rows, (current) => { panel = current; }, (ctx) =>
			askSingleChoice(ctx, question.question, question.details, question.options));
		assert.ok(plain(panel.render(width)).length <= questionHeight({ terminal: { rows } } as any), `${width}x${rows}: the consult sheet fits`);
		panel.handleInput("\x1b");
	}
});
