import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	captureBlock,
	closeBlock,
	parseSessions,
	parseSpawnJson,
	resolveSpawnSession,
	RexCliError,
	spawnWindow,
	spawnWindowArgs,
	waitBlock,
	type RexCliResult,
	type RexCliRunner,
} from "../rex-cli.ts";

class FakeRunner implements RexCliRunner {
	calls: Array<{ args: string[]; timeoutMs: number }> = [];
	constructor(private readonly handler: (args: string[]) => RexCliResult | Promise<RexCliResult>) {}
	async run(args: string[], options: { timeoutMs: number }): Promise<RexCliResult> {
		this.calls.push({ args, timeoutMs: options.timeoutMs });
		return this.handler(args);
	}
}

const okResult = (stdout = "", stderr = ""): RexCliResult => ({ stdout, stderr, code: 0, timedOut: false });
const failResult = (code: number, stderr = "", stdout = ""): RexCliResult => ({ stdout, stderr, code, timedOut: false });

describe("spawn command building", () => {
	test("local spawn args use window new, keep-open, no focus, env and argv", () => {
		const args = spawnWindowArgs({
			host: "local",
			label: "Worker 1",
			cwd: "/work/app",
			argv: ["pi", "--name", "Worker 1", "Fix it."],
			env: [["PI_REX_AGENT", "worker-1"], ["PI_REX_PARENT", "Main"]],
		});
		assert.ok(args.includes("--autostart=false"));
		assert.ok(!args.includes("-S"));
		assert.deepEqual(args.slice(args.indexOf("window"), args.indexOf("window") + 4), ["window", "new", "Worker 1", "-c"]);
		assert.ok(args.includes("--keep-open"));
		assert.ok(args.includes("--focus=false"));
		assert.ok(args.includes("--json"));
		assert.deepEqual(args.slice(args.indexOf("--env"), args.indexOf("--env") + 2), ["--env", "PI_REX_AGENT=worker-1"]);
		assert.deepEqual(args.slice(args.indexOf("--")), ["--", "pi", "--name", "Worker 1", "Fix it."]);
	});

	test("remote spawn adds -S before the subcommand and a session when given", () => {
		const args = spawnWindowArgs({ host: "vps", label: "x", cwd: "/home/jordan/project", argv: ["pi"], session: "session:abc-123" });
		assert.deepEqual(args.slice(0, 2), ["-S", "vps"]);
		assert.ok(args.includes("-s"));
		assert.equal(args[args.indexOf("-s") + 1], "session:abc-123");
	});

	test("parses block_ids[0] or block_id and rejects missing ids", () => {
		const parsed = parseSpawnJson(JSON.stringify({ window_id: "window:w1", block_ids: ["block:b1"], revision: 4 }));
		assert.deepEqual(parsed, { windowId: "window:w1", blockId: "block:b1", raw: { window_id: "window:w1", block_ids: ["block:b1"], revision: 4 } });
		assert.equal(parseSpawnJson(JSON.stringify({ block_id: "block:b2" })).blockId, "block:b2");
		assert.throws(() => parseSpawnJson("{}"), RexCliError);
		assert.throws(() => parseSpawnJson("not json"), RexCliError);
		assert.throws(() => parseSpawnJson(""), RexCliError);
	});

	test("spawnWindow surfaces Rex CLI errors and timeouts", async () => {
		const command = { host: "local", label: "x", cwd: "/work", argv: ["pi"] };
		const errored = new FakeRunner(() => failResult(2, "executable \"pi\" not found in PATH"));
		await assert.rejects(() => spawnWindow(errored, command), /not found in PATH/);
		const timedOut = new FakeRunner(() => ({ stdout: "", stderr: "", code: 1, timedOut: true }));
		await assert.rejects(() => spawnWindow(timedOut, command), /did not answer in time/);
		const good = new FakeRunner(() => okResult(JSON.stringify({ block_ids: ["block:b1"] })));
		assert.equal((await spawnWindow(good, command)).blockId, "block:b1");
	});
});

describe("wait, capture and close", () => {
	test("wait returns the child exit status and payload; timeout is a clean result", async () => {
		const runner = new FakeRunner(() => okResult(JSON.stringify({ exit_status: 3 })));
		const waited = await waitBlock(runner, { host: "local", block: "block:b1", forSeconds: 5 });
		assert.equal(waited.exitCode, 0);
		assert.equal(waited.timedOut, false);
		assert.match(waited.output, /exit_status/);
		assert.deepEqual(runner.calls[0]!.args.slice(runner.calls[0]!.args.indexOf("wait")), ["wait", "block:b1", "--for", "5s", "--json"]);

		const timeoutRunner = new FakeRunner(() => ({ stdout: "", stderr: "", code: 1, timedOut: true }));
		assert.deepEqual(await waitBlock(timeoutRunner, { host: "local", block: "block:b1", forSeconds: 5 }), { exitCode: 1, timedOut: true, output: "" });

		const errorRunner = new FakeRunner(() => failResult(2, "block not found"));
		await assert.rejects(() => waitBlock(errorRunner, { host: "local", block: "block:b1", forSeconds: 5 }), /block not found/);
	});

	test("capture trims and uses the right block and host", async () => {
		const runner = new FakeRunner(() => okResult("line one\nline two\n  \n"));
		const text = await captureBlock(runner, { host: "pc", block: "block:b1" });
		assert.equal(text, "line one\nline two");
		const args = runner.calls[0]!.args;
		assert.deepEqual(args.slice(0, 2), ["-S", "pc"]);
		assert.ok(args.includes("capture") && args.includes("--trim") && args.includes("--unwrap"));
		const failed = new FakeRunner(() => failResult(3, "block not found"));
		await assert.rejects(() => captureBlock(failed, { host: "local", block: "block:b1" }), /block not found/);
	});

	test("close targets the block and surfaces errors", async () => {
		const runner = new FakeRunner(() => okResult());
		await closeBlock(runner, { host: "local", block: "block:b1" });
		assert.deepEqual(runner.calls[0]!.args.slice(runner.calls[0]!.args.indexOf("block")), ["block", "close", "block:b1"]);
		const failed = new FakeRunner(() => failResult(3, "not found"));
		await assert.rejects(() => closeBlock(failed, { host: "local", block: "block:b1" }), /not found/);
	});

	test("rejects invalid hosts and targets before invoking Rex", async () => {
		const runner = new FakeRunner(() => okResult());
		await assert.rejects(() => captureBlock(runner, { host: "bad\nhost", block: "block:b1" }), /Invalid Rex host/);
		await assert.rejects(() => captureBlock(runner, { host: "local", block: "--oops" }), /Invalid Rex target/);
		assert.equal(runner.calls.length, 0);
	});
});

describe("remote session resolution", () => {
	test("local spawns use the current session (no -s)", async () => {
		const runner = new FakeRunner(() => okResult());
		assert.equal(await resolveSpawnSession(runner, { host: "local" }), undefined);
		assert.equal(runner.calls.length, 0);
	});

	test("a preset session wins and is validated", async () => {
		const runner = new FakeRunner(() => okResult());
		assert.equal(await resolveSpawnSession(runner, { host: "vps", session: "session:abc-123" }), "session:abc-123");
		assert.equal(runner.calls.length, 0);
		await assert.rejects(() => resolveSpawnSession(runner, { host: "vps", session: "bad id" }), /Invalid session id/);
	});

	test("a remote host with one session resolves it; none or several fail with guidance", async () => {
		const one = new FakeRunner(() => okResult(JSON.stringify({ sessions: [{ session_id: "session:abc-123", label: "work" }] })));
		assert.equal(await resolveSpawnSession(one, { host: "vps" }), "session:abc-123");
		assert.deepEqual(one.calls[0]!.args.slice(0, 2), ["-S", "vps"]);

		const none = new FakeRunner(() => okResult(JSON.stringify({ sessions: [] })));
		await assert.rejects(() => resolveSpawnSession(none, { host: "vps" }), /No Rex session/);

		const many = new FakeRunner(() =>
			okResult(JSON.stringify({ sessions: [{ session_id: "session:a" }, { session_id: "session:b" }] })),
		);
		await assert.rejects(() => resolveSpawnSession(many, { host: "vps" }), /set "session" on the preset.*session:a, session:b/);
	});

	test("parseSessions ignores malformed entries", () => {
		assert.deepEqual(parseSessions(JSON.stringify({ sessions: [{ session_id: "session:ok" }, { session_id: "nope" }, null] })), [
			{ sessionId: "session:ok" },
		]);
		assert.deepEqual(parseSessions(""), []);
		assert.throws(() => parseSessions("not json"), RexCliError);
	});
});
