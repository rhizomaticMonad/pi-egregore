import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import recall from "../index.ts";
import { GHOST_DURATION_MS } from "../ghost.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;
type Custom = (factory: (...args: any[]) => any) => Promise<unknown>;
type InputResult = { consume?: boolean; data?: string } | undefined;
type InputListener = (data: string) => InputResult;
type Entry = { id: string; parentId?: string | null; type: string; message?: { role: string; content?: unknown }; text?: string };
type Command = { description?: string; handler: (args: string, ctx: unknown) => Promise<void> };
/** A session tree the host can navigate, mirroring Pi's `ctx.navigateTree`. */
type Host = { entries?: Entry[] };

function harness(mode = "tui", custom?: Custom, host?: Host) {
	const handlers = new Map<string, Handler>();
	const commands = new Map<string, Command>();
	// Pi defers work requested from `agent_settled` until every handler has finished.
	const deferred: string[] = [];
	const pi = {
		on(event: string, handler: Handler) {
			handlers.set(event, handler);
			return () => handlers.delete(event);
		},
		registerCommand(name: string, options: Command) {
			commands.set(name, options);
		},
		sendUserMessage(content: string) {
			deferred.push(content);
		},
	};
	recall(pi as unknown as Parameters<typeof recall>[0]);

	const listeners = new Set<InputListener>();
	let aborts = 0;
	let idle = true;
	const notices: string[] = [];
	const ui = {
		text: "",
		getEditorText() {
			return this.text;
		},
		setEditorText(text: string) {
			this.text = text;
		},
		onTerminalInput(handler: InputListener) {
			listeners.add(handler);
			return () => listeners.delete(handler);
		},
		notify(message: string) {
			notices.push(message);
		},
		...(custom ? { custom } : {}),
	};
	const entries: Entry[] = host?.entries ?? [];
	let leaf: string | null | undefined;
	const navigations: { id: string; options: Record<string, unknown> | undefined }[] = [];
	let navigationFails = false;
	let navigationCancelled = false;
	const navigateTree = async (id: string, options?: Record<string, unknown>) => {
		navigations.push({ id, options });
		if (navigationFails) throw new Error("Wait for the current response to finish before navigating the session tree.");
		if (navigationCancelled) return { cancelled: true };
		// Pi fills an empty Composer with the stored message text.
		const target = entries.find((entry) => entry.id === id);
		if (target?.text && !ui.text.trim()) ui.text = target.text;
		return { cancelled: false };
	};
	const ctx = {
		mode,
		ui,
		isIdle: () => idle,
		abort: () => {
			aborts += 1;
		},
		...(host
			? {
					sessionManager: {
						getEntries: () => entries.slice(),
						getLeafId: () => leaf ?? entries.at(-1)?.id ?? null,
					},
					navigateTree,
				}
			: {}),
	};

	// A live TUI installs the terminal listener on session start; each harness is
	// one such session from the outset. The lifecycle tests emit it themselves.
	handlers.get("session_start")?.({ type: "session_start" }, ctx);

	const drain = async (): Promise<void> => {
		while (deferred.length > 0) {
			const text = deferred.shift()!;
			const command = commands.get(text.slice(1).split(" ")[0]);
			assert.ok(command, `command for ${text}`);
			await command.handler("", ctx);
		}
	};
	const emit = async (type: string, payload: Record<string, unknown> = {}) => {
		const result = await emitParked(type, payload);
		// Run what a settled abort asked Pi to run after the handlers finished.
		await drain();
		return result;
	};
	const emitParked = async (type: string, payload: Record<string, unknown> = {}) => {
		const handler = handlers.get(type);
		assert.ok(handler, `handler for ${type}`);
		return handler({ type, ...payload }, ctx);
	};

	const send = (data: string): InputResult => {
		for (const listener of [...listeners]) {
			const result = listener(data);
			if (result?.consume) return result;
		}
		return undefined;
	};

	return {
		emit,
		emitParked,
		drain,
		ui,
		send,
		entries,
		navigations,
		notices,
		commands,
		/** Append an entry the way Pi persists it: the run's message lands after `before_agent_start`. */
		append(entry: Entry) {
			entries.push(entry);
		},
		/** Run a registered command the way a person typing it would. */
		async command(name: string, args = "") {
			const command = commands.get(name);
			assert.ok(command, `command ${name}`);
			await command.handler(args, ctx);
		},
		failNavigation() {
			navigationFails = true;
		},
		cancelNavigation() {
			navigationCancelled = true;
		},
		setIdle(value: boolean) {
			idle = value;
		},
		/** Where the session sits, for a branch that is not the newest thing in the file. */
		setLeaf(id: string | null) {
			leaf = id;
		},
		get aborts() {
			return aborts;
		},
		get listenerCount() {
			return listeners.size;
		},
	};
}

async function start(h: ReturnType<typeof harness>, text: string, expanded = text) {
	await h.emit("input", { source: "interactive", text });
	await h.emit("before_agent_start", { messageType: "user", prompt: expanded });
}

/** Interrupt the running turn the way Shift+Escape does, then let it settle. */
async function stop(h: ReturnType<typeof harness>) {
	h.setIdle(false);
	assert.deepEqual(h.send("\x1b[27;2u"), { consume: true }, "Shift+Escape is consumed before the editor");
	h.setIdle(true);
	await h.emit("agent_settled", { aborted: true });
}

/** The message Pi persists for the run that just started. */
const userEntry = (id: string, text?: string): Entry => ({ id, type: "message", message: { role: "user" }, text });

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
	await stop(h);
	assert.equal(h.ui.text, "explain the bug");
});

test("a completed run leaves the Composer alone and does not leak into the next abort", async () => {
	const h = harness();
	await start(h, "finished prompt");
	await h.emit("agent_settled", { aborted: false });
	assert.equal(h.ui.text, "");
	await start(h, "next prompt");
	await stop(h);
	assert.equal(h.ui.text, "next prompt");
});

test("an existing draft is kept below the restored prompt", async () => {
	const h = harness();
	h.ui.text = "what I typed while it ran";
	await start(h, "the interrupted request");
	await stop(h);
	assert.equal(h.ui.text, "the interrupted request\n\nwhat I typed while it ran");
});

test("an identical draft is not duplicated", async () => {
	const h = harness();
	h.ui.text = "same";
	await start(h, "same");
	await stop(h);
	assert.equal(h.ui.text, "same");
});

test("a mid-run steer does not replace the prompt that started the run", async () => {
	const h = harness();
	await start(h, "original");
	await h.emit("input", { source: "interactive", text: "actually, try this", streamingBehavior: "steer" });
	await stop(h);
	assert.equal(h.ui.text, "original");
});

test("a follow-up that starts its own run is the prompt restored for that run", async () => {
	const h = harness();
	await start(h, "first");
	await h.emit("agent_settled", { aborted: false });
	await h.emit("input", { source: "interactive", text: "second", streamingBehavior: "followUp" });
	await h.emit("before_agent_start", { messageType: "user", prompt: "second" });
	await stop(h);
	assert.equal(h.ui.text, "second");
});

test("an expanded skill command returns the raw text the person typed", async () => {
	const h = harness();
	await h.emit("input", { source: "interactive", text: "/skill:review" });
	await h.emit("before_agent_start", { messageType: "user", prompt: "# Review\n\nDo the review." });
	await stop(h);
	assert.equal(h.ui.text, "/skill:review");
});

test("stale inputs handled by another extension do not displace the current prompt", async () => {
	const h = harness();
	await h.emit("input", { source: "interactive", text: "ping" });
	await start(h, "real request");
	await stop(h);
	assert.equal(h.ui.text, "real request");
});

test("an aborted run rewinds to the message that started it, with no summary", async () => {
	const h = harness("tui", undefined, {});
	await start(h, "explain the bug");
	// Pi persists the run's own message after `before_agent_start`.
	h.append(userEntry("u1", "explain the bug"));
	h.append({ id: "a1", type: "message", message: { role: "assistant" } });
	await stop(h);
	assert.deepEqual(h.navigations, [{ id: "u1", options: { summarize: false } }]);
	assert.equal(h.ui.text, "explain the bug");
});

test("the rewind starts after the run's own message, not the previous turn", async () => {
	const h = harness("tui", undefined, {});
	h.append(userEntry("u0"));
	h.append({ id: "a0", type: "message", message: { role: "assistant" } });
	await start(h, "second request");
	h.append(userEntry("u1"));
	h.append({ id: "a1", type: "message", message: { role: "assistant" } });
	await stop(h);
	assert.deepEqual(h.navigations.map((navigation) => navigation.id), ["u1"], "the earlier turn stays on the branch");
});

test("a draft typed during the run survives the rewind", async () => {
	const h = harness("tui", undefined, {});
	await start(h, "the interrupted request");
	h.append(userEntry("u1", "the interrupted request"));
	h.ui.text = "what I typed while it ran";
	await stop(h);
	assert.equal(h.navigations.length, 1);
	assert.equal(h.ui.text, "the interrupted request\n\nwhat I typed while it ran");
});

test("the typed words replace the stored message Pi puts in an empty Composer", async () => {
	const h = harness("tui", undefined, {});
	await start(h, "/skill:review", "# Review\n\nDo the review.");
	h.append(userEntry("u1", "# Review\n\nDo the review."));
	await stop(h);
	assert.equal(h.ui.text, "/skill:review");
});

test("a cancelled navigation leaves the branch and still returns the text", async () => {
	const h = harness("tui", undefined, {});
	await start(h, "abandoned");
	h.append(userEntry("u1"));
	h.cancelNavigation();
	await stop(h);
	assert.equal(h.navigations.length, 1);
	assert.equal(h.ui.text, "abandoned");
});

test("a refused navigation still returns the text", async () => {
	const h = harness("tui", undefined, {});
	await start(h, "abandoned");
	h.append(userEntry("u1"));
	h.failNavigation();
	await stop(h);
	assert.equal(h.ui.text, "abandoned");
});

test("a completed run neither rewinds nor returns the prompt", async () => {
	const h = harness("tui", undefined, {});
	await start(h, "finished");
	h.append(userEntry("u1"));
	await h.emit("agent_settled", { aborted: false });
	assert.equal(h.navigations.length, 0);
	assert.equal(h.ui.text, "");
});

test("a non-TUI session does not rewind", async () => {
	const h = harness("rpc", undefined, {});
	await start(h, "rpc prompt");
	h.append(userEntry("u1"));
	await h.emit("agent_settled", { aborted: true });
	assert.equal(h.navigations.length, 0);
});

test("the recall command says so when no turn is waiting", async () => {
	const h = harness();
	await h.command("recall");
	assert.deepEqual(h.notices, ["Nothing to recall."]);
	assert.equal(h.ui.text, "");
});

test("a new run takes the parked turn away before the recall command arrives", async () => {
	const h = harness("tui", undefined, {});
	await start(h, "abandoned");
	h.append(userEntry("u1"));
	// Pi defers the command, so a run can start in between.
	await h.emitParked("agent_settled", { aborted: true });
	await h.emit("agent_start");
	await h.drain();
	assert.equal(h.navigations.length, 0, "the settled turn is not replayed over the new run");
	assert.equal(h.ui.text, "");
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
		await stop(h);
		assert.equal(h.ui.text, "prompt");
		assert.equal(customCalls, 0);
	});
});

test("motion work draws the ghost band after the words have landed", async () => {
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
		await stop(h);
		assert.equal(h.ui.text, "prompt", "the words never wait for the band");
		assert.equal(customCalls, 1, "the band still draws the arrival");
		await WAIT();
		assert.equal(h.ui.text, "prompt", "the band cannot take the words back");
	});
});

test("a ghost band that cannot open leaves the restored words alone", async () => {
	await withMotion(JSON.stringify({ motion: "work" }), async () => {
		const h = harness("tui", () => {
			throw new Error("no overlay here");
		});
		await start(h, "prompt");
		await stop(h);
		assert.equal(h.ui.text, "prompt");
	});
});

test("a new run dismisses the band without touching the words", async () => {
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
		await stop(h);
		await h.emit("agent_start");
		await WAIT();
		assert.equal(h.ui.text, "prompt", "the prompt is the person's, not the band's");
	});
});

test("Shift+Escape stops an active run through Pi's abort handler", async () => {
	const h = harness();
	await h.emit("session_start");
	await start(h, "long task");
	h.setIdle(false);
	assert.deepEqual(h.send("\x1b[27;2u"), { consume: true });
	assert.equal(h.aborts, 1);
});

test("both xterm and Kitty Shift+Escape encodings stop the run", async () => {
	for (const sequence of ["\x1b[27;2u", "\x1b[27;2;27~"]) {
		const h = harness();
		await h.emit("session_start");
		h.setIdle(false);
		assert.deepEqual(h.send(sequence), { consume: true }, JSON.stringify(sequence));
		assert.equal(h.aborts, 1);
	}
});

test("a Shift+Escape stop returns the prompt above the draft and rewinds", async () => {
	const h = harness("tui", undefined, {});
	await h.emit("session_start");
	await start(h, "the interrupted request");
	h.append(userEntry("u1", "the interrupted request"));
	h.ui.text = "what I typed while it ran";
	await stop(h);
	assert.equal(h.ui.text, "the interrupted request\n\nwhat I typed while it ran");
	assert.deepEqual(h.navigations, [{ id: "u1", options: { summarize: false } }]);
});

test("Shift+Escape while idle takes back the last message on the branch", async () => {
	const h = harness("tui", undefined, {
		entries: [
			{ id: "u1", parentId: null, type: "message", message: { role: "user", content: "the question I already asked" }, text: "the question I already asked" },
			{ id: "a1", parentId: "u1", type: "message", message: { role: "assistant" } },
		],
	});
	await h.emit("session_start");
	assert.deepEqual(h.send("\x1b[27;2u"), { consume: true });
	assert.equal(h.aborts, 0, "nothing is running, so nothing is stopped");
	await h.drain();
	assert.deepEqual(h.navigations, [{ id: "u1", options: { summarize: false } }]);
	assert.equal(h.ui.text, "the question I already asked");
});

test("an idle recall restores the text I typed, not the expanded prompt", async () => {
	const h = harness("tui", undefined, { entries: [] });
	await h.emit("session_start");
	await start(h, "plan my day", "/plan my day");
	h.append({ id: "u1", parentId: null, type: "message", message: { role: "user", content: "/plan my day" }, text: "/plan my day" });
	await h.emit("agent_settled", { aborted: false });
	h.send("\x1b[27;2u");
	await h.drain();
	assert.equal(h.ui.text, "plan my day");
});

test("an idle recall follows the leaf, not the newest entry in the session file", async () => {
	const h = harness("tui", undefined, {
		entries: [
			{ id: "u1", parentId: null, type: "message", message: { role: "user", content: "first question" }, text: "first question" },
			{ id: "a1", parentId: "u1", type: "message", message: { role: "assistant" } },
			{ id: "u2", parentId: "a1", type: "message", message: { role: "user", content: "second question" }, text: "second question" },
			{ id: "a2", parentId: "u2", type: "message", message: { role: "assistant" } },
		],
	});
	h.setLeaf("a1");
	await h.emit("session_start");
	assert.deepEqual(h.send("\x1b[27;2u"), { consume: true });
	await h.drain();
	assert.deepEqual(h.navigations, [{ id: "u1", options: { summarize: false } }]);
	assert.equal(h.ui.text, "first question", "the alternative branch is not the last message here");
});

test("Shift+Escape while idle with nothing sent keeps its native meaning", async () => {
	const fresh = harness();
	await fresh.emit("session_start");
	assert.equal(fresh.send("\x1b[27;2u"), undefined);
	assert.equal(fresh.aborts, 0);
	const answered = harness("tui", undefined, {
		entries: [{ id: "a1", parentId: null, type: "message", message: { role: "assistant" } }],
	});
	await answered.emit("session_start");
	assert.equal(answered.send("\x1b[27;2u"), undefined, "no message of mine to take back");
	await answered.drain();
	assert.equal(answered.navigations.length, 0);
});

test("plain Escape is left to Pi and does not return the prompt", async () => {
	const h = harness("tui", undefined, {});
	await h.emit("session_start");
	await start(h, "original");
	h.append(userEntry("u1", "original"));
	h.setIdle(false);
	assert.equal(h.send("\x1b"), undefined, "the raw listener leaves plain Escape alone");
	assert.equal(h.aborts, 0);
	h.setIdle(true);
	await h.emit("agent_settled", { aborted: true });
	assert.equal(h.ui.text, "");
	assert.equal(h.navigations.length, 0, "the normal interrupt leaves the branch alone");
});

test("a plain Escape abort parks its turn for /recall", async () => {
	const h = harness("tui", undefined, {});
	await h.emit("session_start");
	await start(h, "original");
	h.append(userEntry("u1", "original"));
	h.setIdle(false);
	h.send("\x1b");
	h.setIdle(true);
	await h.emit("agent_settled", { aborted: true });
	await h.command("recall");
	assert.deepEqual(h.navigations, [{ id: "u1", options: { summarize: false } }]);
	assert.equal(h.ui.text, "original");
});

test("a Shift+Escape key release is not a stop", async () => {
	const h = harness();
	await h.emit("session_start");
	await start(h, "running");
	h.setIdle(false);
	assert.equal(h.send("\x1b[27;2:3u"), undefined);
	assert.equal(h.aborts, 0);
});

test("a Shift+Escape recall does not leak into the next run", async () => {
	const h = harness();
	await h.emit("session_start");
	await start(h, "first");
	await stop(h);
	assert.equal(h.ui.text, "first");
	await start(h, "second");
	h.setIdle(false);
	h.send("\x1b");
	h.setIdle(true);
	await h.emit("agent_settled", { aborted: true });
	assert.equal(h.ui.text, "first", "the second run's plain stop recalls nothing");
});

test("session start replaces the terminal listener and shutdown removes it", async () => {
	const h = harness();
	await h.emit("session_start");
	await h.emit("session_start");
	assert.equal(h.listenerCount, 1);
	await h.emit("session_shutdown");
	assert.equal(h.listenerCount, 0);
});

test("non-TUI sessions do not listen for raw input", async () => {
	const h = harness("rpc");
	await h.emit("session_start");
	assert.equal(h.listenerCount, 0);
});
