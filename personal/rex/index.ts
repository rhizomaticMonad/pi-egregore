/**
 * Rex orchestration: named subagents in Rex tabs, a local agent mailbox bus,
 * and one rules file.
 *
 * - `rex` tool: spawn / wait / capture / close a named agent preset, guarded by
 *   pi-rex.json's hosts, roots, depth, spawn allowlist and model rules.
 * - `irc` tool: list / send / wait / inbox over the same-machine agent bus.
 * - `/rex`: show the active rules, model roles, presets and this agent's place.
 *
 * The spawned child is a separate Pi session with its own context, model and
 * transcript. Its identity (agent id, parent, preset, depth, spawn allowlist)
 * is carried in PI_REX_* env at spawn and stored in its own session entries so
 * a resumed session keeps its name on the bus. Cross-host messaging is out of
 * scope for v1; spawn/wait/capture/close work on any host named in rules.roots.
 */

import type { ExtensionAPI, ExtensionContext, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	AGENT_ID,
	MAX_MESSAGE_CHARS,
	allocateAgentId,
	defaultBusDir,
	drainMessages,
	listAgents,
	peekMessages,
	removePresence,
	sendMessage,
	unreadCount,
	waitForMessage,
	watchInbox,
	writePresence,
	type AgentPresence,
	type IrcMessage,
} from "./bus.ts";
import {
	captureBlock,
	closeBlock,
	defaultRexCliRunner,
	describeError,
	resolveSpawnSession,
	spawnWindow,
	waitBlock,
} from "./rex-cli.ts";
import { buildChildEnv, planSpawn, type SpawnRequest } from "./spawn.ts";
import {
	allowedHosts,
	describeSettings,
	loadSettings,
	parseDepth,
	parseSpawnsList,
	type Identity,
	type RexSettings,
} from "./settings.ts";

const DEFAULT_WAIT_TIMEOUT_MS = 120_000;
const MAX_WAIT_TIMEOUT_MS = 3_600_000;
const MAX_CAPTURE_CHARS = 12_000;

type ToolResult = {
	content: Array<{ type: "text"; text: string }>;
	details: Record<string, unknown>;
	isError?: boolean;
};

function ok(text: string, details: Record<string, unknown> = {}): ToolResult {
	return { content: [{ type: "text", text }], details };
}

function fail(text: string, details: Record<string, unknown> = {}): ToolResult {
	return { content: [{ type: "text", text }], details: { ...details, error: text }, isError: true };
}

function modelName(model: unknown): string | undefined {
	if (!model || typeof model !== "object") return undefined;
	const doc = model as { provider?: unknown; id?: unknown };
	return typeof doc.provider === "string" && typeof doc.id === "string" ? `${doc.provider}/${doc.id}` : undefined;
}

function normalizeIdentity(identity: Identity): Record<string, unknown> {
	return {
		agentId: identity.agentId,
		depth: identity.depth,
		...(identity.parent ? { parent: identity.parent } : {}),
		...(identity.preset ? { preset: identity.preset } : {}),
		...(identity.spawns !== undefined ? { spawns: identity.spawns } : {}),
	};
}

function savedIdentity(ctx: ExtensionContext): Identity | undefined {
	try {
		const entries = ctx.sessionManager.getEntries();
		for (let index = entries.length - 1; index >= 0; index--) {
			const entry = entries[index] as { type?: string; customType?: string; data?: unknown };
			if (entry?.type !== "custom" || entry.customType !== "rex:identity" || !entry.data || typeof entry.data !== "object") continue;
			const data = entry.data as Record<string, unknown>;
			if (typeof data.agentId !== "string" || !AGENT_ID.test(data.agentId)) continue;
			const identity: Identity = { agentId: data.agentId, depth: parseDepth(data.depth) };
			if (typeof data.parent === "string" && AGENT_ID.test(data.parent)) identity.parent = data.parent;
			if (typeof data.preset === "string" && data.preset) identity.preset = data.preset;
			if (Array.isArray(data.spawns) && data.spawns.every((item) => typeof item === "string")) identity.spawns = [...(data.spawns as string[])];
			return identity;
		}
	} catch {
		// A host without readable session entries simply gets a fresh bus identity.
	}
	return undefined;
}

function envIdentity(): Partial<Identity> {
	const out: Partial<Identity> = {};
	const agentId = process.env.PI_REX_AGENT?.trim();
	if (agentId && AGENT_ID.test(agentId)) out.agentId = agentId;
	const parent = process.env.PI_REX_PARENT?.trim();
	if (parent && AGENT_ID.test(parent)) out.parent = parent;
	const preset = process.env.PI_REX_PRESET?.trim();
	if (preset) out.preset = preset;
	if (process.env.PI_REX_DEPTH !== undefined && process.env.PI_REX_DEPTH.trim() !== "") out.depth = parseDepth(process.env.PI_REX_DEPTH);
	if (Object.prototype.hasOwnProperty.call(process.env, "PI_REX_SPAWNS")) out.spawns = parseSpawnsList(process.env.PI_REX_SPAWNS ?? "");
	return out;
}

function timeoutMsOf(value: unknown): number {
	if (value === undefined || value === null) return DEFAULT_WAIT_TIMEOUT_MS;
	if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return DEFAULT_WAIT_TIMEOUT_MS;
	if (value === 0) return 0;
	return Math.min(MAX_WAIT_TIMEOUT_MS, Math.max(1, Math.floor(value)));
}

function formatTimeout(ms: number): string {
	if (ms === 0) return "no limit";
	if (ms % 1000 === 0) return `${ms / 1000}s`;
	return `${Math.round(ms / 100) / 10}s`;
}

function tailClip(text: string, limit: number): { text: string; truncated: boolean } {
	if (text.length <= limit) return { text, truncated: false };
	return { text: `…[earlier output trimmed]\n${text.slice(-limit)}`, truncated: true };
}

function validHostText(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	if (trimmed.length > 64 || /[\x00-\x1f\x7f]/.test(trimmed)) return undefined;
	return trimmed;
}

function hostAllowedForControl(settings: RexSettings, host: string): boolean {
	return host === "local" || settings.rules.roots[host] !== undefined;
}

export default function rexOrchestration(pi: ExtensionAPI) {
	let busDir = defaultBusDir();
	let identity: Identity | undefined;
	let lastCtx: ExtensionContext | undefined;
	let startedAt = 0;
	let modelLabel: string | undefined;
	let currentStatus: AgentPresence["status"] = "idle";
	let stopInbox: (() => void) | undefined;
	let initPromise: Promise<void> | undefined;

	const presence = (ctx: ExtensionContext, status: AgentPresence["status"]): AgentPresence => {
		const out: AgentPresence = {
			version: 1,
			agentId: identity!.agentId,
			depth: identity!.depth,
			pid: process.pid,
			status,
			startedAt: startedAt || Date.now(),
			updatedAt: Date.now(),
		};
		if (identity!.parent) out.parent = identity!.parent;
		if (identity!.preset) out.preset = identity!.preset;
		if (ctx.cwd) out.cwd = ctx.cwd;
		try {
			const sessionId = ctx.sessionManager.getSessionId?.();
			if (sessionId) out.sessionId = sessionId;
			const label = ctx.sessionManager.getSessionName?.();
			if (label) out.label = label;
		} catch {
			// Session metadata is optional for presence.
		}
		if (modelLabel) out.model = modelLabel;
		return out;
	};

	const refreshPresence = async (ctx: ExtensionContext, status = currentStatus) => {
		if (!identity) return;
		try {
			await writePresence(busDir, presence(ctx, status));
		} catch {
			// Presence is advisory; a failed write must not break the session.
		}
	};

	const deliverMessages = (messages: IrcMessage[]) => {
		for (const message of messages) {
			const reply = message.replyTo ? ` (reply to ${message.replyTo})` : "";
			try {
				pi.sendMessage(
					{
						customType: "rex:irc",
						content: `[rex irc] ${message.from}${reply}: ${message.message}`,
						display: true,
						details: { id: message.id, from: message.from, ...(message.replyTo ? { replyTo: message.replyTo } : {}) },
					},
					{ deliverAs: "steer", triggerTurn: true },
				);
			} catch {
				// The session may be shutting down; the message stays consumed.
			}
		}
	};

	const initSession = async (ctx: ExtensionContext): Promise<void> => {
		stopInbox?.();
		stopInbox = undefined;
		lastCtx = ctx;
		busDir = defaultBusDir();

		const saved = savedIdentity(ctx);
		const env = envIdentity();
		const merged: Identity = {
			agentId: "",
			depth: 0,
			...(saved ?? {}),
			...env,
		} as Identity;
		if (!merged.agentId) {
			merged.agentId = await allocateAgentId(busDir, "Main");
		} else {
			const liveOther = (await listAgents(busDir)).some((agent) => agent.agentId === merged.agentId && agent.pid !== process.pid);
			if (liveOther) merged.agentId = await allocateAgentId(busDir, merged.agentId);
		}
		// Normalize field order and drop empty optional keys before persisting/comparing.
		identity = {
			agentId: merged.agentId,
			depth: parseDepth(merged.depth),
			...(merged.parent ? { parent: merged.parent } : {}),
			...(merged.preset ? { preset: merged.preset } : {}),
			...(merged.spawns !== undefined ? { spawns: [...merged.spawns] } : {}),
		};
		startedAt = Date.now();
		modelLabel = modelName(ctx.model);
		currentStatus = "idle";
		if (JSON.stringify(normalizeIdentity(identity)) !== JSON.stringify(saved ? normalizeIdentity(saved) : null)) {
			try {
				pi.appendEntry("rex:identity", normalizeIdentity(identity));
			} catch {
				// Persisting identity is best-effort; env still carries it for spawned children.
			}
		}
		await refreshPresence(ctx, "idle");
		stopInbox = watchInbox(busDir, identity.agentId, deliverMessages);
	};

	const ensureSession = async (ctx: ExtensionContext): Promise<void> => {
		lastCtx = ctx;
		if (identity) return;
		if (!initPromise) {
			initPromise = initSession(ctx).finally(() => {
				initPromise = undefined;
			});
		}
		await initPromise;
	};

	pi.on("session_start", async (_event, ctx) => {
		await ensureSession(ctx);
	});

	pi.on("agent_start", (_event, ctx) => {
		currentStatus = "running";
		if (ctx) lastCtx = ctx;
		if (lastCtx) {
			modelLabel = modelName(lastCtx.model) ?? modelLabel;
			void refreshPresence(lastCtx, "running");
		}
	});

	pi.on("agent_end", (_event, ctx) => {
		currentStatus = "idle";
		if (ctx) lastCtx = ctx;
		if (lastCtx) void refreshPresence(lastCtx, "idle");
	});

	pi.on("model_select", (_event, ctx) => {
		modelLabel = modelName(ctx.model) ?? modelLabel;
		if (lastCtx) void refreshPresence(lastCtx);
	});

	pi.on("session_shutdown", () => {
		stopInbox?.();
		stopInbox = undefined;
		if (identity) void removePresence(busDir, identity.agentId, process.pid).catch(() => {});
		identity = undefined;
		lastCtx = undefined;
	});

	// ── `rex` tool ──────────────────────────────────────────────────────────
	pi.registerTool({
		name: "rex",
		label: "Rex",
		description:
			"Spawn and manage named Rex subagents. Actions: spawn (start a preset in a new Rex tab, optionally on an allowed host), wait (wait for a block to exit), capture (read the block's screen and scrollback), close (close the block). Presets, hosts, roots, models and spawn depth come from pi-rex.json; a refusal names the rule to change.",
		promptSnippet: "Spawn and manage named Rex subagents (spawn / wait / capture / close).",
		promptGuidelines: [
			"Use rex action spawn with a preset name and a self-contained brief; the child has its own context and does not see this conversation.",
			"Use rex wait and capture after a headless task preset; a steerable agent tab stays open — talk to it with the irc tool.",
			"Use rex only with presets, hosts and roots allowed by pi-rex.json; a refusal tells you which rule to change.",
			"Use /rex in chat to show the active rules, model roles and presets.",
		],
		parameters: Type.Object({
			action: Type.Union([Type.Literal("spawn"), Type.Literal("wait"), Type.Literal("capture"), Type.Literal("close")]),
			preset: Type.Optional(Type.String({ description: "Named agent preset from pi-rex.json (spawn)." })),
			brief: Type.Optional(Type.String({ description: "Self-contained assignment for the child (spawn, agent/task presets)." })),
			name: Type.Optional(Type.String({ description: "Readable label and agent-id hint (spawn)." })),
			cwd: Type.Optional(Type.String({ description: "Working directory; must be inside a root allowed for the host (spawn)." })),
			host: Type.Optional(Type.String({ description: "Rex host label from rules.roots, or local (default). Also selects the host for wait/capture/close." })),
			model: Type.Optional(Type.String({ description: "Model selector or @role override; allowed only when rules.allowModelOverride is true." })),
			thinking: Type.Optional(Type.String({ description: "Thinking level override; allowed only when rules.allowModelOverride is true." })),
			block: Type.Optional(Type.String({ description: "Rex block id returned by spawn (wait/capture/close)." })),
			forSeconds: Type.Optional(Type.Number({ description: "Seconds to wait for a block to exit (wait, default 120, max 3600)." })),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx: ExtensionToolContext) {
			try {
				await ensureSession(ctx);
				const loaded = loadSettings();
				if (!loaded.ok) return fail(loaded.error);
				const settings = loaded.settings;
				const action = (params as { action?: string }).action;

				if (action === "spawn") {
					const planResult = planSpawn(settings, params as SpawnRequest, { sessionCwd: ctx.cwd, identity: identity! });
					if (!planResult.ok) return fail(planResult.error);
					const plan = planResult.plan;
					const session = await resolveSpawnSession(defaultRexCliRunner, {
						host: plan.host,
						...(plan.session ? { session: plan.session } : {}),
						...(signal ? { signal } : {}),
					});
					const agentId = plan.needsAgentId ? await allocateAgentId(busDir, plan.agentIdHint ?? plan.presetName) : undefined;
					const argv = plan.kind === "command" ? (plan.commandArgv ?? []) : (plan.piArgv ?? []);
					const env = plan.needsAgentId && agentId ? buildChildEnv(plan, identity!, agentId) : [];
					let spawned;
					try {
						spawned = await spawnWindow(defaultRexCliRunner, {
							host: plan.host,
							label: plan.label,
							cwd: plan.cwd,
							argv,
							env,
							...(session ? { session } : {}),
							...(signal ? { signal } : {}),
						});
					} catch (error) {
						if (agentId) await removePresence(busDir, agentId, process.pid).catch(() => {});
						throw error;
					}
					const lines: string[] = [];
					const modelText = plan.model
						? `model: ${plan.model}${plan.thinking ? ` · thinking ${plan.thinking}` : ""}`
						: plan.thinking
							? `model: (Pi default) · thinking ${plan.thinking}`
							: "model: (Pi default)";
					if (plan.kind === "command") {
						lines.push(`Started preset "${plan.presetName}" (command · ${plan.host} · ${plan.cwd}).`);
						lines.push(`window ${spawned.windowId ?? "(unknown)"} · block ${spawned.blockId}`);
						lines.push(`argv: ${argv.join(" ")}`);
					} else {
						lines.push(`Spawned ${agentId} (preset "${plan.presetName}" · ${plan.kind} · ${plan.host} · ${plan.cwd}).`);
						lines.push(`window ${spawned.windowId ?? "(unknown)"} · block ${spawned.blockId}`);
						lines.push(modelText);
						if (plan.kind === "agent") {
							lines.push(`Steerable tab: message it with irc send to "${agentId}" message "…" (irc list shows peers).`);
						} else {
							lines.push(
								`Headless task: rex wait block "${spawned.blockId}"${plan.host !== "local" ? ` host "${plan.host}"` : ""} to wait for exit, then rex capture block "${spawned.blockId}" to read its answer; rex close when done.`,
							);
						}
					}
					return ok(lines.join("\n"), {
						action: "spawn",
						preset: plan.presetName,
						kind: plan.kind,
						host: plan.host,
						cwd: plan.cwd,
						session: session ?? null,
						...(agentId ? { agentId } : {}),
						windowId: spawned.windowId ?? null,
						blockId: spawned.blockId,
						model: plan.model ?? null,
						thinking: plan.thinking ?? null,
						label: plan.label,
					});
				}

				if (action === "wait" || action === "capture" || action === "close") {
					const host = validHostText(params.host) ?? "local";
					if (!hostAllowedForControl(settings, host)) {
						const hosts = ["local", ...allowedHosts(settings).filter((name) => name !== "local")];
						return fail(`Host "${host}" is not allowed by pi-rex.json rules.roots (allowed: ${hosts.join(", ")}).`);
					}
					const block = typeof params.block === "string" ? params.block.trim() : "";
					if (!block) return fail(`rex ${action} needs a block id (from spawn).`);
					if (action === "wait") {
						const forSeconds =
							typeof params.forSeconds === "number" && Number.isFinite(params.forSeconds) ? Math.floor(params.forSeconds) : 120;
						const result = await waitBlock(defaultRexCliRunner, {
							host,
							block,
							forSeconds,
							...(signal ? { signal } : {}),
						});
						if (result.timedOut) {
							return ok(`Timed out after ${forSeconds}s: ${block} has not exited yet; it may still be running.`, {
								action: "wait",
								host,
								block,
								timedOut: true,
							});
						}
						const body = result.output ? `\n${result.output.slice(0, 4000)}` : "";
						return ok(`Block ${block} exited with status ${result.exitCode}.${body}`, {
							action: "wait",
							host,
							block,
							exitCode: result.exitCode,
							timedOut: false,
						});
					}
					if (action === "capture") {
						const text = await captureBlock(defaultRexCliRunner, { host, block, ...(signal ? { signal } : {}) });
						const clipped = tailClip(text, MAX_CAPTURE_CHARS);
						return ok(clipped.text || "(the block's screen is empty)", {
							action: "capture",
							host,
							block,
							chars: text.length,
							truncated: clipped.truncated,
						});
					}
					await closeBlock(defaultRexCliRunner, { host, block, ...(signal ? { signal } : {}) });
					return ok(`Closed ${block} on ${host}.`, { action: "close", host, block });
				}

				return fail('Unknown rex action. Use "spawn", "wait", "capture" or "close".');
			} catch (error) {
				return fail(describeError(error));
			}
		},
	});

	// ── `irc` tool ──────────────────────────────────────────────────────────
	pi.registerTool({
		name: "irc",
		label: "IRC",
		description:
			"Message other live Pi agents on this machine over the Rex agent bus. Ops: list (peers with status, parent, model, unread count), send (DM by agent id, or broadcast to all with to=\"all\"; optional await for a reply), wait (block until a message arrives), inbox (drain or peek with peek:true).",
		promptSnippet: "Message other live Pi agents (list / send / wait / inbox).",
		promptGuidelines: [
			"Use irc list to find peers, then irc send with a peer agent id (or \"all\" to broadcast).",
			"Use irc wait to block for a reply; a message wakes an idle agent or steers a busy one at its next step.",
			"Use irc inbox to read queued messages without blocking (peek:true leaves them queued).",
		],
		parameters: Type.Object({
			op: Type.Union([Type.Literal("list"), Type.Literal("send"), Type.Literal("wait"), Type.Literal("inbox")]),
			to: Type.Optional(Type.String({ description: "Recipient agent id, or \"all\" for a broadcast (send)." })),
			message: Type.Optional(Type.String({ description: "Message body, up to 4000 chars (send)." })),
			replyTo: Type.Optional(Type.String({ description: "Message id being answered (send)." })),
			await: Type.Optional(Type.Boolean({ description: "After sending, block for the next reply from that peer (send, not with \"all\")." })),
			from: Type.Optional(Type.String({ description: "Only accept a message from this agent id (wait)." })),
			timeoutMs: Type.Optional(Type.Number({ description: "Wait timeout in ms; 0 waits until aborted; default 120000 (wait / send await)." })),
			peek: Type.Optional(Type.Boolean({ description: "List messages without consuming them (inbox)." })),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx: ExtensionToolContext) {
			try {
				await ensureSession(ctx);
				const me = identity!;
				const op = (params as { op?: string }).op;
				if (op === "list") {
					const agents = await listAgents(busDir);
					const peers = agents.filter((agent) => agent.agentId !== me.agentId);
					if (peers.length === 0) return ok("No other agents.", { op: "list", peers: [] });
					const lines = [`${peers.length} peer${peers.length === 1 ? "" : "s"}:`];
					const details: Array<Record<string, unknown>> = [];
					for (const peer of peers) {
						const unread = await unreadCount(busDir, peer.agentId);
						const bits = [
							peer.status,
							peer.depth > 0 ? `depth ${peer.depth}` : "",
							peer.parent ? `parent ${peer.parent}` : "",
							peer.preset ? `preset ${peer.preset}` : "",
							peer.model ?? "",
						].filter(Boolean);
						lines.push(`- ${peer.agentId} [${bits.join(" · ")}]${unread > 0 ? ` · ${unread} unread` : ""}`);
						details.push({ agentId: peer.agentId, status: peer.status, depth: peer.depth, parent: peer.parent ?? null, preset: peer.preset ?? null, model: peer.model ?? null, unread });
					}
					return ok(lines.join("\n"), { op: "list", peers: details, self: me.agentId });
				}

				const timeoutMs = timeoutMsOf((params as { timeoutMs?: unknown }).timeoutMs);

				if (op === "send") {
					const to = typeof params.to === "string" ? params.to.trim() : "";
					const message = typeof params.message === "string" ? params.message : "";
					if (!to) return fail('irc send needs a recipient agent id or "all".');
					if (!message.trim()) return fail("irc send needs a non-empty message.");
					if (message.trim().length > MAX_MESSAGE_CHARS) {
						return fail(`Message is too long (${message.trim().length} chars; max ${MAX_MESSAGE_CHARS}).`);
					}
					if (params.await === true && to === "all") return fail('await:true is not valid with to:"all".');
					const liveAgents = await listAgents(busDir);
					const live = new Set(liveAgents.map((agent) => agent.agentId));
					let recipients: string[];
					if (to === "all") {
						recipients = liveAgents.filter((agent) => agent.agentId !== me.agentId).map((agent) => agent.agentId);
						if (recipients.length === 0) return ok("No live peers to broadcast to.", { op: "send", to: "all", receipts: [] });
					} else {
						if (to === me.agentId) return fail("Cannot send an IRC message to yourself.");
						if (!AGENT_ID.test(to)) return fail(`Invalid agent id "${to}".`);
						recipients = [to];
					}
					const receipts: Array<{ to: string; id: string; outcome: "delivered" | "queued" }> = [];
					for (const recipient of recipients) {
						const sent = await sendMessage(busDir, {
							from: me.agentId,
							to: recipient,
							message,
							...(typeof params.replyTo === "string" && params.replyTo.trim() ? { replyTo: params.replyTo.trim() } : {}),
						});
						const outcome = live.has(recipient) ? "delivered" : "queued";
						receipts.push({ to: recipient, id: sent.id, outcome });
					}
					const lines = receipts.map((receipt) => `${receipt.outcome === "delivered" ? "delivered" : "queued (no live presence)"} to ${receipt.to}`);
					if (params.await === true && to !== "all") {
						const reply = await waitForMessage(busDir, me.agentId, {
							from: to,
							timeoutMs,
							...(signal ? { signal } : {}),
						});
						if (reply) {
							lines.push(`Reply from ${reply.from}: ${reply.message}`);
							return ok(lines.join("\n"), { op: "send", to, from: me.agentId, receipts, reply: { id: reply.id, from: reply.from, message: reply.message } });
						}
						lines.push(`No reply from ${to} within ${formatTimeout(timeoutMs)}.`);
						return ok(lines.join("\n"), { op: "send", to, from: me.agentId, receipts, reply: null });
					}
					return ok(lines.join("\n"), { op: "send", to, from: me.agentId, receipts });
				}

				if (op === "wait") {
					const from = typeof params.from === "string" && params.from.trim() ? params.from.trim() : undefined;
					if (from && !AGENT_ID.test(from)) return fail(`Invalid agent id "${from}".`);
					const message = await waitForMessage(busDir, me.agentId, {
						...(from ? { from } : {}),
						timeoutMs,
						...(signal ? { signal } : {}),
					});
					if (!message) return ok(`No message within ${formatTimeout(timeoutMs)}.`, { op: "wait", waited: false });
					const text = `[${message.id}] ${message.from}${message.replyTo ? ` (reply to ${message.replyTo})` : ""}: ${message.message}`;
					return ok(text, { op: "wait", waited: true, message });
				}

				if (op === "inbox") {
					const peek = params.peek === true;
					const messages = peek ? await peekMessages(busDir, me.agentId) : await drainMessages(busDir, me.agentId);
					if (messages.length === 0) return ok("Inbox empty.", { op: "inbox", peek, messages: [] });
					const lines = [`${messages.length} message${messages.length === 1 ? "" : "s"}:`];
					for (const message of messages) {
						lines.push(`- [${message.id}] ${message.from}${message.replyTo ? ` (reply to ${message.replyTo})` : ""}: ${message.message}`);
					}
					return ok(lines.join("\n"), { op: "inbox", peek, messages });
				}

				return fail('Unknown irc op. Use "list", "send", "wait" or "inbox".');
			} catch (error) {
				return fail(describeError(error));
			}
		},
	});

	// ── `/rex` command ─────────────────────────────────────────────────────
	pi.registerCommand("rex", {
		description: "Show Rex orchestration rules, model roles and agent presets",
		handler: async (_args, ctx) => {
			try {
				await ensureSession(ctx);
				const loaded = loadSettings();
				if (!loaded.ok) {
					ctx.ui.notify(loaded.error, "warning");
					return;
				}
				ctx.ui.notify(describeSettings(loaded, identity), "info");
			} catch (error) {
				ctx.ui.notify(describeError(error), "warning");
			}
		},
	});
}
