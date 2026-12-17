/**
 * The same-machine agent bus for Rex orchestration.
 *
 * omp's IRC is a process-global mailbox; Rex tabs are separate Pi processes, so
 * this is the filesystem equivalent: one presence record per live agent and one
 * small file per message under the Pi agent directory. Every write is a temp
 * file plus rename, so two agents marking presence or sending at once never
 * corrupt each other. The bus is intentionally local to one machine; cross-host
 * messaging is a later transport and never guessed through Rex.
 */

import { randomUUID } from "node:crypto";
import { mkdirSync, watch, type FSWatcher } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export const BUS_VERSION = 1;
export const MAILBOX_CAP = 100;
export const MAX_MESSAGE_CHARS = 4000;

export const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;

export interface AgentPresence {
	version: 1;
	agentId: string;
	label?: string;
	parent?: string;
	preset?: string;
	depth: number;
	pid: number;
	sessionId?: string;
	cwd?: string;
	status: "idle" | "running";
	model?: string;
	startedAt: number;
	updatedAt: number;
}

export interface IrcMessage {
	version: 1;
	id: string;
	from: string;
	to: string;
	message: string;
	replyTo?: string;
	sentAt: number;
}

/** The bus root; tests pass an explicit directory, otherwise it lives in the Pi agent directory. */
export function defaultBusDir(): string {
	const override = process.env.PI_REX_BUS_DIR?.trim();
	return override || join(getAgentDir(), "rex-bus", `v${BUS_VERSION}`);
}

function agentsDir(base: string): string {
	return join(base, "agents");
}

function mailRoot(base: string): string {
	return join(base, "mail");
}

export function mailboxDir(base: string, agentId: string): string {
	if (!AGENT_ID.test(agentId)) throw new Error(`Invalid agent id: ${agentId}`);
	return join(mailRoot(base), agentId);
}

function presenceFile(base: string, agentId: string): string {
	if (!AGENT_ID.test(agentId)) throw new Error(`Invalid agent id: ${agentId}`);
	return join(agentsDir(base), `${agentId}.json`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function parsePresence(raw: unknown): AgentPresence | undefined {
	if (!isRecord(raw) || raw.version !== BUS_VERSION) return undefined;
	if (typeof raw.agentId !== "string" || !AGENT_ID.test(raw.agentId)) return undefined;
	if (raw.status !== "idle" && raw.status !== "running") return undefined;
	if (typeof raw.pid !== "number" || !Number.isInteger(raw.pid) || raw.pid <= 0) return undefined;
	if (typeof raw.depth !== "number" || !Number.isInteger(raw.depth) || raw.depth < 0) return undefined;
	if (typeof raw.startedAt !== "number" || typeof raw.updatedAt !== "number") return undefined;
	const presence: AgentPresence = {
		version: 1,
		agentId: raw.agentId,
		depth: raw.depth,
		pid: raw.pid,
		status: raw.status,
		startedAt: raw.startedAt,
		updatedAt: raw.updatedAt,
	};
	const label = optionalString(raw.label);
	const parent = optionalString(raw.parent);
	const preset = optionalString(raw.preset);
	const sessionId = optionalString(raw.sessionId);
	const cwd = optionalString(raw.cwd);
	const model = optionalString(raw.model);
	if (label) presence.label = label;
	if (parent && AGENT_ID.test(parent)) presence.parent = parent;
	if (preset) presence.preset = preset;
	if (sessionId) presence.sessionId = sessionId;
	if (cwd) presence.cwd = cwd;
	if (model) presence.model = model;
	return presence;
}

export function parseMessage(raw: unknown): IrcMessage | undefined {
	if (!isRecord(raw) || raw.version !== BUS_VERSION) return undefined;
	if (typeof raw.id !== "string" || !raw.id) return undefined;
	if (typeof raw.from !== "string" || !AGENT_ID.test(raw.from)) return undefined;
	if (typeof raw.to !== "string" || !AGENT_ID.test(raw.to)) return undefined;
	if (typeof raw.message !== "string" || raw.message.length === 0 || raw.message.length > MAX_MESSAGE_CHARS) return undefined;
	if (typeof raw.sentAt !== "number" || !Number.isFinite(raw.sentAt)) return undefined;
	const message: IrcMessage = { version: 1, id: raw.id, from: raw.from, to: raw.to, message: raw.message, sentAt: raw.sentAt };
	if (raw.replyTo !== undefined) {
		if (typeof raw.replyTo !== "string" || !raw.replyTo) return undefined;
		message.replyTo = raw.replyTo;
	}
	return message;
}

export async function isPidAlive(pid: number): Promise<boolean> {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException)?.code === "EPERM";
	}
}

async function readJson(path: string): Promise<unknown> {
	try {
		return JSON.parse(await readFile(path, "utf8")) as unknown;
	} catch {
		return undefined;
	}
}

async function atomicWrite(path: string, content: string): Promise<void> {
	const temp = `${path}.${randomUUID()}.tmp`;
	await mkdir(join(path, ".."), { recursive: true });
	try {
		await writeFile(temp, content, { mode: 0o600 });
		await rename(temp, path);
	} finally {
		await rm(temp, { force: true }).catch(() => {});
	}
}

export async function writePresence(base: string, presence: AgentPresence): Promise<void> {
	if (!AGENT_ID.test(presence.agentId)) throw new Error(`Invalid agent id: ${presence.agentId}`);
	const path = presenceFile(base, presence.agentId);
	await atomicWrite(path, JSON.stringify(presence));
}

export async function readPresence(base: string, agentId: string): Promise<AgentPresence | undefined> {
	if (!AGENT_ID.test(agentId)) return undefined;
	return parsePresence(await readJson(presenceFile(base, agentId)));
}

/** Remove a presence record only when it still belongs to this process. */
export async function removePresence(base: string, agentId: string, pid: number): Promise<void> {
	const current = await readPresence(base, agentId);
	if (current && current.pid !== pid) return;
	await unlink(presenceFile(base, agentId)).catch(() => {});
}

/** Live agents on this machine, stale records ignored, ordered by start time. */
export async function listAgents(base: string, now = Date.now()): Promise<AgentPresence[]> {
	let names: string[];
	try {
		names = await readdir(agentsDir(base));
	} catch {
		return [];
	}
	const agents: AgentPresence[] = [];
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		const presence = parsePresence(await readJson(join(agentsDir(base), name)));
		if (!presence) continue;
		if (!(await isPidAlive(presence.pid))) continue;
		agents.push(presence);
	}
	void now;
	return agents.sort((a, b) => a.startedAt - b.startedAt || a.agentId.localeCompare(b.agentId));
}

function sanitizeHint(hint: string): string {
	const cleaned = hint
		.replace(/[^A-Za-z0-9._-]+/g, "-")
		.replace(/^[-.]+|[-.]+$/g, "")
		.slice(0, 32);
	return cleaned || "agent";
}

async function mailEntries(base: string, agentId: string): Promise<string[]> {
	try {
		const names = await readdir(mailboxDir(base, agentId));
		return names.filter((name) => name.endsWith(".json")).sort();
	} catch {
		return [];
	}
}

/** Pick a bus-unique agent id from a readable hint (worker, worker-2, …). */
export async function allocateAgentId(base: string, hint: string): Promise<string> {
	const root = sanitizeHint(hint);
	for (let index = 1; index < 1000; index++) {
		const candidate = index === 1 ? root : `${root}-${index}`;
		if (!AGENT_ID.test(candidate)) continue;
		const presencePath = presenceFile(base, candidate);
		const existing = parsePresence(await readJson(presencePath));
		const pendingMail = await mailEntries(base, candidate);
		if (existing && (await isPidAlive(existing.pid))) continue;
		if (existing && !(await isPidAlive(existing.pid)) && pendingMail.length === 0) {
			await unlink(presencePath).catch(() => {});
		}
		if (pendingMail.length > 0) continue;
		// Claim the name by leaving a tiny reservation file; the child overwrites it with its real presence.
		await mkdir(agentsDir(base), { recursive: true });
		try {
			await writeFile(presencePath, "", { flag: "wx", mode: 0o600 });
			return candidate;
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code === "EEXIST") continue;
			throw error;
		}
	}
	throw new Error(`No free agent id for "${hint}".`);
}

export interface SendInput {
	from: string;
	to: string;
	message: string;
	replyTo?: string;
	sentAt?: number;
}

/** Append one message to the recipient's mailbox, pruning the oldest beyond MAILBOX_CAP. */
export async function sendMessage(base: string, input: SendInput): Promise<IrcMessage> {
	if (!AGENT_ID.test(input.from)) throw new Error(`Invalid sender agent id: ${input.from}`);
	if (!AGENT_ID.test(input.to)) throw new Error(`Invalid recipient agent id: ${input.to}`);
	if (input.from === input.to) throw new Error("Cannot send an IRC message to yourself.");
	const message = input.message.trim();
	if (!message) throw new Error("Message must not be empty.");
	if (message.length > MAX_MESSAGE_CHARS) throw new Error(`Message is too long (${message.length} chars; max ${MAX_MESSAGE_CHARS}).`);
	const sentAt = input.sentAt ?? Date.now();
	const record: IrcMessage = {
		version: 1,
		id: randomUUID(),
		from: input.from,
		to: input.to,
		message,
		sentAt,
		...(input.replyTo ? { replyTo: input.replyTo } : {}),
	};
	const dir = mailboxDir(base, input.to);
	await mkdir(dir, { recursive: true });
	const name = `${String(Math.max(0, Math.trunc(sentAt))).padStart(16, "0")}-${record.id}.json`;
	await atomicWrite(join(dir, name), JSON.stringify(record));
	// Cap the queue: drop the oldest unclaimed messages.
	const names = await mailEntries(base, input.to);
	for (const old of names.slice(0, Math.max(0, names.length - MAILBOX_CAP))) {
		await unlink(join(dir, old)).catch(() => {});
	}
	return record;
}

async function readMail(base: string, agentId: string, name: string): Promise<IrcMessage | undefined> {
	return parseMessage(await readJson(join(mailboxDir(base, agentId), name)));
}

/** Claim one matching message by renaming it to `.taken` before reading. */
async function claimFirst(base: string, agentId: string, match?: (message: IrcMessage) => boolean): Promise<IrcMessage | undefined> {
	const dir = mailboxDir(base, agentId);
	const names = await mailEntries(base, agentId);
	for (const name of names) {
		if (match) {
			const preview = await readMail(base, agentId, name);
			if (!preview) {
				// A malformed spool file is dropped rather than blocking the queue.
				await unlink(join(dir, name)).catch(() => {});
				continue;
			}
			if (!match(preview)) continue;
		}
		const taken = join(dir, `${name}.taken`);
		try {
			await rename(join(dir, name), taken);
		} catch {
			continue; // Another reader claimed it first.
		}
		let raw: unknown;
		try {
			raw = JSON.parse(await readFile(taken, "utf8")) as unknown;
		} catch {
			raw = undefined;
		}
		await unlink(taken).catch(() => {});
		const message = parseMessage(raw);
		if (message) return message;
	}
	return undefined;
}

/** Read every unclaimed message in order without consuming it. */
export async function peekMessages(base: string, agentId: string): Promise<IrcMessage[]> {
	const messages: IrcMessage[] = [];
	for (const name of await mailEntries(base, agentId)) {
		const message = await readMail(base, agentId, name);
		if (message) messages.push(message);
	}
	return messages;
}

/** Consume the oldest matching message; skips messages from other senders without consuming them. */
export async function claimNextMessage(base: string, agentId: string, filter?: { from?: string }): Promise<IrcMessage | undefined> {
	const from = filter?.from;
	return claimFirst(base, agentId, from ? (message) => message.from === from : undefined);
}

/** Consume everything currently in the mailbox. */
export async function drainMessages(base: string, agentId: string): Promise<IrcMessage[]> {
	const messages: IrcMessage[] = [];
	for (;;) {
		const message = await claimFirst(base, agentId);
		if (!message) break;
		messages.push(message);
	}
	return messages;
}

/** Count messages waiting for an agent without consuming them. */
export async function unreadCount(base: string, agentId: string): Promise<number> {
	return (await mailEntries(base, agentId)).length;
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolvePromise, reject) => {
		if (signal?.aborted) {
			reject(signal.reason ?? new Error("Aborted"));
			return;
		}
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolvePromise();
		}, ms);
		timer.unref?.();
		const onAbort = () => {
			clearTimeout(timer);
			reject(signal?.reason ?? new Error("Aborted"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

/** Block until a message arrives, optionally only from one sender. timeoutMs 0 waits until abort. */
export async function waitForMessage(
	base: string,
	agentId: string,
	options: { from?: string; timeoutMs?: number; signal?: AbortSignal; pollMs?: number } = {},
): Promise<IrcMessage | undefined> {
	const timeoutMs = options.timeoutMs ?? 120_000;
	const pollMs = options.pollMs ?? 200;
	const deadline = timeoutMs === 0 ? Number.POSITIVE_INFINITY : Date.now() + timeoutMs;
	for (;;) {
		if (options.signal?.aborted) throw options.signal.reason ?? new Error("Aborted");
		const message = await claimNextMessage(base, agentId, options.from ? { from: options.from } : undefined);
		if (message) return message;
		const remaining = deadline - Date.now();
		if (remaining <= 0) return undefined;
		await delay(Math.min(pollMs, remaining), options.signal);
	}
}

/**
 * Watch this agent's mailbox: drain on file events and on a slow safety tick
 * (some filesystems coalesce rename events). Returns a stop function that
 * closes the watcher and clears the timer.
 */
export function watchInbox(
	base: string,
	agentId: string,
	onMessages: (messages: IrcMessage[]) => void,
	options: { intervalMs?: number } = {},
): () => void {
	const dir = mailboxDir(base, agentId);
	let stopped = false;
	let draining = false;
	let watcher: FSWatcher | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	const drain = async () => {
		if (stopped || draining) return;
		draining = true;
		try {
			const messages = await drainMessages(base, agentId);
			if (messages.length > 0 && !stopped) onMessages(messages);
		} catch {
			// A failed drain must not tear down the session; the next event retries.
		} finally {
			draining = false;
		}
	};
	try {
		// The mailbox directory must exist before the OS watcher can attach.
		// Synchronous here keeps watchInbox callable from session_start without awaiting.
		mkdirSync(dir, { recursive: true });
		watcher = watch(dir, { persistent: false }, () => void drain());
		watcher.on("error", () => {});
	} catch {
		watcher = undefined;
	}
	timer = setInterval(() => void drain(), options.intervalMs ?? 3000);
	timer.unref?.();
	void drain();
	return () => {
		stopped = true;
		try {
			watcher?.close();
		} catch {
			// Already closed.
		}
		if (timer) clearInterval(timer);
	};
}

/** Existence check used by tests and diagnostics. */
export async function mailboxExists(base: string, agentId: string): Promise<boolean> {
	try {
		return (await stat(mailboxDir(base, agentId))).isDirectory();
	} catch {
		return false;
	}
}
