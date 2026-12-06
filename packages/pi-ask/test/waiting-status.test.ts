import assert from "node:assert/strict";
import { test } from "node:test";
import { getKeybindings } from "@earendil-works/pi-tui";
import registerQuestions from "../extensions/questions.ts";

/** Pi reports OSC 7501 program status only for a dialog that declares what it waits for. */
const theme = { fg: (_role: string, text: string) => text, bg: (_role: string, text: string) => text, bold: (text: string) => text };

function harness() {
	const tools = new Map<string, any>();
	registerQuestions({ on() {}, registerTool(tool: any) { tools.set(tool.name, tool); }, events: { emit() {} } } as any);
	const opened: Array<{ options: any }> = [];
	const ctx: any = {
		hasUI: true, mode: "tui", cwd: process.cwd(),
		sessionManager: { getSessionId: () => "waiting-status-test", getBranch: () => [] },
		ui: {
			custom(factory: any, options: any) {
				opened.push({ options });
				return new Promise(resolve => {
					const component = factory({ terminal: { rows: 40 }, requestRender() {} }, theme, getKeybindings(), resolve);
					component.focused = true;
				});
			},
		},
	};
	return { tools, ctx, opened };
}

/** The tool body waits on the UI lock, so the sheet opens a tick after execute() returns. */
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test("a waiting consult question declares blocked status to the terminal", async () => {
	const h = harness();
	const controller = new AbortController();
	const pending = h.tools.get("consult").execute("call-1", { questions: [{ question: "Which scope?" }] }, controller.signal, undefined, h.ctx);
	await tick();
	assert.deepEqual(h.opened[0]?.options, { overlay: false, blocked: { kind: "question", message: "Waiting for your answer" } });
	controller.abort();
	await pending;
});

test("a batched consult names how many questions wait", async () => {
	const h = harness();
	const controller = new AbortController();
	const questions = ["Which scope?", "Who reviews it?", "When is it due?"].map(question => ({ question }));
	const pending = h.tools.get("consult").execute("call-2", { questions }, controller.signal, undefined, h.ctx);
	await tick();
	assert.deepEqual(h.opened[0]?.options, { overlay: false, blocked: { kind: "question", message: "3 questions waiting" } });
	controller.abort();
	await pending;
});

test("cancelling the sheet closes the dialog so the blocked report ends", async () => {
	const h = harness();
	const controller = new AbortController();
	const pending = h.tools.get("consult").execute("call-3", { questions: [{ question: "Which scope?" }] }, controller.signal, undefined, h.ctx);
	await tick();
	assert.equal(h.opened.length, 1);
	controller.abort();
	const result = await pending;
	assert.equal(result.details.status, "cancelled");
	// Pi clears the blocked entry when the visible dialog closes; the sheet must therefore finish, not linger.
	assert.equal(h.opened[0]?.options.blocked.kind, "question");
});
