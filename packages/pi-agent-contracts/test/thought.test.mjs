import assert from "node:assert/strict";
import { test } from "node:test";
import { loadSource } from "../../../tests/load-source.mjs";

const { THOUGHT, isThoughtContext, isThoughtStatus, readThoughtEnv, thoughtBadge, thoughtStatusFilename } =
	await loadSource(import.meta.url, "../src/thought.ts");
const { isAttentionSnapshot } = await loadSource(import.meta.url, "../src/attention.ts");
const { isInteractionEvent } = await loadSource(import.meta.url, "../src/posted.ts");
const { layoutDock, wrapDockRows } = await loadSource(import.meta.url, "../src/dock.ts");

test("thought context and status validate cleanly and parse Chronomancer or generic env", () => {
	assert.deepEqual(Object.values(THOUGHT), ["pi-thought:v1:probe", "pi-thought:v1:context", "pi-thought:v1:status"]);

	const ctx = readThoughtEnv({
		CHRONOMANCER_THOUGHT_ID: "rune-42",
		CHRONOMANCER_THOUGHT_TITLE: "Build solar tracker",
		CHRONOMANCER_WORMHOLE: "Hardware",
		CHRONOMANCER_DAY: "2026-12-09",
	});
	assert.deepEqual(ctx, {
		version: 1,
		thoughtId: "rune-42",
		title: "Build solar tracker",
		wormhole: "Hardware",
		launcher: "chronomancer",
		day: "2026-12-09",
	});
	assert.equal(isThoughtContext(ctx), true);
	assert.equal(thoughtBadge(ctx), "Hardware · Build solar tracker");
	assert.equal(thoughtStatusFilename("rune:42/a"), "rune_42_a.json");

	const generic = readThoughtEnv({ PI_THOUGHT_ID: "t-7", PI_THOUGHT_TITLE: "Learn shaders", PI_THOUGHT_LAUNCHER: "cli" });
	assert.equal(isThoughtContext(generic), true);
	assert.equal(thoughtBadge(generic), "Learn shaders");
	assert.equal(readThoughtEnv({}), undefined);

	const status = {
		version: 1,
		thoughtId: "rune-42",
		sessionId: "sess-1",
		title: "Build solar tracker",
		state: "working",
		tasks: { done: 2, total: 5, blocked: 0 },
		waitingQuestions: 1,
		updatedAt: 1_796_400_000_000,
		launcher: "chronomancer",
	};
	assert.equal(isThoughtStatus(status), true);
	assert.equal(isThoughtStatus({ ...status, tasks: { done: 4, total: 3, blocked: 0 } }), false);
	assert.equal(isThoughtStatus({ ...status, state: "flying" }), false);
});

test("attention accepts launcher-agnostic thought/pane/agent ids while still rejecting session ids", () => {
	const base = {
		version: 1,
		sessionId: "workspace:w1",
		available: true,
		at: 1_796_400_000_000,
		counts: { waiting: 1, unread: 0, read: 0, working: 0, failed: 0, idle: 0 },
	};
	for (const blockId of ["block:b1", "thought:rune-42", "pane:p3", "agent:a9"]) {
		assert.equal(
			isAttentionSnapshot({
				...base,
				agents: [{ blockId, name: "Solar", state: "blocked", attention: "waiting", tabLabel: "Hardware", current: false, updatedAt: 100, thoughtId: "rune-42", launcher: "chronomancer" }],
			}),
			true,
			blockId,
		);
	}
	assert.equal(
		isAttentionSnapshot({
			...base,
			agents: [{ blockId: "session:s1", name: "Bad", state: "idle", attention: "idle", tabLabel: "", current: false, updatedAt: 0 }],
		}),
		false,
	);
});

test("interaction events validate any clean surface id and dock layout keeps anchor at 1 row", () => {
	assert.equal(isInteractionEvent({ version: 1, sessionId: "s1", id: "plan-ledger:review", active: true }), true);
	assert.equal(isInteractionEvent({ version: 1, sessionId: "s1", id: "bad id", active: true }), false);

	const wrapped = wrapDockRows(
		[
			{ text: "Phase 1", kind: "header", tone: "muted" },
			{ text: "Very long task that wraps across multiple lines on a phone", kind: "task", tone: "accent" },
			{ text: "Phase 2", kind: "header", tone: "muted" },
			{ text: "Another long task that will not fit in a tight slot", kind: "task", tone: "text" },
		],
		24,
		3,
	);
	assert.ok(!wrapped.rows.some((r) => r.text === "Phase 2"), "orphan phase header is dropped");

	const single = layoutDock(
		{
			version: 1,
			sessionId: "s1",
			id: "pi-tasks",
			title: "Tasks",
			rows: [
				{ text: "◉ Active task", kind: "task", tone: "accent" },
				{ text: "○ Next task", kind: "task", tone: "text" },
			],
		},
		32,
		1,
	);
	assert.equal(single.length, 1);
	assert.match(single[0].text, /Active task/, "1-row phone dock keeps the active anchor row");
});
