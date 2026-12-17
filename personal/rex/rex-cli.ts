/**
 * Rex CLI adapter for orchestration.
 *
 * Like Portal's adapter, every call is argv-only against the installed `rex`
 * CLI, never speaks the Rex protocol directly, and never starts a missing
 * server. The runner is injectable so tests never touch a live Rex server.
 */

import { execFile } from "node:child_process";

export type RexErrorKind = "missing" | "timeout" | "response" | "aborted" | "command";

export class RexCliError extends Error {
	constructor(
		message: string,
		readonly kind: RexErrorKind = "command",
	) {
		super(message);
		this.name = "RexCliError";
	}
}

export interface RexCliResult {
	stdout: string;
	stderr: string;
	code: number;
	timedOut: boolean;
}

export interface RexCliRunner {
	run(args: string[], options: { timeoutMs: number; signal?: AbortSignal }): Promise<RexCliResult>;
}

const BASE = ["--autostart=false", "--color=never"] as const;

function prefix(host: string): string[] {
	return host === "local" ? [...BASE] : ["-S", host, ...BASE];
}

export function assertHost(host: string): string {
	const trimmed = host.trim();
	if (!trimmed || trimmed.length > 64 || /[\x00-\x1f\x7f]/.test(trimmed)) {
		throw new RexCliError(`Invalid Rex host label: ${JSON.stringify(host)}.`, "response");
	}
	return trimmed;
}

export function assertTarget(value: string): string {
	const trimmed = value.trim();
	if (!/^[A-Za-z0-9][A-Za-z0-9:_.-]{0,80}$/.test(trimmed) || trimmed.startsWith("-")) {
		throw new RexCliError(`Invalid Rex target: ${JSON.stringify(value)}.`, "response");
	}
	return trimmed;
}

function detailOf(result: RexCliResult): string {
	const text = `${result.stderr}\n${result.stdout}`
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)
		.join(" ");
	return text.slice(0, 300);
}

/** The default runner wraps `rex`; a nonzero CLI status resolves with its code, never throws. */
export const defaultRexCliRunner: RexCliRunner = {
	run(args, options) {
		const command = process.env.PI_REX_CLI?.trim() || "rex";
		return new Promise<RexCliResult>((resolvePromise, reject) => {
			if (options.signal?.aborted) {
				reject(new RexCliError("Rex call aborted.", "aborted"));
				return;
			}
			execFile(
				command,
				args,
				{
					timeout: options.timeoutMs,
					killSignal: "SIGTERM",
					maxBuffer: 8 * 1024 * 1024,
					encoding: "utf8",
					windowsHide: true,
					signal: options.signal,
				},
				(error, stdout, stderr) => {
					const out = String(stdout ?? "");
					const err = String(stderr ?? "");
					if (!error) {
						resolvePromise({ stdout: out, stderr: err, code: 0, timedOut: false });
						return;
					}
					const failure = error as { code?: string | number; killed?: boolean; signal?: string; message?: string; name?: string };
					if (failure.code === "ENOENT") {
						reject(new RexCliError("Rex CLI is not available.", "missing"));
						return;
					}
					if (failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
						reject(new RexCliError("Rex returned too much output.", "response"));
						return;
					}
					if (failure.name === "AbortError" || options.signal?.aborted) {
						reject(new RexCliError("Rex call aborted.", "aborted"));
						return;
					}
					if (failure.killed) {
						resolvePromise({ stdout: out, stderr: err, code: typeof failure.code === "number" ? failure.code : 1, timedOut: true });
						return;
					}
					if (typeof failure.code === "number") {
						resolvePromise({ stdout: out, stderr: err, code: failure.code, timedOut: false });
						return;
					}
					reject(new RexCliError(detailOf({ stdout: out, stderr: err, code: 1, timedOut: false }) || "Rex could not complete that call.", "command"));
				},
			);
		});
	},
};

export interface SpawnCommand {
	host: string;
	label: string;
	cwd: string;
	argv: string[];
	env?: Array<[string, string]>;
	session?: string;
	signal?: AbortSignal;
}

export function spawnWindowArgs(command: SpawnCommand): string[] {
	const label = command.label.replace(/[\x00-\x1f\x7f]/g, " ").trim() || "agent";
	const args = [
		...prefix(assertHost(command.host)),
		"window",
		"new",
		label,
		"-c",
		command.cwd,
		"--keep-open",
		"--focus=false",
		"--json",
	];
	if (command.session) args.push("-s", command.session);
	for (const [name, value] of command.env ?? []) {
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new RexCliError(`Invalid environment name: ${name}.`, "response");
		args.push("--env", `${name}=${value}`);
	}
	args.push("--", ...command.argv);
	return args;
}

export interface SpawnResult {
	windowId?: string;
	blockId: string;
	raw: unknown;
}

/** Read `rex window new --json` output; accepts block_ids[0] or a single block_id. */
export function parseSpawnJson(stdout: string): SpawnResult {
	const trimmed = String(stdout ?? "").trim();
	if (!trimmed) throw new RexCliError("Rex returned an empty spawn response.", "response");
	let raw: unknown;
	try {
		raw = JSON.parse(trimmed);
	} catch {
		throw new RexCliError("Rex returned an unexpected spawn response.", "response");
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new RexCliError("Rex returned an unexpected spawn response.", "response");
	}
	const doc = raw as Record<string, unknown>;
	const ids = Array.isArray(doc.block_ids) ? doc.block_ids.filter((value): value is string => typeof value === "string") : [];
	const blockId = ids[0] ?? (typeof doc.block_id === "string" ? doc.block_id : undefined);
	if (!blockId || !/^block:[0-9a-z-]+$/i.test(blockId)) {
		throw new RexCliError("Rex did not return a block id for the new tab.", "response");
	}
	const windowId = typeof doc.window_id === "string" && /^window:[0-9a-z-]+$/i.test(doc.window_id) ? doc.window_id : undefined;
	return { ...(windowId ? { windowId } : {}), blockId, raw };
}

export async function spawnWindow(runner: RexCliRunner, command: SpawnCommand): Promise<SpawnResult> {
	const args = spawnWindowArgs(command);
	const result = await runner.run(args, { timeoutMs: 20_000, ...(command.signal ? { signal: command.signal } : {}) });
	if (result.timedOut) throw new RexCliError("Rex did not answer in time while creating the tab.", "timeout");
	if (result.code !== 0) {
		throw new RexCliError(detailOf(result) || `Rex could not create the tab (exit ${result.code}).`, "command");
	}
	return parseSpawnJson(result.stdout);
}

export interface WaitResult {
	exitCode: number;
	timedOut: boolean;
	output: string;
}

export async function waitBlock(
	runner: RexCliRunner,
	options: { host: string; block: string; forSeconds: number; signal?: AbortSignal },
): Promise<WaitResult> {
	const block = assertTarget(options.block);
	const seconds = Math.max(1, Math.min(3600, Math.floor(options.forSeconds)));
	const args = [...prefix(assertHost(options.host)), "wait", block, "--for", `${seconds}s`, "--json"];
	const result = await runner.run(args, {
		timeoutMs: (seconds + 10) * 1000,
		...(options.signal ? { signal: options.signal } : {}),
	});
	if (result.timedOut) return { exitCode: 1, timedOut: true, output: "" };
	// With --json, a Rex command error writes nothing to stdout; a child exit writes its payload.
	if (result.code !== 0 && !result.stdout.trim()) {
		throw new RexCliError(detailOf(result) || `Rex wait failed with exit ${result.code}.`, "command");
	}
	const payload = result.stdout.trim() || result.stderr.trim();
	return { exitCode: result.code, timedOut: false, output: payload };
}

export async function captureBlock(
	runner: RexCliRunner,
	options: { host: string; block: string; signal?: AbortSignal },
): Promise<string> {
	const block = assertTarget(options.block);
	const args = [...prefix(assertHost(options.host)), "capture", "-b", block, "--trim", "--unwrap"];
	const result = await runner.run(args, { timeoutMs: 20_000, ...(options.signal ? { signal: options.signal } : {}) });
	if (result.timedOut) throw new RexCliError("Rex did not answer in time while capturing the block.", "timeout");
	if (result.code !== 0) {
		throw new RexCliError(detailOf(result) || `Rex could not capture ${block} (exit ${result.code}).`, "command");
	}
	return result.stdout.replace(/\s+$/, "");
}

export async function closeBlock(
	runner: RexCliRunner,
	options: { host: string; block: string; signal?: AbortSignal },
): Promise<void> {
	const block = assertTarget(options.block);
	const args = [...prefix(assertHost(options.host)), "block", "close", block];
	const result = await runner.run(args, { timeoutMs: 15_000, ...(options.signal ? { signal: options.signal } : {}) });
	if (result.timedOut) throw new RexCliError("Rex did not answer in time while closing the block.", "timeout");
	if (result.code !== 0) {
		throw new RexCliError(detailOf(result) || `Rex could not close ${block} (exit ${result.code}).`, "command");
	}
}

export interface RexSessionSummary {
	sessionId: string;
	label?: string;
}

export function parseSessions(stdout: string): RexSessionSummary[] {
	const trimmed = String(stdout ?? "").trim();
	if (!trimmed) return [];
	let raw: unknown;
	try {
		raw = JSON.parse(trimmed);
	} catch {
		throw new RexCliError("Rex returned an unexpected session list.", "response");
	}
	const sessions = (raw as { sessions?: unknown })?.sessions;
	if (!Array.isArray(sessions)) return [];
	const out: RexSessionSummary[] = [];
	for (const item of sessions) {
		if (!item || typeof item !== "object") continue;
		const doc = item as Record<string, unknown>;
		if (typeof doc.session_id !== "string" || !/^session:[0-9a-z-]+$/i.test(doc.session_id)) continue;
		out.push({ sessionId: doc.session_id, ...(typeof doc.label === "string" && doc.label ? { label: doc.label } : {}) });
	}
	return out;
}

/** Resolve which Rex session a remote spawn joins: the preset's session, or the host's only session. */
export async function resolveSpawnSession(
	runner: RexCliRunner,
	options: { host: string; session?: string; signal?: AbortSignal },
): Promise<string | undefined> {
	const host = assertHost(options.host);
	if (options.session !== undefined) {
		if (!/^session:[0-9a-z-]+$/i.test(options.session)) {
			throw new RexCliError(`Invalid session id for host "${host}": ${options.session}.`, "response");
		}
		return options.session;
	}
	if (host === "local") return undefined;
	const result = await runner.run(["-S", host, ...BASE, "--timeout=5s", "ls", "--json"], {
		timeoutMs: 15_000,
		...(options.signal ? { signal: options.signal } : {}),
	});
	if (result.timedOut) throw new RexCliError(`Host "${host}" did not answer in time.`, "timeout");
	if (result.code !== 0) throw new RexCliError(detailOf(result) || `Could not list Rex sessions on "${host}".`, "command");
	const sessions = parseSessions(result.stdout);
	if (sessions.length === 1) return sessions[0]!.sessionId;
	if (sessions.length === 0) throw new RexCliError(`No Rex session is open on host "${host}".`, "response");
	throw new RexCliError(
		`Host "${host}" has ${sessions.length} Rex sessions; set "session" on the preset (one of ${sessions.map((s) => s.sessionId).join(", ")}).`,
		"response",
	);
}

/** Render a Rex CLI error for a tool result. */
export function describeError(error: unknown): string {
	if (error instanceof RexCliError) return error.message;
	return error instanceof Error ? error.message : String(error);
}
