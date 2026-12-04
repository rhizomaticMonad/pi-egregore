import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { buildPortalSnapshot } from "../model.ts";
import {
	blockCallArgs,
	describeRexError,
	focusArgs,
	focusBlock,
	loadPortal,
	parseProgramStatus,
	parseSessionView,
	pickPiRecord,
	RexError,
	sessionViewArgs,
	type RexRunner,
} from "../rex.ts";

class FakeRunner implements RexRunner {
	calls: string[][] = [];
	constructor(private readonly handler: (args: string[]) => string | Promise<string>) {}
	async run(args: string[], _signal?: AbortSignal): Promise<string> {
		this.calls.push(args);
		return this.handler(args);
	}
}

const NOW = "2026-12-04T13:10:00.000Z";

const view = JSON.stringify({
	session_id: "session:s",
	label: "pc rune",
	active_window_id: "window:w1",
	windows: [
		{
			window_id: "window:w1",
			label: "Window 04900f90",
			focused_block_id: "block:b1",
			layers: [
				{
					blocks: [
						{ block_id: "block:b1", label: "shell" },
						{ block_id: "block:b2", label: "shell" },
					],
				},
			],
		},
		{
			window_id: "window:w2",
			label: "api",
			focused_block_id: "block:b3",
			layers: [{ blocks: [{ block_id: "block:b3", label: "shell" }] }],
		},
	],
});

describe("Rex adapter", () => {
	test("builds argv-only calls that never autostart a server", () => {
		const viewArgs = sessionViewArgs("session:s");
		assert.ok(viewArgs.includes("--autostart=false"));
		assert.ok(viewArgs.includes("--timeout=3s"));
		assert.deepEqual(viewArgs.slice(-4), ["api", "call", "session.view", '{"session_id":"session:s"}']);
		assert.deepEqual(blockCallArgs("block:b1", "process").slice(-5), ["block", "call", "-b", "block:b1", "process"]);
		const focus = focusArgs("session:s", "block:b1");
		assert.ok(focus.includes("session.focus_block"));
		assert.equal(focus.at(-1), '{"session_id":"session:s","block_id":"block:b1"}');
	});

	test("reads windows, custom labels and generated tab labels", () => {
		const session = parseSessionView(view);
		assert.equal(session.label, "pc rune");
		assert.equal(session.blocks.length, 3);
		assert.equal(session.blocks[0].tabLabel, "tab 1");
		assert.equal(session.blocks[2].tabLabel, "api");
		assert.equal(session.focusedBlockId, "block:b1");
	});

	test("reads the root Pi status, not a child record", () => {
		const records = parseProgramStatus(
			JSON.stringify({
				records: [
					{ state: "blocked", kind: "question", app: "pi", msg: "Which database?", updated_at: NOW },
					{ id: "child", state: "working", effective_app: "pi", msg: "child work", updated_at: NOW },
				],
			}),
		);
		const chosen = pickPiRecord(records);
		assert.equal(chosen?.state, "blocked");
		assert.equal(chosen?.msg, "Which database?");
		assert.equal(chosen?.id, undefined);
	});

	test("loads one snapshot: blocked panes get a title and cwd, working panes do not make extra calls", async () => {
		const runner = new FakeRunner((args) => {
			if (args.includes("session.view")) return view;
			const blockId = args[args.indexOf("-b") + 1];
			const method = args.at(-1);
			if (method === "program_status") {
				if (blockId === "block:b1") {
					return JSON.stringify({
						records: [
							{
								state: "blocked",
								kind: "question",
								app: "pi",
								msg: "Which database?",
								updated_at: new Date(Date.parse(NOW) - 120_000).toISOString(),
							},
						],
					});
				}
				if (blockId === "block:b3") {
					return JSON.stringify({
						records: [{ state: "working", app: "pi", msg: "api-migration", updated_at: NOW }],
					});
				}
				return JSON.stringify({ records: [] });
			}
			if (method === "process") {
				return JSON.stringify({
					foreground:
						blockId === "block:b1"
							? { argv0: "pi", name: "node", cwd: "/code/api" }
							: { argv0: "pi", name: "node", cwd: "/code/docs" },
				});
			}
			if (method === "title") {
				return JSON.stringify({
					title: blockId === "block:b1" ? "π - fix-login - api" : "π - docs-pass - docs",
				});
			}
			throw new Error(`unexpected call ${args.join(" ")}`);
		});

		const data = await loadPortal("session:s", "block:b3", runner);
		assert.equal(data.facts["block:b1"].record?.state, "blocked");
		assert.equal(data.facts["block:b1"].title, "π - fix-login - api");
		assert.equal(data.facts["block:b1"].process?.foreground?.cwd, "/code/api");
		assert.equal(data.facts["block:b2"].record, undefined);
		assert.equal(data.facts["block:b2"].title, "π - docs-pass - docs");
		assert.equal(data.facts["block:b3"].process, undefined, "a working pane already has its session name");
		assert.equal(data.facts["block:b3"].title, undefined);

		const snapshot = buildPortalSnapshot(data, "block:b3");
		assert.equal(snapshot.waiting.length, 1);
		assert.equal(snapshot.waiting[0].name, "fix-login");
		assert.equal(snapshot.working[0].name, "api-migration");
		assert.equal(snapshot.notReporting.length, 1);
		assert.equal(snapshot.notReporting[0].name, "docs-pass");
		assert.equal(
			runner.calls.some((args) => args.includes("block:b3") && args.at(-1) === "process"),
			false,
		);
		assert.equal(
			runner.calls.some((args) => args.includes("block:b3") && args.at(-1) === "title"),
			false,
		);
	});

	test("tolerates one status read failing without dropping the pane", async () => {
		const runner = new FakeRunner((args) => {
			if (args.includes("session.view")) return view;
			const blockId = args[args.indexOf("-b") + 1];
			if (blockId === "block:b1" && args.at(-1) === "program_status") throw new Error("status unavailable");
			if (args.at(-1) === "program_status") return JSON.stringify({ records: [] });
			if (args.at(-1) === "process") {
				return JSON.stringify({ foreground: { argv0: "pi", cwd: "/code/api" } });
			}
			if (args.at(-1) === "title") return JSON.stringify({ title: "π - fix-login - api" });
			throw new Error("unexpected");
		});
		const data = await loadPortal("session:s", undefined, runner);
		assert.equal(data.facts["block:b1"].record, undefined);
		const snapshot = buildPortalSnapshot(data);
		assert.equal(snapshot.notReporting.some((target) => target.name === "fix-login"), true);
	});

	test("focus calls the session method and rejects malformed ids", async () => {
		const runner = new FakeRunner(() => JSON.stringify({ revision: 9 }));
		await focusBlock("session:s", "block:b1", runner);
		assert.ok(runner.calls.at(-1)?.includes("session.focus_block"));
		await assert.rejects(
			() => focusBlock("not-a-session", "block:b1", runner),
			(error: unknown) => error instanceof RexError && error.kind === "response",
		);
	});

	test("maps missing, timed-out and failed Rex calls to readable errors", () => {
		assert.equal(describeRexError({ code: "ENOENT" }, "").message, "Rex is not available.");
		assert.equal(describeRexError({ killed: true }, "").message, "Rex did not answer in time.");
		assert.equal(describeRexError({ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }, "").message, "Rex returned too much output.");
		assert.equal(describeRexError({ code: 1 }, "\x1b[31msession not found\x1b[0m").message, "session not found");
		const aborted = new AbortController();
		aborted.abort();
		assert.equal(describeRexError(new Error("nope"), "", aborted.signal).kind, "aborted");
	});

	test("rejects malformed JSON without guessing", () => {
		assert.throws(
			() => parseSessionView("not json"),
			(error: unknown) => error instanceof RexError && error.kind === "response",
		);
		assert.throws(
			() => parseProgramStatus("[]"),
			(error: unknown) => error instanceof RexError && error.kind === "response",
		);
	});
});
