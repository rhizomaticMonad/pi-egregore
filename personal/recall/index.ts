/**
 * Recall — an interrupted run's prompt returns to the Composer.
 *
 * Pi restores queued steering and follow-up messages when a run is aborted,
 * but not the prompt that started the run. This extension puts that prompt
 * back above whatever draft is already in the editor, the same way Pi joins
 * queued messages with the current draft. It never modifies the transcript.
 *
 * The prompt first crosses a one-row ghost band above the Composer; the exact
 * text is set when the band finishes. Plain Escape stays Pi's interrupt: the
 * abort happens first, then this reacts to `agent_settled`, so Egregore's
 * double-Escape and pi-vim's modes keep their own behavior. Shift+Escape is
 * the explicit stop: it goes through Pi's own abort handler but deliberately
 * skips that restore. A steer sent mid-run is left to Pi's native queue
 * restoration; the run's starting prompt is the one returned.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, parseKey } from "@earendil-works/pi-tui";
import {
	compactPrompt,
	GHOST_MAX_DRAFT_LINES,
	motionOff,
	startGhost,
	type GhostController,
	type GhostHost,
} from "./ghost.ts";

/** Shift+Escape is a distinct key only on terminals that report modifiers. */
function isPlainStop(data: string): boolean {
	return !isKeyRelease(data) && parseKey(data) === "shift+escape";
}

export default function recall(pi: ExtensionAPI): void {
	// Raw interactive input, before skill/template expansion. Steers are not run
	// starters; Pi already returns queued ones to the editor on abort.
	let pending: string[] = [];
	let runPrompt: string | undefined;
	let active: GhostController | undefined;
	// The next aborted settle came from Shift+Escape, so skip the recall.
	let plainStop = false;
	let unlisten: (() => void) | undefined;
	// Incrementing the epoch makes a late animation callback powerless after a
	// new run, session switch or shutdown has already taken the editor over.
	let epoch = 0;

	const apply = (prompt: string, ctx: ExtensionContext): void => {
		if (!prompt.trim() || ctx.mode !== "tui") return;
		const draft = ctx.ui.getEditorText();
		if (draft.trim() === prompt.trim()) return;
		ctx.ui.setEditorText([prompt, draft].filter((text) => text.trim()).join("\n\n"));
	};

	const cancelActive = (): void => {
		epoch += 1;
		active?.cancel();
		active = undefined;
	};

	const reset = (): void => {
		cancelActive();
		pending = [];
		runPrompt = undefined;
		plainStop = false;
	};

	const restore = (prompt: string, ctx: ExtensionContext): void => {
		// A second abort finishes the first restore before carrying the new one.
		active?.finish();
		active = undefined;
		const mine = ++epoch;

		if (!prompt.trim() || ctx.mode !== "tui") return;
		const draft = ctx.ui.getEditorText();
		if (draft.trim() === prompt.trim()) return;

		const custom = (ctx.ui as { custom?: unknown }).custom;
		const lineCount = draft.length === 0 ? 1 : draft.split(/\r?\n/).length;
		if (!compactPrompt(prompt) || lineCount > GHOST_MAX_DRAFT_LINES || typeof custom !== "function") {
			apply(prompt, ctx);
			return;
		}

		let skip = false;
		try {
			skip = motionOff();
		} catch {
			skip = true;
		}
		if (skip) {
			apply(prompt, ctx);
			return;
		}

		const controller = startGhost(ctx.ui as unknown as GhostHost, draft, prompt, () => {
			if (mine !== epoch) return;
			active = undefined;
			apply(prompt, ctx);
		});
		if (controller) active = controller;
		else apply(prompt, ctx);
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

	pi.on("agent_start", () => {
		// If the person has already started the next run, the previous prompt is
		// theirs to resend from the transcript, not to place under the new one.
		cancelActive();
	});

	pi.on("agent_settled", (event, ctx) => {
		const prompt = runPrompt;
		const stop = plainStop;
		runPrompt = undefined;
		plainStop = false;
		if (!event.aborted || prompt === undefined || stop) return;
		restore(prompt, ctx);
	});

	pi.on("session_start", (_event, ctx) => {
		reset();
		unlisten?.();
		// Raw input runs before the focused editor, so this also stops a run while
		// pi-vim is in insert mode, where plain Escape only changes mode.
		unlisten = ctx.mode === "tui" ? ctx.ui.onTerminalInput((data) => {
			if (!isPlainStop(data) || ctx.isIdle()) return;
			plainStop = true;
			ctx.abort();
			return { consume: true };
		}) : undefined;
	});

	pi.on("session_shutdown", () => {
		reset();
		unlisten?.();
		unlisten = undefined;
	});
}
