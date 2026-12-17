import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	allowedHosts,
	commandAllowed,
	defaultSettings,
	describeSettings,
	effectiveModel,
	loadSettings,
	parseSettings,
	presetNames,
	resolveCwd,
	resolveModelSelector,
	spawnAllowed,
	type Identity,
	type RexSettings,
} from "../settings.ts";

function parsed(raw: unknown): RexSettings {
	const result = parseSettings(raw);
	assert.ok(result.ok, !result.ok ? result.error : "");
	return result.settings;
}

const BASE = {
	version: 1,
	models: { task: "provider/task-model:high", fast: "provider/fast", alias: "@task" },
	defaults: { model: "@task", thinking: "medium" },
	rules: { roots: { local: ["~/code", "/work"], vps: ["/home/jordan/project"] }, maxDepth: 2, allowModelOverride: true },
	presets: {
		worker: { description: "Build things", kind: "agent", model: "@task", thinking: "high", instructions: "Be careful.", tools: ["read", "bash"], spawns: ["scout"] },
		scout: { kind: "agent", description: "Look around", tools: ["read", "grep"] },
		oneshot: { kind: "task", description: "Run once" },
		logs: { kind: "command", argv: ["npm", "test"], cwd: "/work/app" },
	},
};

describe("pi-rex.json loading and validation", () => {
	test("a missing file uses built-in defaults with local root at the session directory", () => {
		const dir = mkdtempSync(join(tmpdir(), "rex-settings-"));
		try {
			const loaded = loadSettings(join(dir, "pi-rex.json"));
			assert.equal(loaded.ok, true);
			if (!loaded.ok) return;
			assert.equal(loaded.source, "default");
			assert.deepEqual(loaded.settings.rules.roots, { local: ["."] });
			assert.deepEqual(presetNames(loaded.settings), ["task", "worker"]);
			assert.equal(loaded.settings.rules.maxDepth, 1);
			assert.equal(loaded.settings.rules.allowModelOverride, false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("malformed JSON and unknown versions fail closed", () => {
		const dir = mkdtempSync(join(tmpdir(), "rex-settings-"));
		try {
			const broken = join(dir, "broken.json");
			writeFileSync(broken, "{not json");
			const bad = loadSettings(broken);
			assert.equal(bad.ok, false);
			if (!bad.ok) assert.match(bad.error, /not valid JSON/);

			const future = join(dir, "future.json");
			writeFileSync(future, JSON.stringify({ version: 2 }));
			const newer = loadSettings(future);
			assert.equal(newer.ok, false);
			if (!newer.ok) assert.match(newer.error, /version 2 is not supported/);

			const wrong = parseSettings({ version: 1, rules: { maxDepth: -1 } });
			assert.equal(wrong.ok, false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("a valid file parses roles, defaults, rules and presets; roots array means local", () => {
		const settings = parsed(BASE);
		assert.equal(settings.models.task, "provider/task-model:high");
		assert.equal(settings.defaults.thinking, "medium");
		assert.equal(settings.rules.maxDepth, 2);
		assert.equal(settings.rules.allowModelOverride, true);
		assert.deepEqual(presetNames(settings), ["logs", "oneshot", "scout", "worker"]);
		assert.deepEqual(allowedHosts(settings), ["local", "vps"]);

		const localOnly = parsed({ version: 1, rules: { roots: ["~/code"] } });
		assert.deepEqual(localOnly.rules.roots, { local: ["~/code"] });
		// No presets key keeps the built-in presets; an explicit empty object has none.
		assert.deepEqual(presetNames(localOnly), ["task", "worker"]);
		assert.deepEqual(presetNames(parsed({ version: 1, presets: {} })), []);
	});

	test("invalid presets, roots and flags return clear errors", () => {
		assert.equal(parseSettings({ version: 1, presets: { "bad name": {} } }).ok, false);
		assert.equal(parseSettings({ version: 1, presets: { x: { kind: "nope" } } }).ok, false);
		assert.equal(parseSettings({ version: 1, presets: { x: { kind: "command" } } }).ok, false);
		assert.equal(parseSettings({ version: 1, presets: { x: { spawns: [] } } }).ok, false);
		assert.equal(parseSettings({ version: 1, presets: { x: { thinking: "ultra" } } }).ok, false);
		assert.equal(parseSettings({ version: 1, rules: { roots: { "bad host!": ["/x"] } } }).ok, false);
		assert.equal(parseSettings({ version: 1, rules: { commands: ["npm", ""] } }).ok, false);
	});
});

describe("model roles and overrides", () => {
	test("resolves @role aliases, including aliases of aliases", () => {
		const settings = parsed(BASE);
		assert.deepEqual(resolveModelSelector(settings, "@task"), { ok: true, selector: "provider/task-model:high" });
		assert.deepEqual(resolveModelSelector(settings, "@alias"), { ok: true, selector: "provider/task-model:high" });
		assert.deepEqual(resolveModelSelector(settings, "anthropic/model"), { ok: true, selector: "anthropic/model" });
	});

	test("missing roles and cycles fail closed", () => {
		const settings = parsed({ version: 1, models: { a: "@b", b: "@a" } });
		const missing = resolveModelSelector(settings, "@nope");
		assert.equal(missing.ok, false);
		if (!missing.ok) assert.match(missing.error, /@nope/);
		const cycle = resolveModelSelector(settings, "@a");
		assert.equal(cycle.ok, false);
		if (!cycle.ok) assert.match(cycle.error, /cycle/);
	});

	test("preset model wins over defaults and overrides are rule-gated", () => {
		const settings = parsed(BASE);
		const preset = settings.presets.worker!;
		const inherited = effectiveModel(settings, preset);
		assert.deepEqual(inherited, { ok: true, value: { model: "provider/task-model:high", thinking: "high" } });

		const defaulted = effectiveModel(settings, settings.presets.scout!);
		assert.deepEqual(defaulted, { ok: true, value: { model: "provider/task-model:high", thinking: "medium" } });

		const override = effectiveModel(settings, preset, { model: "@fast", thinking: "low" });
		assert.deepEqual(override, { ok: true, value: { model: "provider/fast", thinking: "low" } });

		const locked = parsed({ ...BASE, rules: { ...BASE.rules, allowModelOverride: false } });
		const refused = effectiveModel(locked, locked.presets.worker!, { model: "@fast" });
		assert.equal(refused.ok, false);
		if (!refused.ok) assert.match(refused.error, /allowModelOverride/);

		const badThinking = effectiveModel(settings, preset, { thinking: "ultra" });
		assert.equal(badThinking.ok, false);
	});

	test("defaults can be absent so Pi's own model default applies", () => {
		const settings = parsed({ version: 1, presets: { worker: { kind: "agent" } } });
		assert.deepEqual(effectiveModel(settings, settings.presets.worker!), { ok: true, value: {} });
	});
});

describe("hosts, roots and command guardrails", () => {
	test("local cwd must resolve inside an allowed root", () => {
		const settings = parsed({ version: 1, rules: { roots: { local: ["/work", "/code"] } } });
		const inside = resolveCwd(settings, "local", "/work/app", "/tmp/session");
		assert.deepEqual(inside, { ok: true, host: "local", cwd: "/work/app" });
		const relative = resolveCwd(settings, "local", "sub/dir", "/work/app");
		assert.deepEqual(relative, { ok: true, host: "local", cwd: join("/work/app", "sub", "dir") });
		const outside = resolveCwd(settings, "local", "/etc", "/work/app");
		assert.equal(outside.ok, false);
		if (!outside.ok) assert.match(outside.error, /outside pi-rex\.json rules\.roots\.local/);
		const dotdot = resolveCwd(settings, "local", "/work/../etc", "/work/app");
		assert.equal(dotdot.ok, false);
	});

	test("default roots use the session cwd, and unknown hosts are refused", () => {
		const settings = defaultSettings();
		const inside = resolveCwd(settings, "local", ".", "/srv/project");
		assert.deepEqual(inside, { ok: true, host: "local", cwd: resolve("/srv/project") });
		const outside = resolveCwd(settings, "local", "/srv/other", "/srv/project");
		assert.equal(outside.ok, false);
		const host = resolveCwd(settings, "vps", "/home/jordan", "/srv/project");
		assert.equal(host.ok, false);
		if (!host.ok) assert.match(host.error, /not allowed/);
	});

	test("remote hosts need absolute roots and cwd", () => {
		const settings = parsed({ version: 1, rules: { roots: { vps: ["/home/jordan/project"] } } });
		const ok = resolveCwd(settings, "vps", "/home/jordan/project/src", "/ignored");
		assert.deepEqual(ok, { ok: true, host: "vps", cwd: "/home/jordan/project/src" });
		const missing = resolveCwd(settings, "vps", undefined, "/ignored");
		assert.equal(missing.ok, false);
		const relative = resolveCwd(settings, "vps", "project/src", "/ignored");
		assert.equal(relative.ok, false);
		const outside = resolveCwd(settings, "vps", "/home/jordan/other", "/ignored");
		assert.equal(outside.ok, false);
		const localMissing = parsed({ version: 1, rules: { roots: { vps: ["/home/jordan"] } } });
		assert.equal(resolveCwd(localMissing, "local", ".", "/work").ok, false);
		const badRoot = parsed({ version: 1, rules: { roots: { vps: ["relative/path"] } } });
		assert.equal(resolveCwd(badRoot, "vps", "/x", "/ignored").ok, false);
	});

	test("rules.commands restricts command presets by exact path or basename", () => {
		const open = parsed({ version: 1, rules: {} });
		assert.equal(commandAllowed(open, ["npm", "test"]).ok, true);
		const restricted = parsed({ version: 1, rules: { commands: ["npm", "/usr/bin/pytest"] } });
		assert.equal(commandAllowed(restricted, ["npm", "test"]).ok, true);
		assert.equal(commandAllowed(restricted, ["/usr/local/bin/npm", "test"]).ok, true);
		assert.equal(commandAllowed(restricted, ["/usr/bin/pytest", "-q"]).ok, true);
		const denied = commandAllowed(restricted, ["rm", "-rf", "/"]);
		assert.equal(denied.ok, false);
		if (!denied.ok) assert.match(denied.error, /rules\.commands/);
	});
});

describe("depth and spawn allowlist", () => {
	const settings = parsed(BASE);
	const main: Identity = { agentId: "Main", depth: 0 };
	const child: Identity = { agentId: "worker-1", depth: 1, parent: "Main", preset: "worker", spawns: ["scout"] };

	test("main can spawn until maxDepth", () => {
		assert.equal(spawnAllowed(settings, main, "worker").ok, true);
		assert.equal(spawnAllowed(settings, { ...main, depth: 2 }, "worker").ok, false);
		assert.equal(spawnAllowed(settings, { ...main, depth: 1 }, "worker").ok, true);
	});

	test("a spawned child obeys its spawns allowlist, including none and wildcard", () => {
		assert.equal(spawnAllowed(settings, child, "scout").ok, true);
		const denied = spawnAllowed(settings, child, "worker");
		assert.equal(denied.ok, false);
		if (!denied.ok) assert.match(denied.error, /spawns allowlist/);
		const none: Identity = { ...child, spawns: [] };
		assert.equal(spawnAllowed(settings, none, "scout").ok, false);
		const any: Identity = { ...child, spawns: ["*"] };
		assert.equal(spawnAllowed(settings, any, "worker").ok, true);
	});
});

describe("/rex summary", () => {
	test("names the source, rules, roles, presets and identity", () => {
		const settings = parsed(BASE);
		const text = describeSettings(
			{ ok: true, settings, source: "file", filePath: "/tmp/pi-rex.json" },
			{ agentId: "worker-1", depth: 1, parent: "Main", preset: "worker", spawns: ["scout"] },
		);
		assert.match(text, /pi-rex\.json v1/);
		assert.match(text, /\/tmp\/pi-rex\.json/);
		assert.match(text, /worker-1 · depth 1 · child of Main · preset worker · may spawn: scout/);
		assert.match(text, /vps: \/home\/jordan\/project/);
		assert.match(text, /@task → provider\/task-model:high/);
		assert.match(text, /worker \[agent · local\] — model provider\/task-model:high · thinking high · spawns scout/);
		assert.match(text, /logs \[command · local · \/work\/app\]/);
		assert.match(text, /Defaults: default @task · thinking medium/);
	});

	test("reports built-in defaults when no file exists", () => {
		const settings = defaultSettings();
		const text = describeSettings({ ok: true, settings, source: "default", filePath: "x" });
		assert.match(text, /built-in defaults/);
		assert.match(text, /worker \[agent · local\]/);
	});
});
