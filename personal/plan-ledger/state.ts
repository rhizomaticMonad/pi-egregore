/**
 * Session state and plan-document file handling.
 *
 * State lives in a custom session entry (`plan-ledger`) so it survives resume
 * and branch switching; the document itself lives in the repo so it survives
 * losing the session entirely.
 */

import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { parseDoc, type PlanStatus } from "./ledger.ts";

export const STATE_ENTRY = "plan-ledger";
export const DEFAULT_PLAN_DIR = ".pi/plans";

export interface PlanSessionState {
	enabled: boolean;
	/** Human title from the document, kept for durable transcript rows. */
	title: string;
	slug: string;
	/** Absolute path of the plan document. */
	path: string;
	status: PlanStatus;
	/** `provider/model` + optional `:thinking`, captured before entering plan mode. */
	preModel: string | null;
	preThinking: string | null;
	/** Role chosen for this plan. */
	planModel: string | null;
	implementModel: string | null;
	startedAt: string | null;
	/** Ledger entry count at approval time (used to detect post-approval edits). */
	approvedEntries: number | null;
	/** The approved plan has handed live status to a Tasks checklist. */
	tasksHandoff: boolean;
}

export function emptyState(): PlanSessionState {
	return {
		enabled: false,
		title: "",
		slug: "",
		path: "",
		status: "draft",
		preModel: null,
		preThinking: null,
		planModel: null,
		implementModel: null,
		startedAt: null,
		approvedEntries: null,
		tasksHandoff: false,
	};
}

interface BranchEntry {
	type?: string;
	customType?: string;
	data?: unknown;
}

/** Last `plan-ledger` entry on the active branch, or null. */
export function loadState(ctx: { sessionManager: { getBranch(): readonly unknown[] } }): PlanSessionState | null {
	const entries = ctx.sessionManager.getBranch() as readonly BranchEntry[];
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (entry?.type === "custom" && entry.customType === STATE_ENTRY && entry.data) {
			return { ...emptyState(), ...(entry.data as Partial<PlanSessionState>) };
		}
	}
	return null;
}

export function persistState(pi: Pick<ExtensionAPI, "appendEntry">, state: PlanSessionState, display = true): void {
	// Every mutation needs the last state on the branch, but only real phase/identity
	// transitions should add a row to the transcript. Quiet records keep the same
	// shape and are ignored by the entry renderer.
	pi.appendEntry(STATE_ENTRY, display ? state : { ...state, display: false });
}

/**
 * Expand `~`, make absolute against `cwd`, and collapse the default when the
 * working directory is already the hidden dir (`~/.pi` + `.pi/plans` would
 * otherwise produce `~/.pi/.pi/plans`).
 */
export function resolvePlanDir(cwd: string, dirSetting?: string): string {
	let raw = (dirSetting ?? "").trim() || DEFAULT_PLAN_DIR;
	if (raw.startsWith("~")) raw = path.join(os.homedir(), raw.slice(1));
	const resolvedCwd = path.resolve(cwd);
	if (path.isAbsolute(raw)) return path.resolve(raw);
	const segments = raw.split(/[\\/]+/).filter((segment) => segment.length > 0 && segment !== ".");
	while (segments.length > 1 && segments[0] === path.basename(resolvedCwd)) segments.shift();
	return path.resolve(resolvedCwd, segments.join(path.sep) || ".");
}

export function planFilePath(dir: string, slug: string): string {
	return path.join(dir, `${slug}.md`);
}

export async function readTextFile(filePath: string): Promise<string | null> {
	try {
		return await fs.readFile(filePath, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

async function renameReplacing(from: string, to: string): Promise<void> {
	// On Windows NTFS, concurrent atomic renames onto the same target briefly raise
	// EPERM/EACCES/EBUSY while the sibling replace holds the target directory entry.
	for (let attempt = 1; ; attempt++) {
		try {
			await fs.rename(from, to);
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			const transient = code === "EPERM" || code === "EACCES" || code === "EBUSY";
			if (!transient || attempt >= 12) throw error;
			await new Promise((resolve) => setTimeout(resolve, Math.min(40, attempt * 5)));
		}
	}
}

/**
 * Write via a uniquely-named temp file + rename, so a reader never sees a
 * half-written document. The temp name must be unique per write: two writes in
 * the same millisecond from the same pid previously shared a temp path, and the
 * first rename published a file the second was still filling.
 */
export async function writeTextFileAtomic(filePath: string, text: string): Promise<void> {
	await fs.mkdir(path.dirname(filePath), { recursive: true });
	const tmp = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
	try {
		await fs.writeFile(tmp, text, "utf8");
		await renameReplacing(tmp, filePath);
	} catch (error) {
		await fs.rm(tmp, { force: true }).catch(() => {});
		throw error;
	}
}

/** One promise chain per absolute path, so read-modify-write cannot interleave. */
const writeChains = new Map<string, Promise<unknown>>();

export function withFileLock<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
	const key = path.resolve(filePath);
	const previous = writeChains.get(key) ?? Promise.resolve();
	const run = previous.then(fn, fn);
	// The stored link never rejects, so one failed write does not poison the chain.
	writeChains.set(
		key,
		run.then(
			() => undefined,
			() => undefined,
		),
	);
	return run;
}

function entryCount(text: string): number | null {
	try {
		return parseDoc(text).entries.length;
	} catch {
		return null;
	}
}

/**
 * The only safe way to mutate a plan document: read, transform, and write inside
 * a per-path lock. `transform` receives the current text (never a stale copy)
 * and returns the replacement, or null to leave the file untouched.
 *
 * Refuses to write a document that would lose ledger entries — a half-applied
 * transformation is the one failure the append-only guarantee cannot tolerate.
 */
export async function updateTextFileAtomic(
	filePath: string,
	transform: (current: string | null) => string | null,
): Promise<{ changed: boolean }> {
	return withFileLock(filePath, async () => {
		const before = await readTextFile(filePath);
		const next = transform(before);
		if (next === null || next === before) return { changed: false };
		if (before !== null) {
			const had = entryCount(before);
			const has = entryCount(next);
			if (had !== null && has !== null && has < had) {
				throw new Error(
					`Refusing to write ${filePath}: the ledger would drop ${had - has} entr${had - has === 1 ? "y" : "ies"}. ` +
						`Re-read the document and append instead of replacing it.`,
				);
			}
		}
		await writeTextFileAtomic(filePath, next);
		return { changed: true };
	});
}

/**
 * Move a document to a new path without exposing a partial file at either end:
 * the target is written in full first, and the source is removed only after.
 * Refuses to clobber an existing document, so a slug collision cannot lose a plan.
 */
export async function moveTextFile(from: string, to: string): Promise<void> {
	if (path.resolve(from) === path.resolve(to)) return;
	await withFileLock(from, async () => {
		const text = await readTextFile(from);
		if (text === null) throw new Error(`No plan document at ${from}.`);
		if ((await readTextFile(to)) !== null) {
			throw new Error(`A plan already exists at ${to}. Choose a different slug.`);
		}
		await writeTextFileAtomic(to, text);
		await fs.rm(from, { force: true });
	});
}

export interface PlanFileInfo {
	slug: string;
	path: string;
	mtime: number;
	status: PlanStatus;
	title: string;
}

/** List `*.md` plans in a directory, newest first. Malformed files are skipped. */
export async function listPlanFiles(dir: string): Promise<PlanFileInfo[]> {
	let names: string[];
	try {
		names = await fs.readdir(dir);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	const out: PlanFileInfo[] = [];
	for (const name of names) {
		if (!name.endsWith(".md")) continue;
		const filePath = path.join(dir, name);
		try {
			const [stat, text] = await Promise.all([fs.stat(filePath), fs.readFile(filePath, "utf8")]);
			const parsed = parseDoc(text);
			// Anything without a `plan:meta` slug is not a plan document.
			if (!parsed.meta.slug) continue;
			out.push({
				slug: name.replace(/\.md$/, ""),
				path: filePath,
				mtime: stat.mtimeMs,
				status: parsed.meta.status,
				title: parsed.title,
			});
		} catch {
			// Not a plan document (or unreadable) — ignore.
		}
	}
	return out.sort((a, b) => b.mtime - a.mtime);
}
