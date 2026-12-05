import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { buildPortalSnapshot, nameFromTitle, toAttentionSnapshot } from "../model.ts";
import type { PortalData, RexBlock, RexBlockFacts, RexProgramRecord } from "../rex.ts";
import type { Visit } from "../visits.ts";

const NOW = Date.parse("2026-12-04T13:10:00.000Z");

function block(id: string, tab: number, extra: Partial<RexBlock> = {}): RexBlock {
	return {
		blockId: `block:${id}`,
		label: "shell",
		windowId: `window:${tab}`,
		windowLabel: "Window 04900f90",
		tabLabel: `tab ${tab}`,
		tab,
		...extra,
	};
}

function record(state: string, msg: string | undefined, extra: Partial<RexProgramRecord> = {}): RexProgramRecord {
	return {
		state,
		app: "pi",
		effective_app: "pi",
		...(msg ? { msg } : {}),
		updated_at: new Date(NOW - 120_000).toISOString(),
		...extra,
	};
}

function data(blocks: RexBlock[], facts: Record<string, RexBlockFacts>): PortalData {
	return { session: { sessionId: "session:s", label: "pc rune", blocks }, facts, now: NOW };
}

describe("portal model", () => {
	test("puts waiting first, oldest first, and errors before successful results", () => {
		const target = data(
			[block("b1", 1), block("b2", 2), block("b3", 3), block("b4", 4), block("b5", 5), block("b6", 6)],
			{
				"block:b1": {
					record: record("blocked", "Which database?", {
						kind: "question",
						updated_at: new Date(NOW - 120_000).toISOString(),
					}),
					title: "π - fix-login - repo",
					process: { foreground: { cwd: "/code/repo", argv0: "pi" } },
				},
				"block:b2": {
					record: record("blocked", "Allow `npm test`?", {
						kind: "permission",
						updated_at: new Date(NOW - 480_000).toISOString(),
					}),
					title: "π - api-migration - repo",
					process: { foreground: { cwd: "/code/repo", argv0: "pi" } },
				},
				"block:b3": { record: record("working", "docs-pass") },
				"block:b4": {
					record: record("error", "connection reset", { updated_at: new Date(NOW - 60_000).toISOString() }),
					title: "π - broken-build - repo",
					process: { foreground: { cwd: "/code/repo", argv0: "pi" } },
				},
				"block:b5": { record: record("done", "release-notes", { updated_at: new Date(NOW - 360_000).toISOString() }) },
				"block:b6": { record: record("idle", undefined) },
			},
		);
		const snapshot = buildPortalSnapshot(target, "block:b3");
		assert.deepEqual(
			snapshot.waiting.map((item) => item.name),
			["api-migration", "fix-login"],
		);
		assert.equal(snapshot.waiting[0].kind, "permission");
		assert.equal(snapshot.waiting[0].message, "Allow `npm test`?");
		assert.equal(snapshot.waiting[0].isCurrent, false);
		assert.equal(snapshot.working[0].name, "docs-pass");
		assert.equal(snapshot.working[0].isCurrent, true);
		assert.deepEqual(
			snapshot.unread.map((item) => item.state),
			["error", "done"],
		);
		assert.equal(snapshot.unread[0].name, "broken-build");
		assert.equal(snapshot.unread[0].message, "connection reset");
		assert.equal(snapshot.unread[1].name, "release-notes");
		assert.deepEqual(snapshot.read, []);
		assert.deepEqual(
			snapshot.sections.map((section) => section.key),
			["waiting", "unread", "working", "idle"],
		);
		assert.equal(snapshot.waitingCount, 2);
		assert.equal(snapshot.unreadCount, 2);
		assert.equal(snapshot.readCount, 0);
		assert.equal(snapshot.failedCount, 1);
		assert.equal(snapshot.statusAvailable, true);
		assert.equal(snapshot.selectionBlockId, "block:b2", "the oldest non-current waiting row is the first action");
	});

	test("separates a seen result from an unread one at the same status time", () => {
		const seenAt = NOW - 360_000;
		const visits = new Map<string, Visit>([
			[
				"block:b5",
				{
					version: 1,
					sessionId: "session:s",
					blockId: "block:b5",
					seenAt,
					seenStatus: new Date(seenAt).toISOString(),
					visitedAt: NOW - 300_000,
				},
			],
		]);
		const target = data(
			[block("b5", 1), block("b4", 2)],
			{
				"block:b5": { record: record("done", "release-notes", { updated_at: new Date(seenAt).toISOString() }) },
				"block:b4": {
					record: record("error", "connection reset", { updated_at: new Date(NOW - 60_000).toISOString() }),
					title: "π - broken-build - repo",
					process: { foreground: { cwd: "/code/repo", argv0: "pi" } },
				},
			},
		);
		const snapshot = buildPortalSnapshot(target, undefined, visits);
		assert.deepEqual(snapshot.unread.map((item) => item.name), ["broken-build"]);
		assert.deepEqual(snapshot.read.map((item) => item.attention), ["read"]);
		assert.equal(snapshot.read[0].name, "release-notes");
		assert.equal(snapshot.unreadCount, 1);
		assert.equal(snapshot.readCount, 1);
		assert.deepEqual(snapshot.sections.map((section) => section.key), ["unread", "read"]);
		assert.equal(snapshot.selectionBlockId, "block:b4", "an unread result outranks a read one");

		// A newer status than the visit makes the same agent unread again.
		const newer = data([block("b5", 1)], {
			"block:b5": { record: record("done", "release-notes", { updated_at: new Date(NOW - 30_000).toISOString() }) },
		});
		assert.equal(buildPortalSnapshot(newer, undefined, visits).unread.length, 1);
	});

	test("keeps the current pane selectable when it is the only waiting row", () => {
		const target = data([block("only", 1)], {
			"block:only": {
				record: record("blocked", "Approve deploy?"),
				title: "π - deploy - repo",
				process: { foreground: { cwd: "/code/repo", argv0: "pi" } },
			},
		});
		const snapshot = buildPortalSnapshot(target, "block:only");
		assert.equal(snapshot.selectionBlockId, "block:only");
		assert.equal(snapshot.waiting[0].isCurrent, true);
	});

	test("detects a Pi pane without a status report and never claims all clear", () => {
		const target = data([block("b1", 1)], {
			"block:b1": {
				process: { foreground: { argv0: "pi", cwd: "/code/docs" } },
				title: "π - docs-pass - docs",
			},
		});
		const snapshot = buildPortalSnapshot(target);
		assert.equal(snapshot.statusAvailable, false);
		assert.equal(snapshot.waitingCount, 0);
		assert.equal(snapshot.notReporting.length, 1);
		assert.equal(snapshot.notReporting[0].state, "unknown");
		assert.equal(snapshot.notReporting[0].name, "docs-pass");
	});

	test("skips blocks that are neither reporting Pi nor running Pi", () => {
		const target = data([block("shell", 1)], {
			"block:shell": { process: { foreground: { argv0: "nu", cwd: "/code/repo" } } },
		});
		const snapshot = buildPortalSnapshot(target);
		assert.deepEqual(snapshot.targets, []);
	});

	test("treats an unknown future state as idle, not as an alarm", () => {
		const target = data([block("b1", 1), block("current", 2)], {
			"block:b1": { record: record("paused", "Something new") },
			"block:current": { record: record("working", "here") },
		});
		const snapshot = buildPortalSnapshot(target, "block:current");
		assert.equal(snapshot.idle.length, 1);
		assert.equal(snapshot.idle[0].state, "idle");
	});

	test("publishes counts and names for the Composer without prompts or a second roster", () => {
		const target = data(
			[block("b1", 1), block("b2", 2), block("b3", 3)],
			{
				"block:b1": { record: record("blocked", "Which database?", { kind: "question" }) },
				"block:b2": { record: record("done", "release-notes") },
				"block:b3": { record: record("done", "docs-pass") },
			},
		);
		const snapshot = buildPortalSnapshot(target, "block:b2");
		const attention = toAttentionSnapshot(snapshot, "session:s", NOW);
		assert.equal(attention.version, 1);
		assert.equal(attention.available, true);
		assert.deepEqual(attention.counts, { waiting: 1, unread: 2, read: 0, working: 0, failed: 0, idle: 0 });
		assert.equal(attention.agents.length, 3);
		assert.equal(attention.agents.find((agent) => agent.blockId === "block:b1")?.message, "Which database?");
		assert.equal(attention.agents.find((agent) => agent.blockId === "block:b2")?.current, true);
	});

	test("names a blocked agent from the terminal title, not from the dialog message", () => {
		assert.equal(nameFromTitle("π - Fix login - api", "/code/api"), "Fix login");
		assert.equal(nameFromTitle("π - api", "/code/api"), undefined);
		assert.equal(nameFromTitle("π - Fix login", "/code/api"), "Fix login");
		assert.equal(nameFromTitle("", "/code/api"), undefined);
	});
});
