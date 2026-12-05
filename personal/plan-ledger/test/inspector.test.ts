import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { visibleWidth } from "../text.ts";
import { appendEntry, createDoc, deriveState, parseDoc } from "../ledger.ts";
import { InspectorPanel, notesFrom, statusWord, type InspectorInput } from "../inspector.ts";
import type { PlanView } from "../presentation.ts";

const NOW = "2025-11-30T13:10:00.000Z";
const GOAL = "Rotate refresh tokens behind a frozen clock so a session survives a provider outage.";

const fits = (rows: string[], width: number): void => {
	for (const row of rows) {
		assert.ok(visibleWidth(row) <= width, `row is ${visibleWidth(row)} cells, expected <= ${width}: ${JSON.stringify(row)}`);
	}
};

function fixture(): InspectorInput {
	let md = createDoc({
		title: "Auth token refresh",
		goal: GOAL,
		doneWhen: ["node --test test/auth.test.ts → 0 fail"],
		steps: [
			{ title: "Add clock injection", files: "src/auth.ts", verify: "node --test test/auth.test.ts" },
			{ title: "Wire the dock contract", files: "dock.ts", verify: "node --test test/dock.test.ts" },
			{ title: "Needs the staging API key", files: "—", verify: "manual" },
		],
		now: NOW,
	});
	md = appendEntry(md, { kind: "T", author: "implement", verb: "start", refs: ["S1"], now: NOW }).doc;
	md = appendEntry(md, {
		kind: "T",
		author: "implement",
		verb: "done",
		refs: ["S1"],
		body: "**Evidence:** `node --test test/auth.test.ts` → 9 passed",
		now: NOW,
	}).doc;
	md = appendEntry(md, { kind: "T", author: "implement", verb: "blocked", refs: ["S3"], body: "needs the staging key", now: NOW }).doc;
	md = appendEntry(md, {
		kind: "N",
		author: "user",
		verb: "review-note",
		refs: ["S2"],
		body: "**Review note:** tighten the retry budget",
		now: NOW,
	}).doc;
	const parsed = parseDoc(md);
	const view: PlanView = {
		title: parsed.title,
		slug: parsed.meta.slug,
		status: parsed.meta.status,
		state: deriveState(md),
		goal: parsed.goal,
		doneWhen: parsed.doneWhen,
	};
	return { view, entries: parsed.entries, notes: notesFrom(parsed.entries), height: 30 };
}

function mount(input = fixture()): { panel: InspectorPanel; closed: () => boolean } {
	let closed = false;
	const panel = new InspectorPanel(input, () => {
		closed = true;
	});
	return { panel, closed: () => closed };
}

describe("inspector", () => {
	test("renders a closed frame that fits at 120/96/60/40", () => {
		for (const width of [120, 96, 60, 40]) {
			const rows = mount().panel.render(width);
			fits(rows, width);
			assert.equal(rows[0][0], " ", `left rail at ${width}`);
			assert.ok(rows[0].trimStart().startsWith("┏"), `top rail at ${width}`);
			assert.ok(rows[rows.length - 1].trimStart().startsWith("┗"), `bottom rail at ${width}`);
		}
	});

	test("two panes at 120, one at 60", () => {
		const wide = mount().panel.render(120).join("\n");
		assert.match(wide, /Steps|Add clock injection/);
		assert.match(wide, /│/);
		assert.match(wide, /Status\s+Done/);

		const narrow = mount().panel.render(60).join("\n");
		assert.ok(!narrow.includes("│"), "no pane split on a narrow terminal");
		assert.match(narrow, /Add clock injection/);
		assert.match(narrow, /Status/);
	});

	test("the detail pane carries verify, evidence, reason and notes", () => {
		const { panel } = mount();
		const text = panel.render(120).join("\n");
		assert.match(text, /Verify\s+node --test test\/auth\.test\.ts/);
		assert.match(text, /Evidence\s+`node --test test\/auth\.test\.ts` → 9 passed/);
		assert.match(text, /Ledger · 2 entries/);
	});

	test("moves the selection and follows it in the detail pane", () => {
		const { panel } = mount();
		panel.handleInput("\x1b[B");
		assert.equal(panel.selected()?.step.id, "S2");
		assert.match(panel.render(120).join("\n"), /S2 · Wire the dock contract/);
		panel.handleInput("j");
		assert.equal(panel.selected()?.step.id, "S3");
		assert.match(panel.render(120).join("\n"), /Reason\s+needs the staging key/);
	});

	test("search filters by id, title and files, and esc clears before closing", () => {
		const { panel, closed } = mount();
		panel.handleInput("/");
		assert.equal(panel.isSearching, true);
		for (const ch of "dock") panel.handleInput(ch);
		assert.deepEqual(panel.steps().map((step) => step.step.id), ["S2"]);
		panel.handleInput("\x1b");
		assert.equal(panel.filter, "");
		assert.equal(panel.steps().length, 3);
		assert.equal(closed(), false, "the first esc only clears the filter");
		panel.handleInput("\x1b");
		assert.equal(closed(), true);
	});

	test("enter expands a step's ledger history", () => {
		const { panel } = mount();
		const collapsed = panel.render(120).join("\n");
		assert.match(collapsed, /Ledger · 2 entries/);
		panel.handleInput("\r");
		const expanded = panel.render(120).join("\n");
		assert.match(expanded, /T1 · start/);
		assert.match(expanded, /T2 · done/);
	});

	test("tab switches the focused pane without changing the step", () => {
		const { panel } = mount();
		panel.handleInput("\t");
		panel.handleInput("\x1b[6~");
		assert.equal(panel.selected()?.step.id, "S1");
	});

	test("? shows the key map", () => {
		const { panel } = mount();
		panel.handleInput("?");
		assert.match(panel.render(100).join("\n"), /Keys/);
		panel.handleInput("\x1b");
		assert.match(panel.render(100).join("\n"), /Add clock injection/);
	});

	test("an empty plan says so instead of drawing blank panes", () => {
		const input = fixture();
		input.view = { ...input.view, state: { steps: [], counts: { pending: 0, active: 0, done: 0, blocked: 0, superseded: 0 }, lastEntryId: null } };
		assert.match(mount(input).panel.render(100).join("\n"), /No steps match|No steps/);
	});
});

describe("inspector helpers", () => {
	test("notes come from review-note ledger entries", () => {
		const { notes } = fixture();
		assert.deepEqual(notes, [{ stepId: "S2", body: "tighten the retry budget" }]);
	});

	test("status words are sentence case", () => {
		assert.equal(statusWord("active"), "In progress");
		assert.equal(statusWord("pending"), "Not started");
		assert.equal(statusWord("blocked"), "Blocked");
		assert.equal(statusWord("done"), "Done");
		assert.equal(statusWord("superseded"), "Dropped");
	});
});
