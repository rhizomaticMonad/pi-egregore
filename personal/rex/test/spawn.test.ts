import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { join } from "node:path";
import { buildChildEnv, buildPiArgv, planSpawn } from "../spawn.ts";
import { parseSettings, type Identity, type RexSettings } from "../settings.ts";

function makeSettings(raw: unknown): RexSettings {
	const result = parseSettings(raw);
	assert.ok(result.ok, !result.ok ? result.error : "");
	return result.settings;
}

const SETTINGS = makeSettings({
	version: 1,
	models: { task: "provider/task:high", fast: "provider/fast" },
	defaults: { model: "@task" },
	rules: {
		roots: { local: ["/work"], vps: ["/home/jordan/project"] },
		maxDepth: 2,
		allowModelOverride: true,
		commands: ["npm", "tail"],
	},
	presets: {
		worker: {
			description: "Build",
			kind: "agent",
			model: "@task",
			thinking: "high",
			instructions: "Stay in scope.",
			tools: ["read", "edit", "bash"],
			spawns: ["scout", "reviewer"],
		},
		scout: { kind: "agent", description: "Read only", model: "@fast", tools: ["read", "grep"] },
		oneshot: { kind: "task", description: "Headless task" },
		logs: { kind: "command", argv: ["tail", "-f", "app.log"], cwd: "/work/app" },
		remote: { kind: "agent", host: "vps", cwd: "/home/jordan/project/api", pi: "/home/jordan/.local/bin/pi", session: "session:abc-123" },
	},
});

const MAIN: Identity = { agentId: "Main", depth: 0 };
const CHILD: Identity = { agentId: "worker-1", depth: 1, parent: "Main", preset: "worker", spawns: ["scout", "reviewer"] };

function plan(request: Record<string, unknown>, identity: Identity = MAIN, sessionCwd = "/work/repo") {
	return planSpawn(SETTINGS, request, { sessionCwd, identity });
}

function mustPlan(request: Record<string, unknown>, identity: Identity = MAIN, sessionCwd = "/work/repo") {
	const result = plan(request, identity, sessionCwd);
	assert.ok(result.ok, !result.ok ? result.error : "");
	return result.plan;
}

describe("planSpawn guardrails", () => {
	test("requires a known preset and a non-empty brief for agent/task presets", () => {
		const empty = planSpawn(SETTINGS, {}, { sessionCwd: "/work/repo", identity: MAIN });
		assert.equal(empty.ok, false);
		if (!empty.ok) assert.match(empty.error, /needs a preset name/);

		const unknown = plan({ preset: "nope", brief: "x" });
		assert.equal(unknown.ok, false);
		if (!unknown.ok) assert.match(unknown.error, /Unknown preset "nope"/);

		const noBrief = plan({ preset: "worker" });
		assert.equal(noBrief.ok, false);
		if (!noBrief.ok) assert.match(noBrief.error, /needs a brief/);

		const tooLong = plan({ preset: "worker", brief: "x".repeat(16_001) });
		assert.equal(tooLong.ok, false);
		if (!tooLong.ok) assert.match(tooLong.error, /@path/);

		const command = mustPlan({ preset: "logs" });
		assert.equal(command.kind, "command");
	});

	test("enforces maxDepth and the parent's spawns allowlist", () => {
		const deep: Identity = { agentId: "worker-1", depth: 2, parent: "Main", spawns: ["scout"] };
		const depth = plan({ preset: "scout", brief: "look" }, deep);
		assert.equal(depth.ok, false);
		if (!depth.ok) assert.match(depth.error, /depth limit/);

		const childAllowed = mustPlan({ preset: "scout", brief: "look" }, CHILD);
		assert.equal(childAllowed.presetName, "scout");

		const childDenied = plan({ preset: "worker", brief: "build" }, CHILD);
		assert.equal(childDenied.ok, false);
		if (!childDenied.ok) assert.match(childDenied.error, /spawns allowlist/);

		const noSpawns = plan({ preset: "scout", brief: "look" }, { ...CHILD, spawns: [] });
		assert.equal(noSpawns.ok, false);
	});

	test("rejects hosts not named in rules.roots and cwd outside that host's roots", () => {
		const badHost = plan({ preset: "worker", brief: "x", host: "pc" });
		assert.equal(badHost.ok, false);
		if (!badHost.ok) assert.match(badHost.error, /not allowed/);

		const outside = plan({ preset: "worker", brief: "x", cwd: "/elsewhere" });
		assert.equal(outside.ok, false);
		if (!outside.ok) assert.match(outside.error, /outside/);

		const override = mustPlan({ preset: "worker", brief: "x", cwd: "/work/other" });
		assert.equal(override.cwd, join("/work/other"));

		const remote = mustPlan({ preset: "remote", brief: "x" });
		assert.equal(remote.host, "vps");
		assert.equal(remote.cwd, "/home/jordan/project/api");
		assert.equal(remote.session, "session:abc-123");
		assert.equal(remote.piPath, "/home/jordan/.local/bin/pi");
	});

	test("model overrides are gated and roles resolve", () => {
		const locked = makeSettings({
			version: 1,
			models: { task: "provider/task" },
			rules: { roots: ["/work"], maxDepth: 1, allowModelOverride: false },
			presets: { worker: { kind: "agent" } },
		});
		const refused = planSpawn(locked, { preset: "worker", brief: "x", model: "provider/other" }, { sessionCwd: "/work/repo", identity: MAIN });
		assert.equal(refused.ok, false);
		if (!refused.ok) assert.match(refused.error, /allowModelOverride/);

		const overridden = mustPlan({ preset: "worker", brief: "x", model: "@fast", thinking: "low" });
		assert.equal(overridden.model, "provider/fast");
		assert.equal(overridden.thinking, "low");

		const missingRole = plan({ preset: "worker", brief: "x", model: "@nope" });
		assert.equal(missingRole.ok, false);
	});

	test("command presets obey rules.commands", () => {
		const deniedSettings = makeSettings({
			version: 1,
			rules: { roots: ["/work"], commands: ["npm"] },
			presets: { logs: { kind: "command", argv: ["tail", "-f", "app.log"], cwd: "/work" } },
		});
		const denied = planSpawn(deniedSettings, { preset: "logs" }, { sessionCwd: "/work/app", identity: MAIN });
		assert.equal(denied.ok, false);
		if (!denied.ok) assert.match(denied.error, /rules\.commands/);
	});
});

describe("spawn argv and child environment", () => {
	test("builds a steerable agent argv with model, thinking, name, tools and instructions", () => {
		const plan = mustPlan({ preset: "worker", brief: "Fix the parser.", name: "Parser Fix" });
		assert.deepEqual(plan.piArgv, [
			"pi",
			"--model", "provider/task:high",
			"--thinking", "high",
			"--name", "Parser Fix",
			"--tools", "read,edit,bash",
			"--append-system-prompt", "Stay in scope.",
			"Fix the parser.",
		]);
		assert.equal(plan.label, "Parser Fix");
		assert.equal(plan.agentIdHint, "Parser Fix");
		assert.deepEqual(plan.childSpawns, ["scout", "reviewer"]);
		assert.equal(buildPiArgv(plan)[0], "pi");
	});

	test("headless task presets add -p before the brief", () => {
		const plan = mustPlan({ preset: "oneshot", brief: "Answer with OK." });
		assert.deepEqual(plan.piArgv, ["pi", "--model", "provider/task:high", "--name", "oneshot", "-p", "Answer with OK."]);
		assert.equal(plan.kind, "task");
	});

	test("command presets use their argv and need no agent id", () => {
		const plan = mustPlan({ preset: "logs", name: "App logs" });
		assert.equal(plan.needsAgentId, false);
		assert.deepEqual(plan.commandArgv, ["tail", "-f", "app.log"]);
		assert.equal(plan.piArgv, undefined);
		assert.deepEqual(plan.childSpawns, undefined);
	});

	test("child environment carries identity, depth, preset and spawn allowlist", () => {
		const plan = mustPlan({ preset: "worker", brief: "x", name: "worker" });
		assert.deepEqual(buildChildEnv(plan, MAIN, "worker-1"), [
			["PI_REX_AGENT", "worker-1"],
			["PI_REX_PARENT", "Main"],
			["PI_REX_DEPTH", "1"],
			["PI_REX_PRESET", "worker"],
			["PI_REX_SPAWNS", "scout,reviewer"],
		]);
		const leaf = mustPlan({ preset: "scout", brief: "look" }, CHILD);
		const childEnv = buildChildEnv(leaf, CHILD, "scout-1");
		assert.deepEqual(childEnv.at(-1), ["PI_REX_SPAWNS", ""]);
		assert.equal(childEnv.find(([name]) => name === "PI_REX_DEPTH")?.[1], "2");
	});
});
