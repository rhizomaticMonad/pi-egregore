import assert from "node:assert/strict";
import { test } from "node:test";
import recall from "../index.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;

function harness(mode = "tui") {
	const handlers = new Map<string, Handler>();
	const pi = {
		on(event: string, handler: Handler) {
			handlers.set(event, handler);
			return () => handlers.delete(event);
		},
	};
	recall(pi as unknown as Parameters<typeof recall>[0]);

	const ui = {
		text: "",
		getEditorText() {
			return this.text;
		},
		setEditorText(text: string) {
			this.text = text;
		},
	};
	const ctx = { mode, ui };

	const emit = async (type: string, payload: Record<string, unknown> = {}) => {
		const handler = handlers.get(type);
		assert.ok(handler, `handler for ${type}`);
		return handler({ type, ...payload }, ctx);
	};

	return { emit, ui };
}

async function start(h: ReturnType<typeof harness>, text: string) {
	await h.emit("input", { source: "interactive", text });
	await h.emit("before_agent_start", { messageType: "user", prompt: text });
}

test("an aborted run puts its prompt back in an empty Composer", async () => {
	const h = harness();
	await start(h, "explain the bug");
	await h.emit("agent_settled", { aborted: true });
	assert.equal(h.ui.text, "explain the bug");
});

test("a completed run leaves the Composer alone and does not leak into the next abort", async () => {
	const h = harness();
	await start(h, "finished prompt");
	await h.emit("agent_settled", { aborted: false });
	assert.equal(h.ui.text, "");
	await start(h, "next prompt");
	await h.emit("agent_settled", { aborted: true });
	assert.equal(h.ui.text, "next prompt");
});

test("an existing draft is kept below the restored prompt", async () => {
	const h = harness();
	h.ui.text = "what I typed while it ran";
	await start(h, "the interrupted request");
	await h.emit("agent_settled", { aborted: true });
	assert.equal(h.ui.text, "the interrupted request\n\nwhat I typed while it ran");
});

test("an identical draft is not duplicated", async () => {
	const h = harness();
	h.ui.text = "same";
	await start(h, "same");
	await h.emit("agent_settled", { aborted: true });
	assert.equal(h.ui.text, "same");
});

test("a mid-run steer does not replace the prompt that started the run", async () => {
	const h = harness();
	await start(h, "original");
	await h.emit("input", { source: "interactive", text: "actually, try this", streamingBehavior: "steer" });
	await h.emit("agent_settled", { aborted: true });
	assert.equal(h.ui.text, "original");
});

test("a follow-up that starts its own run is the prompt restored for that run", async () => {
	const h = harness();
	await start(h, "first");
	await h.emit("agent_settled", { aborted: false });
	await h.emit("input", { source: "interactive", text: "second", streamingBehavior: "followUp" });
	await h.emit("before_agent_start", { messageType: "user", prompt: "second" });
	await h.emit("agent_settled", { aborted: true });
	assert.equal(h.ui.text, "second");
});

test("an expanded skill command returns the raw text the person typed", async () => {
	const h = harness();
	await h.emit("input", { source: "interactive", text: "/skill:review" });
	await h.emit("before_agent_start", { messageType: "user", prompt: "# Review\n\nDo the review." });
	await h.emit("agent_settled", { aborted: true });
	assert.equal(h.ui.text, "/skill:review");
});

test("stale inputs handled by another extension do not displace the current prompt", async () => {
	const h = harness();
	await h.emit("input", { source: "interactive", text: "ping" });
	await start(h, "real request");
	await h.emit("agent_settled", { aborted: true });
	assert.equal(h.ui.text, "real request");
});

test("extension and RPC inputs are never restored", async () => {
	const h = harness();
	await h.emit("input", { source: "extension", text: "injected" });
	await h.emit("before_agent_start", { messageType: "user", prompt: "injected" });
	await h.emit("agent_settled", { aborted: true });
	assert.equal(h.ui.text, "");
});

test("non-TUI modes do not write into the editor", async () => {
	const h = harness("rpc");
	await start(h, "rpc prompt");
	await h.emit("agent_settled", { aborted: true });
	assert.equal(h.ui.text, "");
});

test("session shutdown drops pending work", async () => {
	const h = harness();
	await start(h, "old session prompt");
	await h.emit("session_shutdown");
	await h.emit("agent_settled", { aborted: true });
	assert.equal(h.ui.text, "");
});
