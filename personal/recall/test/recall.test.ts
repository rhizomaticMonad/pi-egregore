import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import recall from "../index.ts";
import { GHOST_DURATION_MS } from "../ghost.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;
type Custom = (factory: (...args: any[]) => any) => Promise<unknown>;

function harness(mode = "tui", custom?: Custom) {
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
		...(custom ? { custom } : {}),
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

async function withMotion(value: string, run: () => Promise<void>) {
	const dir = mkdtempSync(join(tmpdir(), "recall-motion-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		writeFileSync(join(dir, "pi-composer.json"), value);
		await run();
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(dir, { recursive: true, force: true });
	}
}

const WAIT = () => new Promise((resolve) => setTimeout(resolve, GHOST_DURATION_MS + 80));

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

test("motion off restores immediately and opens no overlay", async () => {
	await withMotion(JSON.stringify({ motion: "off" }), async () => {
		let customCalls = 0;
		const h = harness("tui", () => {
			customCalls += 1;
			return new Promise(() => {});
		});
		await start(h, "prompt");
		await h.emit("agent_settled", { aborted: true });
		assert.equal(h.ui.text, "prompt");
		assert.equal(customCalls, 0);
	});
});

test("motion work crosses the ghost band before restoring", async () => {
	await withMotion(JSON.stringify({ motion: "work" }), async () => {
		let customCalls = 0;
		const h = harness("tui", (factory) => {
			customCalls += 1;
			factory(
				{ terminal: { columns: 80, rows: 24 }, requestRender() {} },
				{ fg: (_color: string, text: string) => text },
				undefined,
				() => {},
			);
			return new Promise(() => {});
		});
		await start(h, "prompt");
		await h.emit("agent_settled", { aborted: true });
		assert.equal(customCalls, 1);
		assert.equal(h.ui.text, "", "the text waits for the band to finish");
		await WAIT();
		assert.equal(h.ui.text, "prompt");
	});
});

test("a new run cancels the ghost restore", async () => {
	await withMotion(JSON.stringify({ motion: "work" }), async () => {
		const h = harness("tui", (factory) => {
			factory(
				{ terminal: { columns: 80, rows: 24 }, requestRender() {} },
				{ fg: (_color: string, text: string) => text },
				undefined,
				() => {},
			);
			return new Promise(() => {});
		});
		await start(h, "prompt");
		await h.emit("agent_settled", { aborted: true });
		await h.emit("agent_start");
		await WAIT();
		assert.equal(h.ui.text, "", "the next run owns the editor, not the old prompt");
	});
});
