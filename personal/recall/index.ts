/**
 * Recall — an interrupted run's prompt returns to the Composer.
 *
 * Pi restores queued steering and follow-up messages when a run is aborted,
 * but not the prompt that started the run. This extension puts that prompt
 * back above whatever draft is already in the editor, the same way Pi joins
 * queued messages with the current draft. It never modifies the transcript.
 *
 * It does not intercept Escape: the abort happens first, then this reacts to
 * `agent_settled`. Egregore's double-Escape and pi-vim's modes keep their own
 * behavior. A steer sent mid-run is left to Pi's native queue restoration; the
 * run's starting prompt is the one returned.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

function restore(prompt: string, ctx: ExtensionContext): void {
	if (!prompt.trim() || ctx.mode !== "tui") return;
	const draft = ctx.ui.getEditorText();
	if (draft.trim() === prompt.trim()) return;
	ctx.ui.setEditorText([prompt, draft].filter((text) => text.trim()).join("\n\n"));
}

export default function recall(pi: ExtensionAPI): void {
	// Raw interactive input, before skill/template expansion. Steers are not run
	// starters; Pi already returns queued ones to the editor on abort.
	let pending: string[] = [];
	let runPrompt: string | undefined;

	const reset = (): void => {
		pending = [];
		runPrompt = undefined;
	};

	pi.on("input", (event) => {
		if (event.source !== "interactive" || event.streamingBehavior === "steer") return;
		pending.push(event.text);
	});

	pi.on("before_agent_start", (event) => {
		if (event.messageType !== "user" || pending.length === 0) return;
		// `event.prompt` is after expansion; prefer the raw text the person typed.
		// An exact match also drops stale entries from inputs another extension handled.
		const exact = pending.findLastIndex((text) => text === event.prompt);
		runPrompt = exact >= 0 ? pending[exact] : pending[pending.length - 1];
		pending = [];
	});

	pi.on("agent_settled", (event, ctx) => {
		const prompt = runPrompt;
		runPrompt = undefined;
		if (!event.aborted || prompt === undefined) return;
		restore(prompt, ctx);
	});

	pi.on("session_start", reset);
	pi.on("session_shutdown", reset);
}
