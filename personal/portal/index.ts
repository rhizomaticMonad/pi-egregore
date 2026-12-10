/**
 * /portal — a waiting-first roster of Pi agents in the current Rex session.
 *
 * The roster owns the visit book: OSC 7501 says what an agent is doing, never
 * whether its finished reply was read. Visits are recorded when the person
 * jumps through /portal or opens /portal while a finished pane is current.
 * The same snapshot feeds the Composer's attention summary through the
 * versioned `ATTENTION.update` event; Egregore never reads Rex itself.
 */

import { readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { parseColor } from "@earendil-works/pi-tui";
import { ATTENTION, type AttentionRequest } from "pi-agent-contracts/attention";
import { POSTED } from "pi-agent-contracts/posted";
import { THOUGHT, readThoughtEnv, thoughtStatusFilename, type ThoughtStatus } from "pi-agent-contracts/thought";
import { readFreshPortalCache, writePortalCache } from "./cache.ts";
import { buildPortalSnapshot, targetFor, toAttentionSnapshot, type PortalSnapshot } from "./model.ts";
import { defaultRexRunner, focusBlock, loadPortal, RexError } from "./rex.ts";
import { PortalSurface, type PortalResult } from "./surface.ts";
import { sanitizeDisplayText } from "./text.ts";
import { markSeen, readVisits } from "./visits.ts";
import { energyAt, sharedGyre } from "./energy.ts";

const SESSION_ID = /^session:[0-9a-z-]+$/i;
const WATCH_MS = 10_000;
const EMPTY_COUNTS = { waiting: 0, unread: 0, read: 0, working: 0, failed: 0, idle: 0 } as const;

function motionDisabled(): boolean {
	try {
		const raw = readFileSync(join(getAgentDir(), "pi-composer.json"), "utf8");
		const parsed = JSON.parse(raw) as { motion?: unknown };
		if (parsed?.motion === "off") return true;
	} catch {
		// No composer preference file; check Egregore visual prefs.
	}
	try {
		const raw = readFileSync(join(getAgentDir(), "pi-egregore.json"), "utf8");
		const parsed = JSON.parse(raw) as { motion?: unknown };
		return parsed?.motion === "off";
	} catch {
		return false;
	}
}

async function writeThoughtStatus(status: ThoughtStatus): Promise<void> {
	const dir = process.env.PI_THOUGHT_STATUS_DIR?.trim();
	if (!dir) return;
	const target = join(dir, thoughtStatusFilename(status.thoughtId));
	const temp = `${target}.${randomUUID()}.tmp`;
	try {
		await mkdir(dir, { recursive: true });
		await writeFile(temp, JSON.stringify(status) + "\n", { mode: 0o600 });
		await rename(temp, target);
	} catch {
		// Best-effort status export for external launchers (Chronomancer Orbit).
	} finally {
		await rm(temp, { force: true }).catch(() => {});
	}
}

function rgbHex([r, g, b]: [number, number, number]): string {
	return `#${[r, g, b].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function messageFor(error: unknown): string {
	if (error instanceof RexError) return error.message;
	return sanitizeDisplayText(error instanceof Error ? error.message : String(error)) || "Rex could not complete that call.";
}

function unavailable(sessionId: string, fault: string) {
	return {
		version: 1 as const,
		sessionId,
		available: false,
		at: Date.now(),
		agents: [],
		counts: { ...EMPTY_COUNTS },
		fault,
	};
}

export default function portal(pi: ExtensionAPI) {
	let watchedSession: string | undefined;
	let watcher: ReturnType<typeof setInterval> | undefined;
	let watchAbort: AbortController | undefined;
	let watching = false;

	const publish = (snapshot: PortalSnapshot, sessionId: string, at = Date.now()) => {
		pi.events.emit(ATTENTION.update, toAttentionSnapshot(snapshot, sessionId, at));
	};

	const loadSnapshot = async (sessionId: string, currentBlockId: string | undefined, signal: AbortSignal, markCurrent: boolean) => {
		const data = await loadPortal(sessionId, currentBlockId, defaultRexRunner, signal);
		void writePortalCache(sessionId, data);
		let visits = await readVisits(sessionId);
		let snapshot = buildPortalSnapshot(data, currentBlockId, visits);
		if (markCurrent) {
			const current = targetFor(snapshot, currentBlockId);
			// Opening the roster from a finished pane is itself a visit: the person is
			// looking at that pane, not guessing from another one.
			if (current && current.attention === "unread" && (current.state === "done" || current.state === "error")) {
				try {
					await markSeen(sessionId, current.blockId, current.updatedAt, current.statusKey ?? "");
					visits = await readVisits(sessionId);
					snapshot = buildPortalSnapshot(data, currentBlockId, visits);
				} catch {
					// A failed visit write must not hide the roster or claim the agent was read.
				}
			}
		}
		publish(snapshot, sessionId);
		return snapshot;
	};

	const watch = async (sessionId: string, forceLive = false) => {
		if (watching) return;
		watching = true;
		const controller = new AbortController();
		watchAbort = controller;
		try {
			const cached = forceLive ? undefined : await readFreshPortalCache(sessionId);
			const data = cached ?? await loadPortal(sessionId, process.env.REX_BLOCK?.trim() || undefined, defaultRexRunner, controller.signal);
			if (controller.signal.aborted) return;
			if (!cached) void writePortalCache(sessionId, data);
			const visits = await readVisits(sessionId);
			publish(buildPortalSnapshot(data, process.env.REX_BLOCK?.trim() || undefined, visits), sessionId);
		} catch (error) {
			if (!controller.signal.aborted) pi.events.emit(ATTENTION.update, unavailable(sessionId, messageFor(error)));
		} finally {
			if (watchAbort === controller) watchAbort = undefined;
			watching = false;
		}
	};

	const stopWatch = () => {
		if (watcher) clearInterval(watcher);
		watcher = undefined;
		watchAbort?.abort();
		watchAbort = undefined;
		watchedSession = undefined;
	};

	const startWatch = (sessionId: string) => {
		if (watchedSession === sessionId && watcher) return;
		stopWatch();
		watchedSession = sessionId;
		void watch(sessionId);
		// Slight per-pane jitter spreads polls across sibling thought terminals so the shared cache hits.
		const jitter = Math.floor(Math.random() * 2_000);
		watcher = setInterval(() => void watch(sessionId), WATCH_MS + jitter);
		watcher.unref?.();
	};

	const thought = readThoughtEnv();
	let activeSessionId = "";
	const publishThoughtState = (state: ThoughtStatus["state"], message?: string) => {
		if (!thought || !activeSessionId) return;
		const status: ThoughtStatus = {
			version: 1,
			thoughtId: thought.thoughtId,
			sessionId: activeSessionId,
			title: thought.title,
			state,
			...(message ? { message: message.slice(0, 240) } : {}),
			updatedAt: Date.now(),
			...(thought.launcher ? { launcher: thought.launcher } : {}),
		};
		pi.events.emit(THOUGHT.status, status);
		void writeThoughtStatus(status);
	};

	pi.on("session_start", (_event, ctx) => {
		activeSessionId = String(ctx.sessionManager.getSessionId?.() ?? "");
		publishThoughtState("idle");
		if (ctx.mode !== "tui") return;
		const sessionId = process.env.REX_SESSION?.trim();
		if (sessionId && SESSION_ID.test(sessionId)) startWatch(sessionId);
	});
	pi.on("agent_start", () => publishThoughtState("working"));
	pi.on("agent_end", () => publishThoughtState("done"));
	pi.on("session_shutdown", () => {
		publishThoughtState("idle");
		stopWatch();
	});
	pi.events.on(ATTENTION.request, (value) => {
		const request = value as AttentionRequest;
		if (!request || request.version !== 1 || !SESSION_ID.test(request.sessionId)) return;
		startWatch(request.sessionId);
	});

	pi.registerCommand("portal", {
		description: "Jump to another Pi agent in this Rex session",
		handler: async (_args, ctx: ExtensionCommandContext) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("/portal needs the interactive terminal.", "info");
				return;
			}
			const sessionId = process.env.REX_SESSION?.trim();
			if (!sessionId || !SESSION_ID.test(sessionId)) {
				ctx.ui.notify("/portal needs Rex (REX_SESSION is not set).", "info");
				return;
			}
			const currentBlockId = process.env.REX_BLOCK?.trim() || undefined;
			startWatch(sessionId);
			const gyre = sharedGyre();
			let turn = 0;
			let turnAt = 0;
			const currentTurn = () => {
				const now = Date.now();
				if (now - turnAt > 50) {
					turn = gyre.turn(now);
					turnAt = now;
				}
				return turn;
			};
			let surface: PortalSurface | undefined;
			const piSessionId = String(ctx.sessionManager.getSessionId?.() ?? "");
			if (piSessionId) pi.events.emit(POSTED.interaction, { version: 1, sessionId: piSessionId, id: "portal:roster", active: true });
			let result: PortalResult;
			try {
				result = await ctx.ui.custom<PortalResult>(
					(tui, theme, keybindings, done) => {
						surface = new PortalSurface({
							theme,
							height: () => tui.terminal.rows,
							requestRender: () => tui.requestRender(),
							load: (signal) => loadSnapshot(sessionId, currentBlockId, signal, true),
							focus: async (target, signal) => {
								try {
									await markSeen(sessionId, target.blockId, target.updatedAt, target.statusKey ?? "");
								} catch {
									// The focus is the action; a visit-write failure must not block it.
								}
								try {
									await focusBlock(sessionId, target.blockId, defaultRexRunner, signal);
									// Refresh the Composer immediately; the target may now be focused.
									void watch(sessionId, true);
									return { ok: true };
								} catch (error) {
									return { ok: false, message: messageFor(error) };
								}
							},
							close: done,
							keys: {
								up: (data) => keybindings.matches(data, "tui.select.up"),
								down: (data) => keybindings.matches(data, "tui.select.down"),
								pageUp: (data) => keybindings.matches(data, "tui.select.pageUp"),
								pageDown: (data) => keybindings.matches(data, "tui.select.pageDown"),
								confirm: (data) => keybindings.matches(data, "tui.select.confirm"),
								cancel: (data) => keybindings.matches(data, "tui.select.cancel"),
							},
							paintBorder: (text, x, y, width, height) => {
								const at = motionDisabled() ? 0 : currentTurn();
								let out = "";
								let column = x;
								for (const glyph of [...text]) {
									out += theme.style(glyph, { fg: parseColor(rgbHex(energyAt(column, y, width, height, at))) });
									column += 1;
								}
								return out;
							},
							animate: () => !motionDisabled() && gyre.moving(Date.now()),
						});
						surface.start();
						return surface;
					},
					{},
				);
			} finally {
				surface?.dispose();
				if (piSessionId) pi.events.emit(POSTED.interaction, { version: 1, sessionId: piSessionId, id: "portal:roster", active: false });
			}
			if (result?.action === "stay") ctx.ui.notify("You’re already here.", "info");
		},
	});
}
