import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { visibleWidth } from "../text.ts";
import { createDoc } from "../ledger.ts";
import { executionPrompt } from "../prompt.ts";
import { executionRows, parseExecutionPrompt, rowComponent, stateEntryRows, toolCallRows, toolResultRows, type ToolDetails } from "../render.ts";

const NOW = "2025-11-30T13:10:00.000Z";
const GOAL = "Rotate refresh tokens behind a frozen clock so a session survives a provider outage.";

const fits = (rows: string[], width: number): void => {
	for (const row of rows) {
		assert.ok(visibleWidth(row) <= width, `row is ${visibleWidth(row)} cells, expected <= ${width}: ${JSON.stringify(row)}`);
	}
};

function prompt(): string {
	const md = createDoc({
		title: "Auth token refresh",
		goal: GOAL,
		doneWhen: ["node --test test/auth.test.ts → 0 fail"],
		steps: [
			{ title: "Add clock injection", files: "src/auth.ts", verify: "node --test test/auth.test.ts" },
			{ title: "Cover Retry-After", files: "src/http.ts", verify: "node --test test/http.test.ts" },
		],
		now: NOW,
	});
	return executionPrompt("/repo/.pi/plans/auth.md", md, { keepContext: true, notes: [{ stepId: "S2", body: "tighten the retry budget" }] });
}

describe("execution card", () => {
	test("reads the plan out of the prompt the model receives", () => {
		const summary = parseExecutionPrompt(prompt());
		assert.equal(summary.title, "Auth token refresh");
		assert.match(summary.goal, /Rotate refresh tokens/);
		assert.equal(summary.steps, 2);
		assert.equal(summary.notes, 1);
	});

	test("collapses to a framed card that fits", () => {
		for (const width of [120, 80, 40]) {
			const rows = executionRows(prompt(), width, false);
			fits(rows, width);
			const text = rows.join("\n");
			assert.match(text, /◆ Executing plan/);
			assert.match(text, /1 note/);
			assert.match(text, /e expand/);
		}
	});

	test("expands to the plan body instead of the whole prompt", () => {
		const rows = executionRows(prompt(), 80, true);
		const text = rows.join("\n");
		assert.match(text, /## Steps/);
		assert.match(text, /Add clock injection/);
		assert.ok(!text.includes("EXECUTING APPROVED PLAN"));
		fits(rows, 80);
	});

	test("hands live status to a Tasks checklist", () => {
		const text = prompt();
		assert.match(text, /## Handoff/);
		assert.match(text, /"op": "create"/);
		assert.match(text, /"items":/);
		assert.match(text, /do not call/);
		assert.match(text, /Live checklist/);
	});
});

describe("tool rows", () => {
	test("one row when collapsed, detail when expanded", () => {
		const details: ToolDetails = {
			tool: "plan_append",
			ok: true,
			entryId: "F12",
			verb: "finding",
			body: "The guard matches path segments, not commands.",
		};
		const collapsed = toolResultRows(details, 80, false);
		assert.equal(collapsed.length, 1);
		assert.match(collapsed[0], /✓ Finding\s+F12 · The guard matches path segments/);
		fits(collapsed, 80);

		const expanded = toolResultRows(details, 80, true);
		assert.ok(expanded.length > 1);
		assert.match(expanded.join("\n"), /matches path segments/);
		fits(expanded, 80);
	});

	test("each tool state gets its own marker and verb", () => {
		const step = toolResultRows({ tool: "plan_step", ok: true, stepId: "S3", verb: "started" }, 80, false);
		assert.match(step[0], /◉ Started\s+S3/);
		const done = toolResultRows({ tool: "plan_step", ok: true, stepId: "S3", verb: "done", evidence: "9 passed" }, 80, false);
		assert.match(done[0], /✓ Done\s+S3 · 9 passed/);
		const blocked = toolResultRows({ tool: "plan_step", ok: true, stepId: "S5", verb: "blocked", reason: "Needs the staging key" }, 80, false);
		assert.match(blocked[0], /! Blocked\s+S5 · Needs the staging key/);
		const proposed = toolResultRows({ tool: "plan_propose", ok: true, detail: "6 steps" }, 80, false);
		assert.match(proposed[0], /◆ Plan\s+proposed\s+6 steps/);
		const asked = toolResultRows({ tool: "plan_ask", ok: true, entryId: "Q2", detail: "which store?" }, 80, false);
		assert.match(asked[0], /\? Asked\s+Q2 · which store\?/);
		const read = toolResultRows({ tool: "plan_read", ok: true, detail: "steps" }, 80, false);
		assert.match(read[0], /◆ Read\s+plan · steps/);
	});

	test("a running call reads as an action, not the raw tool name", () => {
		const read = toolCallRows("plan_read", { section: "steps" }, 80);
		assert.match(read[0], /◉ Reading\s+plan · steps/);
		assert.ok(!read[0].includes("plan_read"));
		const append = toolCallRows("plan_append", { kind: "finding", body: "src/queue.ts:40 owns the queue" }, 80);
		assert.match(append[0], /◉ Recording\s+finding/);
		assert.match(append.join("\n"), /src\/queue\.ts:40/);
		for (const row of [...read, ...append]) fits([row], 80);
	});

	test("a failure shows the error and never claims success", () => {
		const rows = toolResultRows({ tool: "plan_step", ok: false, error: "done needs evidence" }, 80, false);
		assert.match(rows.join("\n"), /×/);
		assert.match(rows.join("\n"), /done needs evidence/);
		fits(rows, 80);
	});

	test("missing details render nothing rather than a broken row", () => {
		assert.deepEqual(toolResultRows(undefined, 80, false), []);
	});

	test("the component draws inside the shared place rail", () => {
		const component = rowComponent((width) => toolResultRows({ tool: "plan_append", ok: true, entryId: "F12", verb: "finding", detail: "guard.ts:196" }, width, false));
		const row = component.render(80)[0]!.replace(/\x1b\[[0-9;:]*m/g, "");
		assert.ok(row.startsWith(" ┃ ✓ Finding"), row);
		assert.ok(visibleWidth(row) <= 80);
	});
});

describe("state entry row", () => {
	test("one durable row per transition, titled for a person", () => {
		const row = stateEntryRows({ enabled: false, title: "Auth token refresh", slug: "auth-token-refresh", status: "approved", implementModel: "openai/gpt-6.2-sol" }, 120);
		assert.equal(row.length, 1);
		assert.match(row[0], /^◆ approved · Auth token refresh · openai\/gpt-6\.2-sol/);
		fits(row, 120);
	});

	test("older rows without a title fall back to the slug", () => {
		const row = stateEntryRows({ enabled: true, slug: "auth-token-refresh", status: "draft" }, 80);
		assert.match(row[0], /◆ plan · auth-token-refresh/);
	});

	test("planning and abandonment read differently", () => {
		assert.match(stateEntryRows({ enabled: true, slug: "x", status: "draft" }, 80)[0], /◆ plan · x/);
		assert.match(stateEntryRows({ enabled: false, slug: "x", status: "abandoned" }, 80)[0], /◆ abandoned · x/);
	});

	test("quiet records keep state without a transcript row", () => {
		assert.deepEqual(stateEntryRows({ enabled: true, title: "x", status: "draft", display: false }, 80), []);
	});
});
