import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
	ModelSwitcher,
	modelLabel,
	parseModelSpec,
	readSettings,
	resolveModel,
	specLabel,
} from "../model.ts";

const fakeModel = (provider: string, id: string) => ({ provider, id }) as never;

describe("parseModelSpec", () => {
	test("parses provider/id and optional thinking", () => {
		assert.deepEqual(parseModelSpec("anthropic/claude-opus-4-5:high"), {
			provider: "anthropic",
			id: "claude-opus-4-5",
			thinking: "high",
		});
		assert.deepEqual(parseModelSpec("openai/gpt-6.2-sol"), {
			provider: "openai",
			id: "gpt-6.2-sol",
			thinking: undefined,
		});
	});

	test("keeps slashes in the model id", () => {
		assert.deepEqual(parseModelSpec("openrouter/anthropic/claude-3.5"), {
			provider: "openrouter",
			id: "anthropic/claude-3.5",
			thinking: undefined,
		});
	});

	test("only strips a known thinking suffix", () => {
		assert.deepEqual(parseModelSpec("x/y:banana"), { provider: "x", id: "y:banana", thinking: undefined });
	});

	test("rejects malformed specs", () => {
		for (const bad of ["", "   ", "noslash", "/id", "provider/"]) {
			assert.equal(parseModelSpec(bad), null, bad);
		}
	});
});

describe("labels", () => {
	test("modelLabel and specLabel", () => {
		assert.equal(modelLabel(fakeModel("openai", "gpt")), "openai/gpt");
		assert.equal(specLabel(parseModelSpec("openai/gpt:low")), "openai/gpt:low");
		assert.equal(specLabel(null), "");
	});
});

describe("resolveModel", () => {
	test("uses find first, then the available list", () => {
		const exact = fakeModel("anthropic", "opus");
		const other = fakeModel("openai", "gpt");
		const registry = {
			find: (provider: string, id: string) => (provider === "anthropic" && id === "opus" ? exact : undefined),
			getAvailable: () => [other],
		};
		assert.equal(resolveModel(registry, "anthropic/opus"), exact);
		assert.equal(resolveModel(registry, "openai/gpt"), other);
		assert.equal(resolveModel(registry, "nope/nope"), null);
		assert.equal(resolveModel(registry, ""), null);
	});
});

describe("settings", () => {
	test("reads planMode settings from object or string", () => {
		assert.deepEqual(readSettings({ planMode: { planModel: "a/b:high", dir: "docs/plans" } }), {
			planModel: "a/b:high",
			implementModel: undefined,
			dir: "docs/plans",
			enabled: undefined,
			strictTools: undefined,
			notify: undefined,
		});
		assert.deepEqual(readSettings({ planMode: "a/b" }), { planModel: "a/b" });
		assert.deepEqual(readSettings({}), {});
		assert.deepEqual(readSettings(null), {});
	});
});

describe("ModelSwitcher", () => {
	function fakePi(result = true) {
		const calls: string[] = [];
		return {
			calls,
			setModel: async (model: { provider: string; id: string }) => {
				calls.push(`model:${model.provider}/${model.id}`);
				return result;
			},
			setThinkingLevel: (level: string) => calls.push(`thinking:${level}`),
		};
	}

	test("applies a request on flush", async () => {
		const pi = fakePi();
		const switcher = new ModelSwitcher();
		switcher.request(fakeModel("anthropic", "opus"), "high", "planning");
		assert.equal(switcher.isPending, true);
		const result = await switcher.flush(pi);
		assert.equal(result.ok, true);
		assert.deepEqual(pi.calls, ["model:anthropic/opus", "thinking:high"]);
		assert.equal(switcher.isPending, false);
	});

	test("reports missing auth and drops the switch", async () => {
		const pi = fakePi(false);
		const switcher = new ModelSwitcher();
		switcher.request(fakeModel("x", "y"), undefined, "planning");
		const result = await switcher.flush(pi);
		assert.equal(result.ok, false);
		assert.match(result.error ?? "", /authentication/);
		assert.equal(switcher.isPending, false);
	});

	test("defers while streaming, applies on the next flush", async () => {
		const pi = fakePi();
		const switcher = new ModelSwitcher();
		const deferred = await switcher.applyOrDefer(
			pi,
			{ isIdle: () => false },
			fakeModel("openai", "gpt"),
			"medium",
			"implementing",
		);
		assert.equal(deferred.deferred, true);
		assert.deepEqual(pi.calls, []);
		assert.equal(switcher.pendingLabel, "openai/gpt");

		const applied = await switcher.flush(pi);
		assert.equal(applied.ok, true);
		assert.deepEqual(pi.calls, ["model:openai/gpt", "thinking:medium"]);
	});

	test("applies immediately while idle", async () => {
		const pi = fakePi();
		const switcher = new ModelSwitcher();
		const result = await switcher.applyOrDefer(pi, { isIdle: () => true }, fakeModel("a", "b"), undefined, "x");
		assert.equal(result.deferred, undefined);
		assert.deepEqual(pi.calls, ["model:a/b"]);
	});
});
