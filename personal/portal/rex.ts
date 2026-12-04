/**
 * Rex CLI adapter for /portal.
 *
 * The portal never speaks the Rex protocol itself: it reads the same block and
 * session methods the CLI exposes, so a Rex upgrade only changes this file.
 * Every call is argv-only, bounded by a timeout, and never starts a missing
 * server. Parsing is deliberately forgiving about unknown fields and strict
 * about the facts the surface uses.
 */

import { execFile } from "node:child_process";
import { isDefaultWindowLabel, lastPathPart, sanitizeDisplayText } from "./text.ts";

export type RexErrorKind = "missing" | "timeout" | "response" | "aborted" | "command";

export class RexError extends Error {
	constructor(
		message: string,
		readonly kind: RexErrorKind = "command",
	) {
		super(message);
		this.name = "RexError";
	}
}

/** The command runner is injectable so tests never need a live Rex server. */
export interface RexRunner {
	run(args: string[], signal?: AbortSignal): Promise<string>;
}

const BASE_ARGS = ["--autostart=false", "--color=never", "--timeout=3s"] as const;

export function sessionViewArgs(sessionId: string): string[] {
	return [...BASE_ARGS, "api", "call", "session.view", JSON.stringify({ session_id: sessionId })];
}

export function blockCallArgs(blockId: string, method: "program_status" | "process" | "title"): string[] {
	return [...BASE_ARGS, "block", "call", "-b", blockId, method];
}

export function focusArgs(sessionId: string, blockId: string): string[] {
	return [
		...BASE_ARGS,
		"api",
		"call",
		"session.focus_block",
		JSON.stringify({ session_id: sessionId, block_id: blockId }),
	];
}

const ID = /^[a-z]+:[0-9a-z-]+$/i;

export function assertRexId(value: string, what: "session" | "block"): string {
	if (!ID.test(value) || !value.startsWith(`${what}:`)) {
		throw new RexError(`Invalid Rex ${what} id.`, "response");
	}
	return value;
}

export function describeRexError(error: unknown, stderr: string, signal?: AbortSignal): RexError {
	if (signal?.aborted) return new RexError("Rex call aborted.", "aborted");
	const failure = error as { code?: string | number; killed?: boolean; message?: string };
	if (failure.code === "ENOENT") return new RexError("Rex is not available.", "missing");
	if (failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return new RexError("Rex returned too much output.", "response");
	if (failure.killed) return new RexError("Rex did not answer in time.", "timeout");
	if (failure.code === "ABORT_ERR") return new RexError("Rex call aborted.", "aborted");
	const detail = sanitizeDisplayText(stderr).slice(0, 240);
	if (detail) return new RexError(detail, "command");
	if (typeof failure.code === "number") return new RexError(`Rex exited with code ${failure.code}.`, "command");
	return new RexError("Rex could not complete that call.", "command");
}

/** The default runner. A test or a different Rex binary can replace it. */
export const defaultRexRunner: RexRunner = {
	run(args, signal) {
		const command = process.env.PI_PORTAL_REX?.trim() || "rex";
		return new Promise<string>((resolve, reject) => {
			execFile(
				command,
				args,
				{
					timeout: 3_000,
					killSignal: "SIGTERM",
					maxBuffer: 2 * 1024 * 1024,
					encoding: "utf8",
					windowsHide: true,
					signal,
				},
				(error, stdout, stderr) => {
					if (error) {
						reject(describeRexError(error, String(stderr ?? ""), signal));
						return;
					}
					resolve(String(stdout ?? ""));
				},
			);
		});
	},
};

export interface RexBlock {
	blockId: string;
	label: string;
	windowId: string;
	windowLabel: string;
	tabLabel: string;
	tab: number;
}

export interface RexSession {
	sessionId: string;
	label: string;
	blocks: RexBlock[];
	focusedBlockId?: string;
}

export interface RexProgramRecord {
	id?: string;
	state: string;
	kind?: string;
	app?: string;
	effective_app?: string;
	title?: string;
	msg?: string;
	updated_at?: string;
}

export interface RexProcessInfo {
	foreground?: {
		argv0?: string;
		name?: string;
		path?: string;
		script?: string;
		cwd?: string;
	};
	child?: {
		name?: string;
		cwd?: string;
	};
}

export interface RexBlockFacts {
	record?: RexProgramRecord;
	process?: RexProcessInfo;
	title?: string;
}

export interface PortalData {
	session: RexSession;
	facts: Record<string, RexBlockFacts>;
	now: number;
}

function object(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function text(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function array(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

function parseJson(raw: string, what: string): unknown {
	const trimmed = String(raw ?? "").trim();
	if (!trimmed) throw new RexError(`Rex returned an empty response for ${what}.`, "response");
	try {
		return JSON.parse(trimmed);
	} catch {
		throw new RexError(`Rex returned an unexpected response for ${what}.`, "response");
	}
}

function cleanPath(value: unknown): string | undefined {
	const raw = text(value);
	if (!raw) return undefined;
	return raw.replace(/[\x00-\x1f\x7f-\x9f]/g, "").trim() || undefined;
}

export function parseSessionView(raw: string): RexSession {
	const doc = object(parseJson(raw, "session.view"));
	if (!doc) throw new RexError("Rex returned an unexpected session response.", "response");
	const blocks: RexBlock[] = [];
	const seen = new Set<string>();
	let focusedBlockId: string | undefined;
	const windows = array(doc.windows);
	for (const [index, value] of windows.entries()) {
		const window = object(value);
		if (!window) continue;
		const windowId = text(window.window_id) ?? "";
		const windowLabel = sanitizeDisplayText(text(window.label) ?? "");
		const tabLabel = isDefaultWindowLabel(windowLabel) || !windowLabel ? `tab ${index + 1}` : windowLabel;
		const focused = text(window.focused_block_id);
		if (text(doc.active_window_id) === windowId && focused) focusedBlockId = focused;
		for (const layerValue of array(window.layers)) {
			const layer = object(layerValue);
			if (!layer) continue;
			for (const blockValue of array(layer.blocks)) {
				const block = object(blockValue);
				const blockId = text(block?.block_id);
				if (!blockId || !ID.test(blockId) || !blockId.startsWith("block:") || seen.has(blockId)) continue;
				seen.add(blockId);
				blocks.push({
					blockId,
					label: sanitizeDisplayText(text(block?.label) ?? ""),
					windowId,
					windowLabel,
					tabLabel,
					tab: index + 1,
				});
			}
		}
	}
	return {
		sessionId: text(doc.session_id) ?? "",
		label: sanitizeDisplayText(text(doc.label) ?? "") || "Rex session",
		blocks,
		...(focusedBlockId ? { focusedBlockId } : {}),
	};
}

export function parseProgramStatus(raw: string): RexProgramRecord[] {
	const doc = object(parseJson(raw, "program_status"));
	if (!doc || !Array.isArray(doc.records)) throw new RexError("Rex returned an unexpected program status response.", "response");
	const records: RexProgramRecord[] = [];
	for (const value of array(doc?.records)) {
		const record = object(value);
		const state = text(record?.state);
		if (!record || !state) continue;
		records.push({
			...(text(record.id) !== undefined ? { id: text(record.id)! } : {}),
			state,
			...(text(record.kind) ? { kind: text(record.kind)! } : {}),
			...(text(record.app) ? { app: text(record.app)! } : {}),
			...(text(record.effective_app) ? { effective_app: text(record.effective_app)! } : {}),
			...(text(record.title) ? { title: sanitizeDisplayText(text(record.title)) } : {}),
			...(text(record.msg) ? { msg: sanitizeDisplayText(text(record.msg)) } : {}),
			...(text(record.updated_at) ? { updated_at: text(record.updated_at)! } : {}),
		});
	}
	return records;
}

export function parseProcess(raw: string): RexProcessInfo | undefined {
	const doc = object(parseJson(raw, "process"));
	if (!doc) return undefined;
	const foreground = object(doc.foreground);
	const child = object(doc.child);
	const info: RexProcessInfo = {};
	if (foreground) {
		info.foreground = {
			...(cleanPath(foreground.argv0) ? { argv0: cleanPath(foreground.argv0)! } : {}),
			...(cleanPath(foreground.name) ? { name: cleanPath(foreground.name)! } : {}),
			...(cleanPath(foreground.path) ? { path: cleanPath(foreground.path)! } : {}),
			...(cleanPath(foreground.script) ? { script: cleanPath(foreground.script)! } : {}),
			...(cleanPath(foreground.cwd) ? { cwd: cleanPath(foreground.cwd)! } : {}),
		};
	}
	if (child) {
		info.child = {
			...(cleanPath(child.name) ? { name: cleanPath(child.name)! } : {}),
			...(cleanPath(child.cwd) ? { cwd: cleanPath(child.cwd)! } : {}),
		};
	}
	return info;
}

export function parseTitle(raw: string): string | undefined {
	const doc = object(parseJson(raw, "title"));
	return sanitizeDisplayText(text(doc?.title) ?? "") || undefined;
}

export function isPiRecord(record: RexProgramRecord | undefined): boolean {
	return !!record && (record.app === "pi" || record.effective_app === "pi");
}

/** Pick the root Pi record; child records are not Pi's agent record. */
export function pickPiRecord(records: RexProgramRecord[]): RexProgramRecord | undefined {
	const root = records.find((record) => !record.id);
	if (root && isPiRecord(root)) return root;
	return records.find(isPiRecord);
}

export function isPiProcess(process: RexProcessInfo | undefined): boolean {
	const foreground = process?.foreground;
	if (!foreground) return false;
	for (const candidate of [foreground.argv0, foreground.name, foreground.path, foreground.script]) {
		const name = lastPathPart(candidate)?.replace(/^-+/, "");
		if (name && /^pi(\.exe|\.cmd|\.bat)?$/i.test(name)) return true;
	}
	return false;
}

export function recognizedState(state: string | undefined): string {
	return ["idle", "working", "done", "blocked", "error"].includes(state ?? "") ? state! : "idle";
}

function usableName(record: RexProgramRecord): boolean {
	const state = recognizedState(record.state);
	if (state !== "working" && state !== "done") return false;
	const message = sanitizeDisplayText(record.msg ?? "");
	return !!message && message !== "Compacting context";
}

function needsIdentity(record: RexProgramRecord): boolean {
	const state = recognizedState(record.state);
	return state === "blocked" || state === "error" || state === "idle" || !usableName(record);
}

async function safe<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
	try {
		return await work();
	} catch (error) {
		if (signal?.aborted) throw error;
		return undefined;
	}
}

/** Read one snapshot of the current Rex session. No polling and no background work. */
export async function loadPortal(
	sessionId: string,
	_runnerCurrentBlockId: string | undefined,
	runner: RexRunner,
	signal?: AbortSignal,
): Promise<PortalData> {
	assertRexId(sessionId, "session");
	const session = parseSessionView(await runner.run(sessionViewArgs(sessionId), signal));
	const records = await Promise.all(
		session.blocks.map(async (block) => {
			try {
				return parseProgramStatus(await runner.run(blockCallArgs(block.blockId, "program_status"), signal));
			} catch (error) {
				if (signal?.aborted) throw error;
				return [];
			}
		}),
	);
	const facts: Record<string, RexBlockFacts> = {};
	await Promise.all(
		session.blocks.map(async (block, index) => {
			const record = pickPiRecord(records[index] ?? []);
			const fact: RexBlockFacts = { ...(record ? { record } : {}) };
			facts[block.blockId] = fact;
			if (!record) {
				const process = await safe(() => runner.run(blockCallArgs(block.blockId, "process"), signal).then(parseProcess), signal);
				if (process) fact.process = process;
				if (isPiProcess(process)) {
					const title = await safe(() => runner.run(blockCallArgs(block.blockId, "title"), signal).then(parseTitle), signal);
					if (title) fact.title = title;
				}
				return;
			}
			if (!needsIdentity(record)) return;
			const [process, title] = await Promise.all([
				safe(() => runner.run(blockCallArgs(block.blockId, "process"), signal).then(parseProcess), signal),
				safe(() => runner.run(blockCallArgs(block.blockId, "title"), signal).then(parseTitle), signal),
			]);
			if (process) fact.process = process;
			if (title) fact.title = title;
		}),
	);
	return { session, facts, now: Date.now() };
}

/** Focus a block; the window becomes active. Same-session only. */
export async function focusBlock(
	sessionId: string,
	blockId: string,
	runner: RexRunner,
	signal?: AbortSignal,
): Promise<void> {
	assertRexId(sessionId, "session");
	assertRexId(blockId, "block");
	await runner.run(focusArgs(sessionId, blockId), signal);
}
