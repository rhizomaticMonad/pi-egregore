import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { visibleWidth } from "../text.ts";
import { appendEntry, createDoc, deriveState } from "../ledger.ts";
import { actionBar } from "../keys.ts";
import { ChoiceDialog, ConfirmDialog, ReviewPanel, askChoice, askConfirm, askText, canFrame, nextHandoff, type ReviewDecision, type ReviewState, type UiHost } from "../panel.ts";
import type { PlanView } from "../presentation.ts";

const NOW = "2025-11-30T13:10:00.000Z";
const GOAL = "Rotate refresh tokens behind a frozen clock so a session survives a provider outage.";

const fits = (rows: string[], width: number): void => {
	for (const row of rows) {
		assert.ok(visibleWidth(row) <= width, `row is ${visibleWidth(row)} cells, expected <= ${width}: ${JSON.stringify(row)}`);
	}
};

function planView(): PlanView {
	let md = createDoc({
		title: "Auth token refresh",
		goal: GOAL,
		doneWhen: ["node --test test/auth.test.ts → 0 fail"],
		steps: [
			{ title: "Add clock injection", files: "src/auth.ts", verify: "node --test test/auth.test.ts" },
			{ title: "Cover Retry-After", files: "src/auth.ts", verify: "node --test test/http.test.ts" },
			{ title: "Needs the staging key", files: "—", verify: "manual" },
		],
		now: NOW,
	});
	md = appendEntry(md, { kind: "T", author: "implement", verb: "blocked", refs: ["S3"], body: "needs the staging key", now: NOW }).doc;
	return {
		title: "Auth token refresh",
		slug: "auth-token-refresh",
		status: "draft",
		state: deriveState(md),
		goal: GOAL,
		doneWhen: ["node --test test/auth.test.ts → 0 fail"],
	};
}

function reviewState(overrides: Partial<ReviewState> = {}): ReviewState {
	return {
		view: planView(),
		handoff: "here",
		notes: [],
		selectedStep: "S1",
		issues: [],
		allowFresh: true,
		height: 30,
		...overrides,
	};
}

function panel(state = reviewState()): { panel: ReviewPanel; decisions: ReviewDecision[] } {
	const decisions: ReviewDecision[] = [];
	const panel = new ReviewPanel(state, (decision) => decisions.push(decision));
	return { panel, decisions };
}

describe("review panel", () => {
	test("renders a closed frame that fits every width", () => {
		for (const width of [120, 80, 40, 20]) {
			const { panel: view } = panel();
			const rows = view.render(width);
			fits(rows, width);
			if (width >= 20) {
				assert.equal(rows[0][0], " ", `left rail at ${width}`);
				assert.ok(rows[0].trimStart().startsWith("┏"), `top rail at ${width}`);
				assert.ok(rows[rows.length - 1].trimStart().startsWith("┗"), `bottom rail at ${width}`);
			}
		}
	});

	test("shows the plan, not just its title", () => {
		const text = panel().panel.render(80).join("\n");
		assert.match(text, /Goal/);
		assert.match(text, /Done when/);
		assert.match(text, /Steps/);
		assert.match(text, /Add clock injection/);
		assert.match(text, /Handoff/);
		assert.match(text, /Model/);
		assert.match(text, /↵ approve/);
	});

	test("handoff cycles in place and skips fresh when unavailable", () => {
		const state = reviewState();
		const { panel: view, decisions } = panel(state);
		view.handleInput("h");
		assert.equal(state.handoff, "compact");
		view.handleInput("H");
		assert.equal(state.handoff, "fresh");
		view.handleInput("h");
		assert.equal(state.handoff, "here");
		assert.equal(decisions.length, 0, "cycling handoff must not close the panel");

		const noFresh = reviewState({ allowFresh: false });
		const second = new ReviewPanel(noFresh, () => {});
		second.handleInput("h");
		assert.equal(noFresh.handoff, "compact");
		second.handleInput("h");
		assert.equal(noFresh.handoff, "here");
	});

	test("moves the selected step with arrows and j/k", () => {
		const state = reviewState();
		const { panel: view } = panel(state);
		view.handleInput("\x1b[B");
		assert.equal(state.selectedStep, "S2");
		view.handleInput("j");
		assert.equal(state.selectedStep, "S3");
		view.handleInput("\x1b[A");
		assert.equal(state.selectedStep, "S2");
		view.handleInput("k");
		assert.equal(state.selectedStep, "S1");
	});

	test("approve carries the current handoff and model", () => {
		const state = reviewState({ handoff: "compact", model: "openai/gpt-6.2-sol" });
		const { panel: view, decisions } = panel(state);
		view.handleInput("\r");
		assert.deepEqual(decisions[0], { action: "approve", handoff: "compact", model: "openai/gpt-6.2-sol" });
	});

	test("blocking issues keep approve disabled but leave the panel open", () => {
		const state = reviewState({ issues: ["S3 has no verification"] });
		const { panel: view, decisions } = panel(state);
		view.handleInput("\r");
		assert.equal(decisions.length, 0);
		const text = view.render(80).join("\n");
		assert.match(text, /× S3 has no verification/);
	});

	test("esc cancels; X asks to abandon; M/A/E/R emit their actions", () => {
		const { panel: view, decisions } = panel();
		view.handleInput("m");
		view.handleInput("a");
		view.handleInput("e");
		view.handleInput("r");
		view.handleInput("x");
		view.handleInput("\x1b");
		assert.deepEqual(
			decisions.map((decision) => decision.action),
			["model", "note", "edit", "refine", "abandon", "cancel"],
		);
		assert.deepEqual((decisions[1] as { action: "note"; stepId: string }).stepId, "S1");
	});

	test("? opens a help screen instead of acting on letters", () => {
		const { panel: view, decisions } = panel();
		view.handleInput("?");
		assert.match(view.render(80).join("\n"), /Keys/);
		view.handleInput("m");
		assert.equal(decisions.length, 0, "letters are inert while help is open");
		view.handleInput("\x1b");
		assert.equal(decisions.length, 0, "esc closes help, a second esc cancels");
		view.handleInput("\x1b");
		assert.equal(decisions[0]?.action, "cancel");
	});
});

describe("choice list (D3)", () => {
	test("marks current and recommended in the row, never in the label", () => {
		const dialog = new ChoiceDialog("Plan model", [
			{ label: "anthropic/claude-opus-4-5", marker: "recommended" },
			{ label: "openai/gpt-6.2-sol", marker: "current" },
			{ label: "Keep the session model" },
		], () => {});
		const rows = dialog.render(60);
		assert.match(rows.join("\n"), /● anthropic\/claude-opus-4-5\s+recommended/);
		assert.match(rows.join("\n"), /◆ openai\/gpt-6\.2-sol\s+current/);
		assert.ok(!rows.join("\n").includes("(recommended)"));
		fits(rows, 60);
	});

	test("moves, picks by number, and cancels", () => {
		const decided: Array<string | undefined> = [];
		const dialog = new ChoiceDialog("Pick", [{ label: "a" }, { label: "b" }, { label: "c" }], (value) => decided.push(value));
		dialog.handleInput("\x1b[B");
		dialog.handleInput("\r");
		assert.deepEqual(decided, ["b"]);

		const numeric: Array<string | undefined> = [];
		const second = new ChoiceDialog("Pick", [{ label: "a" }, { label: "b" }], (value) => numeric.push(value));
		second.handleInput("2");
		assert.deepEqual(numeric, ["b"]);

		const cancelled: Array<string | undefined> = [];
		const third = new ChoiceDialog("Pick", [{ label: "a" }], (value) => cancelled.push(value));
		third.handleInput("\x1b");
		assert.deepEqual(cancelled, [undefined]);
	});

	test("the confirm dialog is yes on enter or y, no on escape or n", () => {
		const answers: boolean[] = [];
		const dialog = new ConfirmDialog("Abandon?", "It stays on disk.", (value) => answers.push(value));
		dialog.handleInput("y");
		dialog.handleInput("n");
		dialog.handleInput("\r");
		dialog.handleInput("\x1b");
		assert.deepEqual(answers, [true, false, true, false]);
	});
});

function fakeHost(mode: string): { host: UiHost; calls: string[] } {
	const calls: string[] = [];
	const host = {
		mode,
		hasUI: true,
		ui: {
			select: async (_title: string, options: string[]) => {
				calls.push("select");
				return options[0];
			},
			confirm: async () => {
				calls.push("confirm");
				return true;
			},
			input: async () => {
				calls.push("input");
				return "typed";
			},
			custom: async <T>(factory: (tui: never, theme: never, kb: unknown, done: (value: T) => void) => { render(width: number): string[] }, _options?: unknown): Promise<T> => {
				calls.push("custom");
				let result: T | undefined;
				const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text };
				const component = factory({ terminal: { rows: 40 }, requestRender: () => {} } as never, theme as never, {}, (value: T) => {
					result = value;
				});
				component.render(80);
				return result as T;
			},
		},
	};
	return { host: host as unknown as UiHost, calls };
}

describe("framed dialogs are the only TUI option list (D3)", () => {
	test("TUI routes every choice through ctx.ui.custom", async () => {
		const { host, calls } = fakeHost("tui");
		await askChoice(host, "Pick", [{ label: "a" }, { label: "b" }]);
		assert.ok(calls.includes("custom"));
		assert.ok(!calls.includes("select"), "TUI must never call ctx.ui.select");
	});

	test("non-TUI hosts keep the native protocol", async () => {
		for (const mode of ["rpc", "print", "json"]) {
			const { host, calls } = fakeHost(mode);
			const picked = await askChoice(host, "Pick", [{ label: "a" }, { label: "b" }]);
			assert.equal(picked, "a");
			assert.deepEqual(calls, ["select"]);
			await askText(host, "Name");
			assert.ok(calls.includes("input"));
			await askConfirm(host, "Sure?");
			assert.ok(calls.includes("confirm"));
		}
	});

	test("canFrame is the single gate", () => {
		assert.equal(canFrame(fakeHost("tui").host), true);
		assert.equal(canFrame(fakeHost("rpc").host), false);
		assert.equal(canFrame({ mode: "tui", ui: {} }), false, "no custom component support means native dialogs");
	});
});

describe("key helpers", () => {
	test("action bar trims from the end and collapses when tiny", () => {
		assert.equal(actionBar(["a", "b", "c"], 100), "a · b · c");
		assert.equal(actionBar(["a", "b", "c"], 5), "? help");
		assert.equal(actionBar(["aaa", "bbb", "ccc"], 8), "? help");
		assert.equal(actionBar(["aaaaa", "bbbbb", "ccccc"], 16), "aaaaa · bbbbb");
		assert.equal(actionBar(["a"], 10), "? help");
	});

	test("nextHandoff cycles within the allowed set", () => {
		assert.equal(nextHandoff("here", true), "compact");
		assert.equal(nextHandoff("compact", true), "fresh");
		assert.equal(nextHandoff("fresh", true), "here");
		assert.equal(nextHandoff("here", false), "compact");
		assert.equal(nextHandoff("compact", false), "here");
	});
});
