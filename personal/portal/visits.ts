/**
 * Durable visit book for `/portal`.
 *
 * OSC 7501 reports what an agent is doing, never whether its finished reply has
 * been read. This is the only read state the portal owns: one small file per
 * session and block, written when the person visits a pane through `/portal`
 * or opens `/portal` while a finished pane is current. A visit records the
 * exact status it saw, so the next report can be told apart from the seen one.
 *
 * Files are per block, so two Pi panes marking different agents read at the same
 * time never overwrite each other's visit. Each write is a temp file + rename.
 * A malformed or unreadable visit is ignored: the agent stays unread, which is
 * the safe side of the guess.
 */

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export const VISIT_VERSION = 1;
export const VISIT_DIR = "portal-visits";

export interface Visit {
	version: 1;
	sessionId: string;
	blockId: string;
	/** The status time that was seen, in Unix milliseconds. 0 when it had no usable time. */
	seenAt: number;
	/** The exact `updated_at` string that was seen, kept for equal-instant comparisons. */
	seenStatus: string;
	/** When the visit happened, in Unix milliseconds. */
	visitedAt: number;
}

const BLOCK = /^block:[0-9a-z-]+$/i;
const SESSION = /^session:[0-9a-z-]+$/i;

function baseDir(): string {
	const override = process.env.PI_PORTAL_VISITS_DIR?.trim();
	return override || join(getAgentDir(), VISIT_DIR);
}

function digest(value: string): string {
	return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

/** A path-safe, separator-free location; the raw IDs live inside the file. */
export function visitPath(sessionId: string, blockId: string, base = baseDir()): string {
	return join(base, `v${VISIT_VERSION}`, digest(sessionId), `${digest(blockId)}.json`);
}

function visit(value: unknown, sessionId: string, blockId?: string): Visit | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const v = value as Visit;
	if (
		v.version !== VISIT_VERSION ||
		v.sessionId !== sessionId ||
		(blockId !== undefined && v.blockId !== blockId) ||
		!BLOCK.test(v.blockId) ||
		!Number.isFinite(v.seenAt) ||
		v.seenAt < 0 ||
		typeof v.seenStatus !== "string" ||
		v.seenStatus.length > 80 ||
		!Number.isFinite(v.visitedAt) ||
		v.visitedAt < 0
	) {
		return undefined;
	}
	return v;
}

/** Read every valid visit for one session. A missing directory is an empty book. */
export async function readVisits(sessionId: string, base = baseDir()): Promise<Map<string, Visit>> {
	const visits = new Map<string, Visit>();
	if (!SESSION.test(sessionId)) return visits;
	const directory = join(base, `v${VISIT_VERSION}`, digest(sessionId));
	let names: string[];
	try {
		names = await readdir(directory);
	} catch {
		return visits;
	}
	await Promise.all(
		names
			.filter((name) => name.endsWith(".json"))
			.map(async (name) => {
				try {
					const parsed = visit(JSON.parse(await readFile(join(directory, name), "utf8")), sessionId);
					// The file name is only a locator; the validated record names its block.
					if (parsed) visits.set(parsed.blockId, parsed);
				} catch {
					// Ignore a malformed visit; it must not make the roster fail.
				}
			}),
	);
	return visits;
}

async function readOne(sessionId: string, blockId: string, base: string): Promise<Visit | undefined> {
	try {
		return visit(JSON.parse(await readFile(visitPath(sessionId, blockId, base), "utf8")), sessionId, blockId);
	} catch {
		return undefined;
	}
}

/** Record that the person saw this exact status. Idempotent for the same status. */
export async function markSeen(
	sessionId: string,
	blockId: string,
	updatedAt: number,
	updatedStatus: string,
	base = baseDir(),
): Promise<Visit> {
	if (!SESSION.test(sessionId) || !BLOCK.test(blockId)) throw new Error("Invalid Rex id for a portal visit.");
	const next: Visit = {
		version: VISIT_VERSION,
		sessionId,
		blockId,
		seenAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 0,
		seenStatus: typeof updatedStatus === "string" ? updatedStatus.slice(0, 80) : "",
		visitedAt: Date.now(),
	};
	const previous = await readOne(sessionId, blockId, base);
	// Visiting the same finished status again only moves the visit time forward.
	// Never move the read marker backwards if a pane's status clock goes back
	// (a restart, a skewed report): a newer seen status stays seen.
	const keep = previous && (previous.seenAt > next.seenAt ||
		(previous.seenAt === next.seenAt && previous.seenStatus === next.seenStatus))
		? { ...previous, visitedAt: next.visitedAt }
		: next;
	const path = visitPath(sessionId, blockId, base);
	await mkdir(join(path, ".."), { recursive: true });
	const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
	try {
		await writeFile(temp, `${JSON.stringify(keep)}\n`, { mode: 0o600 });
		await rename(temp, path);
	} catch (error) {
		await rm(temp, { force: true }).catch(() => {});
		throw error;
	}
	return keep;
}

/** Whether a status is the one already seen. Equal text wins; a later report is unread. */
export function hasSeen(visit: Visit | undefined, updatedAt: number, updatedStatus: string | undefined): boolean {
	if (!visit) return false;
	if (updatedStatus && visit.seenStatus && updatedStatus === visit.seenStatus) return true;
	if (visit.seenAt > 0 && updatedAt > 0) return updatedAt <= visit.seenAt;
	// A report without a usable time is only read when a visit exists for it.
	return updatedAt <= 0 && visit.seenAt === 0;
}
