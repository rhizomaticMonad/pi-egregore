import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { appendEntry, createDoc, setMeta } from "../ledger.ts";
import { clearConfirmedUnverified, formatValidation, validatePlan } from "../validate.ts";

const NOW = "2025-11-30T13:10:00.000Z";

function validDoc(): string {
	return createDoc({
		title: "Retry handling",
		goal: "Make the HTTP client honour both delta-seconds and HTTP-date Retry-After headers.",
		doneWhen: ["both header forms covered by tests"],
		steps: [
			{ title: "Parse both header forms", files: "src/http.ts", verify: "node --test test/http.test.ts" },
			{ title: "Add regression tests", files: "test/http.test.ts", verify: "node --test test/http.test.ts" },
		],
		planModel: "anthropic/claude-opus-4-5",
		now: NOW,
	});
}

describe("validatePlan", () => {
	test("accepts a well-formed plan", () => {
		const result = validatePlan(validDoc());
		assert.equal(result.ok, true, formatValidation(result));
		assert.equal(result.issues.filter((i) => i.level === "error").length, 0);
	});

	test("rejects a plan with no steps", () => {
		const md = validDoc().replace(/\| S1 \|[\s\S]*?\| S2 \|[^\n]*\n/, "");
		const result = validatePlan(md);
		assert.equal(result.ok, false);
		assert.ok(result.issues.some((i) => i.code === "steps"));
	});

	test("rejects a step with no verification", () => {
		const md = validDoc().replace("| node --test test/http.test.ts |", "| — |");
		const result = validatePlan(md);
		assert.equal(result.ok, false);
		assert.ok(result.issues.some((i) => i.code === "step-verify"));
	});

	test("rejects a short goal", () => {
		const md = validDoc().replace(/## Goal\n\n[^\n]+/, "## Goal\n\ntoo short");
		const result = validatePlan(md);
		assert.ok(result.issues.some((i) => i.code === "goal"));
	});

	test("rejects unresolved questions and accepts answered ones", () => {
		let md = appendEntry(validDoc(), {
			kind: "Q",
			author: "plan",
			verb: "open",
			body: "Should retries be capped at 3 or configurable?",
			now: NOW,
		}).doc;
		let result = validatePlan(md);
		assert.equal(result.ok, false);
		assert.ok(result.issues.some((i) => i.code === "open-question"));

		md = appendEntry(md, {
			kind: "A",
			author: "plan",
			verb: "assumption",
			refs: ["Q1"],
			body: "Configurable, default 3 (matches existing config shape).",
			now: NOW,
		}).doc;
		result = validatePlan(md);
		assert.equal(result.ok, true, formatValidation(result));
	});

	test("rejects unverified markers above the ledger", () => {
		const md = validDoc().replace("Make the HTTP client", "Make the HTTP client (unverified — src/http.ts:88)");
		const result = validatePlan(md);
		assert.equal(result.ok, false);
		assert.ok(result.issues.some((i) => i.code === "unverified"));
	});

	test("warns when no plan model is recorded", () => {
		const md = createDoc({
			title: "No model",
			goal: "A goal that is long enough to pass the minimum length check.",
			doneWhen: ["x"],
			steps: [{ title: "s", verify: "y" }],
			now: NOW,
		});
		const result = validatePlan(md);
		assert.equal(result.ok, true);
		assert.ok(result.issues.some((i) => i.code === "no-plan-model" && i.level === "warning"));
	});

	test("rejects done steps in a draft", () => {
		let md = validDoc();
		md = appendEntry(md, {
			kind: "T",
			author: "implement",
			verb: "done",
			refs: ["S1"],
			body: "**Evidence:** test output",
			now: NOW,
		}).doc;
		const result = validatePlan(md);
		assert.ok(result.issues.some((i) => i.code === "premature-done"));
	});

	test("accepts a done step once the plan is approved", () => {
		let md = setMeta(validDoc(), { status: "approved" });
		md = appendEntry(md, {
			kind: "T",
			author: "implement",
			verb: "done",
			refs: ["S1"],
			body: "**Evidence:** test output",
			now: NOW,
		}).doc;
		assert.equal(validatePlan(md, { blockUnverified: true }).ok, true);
	});
});

describe("formatValidation", () => {
	test("summarizes errors", () => {
		const md = validDoc().replace("| node --test test/http.test.ts |", "| — |");
		const text = formatValidation(validatePlan(md));
		assert.match(text, /Plan has 1 error/);
		assert.match(text, /step-verify/);
	});
});

describe("clearConfirmedUnverified", () => {
	test("clears a marker confirmed by a ledger entry", () => {
		let md = validDoc().replace("Make the HTTP client", "Make the HTTP client (unverified — src/http.ts:88)");
		md = appendEntry(md, {
			kind: "F",
			author: "plan",
			verb: "finding",
			body: "Read src/http.ts:88 — the header parsing is there and handles delta-seconds only.",
			now: NOW,
		}).doc;
		const cleared = clearConfirmedUnverified(md);
		assert.doesNotMatch(cleared, /unverified — src\/http\.ts:88/);
		assert.match(cleared, /confirmed \(src\/http\.ts:88\)/);
	});

	test("leaves unconfirmed markers alone", () => {
		let md = validDoc().replace("Make the HTTP client", "Make the HTTP client (unverified — src/other.ts:1)");
		md = appendEntry(md, { kind: "F", author: "plan", verb: "finding", body: "unrelated", now: NOW }).doc;
		assert.match(clearConfirmedUnverified(md), /unverified — src\/other\.ts:1/);
	});
});
