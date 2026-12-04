import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
	appendEntry,
	createDoc,
	createShell,
	deriveState,
	detectEntryDrift,
	evidenceFrom,
	getMeta,
	hashContent,
	metaStatusAfter,
	parseDoc,
	progress,
	refreshState,
	setMeta,
	setBody,
	slugify,
	stamp,
} from "../ledger.ts";

const NOW = "2025-11-30T13:10:00.000Z";

function doc(): string {
	return createDoc({
		title: "Auth token refresh",
		goal: "Refresh tokens without a frozen clock bug.",
		doneWhen: ["tests cover both header forms"],
		steps: [
			{ title: "Add clock injection", files: "src/auth.ts", verify: "bun test auth.test.ts" },
			{ title: "Cover Retry-After", files: "src/auth.ts", verify: "bun test http.test.ts" },
		],
		planModel: "anthropic/claude-opus-4-5:high",
		implementModel: "openai/gpt-6.2-sol:medium",
		now: NOW,
	});
}

describe("createDoc", () => {
	test("round-trips through parseDoc", () => {
		const md = doc();
		const parsed = parseDoc(md);
		assert.equal(parsed.title, "Auth token refresh");
		assert.equal(parsed.meta.slug, "auth-token-refresh");
		assert.equal(parsed.meta.status, "draft");
		assert.equal(parsed.meta.planModel, "anthropic/claude-opus-4-5:high");
		assert.match(parsed.goal, /frozen clock/);
		assert.deepEqual(parsed.doneWhen, ["tests cover both header forms"]);
		assert.deepEqual(parsed.steps.map((s) => s.id), ["S1", "S2"]);
		assert.equal(parsed.steps[0].verify, "bun test auth.test.ts");
		assert.deepEqual(parsed.entries, []);
	});

	test("rejects a plan with no steps or no verify", () => {
		assert.throws(() => createDoc({ title: "x", goal: "g", doneWhen: [], steps: [], now: NOW }), /at least one step/);
		assert.throws(
			() => createDoc({ title: "x", goal: "g", doneWhen: [], steps: [{ title: "s", verify: "  " }], now: NOW }),
			/no verify/,
		);
	});

	test("escapes pipes in table cells", () => {
		const md = createDoc({
			title: "pipes",
			goal: "g",
			doneWhen: [],
			steps: [{ title: "run a | b", verify: "x" }],
			now: NOW,
		});
		assert.match(md, /run a \\\| b/);
		assert.equal(parseDoc(md).steps[0].title, "run a | b");
	});
});

describe("appendEntry", () => {
	test("preserves the prefix byte-for-byte and numbers per kind", () => {
		const md = doc();
		const a = appendEntry(md, { kind: "F", author: "plan", verb: "finding", body: "clock is frozen", now: NOW });
		assert.ok(a.doc.startsWith(md.trimEnd()));
		assert.equal(a.entry.id, "F1");

		const b = appendEntry(a.doc, { kind: "F", author: "plan", verb: "finding", body: "second", now: NOW });
		const c = appendEntry(b.doc, { kind: "D", author: "plan", verb: "decision", body: "inject clock", now: NOW });
		assert.equal(b.entry.id, "F2");
		assert.equal(c.entry.id, "D1");
		assert.deepEqual(parseDoc(c.doc).entries.map((e) => e.id), ["F1", "F2", "D1"]);
	});

	test("a step transition needs a step ref", () => {
		assert.throws(() => appendEntry(doc(), { kind: "T", author: "plan", verb: "start", now: NOW }), /step reference/);
	});

	test("derived state tracks start/done/blocked", () => {
		let md = doc();
		md = appendEntry(md, { kind: "T", author: "implement", verb: "start", refs: ["S1"], now: NOW }).doc;
		assert.equal(deriveState(md).steps[0].status, "active");

		md = appendEntry(md, {
			kind: "T",
			author: "implement",
			verb: "done",
			refs: ["S1"],
			body: "**Evidence:** `bun test auth.test.ts` → 12 passed",
			now: NOW,
		}).doc;
		const state = deriveState(md);
		assert.equal(state.steps[0].status, "done");
		assert.match(state.steps[0].evidence ?? "", /12 passed/);
		assert.equal(state.counts.done, 1);

		md = appendEntry(md, {
			kind: "T",
			author: "implement",
			verb: "blocked",
			refs: ["S2"],
			body: "needs the clock PR",
			now: NOW,
		}).doc;
		assert.equal(deriveState(md).steps[1].status, "blocked");
	});

	test("the derived state block is refreshed on append", () => {
		let md = doc();
		assert.match(md, /S1 ○ · S2 ○/);
		md = appendEntry(md, {
			kind: "T",
			author: "implement",
			verb: "done",
			refs: ["S1"],
			body: "**Evidence:** test output",
			now: NOW,
		}).doc;
		assert.match(md, /S1 ✓ · S2 ○/);
		assert.match(md, /1\/2 verified/);
	});

	test("superseded keeps the step but drops it from the checklist count", () => {
		let md = doc();
		md = appendEntry(md, { kind: "T", author: "user", verb: "superseded", refs: ["S2"], body: "out of scope", now: NOW }).doc;
		const state = deriveState(md);
		assert.equal(state.steps[1].status, "superseded");
		assert.equal(state.steps[1].reason, "out of scope");
		assert.deepEqual(progress(state), { done: 0, total: 1 });
		assert.match(md, /0\/1 verified/);
	});
});

describe("plan state machine", () => {
	test("progress excludes superseded steps from the denominator", () => {
		let md = doc();
		md = appendEntry(md, { kind: "T", author: "implement", verb: "done", refs: ["S1"], body: "**Evidence:** ok", now: NOW }).doc;
		md = appendEntry(md, { kind: "T", author: "user", verb: "superseded", refs: ["S2"], body: "dropped", now: NOW }).doc;
		const state = deriveState(md);
		assert.deepEqual(progress(state), { done: 1, total: 1 });
		assert.match(md, /1\/1 verified/);
	});

	test("metaStatusAfter walks approved → executing → done", () => {
		assert.equal(metaStatusAfter(deriveState(doc()), "draft"), "draft");
		assert.equal(metaStatusAfter(deriveState(doc()), "approved"), "approved");
		assert.equal(metaStatusAfter(deriveState(doc()), "abandoned"), "abandoned");

		const started = deriveState(appendEntry(doc(), { kind: "T", author: "implement", verb: "start", refs: ["S1"], now: NOW }).doc);
		assert.equal(metaStatusAfter(started, "approved"), "executing");

		let all = doc();
		all = appendEntry(all, { kind: "T", author: "implement", verb: "done", refs: ["S1"], body: "**Evidence:** x", now: NOW }).doc;
		assert.equal(metaStatusAfter(deriveState(all), "executing"), "executing");
		all = appendEntry(all, { kind: "T", author: "implement", verb: "done", refs: ["S2"], body: "**Evidence:** y", now: NOW }).doc;
		assert.equal(metaStatusAfter(deriveState(all), "executing"), "done");
	});

	test("detectEntryDrift reports a shrunken ledger", () => {
		const md = doc();
		const count = parseDoc(md).entries.length;
		assert.equal(detectEntryDrift(md, null), null);
		assert.equal(detectEntryDrift(md, count), null);
		assert.deepEqual(detectEntryDrift(md, count + 2), { expected: count + 2, actual: count });
	});
});

describe("shell and body", () => {
	test("createShell makes a draft with an empty body and a ledger", () => {
		const md = createShell({ title: "Auth refresh", goal: "Make refresh safe.", now: NOW });
		const parsed = parseDoc(md);
		assert.equal(parsed.meta.slug, "auth-refresh");
		assert.equal(parsed.meta.status, "draft");
		assert.match(parsed.goal, /Make refresh safe/);
		assert.equal(parsed.steps.length, 0);
		assert.match(md, /## Ledger/);
	});

	test("setBody fills Goal / Done when / Steps and keeps the ledger", () => {
		let md = createShell({ title: "Auth refresh", now: NOW });
		md = appendEntry(md, { kind: "F", author: "plan", verb: "finding", body: "found it", now: NOW }).doc;
		const filled = setBody(
			md,
			{
				goal: "Refresh tokens without a frozen clock.",
				doneWhen: ["tests cover both header forms"],
				steps: [{ title: "Inject the clock", files: "src/auth.ts", verify: "node --test auth.test.ts" }],
			},
			"Token refresh",
		);
		const parsed = parseDoc(filled);
		assert.equal(parsed.title, "Token refresh");
		assert.match(parsed.goal, /frozen clock/);
		assert.deepEqual(parsed.doneWhen, ["tests cover both header forms"]);
		assert.equal(parsed.steps.length, 1);
		assert.equal(parsed.steps[0].id, "S1");
		assert.equal(parsed.entries.length, 1);
		assert.equal(parsed.entries[0].id, "F1");
	});

	test("setBody is idempotent", () => {
		const body = {
			goal: "A sufficiently long goal for the plan document.",
			doneWhen: ["x"],
			steps: [{ title: "s", verify: "v" }],
		};
		const once = setBody(createShell({ title: "T", now: NOW }), body);
		assert.equal(setBody(once, body), once);
	});
});

describe("meta and state mutation", () => {
	test("setMeta rewrites only the meta block", () => {
		const md = doc();
		const next = setMeta(md, { status: "approved", approved: NOW });
		assert.equal(getMeta(next).status, "approved");
		assert.equal(getMeta(next).approved, NOW);
		const before = md.slice(md.indexOf("<!-- plan:state:begin"));
		const after = next.slice(next.indexOf("<!-- plan:state:begin"));
		assert.equal(after, before);
	});

	test("refreshState is idempotent", () => {
		const md = appendEntry(doc(), { kind: "F", author: "plan", verb: "finding", body: "x", now: NOW }).doc;
		assert.equal(refreshState(md), md);
	});

	test("hash changes when content changes", () => {
		const md = doc();
		const h = hashContent(md);
		assert.equal(hashContent(md), h);
		assert.notEqual(hashContent(appendEntry(md, { kind: "N", author: "plan", verb: "note", now: NOW }).doc), h);
	});
});

describe("helpers", () => {
	test("slugify", () => {
		assert.equal(slugify("Auth Token Refresh!"), "auth-token-refresh");
		assert.equal(slugify("  --weird--  "), "weird");
	});

	test("stamp drops millis", () => {
		assert.equal(stamp("2025-11-30T13:10:00.000Z"), "2025-11-30T13:10Z");
	});

	test("evidenceFrom", () => {
		assert.equal(evidenceFrom("**Evidence:** `bun test` → ok\n\n**Note:** hi"), "`bun test` → ok");
		assert.equal(evidenceFrom("just prose"), null);
	});
});
