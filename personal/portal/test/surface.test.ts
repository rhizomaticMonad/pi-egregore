import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { buildPortalSnapshot, type PortalSnapshot } from "../model.ts";
import type { PortalData, RexBlock, RexBlockFacts, RexProgramRecord } from "../rex.ts";
import { PortalSurface, type FocusResult, type PortalKeys, type PortalResult } from "../surface.ts";
import { stripAnsi, visibleWidth } from "../text.ts";

const NOW = Date.parse("2026-12-04T13:10:00.000Z");
const theme = {
	fg: (_role: string, text: string) => text,
	bold: (text: string) => text,
	bg: (_role: string, text: string) => text,
};

function block(id: string, tab: number): RexBlock {
	return {
		blockId: `block:${id}`,
		label: "shell",
		windowId: `window:${tab}`,
		windowLabel: "Window 04900f90",
		tabLabel: `tab ${tab}`,
		tab,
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

function fullData(): PortalData {
	return data(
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
}

function snapshot(target = fullData(), current = "block:b3"): PortalSnapshot {
	return buildPortalSnapshot(target, current);
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function harness(value: PortalSnapshot, focusResult: FocusResult = { ok: true }, keys?: PortalKeys) {
	const state = { loads: 0, focusCalls: [] as string[], closed: undefined as PortalResult };
	const surface = new PortalSurface({
		theme,
		height: () => 30,
		requestRender: () => {},
		load: async () => {
			state.loads += 1;
			return value;
		},
		focus: async (target) => {
			state.focusCalls.push(target.blockId);
			return focusResult;
		},
		close: (result) => {
			state.closed = result;
		},
		keys,
	});
	surface.start();
	return { surface, state };
}

const fits = (rows: string[], width: number): void => {
	for (const row of rows) assert.ok(visibleWidth(row) <= width, `${visibleWidth(row)} cells at ${width}: ${JSON.stringify(row)}`);
};

describe("portal surface", () => {
	test("puts the waiting reasons first and fits the frame", async () => {
		const { surface } = harness(snapshot());
		await tick();
		const rows = surface.render(80);
		fits(rows, 80);
		const text = rows.join("\n");
		assert.match(text, /Waiting for you/);
		assert.match(text, /permission · Allow `npm test`\?/);
		assert.match(text, /question · Which database\?/);
		assert.match(text, /2 waiting/);
		assert.match(text, /›/);
		assert.match(text, /pc rune/);
		assert.equal(rows.length, 15);
		const body = rows.slice(1, -1).map((row) => stripAnsi(row).replace(/┃/g, "").trim());
		assert.equal(body.filter((row) => row === "").length, 0, "the frame hugs its content");
	});

	test("stays one column at wide widths and caps the frame measure", async () => {
		const { surface } = harness(snapshot());
		await tick();
		const rows = surface.render(140);
		fits(rows, 140);
		const text = stripAnsi(rows.join("\n"));
		assert.doesNotMatch(text, /│/);
		assert.match(text, /api-migration/);
		assert.match(text, /Allow `npm test`\?/);
		assert.ok(rows[0].startsWith(" ".repeat(15)), "the 110-cell frame is centered");
		assert.equal(visibleWidth(rows[0]), 140);
	});

	test("Space expands the selected row with its block detail", async () => {
		const { surface } = harness(snapshot());
		await tick();
		surface.handleInput(" ");
		const expanded = stripAnsi(surface.render(80).join("\n"));
		assert.match(expanded, /block b2/);
		assert.match(expanded, /permission · Allow `npm test`\?/);
		surface.handleInput(" ");
		assert.doesNotMatch(stripAnsi(surface.render(80).join("\n")), /block b2/);
	});

	test("filters by name or reason and clears with Escape", async () => {
		const { surface } = harness(snapshot());
		await tick();
		surface.handleInput("/");
		surface.handleInput("docs");
		const filtered = stripAnsi(surface.render(80).join("\n"));
		assert.match(filtered, /Filter: docs/);
		assert.match(filtered, /docs-pass/);
		assert.doesNotMatch(filtered, /api-migration/);
		surface.handleInput("\r");
		const applied = stripAnsi(surface.render(80).join("\n"));
		assert.match(applied, /Filter: docs/);
		assert.match(applied, /docs-pass/);
		assert.doesNotMatch(applied, /api-migration/);
		surface.handleInput("\x1b");
		const cleared = stripAnsi(surface.render(80).join("\n"));
		assert.match(cleared, /api-migration/);
		assert.doesNotMatch(cleared, /Filter:/);
	});

	test("shows a no-match state and clears it", async () => {
		const { surface } = harness(snapshot());
		await tick();
		surface.handleInput("/");
		surface.handleInput("zz");
		assert.match(stripAnsi(surface.render(80).join("\n")), /No agents match/);
		surface.handleInput("\x1b");
		assert.match(stripAnsi(surface.render(80).join("\n")), /api-migration/);
	});

	test("wraps a waiting reason at a narrow width without overflowing", async () => {
		const long = data(
			[block("b1", 1), block("b2", 2)],
			{
				"block:b1": {
					record: record("blocked", "Allow `npm test` in the release worktree?", {
						kind: "permission",
						updated_at: new Date(NOW - 480_000).toISOString(),
					}),
					title: "π - api-migration - repo",
					process: { foreground: { cwd: "/code/repo", argv0: "pi" } },
				},
				"block:b2": { record: record("working", "docs-pass") },
			},
		);
		const { surface } = harness(buildPortalSnapshot(long, "block:b2"));
		await tick();
		const rows = surface.render(44);
		fits(rows, 44);
		const text = rows.join("\n");
		assert.match(text, /release/);
		assert.match(text, /release/);
		assert.match(text, /…/);
	});

	test("does not call an unread result read or all clear", async () => {
		const quiet = data(
			[block("b1", 1), block("b2", 2)],
			{
				"block:b1": { record: record("working", "docs-pass") },
				"block:b2": { record: record("done", "release-notes") },
			},
		);
		const { surface } = harness(buildPortalSnapshot(quiet, "block:b1"));
		await tick();
		const text = surface.render(80).join("\n");
		assert.doesNotMatch(text, /Nothing is waiting on you\./);
		assert.doesNotMatch(text, /all clear/);
		assert.match(text, /1 unread/);
		assert.match(text, /Unread/);
		assert.match(text, /●  release-notes/);
		assert.doesNotMatch(text, /Waiting for you/);
	});

	test("says nothing is waiting when every finished result has been read", async () => {
		const quiet = data(
			[block("b1", 1), block("b2", 2)],
			{
				"block:b1": { record: record("working", "docs-pass") },
				"block:b2": { record: record("done", "release-notes", { updated_at: new Date(NOW - 360_000).toISOString() }) },
			},
		);
		const seen = new Map([
			[
				"block:b2",
				{
					version: 1 as const,
					sessionId: "session:s",
					blockId: "block:b2",
					seenAt: Date.parse(new Date(NOW - 360_000).toISOString()),
					seenStatus: new Date(NOW - 360_000).toISOString(),
					visitedAt: NOW - 300_000,
				},
			],
		]);
		const { surface } = harness(buildPortalSnapshot(quiet, "block:b1", seen));
		await tick();
		const text = surface.render(80).join("\n");
		assert.match(text, /Nothing is waiting on you\./);
		assert.match(text, /1 read/);
		assert.match(text, /Read · still open/);
		assert.match(text, /✓  release-notes/);
		assert.doesNotMatch(text, /1 unread/);
	});

	test("uses a quiet empty state when the current pane is the only agent", async () => {
		const alone = data([block("b1", 1)], { "block:b1": { record: record("working", "docs-pass") } });
		const { surface } = harness(buildPortalSnapshot(alone, "block:b1"));
		await tick();
		const text = surface.render(80).join("\n");
		assert.match(text, /only Pi agent/);
		assert.match(text, /Open another Pi pane/);
	});

	test("never claims all clear when Pi is not reporting", async () => {
		const silent = data([block("b1", 1)], {
			"block:b1": {
				process: { foreground: { argv0: "pi", cwd: "/code/docs" } },
				title: "π - docs-pass - docs",
			},
		});
		const { surface } = harness(buildPortalSnapshot(silent));
		await tick();
		const text = surface.render(80).join("\n");
		assert.match(text, /status unavailable/);
		assert.match(text, /Pi is not reporting/);
		assert.match(text, /Not reporting/);
		assert.doesNotMatch(text, /all clear/);
	});

	test("moves through the list and focuses the chosen block", async () => {
		const { surface, state } = harness(snapshot());
		await tick();
		surface.handleInput("\x1b[B");
		surface.handleInput("\r");
		await tick();
		assert.deepEqual(state.focusCalls, ["block:b1"]);
		assert.deepEqual(state.closed, { action: "focus", blockId: "block:b1" });
	});

	test("uses the injected Pi keybindings, including extended terminal sequences", async () => {
		const keys: PortalKeys = {
			up: (data) => data === "UP",
			down: (data) => data === "DOWN",
			pageUp: () => false,
			pageDown: () => false,
			confirm: (data) => data === "CONFIRM",
			cancel: (data) => data === "CANCEL",
		};
		const { surface, state } = harness(snapshot(), { ok: true }, keys);
		await tick();
		surface.handleInput("DOWN");
		surface.handleInput("CONFIRM");
		await tick();
		assert.deepEqual(state.focusCalls, ["block:b1"]);
	});

	test("Enter on the current pane stays instead of calling Rex", async () => {
		const current = data(
			[block("b1", 1), block("b2", 2)],
			{
				"block:b1": {
					record: record("blocked", "Which database?", { kind: "question" }),
					title: "π - fix-login - repo",
					process: { foreground: { cwd: "/code/repo", argv0: "pi" } },
				},
				"block:b2": { record: record("working", "docs-pass") },
			},
		);
		const { surface, state } = harness(buildPortalSnapshot(current, "block:b1"));
		await tick();
		surface.handleInput("\x1b[A");
		surface.handleInput("\r");
		await tick();
		assert.deepEqual(state.closed, { action: "stay" });
		assert.deepEqual(state.focusCalls, []);
	});

	test("a failed focus keeps the surface open, shows the reason and refreshes", async () => {
		const { surface, state } = harness(snapshot(), { ok: false, message: "That pane is gone." });
		await tick();
		surface.handleInput("\r");
		await tick();
		await tick();
		assert.equal(state.closed, undefined);
		assert.match(surface.render(80).join("\n"), /That pane is gone\./);
		assert.ok(state.loads >= 2);
	});

	test("r refreshes the snapshot", async () => {
		const { surface, state } = harness(snapshot());
		await tick();
		assert.equal(state.loads, 1);
		surface.handleInput("r");
		await tick();
		assert.equal(state.loads, 2);
	});

	test("strips ANSI and control characters from program text", async () => {
		const injection = data([block("b1", 1), block("b2", 2)], {
			"block:b1": {
				record: record("blocked", "\x1b[31mAllow\x1b[0m\nnow", { kind: "permission" }),
				title: "π - api-migration - repo",
				process: { foreground: { cwd: "/code/repo", argv0: "pi" } },
			},
			"block:b2": { record: record("working", "docs-pass") },
		});
		const { surface } = harness(buildPortalSnapshot(injection, "block:b2"));
		await tick();
		const text = surface.render(80).join("\n");
		assert.doesNotMatch(text, /\x1b\[31m/);
		assert.match(text, /Allow now/);
	});

	test("stays inside the frame at every supported width", async () => {
		const { surface } = harness(snapshot());
		await tick();
		for (const width of [100, 80, 60, 44, 30, 20]) fits(surface.render(width), width);
	});
});
