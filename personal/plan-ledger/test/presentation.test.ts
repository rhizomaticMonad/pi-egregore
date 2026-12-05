import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { visibleWidth } from "../text.ts";
import { appendEntry, createDoc, createShell, deriveState, type PlanStatus } from "../ledger.ts";
import {
	PLAN_MARKS,
	choiceRows,
	dockSnapshot,
	executionCard,
	planFrame,
	progressText,
	reviewSections,
	statusLine,
	toolRow,
	waitingStatusLine,
	wrapText,
	type PlanView,
} from "../presentation.ts";

const NOW = "2025-11-30T13:10:00.000Z";
const GOAL = "Rotate refresh tokens behind a frozen clock so a session survives a provider outage.";

const fits = (rows: string[], width: number): void => {
	for (const row of rows) {
		assert.ok(visibleWidth(row) <= width, `row is ${visibleWidth(row)} cells, expected <= ${width}: ${JSON.stringify(row)}`);
	}
};

function planDoc(): string {
	let md = createDoc({
		title: "Auth token refresh",
		goal: GOAL,
		doneWhen: ["node --test test/auth.test.ts → 0 fail", "a forced 401 recovers without a re-login"],
		steps: [
			{ title: "Add clock injection", files: "src/auth.ts", verify: "node --test test/auth.test.ts" },
			{ title: "Cover Retry-After", files: "src/auth.ts", verify: "node --test test/http.test.ts" },
			{ title: "Wire the dock contract", files: "dock.ts", verify: "node --test test/dock.test.ts" },
			{ title: "Renderer tests", files: "test/app.test.ts", verify: "node --test test/app.test.ts" },
			{ title: "Needs the staging API key", files: "—", verify: "manual" },
		],
		planModel: "anthropic/claude-opus-4-5:high",
		implementModel: "openai/gpt-6.2-sol:medium",
		now: NOW,
	});
	md = appendEntry(md, { kind: "T", author: "implement", verb: "done", refs: ["S1"], body: "**Evidence:** 9 passed", now: NOW }).doc;
	md = appendEntry(md, { kind: "T", author: "implement", verb: "start", refs: ["S3"], now: NOW }).doc;
	md = appendEntry(md, { kind: "T", author: "implement", verb: "blocked", refs: ["S5"], body: "needs the staging key", now: NOW }).doc;
	return md;
}

function view(md = planDoc(), status: PlanStatus = "approved"): PlanView {
	return {
		title: "Auth token refresh",
		slug: "auth-token-refresh",
		status,
		state: deriveState(md),
		goal: GOAL,
		doneWhen: ["node --test test/auth.test.ts → 0 fail", "a forced 401 recovers without a re-login"],
	};
}

describe("status line", () => {
	test("names the phase with one glyph vocabulary", () => {
		const v = view();
		assert.match(statusLine(v, "plan"), /^◆ plan · Auth token refresh · 1\/5/);
		assert.match(statusLine(v, "review"), /◆ review · Auth token refresh · 1\/5/);
		assert.match(statusLine(v, "execute"), /◆ exec · Auth token refresh · 1\/5 · ◉ S3/);
		assert.equal(statusLine(v, "off"), "");
	});

	test("appends blocked steps and names blocking issues", () => {
		const v = { ...view(), errorCount: 2 };
		const line = statusLine(v, "execute");
		assert.match(line, /! S5/);
		assert.match(line, /2 issues/);
	});

	test("has one calm line before a document exists", () => {
		assert.match(waitingStatusLine("plan"), /◆ plan · describe the goal to begin/);
		assert.equal(waitingStatusLine("off"), "");
	});

	test("stays quiet while drafting: no 0/0 and no issue count", () => {
		const shell = createShell({ title: "Fresh plan", now: NOW });
		const drafting = { ...view(), title: "Fresh plan", state: deriveState(shell), errorCount: 2 };
		const line = statusLine(drafting, "plan");
		assert.match(line, /◆ plan · Fresh plan · drafting/);
		assert.ok(!line.includes("0/0"));
		assert.ok(!line.includes("issue"));
	});
});

describe("plan frame", () => {
	test("fits every width and keeps the box closed", () => {
		for (const width of [120, 80, 40, 20]) {
			const rows = planFrame({ view: view(), width, maxRows: 6 });
			assert.ok(rows[0].startsWith("┏"), `top rail at ${width}: ${rows[0]}`);
			assert.ok(rows[rows.length - 1].startsWith("┗"));
			fits(rows, width);
		}
	});

	test("shows the active step, pins blocked to the top, and counts the rest", () => {
		const rows = planFrame({ view: view(), width: 80, maxRows: 6 }).join("\n");
		assert.match(rows, /! S5/);
		assert.match(rows, /◉ S3/);
		assert.match(rows, /more · \/plan open/);
		assert.match(rows, /1\/5/);
	});

	test("degrades to plain rows under 16 columns", () => {
		const rows = planFrame({ view: view(), width: 12 });
		assert.ok(!rows[0].includes("┏"));
		fits(rows, 12);
	});

	test("an empty plan says so instead of rendering a blank box", () => {
		const shell = createShell({ title: "Fresh", now: NOW });
		const rows = planFrame({ view: view(shell, "draft"), width: 60 }).join("\n");
		assert.match(rows, /No steps yet/);
		assert.ok(!rows.includes("0/0"), "an empty plan does not show a meaningless count");
	});
});

describe("review sections", () => {
	test("carries goal, done-when, steps, handoff, model, notes, issues", () => {
		const sections = reviewSections({
			view: { ...view(), errorCount: 1 },
			width: 60,
			handoff: "compact",
			model: "openai/gpt-6.2-sol",
			plannedModel: "anthropic/claude-opus-4-5",
			notes: ["tighten the retry budget"],
			selectedStep: "S3",
		});
		assert.deepEqual(sections.map((section) => section.key), ["goal", "doneWhen", "steps", "handoff", "model", "notes", "issues"]);
		assert.match(sections.find((s) => s.key === "steps")!.rows.join("\n"), /› ◉ S3/);
		assert.match(sections.find((s) => s.key === "handoff")!.rows[0], /compact · summarises first/);
		assert.match(sections.find((s) => s.key === "model")!.rows[0], /planned anthropic\/claude-opus-4-5 → runs openai\/gpt-6\.2-sol/);
		for (const section of sections) fits(section.rows, 60);
	});

	test("wraps the goal instead of clipping it", () => {
		const sections = reviewSections({ view: view(), width: 40, handoff: "here" });
		const goal = sections.find((section) => section.key === "goal")!.rows;
		assert.ok(goal.length > 1, "goal should wrap");
		fits(goal, 40);
	});
});

describe("choice rows (D3)", () => {
	test("keeps markers in the row, never in the label", () => {
		const rows = choiceRows({
			width: 48,
			selected: 1,
			options: [
				{ label: "Use Postgres", marker: "recommended" },
				{ label: "claude-opus-4-5", marker: "current" },
				{ label: "Keep the session model" },
			],
		});
		assert.match(rows[0], /● Use Postgres\s+recommended/);
		assert.match(rows[1], /^› ◆ claude-opus-4-5\s+current/);
		assert.match(rows[2], /○ Keep the session model/);
		assert.ok(!rows.some((row) => /\(recommended\)|\(current\)/.test(row)));
		fits(rows, 48);
	});

	test("drops the note column at narrow widths", () => {
		const rows = choiceRows({ width: 20, selected: 0, options: [{ label: "Use Postgres", marker: "recommended" }] });
		assert.equal(rows.length, 1);
		assert.ok(!rows[0].includes("recommended"));
		fits(rows, 20);
	});
});

describe("transcript rows", () => {
	test("one row per tool state, within the width", () => {
		const rows = [
			toolRow({ tool: "plan_append", ok: true, entryId: "F12", verb: "finding", detail: "guard.ts:196", width: 70 }),
			toolRow({ tool: "plan_step", ok: true, target: "S3", verb: "started", width: 70 }),
			toolRow({ tool: "plan_propose", ok: true, detail: "6 steps", width: 70 }),
			toolRow({ tool: "plan_ask", ok: true, entryId: "Q2", detail: "which store?", width: 70 }),
			toolRow({ tool: "plan_step", ok: false, detail: "needs evidence", width: 70 }),
		];
		assert.equal(rows[0].length, 1);
		assert.match(rows[0][0], /✓ Finding\s+F12 · guard\.ts:196/);
		assert.match(rows[1][0], /◉ Started\s+S3/);
		assert.match(rows[2][0], /◆ Plan\s+proposed\s+6 steps/);
		assert.match(rows[3][0], /\? Asked\s+Q2 · which store\?/);
		assert.match(rows[4][0], /×/);
		for (const row of rows) fits(row, 70);
	});

	test("targets share one name column across every plan state", () => {
		const rows = [
			toolRow({ tool: "plan_append", ok: true, entryId: "F12", verb: "finding", detail: "guard.ts:196", width: 80 }),
			toolRow({ tool: "plan_step", ok: true, target: "S3", verb: "started", width: 80 }),
			toolRow({ tool: "plan_propose", ok: true, detail: "6 steps", width: 80 }),
		].flat().map((row) => row.replace(/\x1b\[[0-9;:]*m/g, ""));
		for (const row of rows) {
			assert.match(row, /^┃ [◉✓◆] \S/u, row);
			assert.ok(row.slice(4, 13).trim().length > 0, `name occupies the shared column: ${row}`);
			assert.ok(row.slice(13).trim().length > 0, `target starts at the shared column: ${row}`);
		}
	});
});

describe("execution card", () => {
	test("collapses to a framed summary that fits", () => {
		const rows = executionCard({
			title: "Auth token refresh",
			goal: GOAL,
			plannedModel: "anthropic/claude-opus-4-5",
			model: "openai/gpt-6.2-sol",
			noteCount: 2,
			width: 80,
		});
		const text = rows.join("\n");
		assert.match(text, /◆ Executing plan/);
		assert.match(text, /planned anthropic\/claude-opus-4-5 → running openai\/gpt-6\.2-sol · 2 notes/);
		assert.match(text, /e expand/);
		fits(rows, 80);
	});
});

describe("dock snapshot", () => {
	test("respects the row cap and tones", () => {
		const snapshot = dockSnapshot(view(), 4);
		assert.equal(snapshot.version, 1);
		assert.ok(snapshot.rows.length <= 4);
		assert.equal(snapshot.overview.total, 5);
		assert.equal(snapshot.overview.active, "S3");
		assert.equal(snapshot.overview.blocked, 1);
		assert.equal(snapshot.rows[0].tone, "warning", "blocked pins to the top");
		assert.ok(snapshot.rows.some((row) => row.tone === "accent"));
		assert.match(snapshot.summary, /1\/5/);
		assert.equal(snapshot.overview.active, "S3");
		assert.equal(snapshot.overview.activeTitle, "Wire the dock contract");
		assert.equal(snapshot.rows.at(-1)?.tone, "muted", "overflow uses a contract tone");
	});
});

describe("text helpers", () => {
	test("progress text excludes superseded steps", () => {
		const md = appendEntry(planDoc(), { kind: "T", author: "user", verb: "superseded", refs: ["S4"], body: "dropped", now: NOW }).doc;
		assert.equal(progressText(deriveState(md)), "1/4");
	});

	test("wrapText never exceeds the width", () => {
		for (const line of wrapText(GOAL, 24)) assert.ok(visibleWidth(line) <= 24, line);
	});

	test("marks are the single vocabulary", () => {
		assert.deepEqual(
			[PLAN_MARKS.pending, PLAN_MARKS.active, PLAN_MARKS.done, PLAN_MARKS.blocked, PLAN_MARKS.superseded],
			["○", "◉", "✓", "!", "–"],
		);
	});
});
