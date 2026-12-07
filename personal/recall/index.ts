/**
 * Recall — an interrupted run's prompt returns to the Composer.
 *
 * Pi restores queued steering and follow-up messages when a run is aborted,
 * but not the prompt that started the run. This extension rewinds the branch
 * to just before that message, exactly like /tree on it with no summary, and
 * puts the prompt back above whatever draft is already in the editor, the same
 * way Pi joins queued messages with the current draft. The abandoned attempt
 * leaves the branch; the words you typed do not.
 *
 * The prompt first crosses a one-row ghost band above the Composer; the exact
 * text is set when the band finishes. Shift+Escape is the recall: it reads raw
 * terminal input before the editor, so it also reaches a run while pi-vim is in
 * insert mode, aborts through Pi's own handler and marks the turn for recall.
 * With no run going there is nothing to stop, so the same key takes back the
 * last message on the branch — a run that finished, or one already rewound past.
 * Plain Escape stays Pi's interrupt and never recalls, so Egregore's
 * double-Escape and pi-vim's modes keep their own behavior; the turn it aborts
 * is only parked, for `/recall` typed by hand. A steer sent mid-run is left to
 * Pi's native queue restoration; the run's starting prompt is the one returned.
 *
 * Pi hands tree navigation to command handlers only, so a settled abort parks
 * its turn and asks for this extension's own command; the rewind then runs
 * with the session it is allowed to move. `/recall` on its own recalls the
 * turn still waiting, and says so when there is nothing to put back.
 */

import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, parseKey } from "@earendil-works/pi-tui";
import {
	compactPrompt,
	GHOST_MAX_DRAFT_LINES,
	motionOff,
	startGhost,
	type GhostController,
	type GhostHost,
} from "./ghost.ts";

/** The command that gives a settled abort the session control it needs. */
const RECOVER = "recall";

/** The turn an aborted run leaves behind, waiting for the command that can rewind it. */
type Parked = { prompt: string; baseline: string | null | undefined };

/** The message the person sent last on the branch under the leaf, and the point before it. */
type LastTurn = { text: string; baseline: string | null };

/** A persisted message's text, which may be one string or a run of content parts. */
function messageText(message: { content?: unknown } | undefined): string {
	const content = message?.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.filter((part: any) => part?.type === "text").map((part: any) => part.text ?? "").join(" ");
}

/**
 * The last message you sent above the leaf. Walking up from the leaf rather than
 * reading the newest entry in the session file keeps a branch you rewound to
 * ahead of the alternatives that left it.
 */
function lastTurn(session: NonNullable<ExtensionContext["sessionManager"]>): LastTurn | undefined {
	let entries: ReturnType<typeof session.getEntries>;
	try {
		entries = session.getEntries();
	} catch {
		return undefined;
	}
	type Entry = { id: string; parentId?: string | null; type?: string; message?: { role?: string; content?: unknown } };
	const byId = new Map<string, Entry>(entries.map((entry) => [entry.id, entry as Entry]));
	let id: string | null = session.getLeafId();
	while (id) {
		const entry = byId.get(id);
		if (!entry) return undefined;
		if (entry.type === "message" && entry.message?.role === "user") {
			return { text: messageText(entry.message), baseline: entry.parentId ?? null };
		}
		id = entry.parentId ?? null;
	}
	return undefined;
}

/**
 * Shift+Escape is the recall, and a distinct key only on terminals that report
 * modifiers. Where one sends a plain Escape instead, the key keeps Pi's normal
 * stop and `/recall` remains the way to put the prompt back.
 */
function isRecallKey(data: string): boolean {
	return !isKeyRelease(data) && parseKey(data) === "shift+escape";
}

export default function recall(pi: ExtensionAPI): void {
	// Raw interactive input, before skill/template expansion. Steers are not run
	// starters; Pi already returns queued ones to the editor on abort.
	let pending: string[] = [];
	let runPrompt: string | undefined;
	// The leaf before the run's own message, so the rewind finds where the turn began.
	let runBaseline: string | null | undefined;
	let parked: Parked | undefined;
	// What the most recent run started from, so a recall after it finished can put
	// back the text as typed rather than the expanded prompt the session stores.
	let lastRun: { raw: string; expanded: string } | undefined;
	let active: GhostController | undefined;
	// The next aborted settle came from Shift+Escape, so that turn is recalled.
	let recallNext = false;
	let unlisten: (() => void) | undefined;
	// Incrementing the epoch makes a late animation callback powerless after a
	// new run, session switch or shutdown has already taken the editor over.
	let epoch = 0;

	const apply = (prompt: string, ctx: ExtensionCommandContext): void => {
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
		runBaseline = undefined;
		parked = undefined;
		lastRun = undefined;
		recallNext = false;
	};

	/** What the person typed, when the stored message is that run's expanded prompt. */
	const typed = (stored: string): string =>
		lastRun && lastRun.expanded.trim() === stored.trim() ? lastRun.raw : stored;

	/**
	 * Move the leaf back to the message that started the run, as /tree does with no
	 * summary. The abandoned attempt stays in the session file but leaves this branch.
	 * Returns false when the host cannot navigate; the caller then only restores text.
	 */
	const rewind = async (baseline: string | null | undefined, ctx: ExtensionCommandContext): Promise<boolean> => {
		if (baseline === undefined) return false;
		const session = ctx.sessionManager;
		if (!session || typeof ctx.navigateTree !== "function") return false;
		let entries: ReturnType<typeof session.getEntries>;
		try {
			entries = session.getEntries();
		} catch {
			return false;
		}
		let from = 0;
		if (baseline !== null) {
			const at = entries.findIndex((entry) => entry.id === baseline);
			if (at < 0) return false;
			from = at + 1;
		}
		const target = entries
			.slice(from)
			.find((entry) => entry.type === "message" && (entry as { message?: { role?: string } }).message?.role === "user");
		if (!target) return false;
		try {
			const result = await ctx.navigateTree(target.id, { summarize: false });
			return !result.cancelled;
		} catch {
			return false;
		}
	};

	const restore = async (prompt: string, baseline: string | null | undefined, ctx: ExtensionCommandContext): Promise<void> => {
		// A second abort finishes the first restore before carrying the new one.
		active?.finish();
		active = undefined;
		const mine = ++epoch;

		if (!prompt.trim() || ctx.mode !== "tui") return;
		const draft = ctx.ui.getEditorText();
		// Undo the turn before placing its words: the branch returns to just before the
		// prompt, so resending leaves one copy of it instead of two.
		await rewind(baseline, ctx);
		if (mine !== epoch) return;
		// Pi fills an empty Composer with the stored message text; keep the draft instead.
		if (ctx.ui.getEditorText() !== draft) ctx.ui.setEditorText(draft);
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

	pi.registerCommand(RECOVER, {
		description: "Put the prompt of the last interrupted run back in the Composer",
		handler: async (_args, ctx) => {
			const turn = parked;
			parked = undefined;
			if (turn) await restore(turn.prompt, turn.baseline, ctx);
			else ctx.ui.notify("Nothing to recall.", "info");
		},
	});

	pi.on("input", (event) => {
		if (event.source !== "interactive" || event.streamingBehavior === "steer") return;
		pending.push(event.text);
	});

	pi.on("before_agent_start", (event, ctx) => {
		if (event.messageType !== "user" || pending.length === 0) return;
		// `event.prompt` is after expansion; prefer the raw text the person typed.
		// An exact match also drops stale entries from inputs another extension handled.
		const exact = pending.findLastIndex((text) => text === event.prompt);
		runPrompt = exact >= 0 ? pending[exact] : pending[pending.length - 1];
		// The run's own message is persisted after this event, so the leaf here is the
		// point the rewind returns to.
		runBaseline = typeof ctx.sessionManager?.getLeafId === "function" ? ctx.sessionManager.getLeafId() : undefined;
		lastRun = { raw: runPrompt, expanded: event.prompt };
		pending = [];
	});

	pi.on("agent_start", () => {
		// If the person has already started the next run, the previous prompt is
		// theirs to resend from the transcript, not to place under the new one.
		cancelActive();
		parked = undefined;
	});

	pi.on("agent_settled", (event, ctx) => {
		const prompt = runPrompt;
		const recall = recallNext;
		const baseline = runBaseline;
		runPrompt = undefined;
		runBaseline = undefined;
		recallNext = false;
		if (!event.aborted || prompt === undefined || ctx.mode !== "tui") return;
		// A plain Escape still parks its turn, so `/recall` can put the prompt back
		// by hand; only Shift+Escape asks for the recall on its own.
		parked = { prompt, baseline };
		if (!recall) return;
		// Pi defers work requested from this event until every settled handler finishes,
		// so the command runs once, with the session idle.
		pi.sendUserMessage(`/${RECOVER}`, { expandPromptTemplates: true });
	});

	pi.on("session_start", (_event, ctx) => {
		reset();
		unlisten?.();
		// Raw input runs before the focused editor, so this also reaches a run while
		// pi-vim is in insert mode, where plain Escape only changes mode.
		unlisten = ctx.mode === "tui" ? ctx.ui.onTerminalInput((data) => {
			if (!isRecallKey(data)) return;
			// A run in flight is interrupted here; the settled handler recalls its turn.
			if (!ctx.isIdle()) {
				recallNext = true;
				ctx.abort();
				return { consume: true };
			}
			// Nothing is running, so there is no run to stop: take back the last message
			// on the branch, the same move for a run that finished. Nothing sent yet
			// leaves the key to the terminal.
			const turn = ctx.sessionManager ? lastTurn(ctx.sessionManager) : undefined;
			if (!turn || !turn.text.trim()) return;
			parked = { prompt: typed(turn.text), baseline: turn.baseline };
			// The same command a settled abort asks for: tree navigation is its own.
			pi.sendUserMessage(`/${RECOVER}`, { expandPromptTemplates: true });
			return { consume: true };
		}) : undefined;
	});

	pi.on("session_shutdown", () => {
		reset();
		unlisten?.();
		unlisten = undefined;
	});
}
