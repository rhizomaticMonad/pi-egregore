/**
 * Shared per-session Rex snapshot cache.
 *
 * When many Pi thought-terminals run inside one Rex session ("one Pi terminal
 * per thought"), having every terminal independently spawn `rex` subprocesses
 * every 10 seconds causes an O(N²) subprocess storm. This tiny atomic file
 * cache lets sibling terminals reuse a fresh snapshot written within
 * `CACHE_FRESH_MS`, reducing session-wide Rex polling from O(N²) to O(N) with
 * zero background daemon required.
 */

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { PortalData } from "./rex.ts";

export const CACHE_FRESH_MS = 8_000;

interface CachedPortalData {
	version: 1;
	sessionId: string;
	writtenAt: number;
	data: PortalData;
}

function cachePath(sessionId: string, root = getAgentDir()): string {
	const digest = createHash("sha256").update(sessionId).digest("hex").slice(0, 32);
	return join(root, "portal-cache", "v1", `${digest}.json`);
}

/** Return a cached snapshot when another Pi pane in this session polled recently. */
export async function readFreshPortalCache(
	sessionId: string,
	now = Date.now(),
	maxAgeMs = CACHE_FRESH_MS,
	root = getAgentDir(),
): Promise<PortalData | undefined> {
	try {
		const raw = await readFile(cachePath(sessionId, root), "utf8");
		const parsed = JSON.parse(raw) as Partial<CachedPortalData>;
		if (
			parsed?.version !== 1 ||
			parsed.sessionId !== sessionId ||
			typeof parsed.writtenAt !== "number" ||
			!Number.isFinite(parsed.writtenAt) ||
			now - parsed.writtenAt > maxAgeMs ||
			now - parsed.writtenAt < -5_000 ||
			!parsed.data?.session ||
			!Array.isArray(parsed.data.session.blocks)
		) {
			return undefined;
		}
		return parsed.data;
	} catch {
		return undefined;
	}
}

/** Atomically publish the latest Rex snapshot for sibling panes in this session. */
export async function writePortalCache(
	sessionId: string,
	data: PortalData,
	now = Date.now(),
	root = getAgentDir(),
): Promise<void> {
	const target = cachePath(sessionId, root);
	const temp = `${target}.${randomUUID()}.tmp`;
	const payload: CachedPortalData = { version: 1, sessionId, writtenAt: now, data };
	try {
		await mkdir(join(target, ".."), { recursive: true });
		await writeFile(temp, JSON.stringify(payload), { mode: 0o600 });
		await rename(temp, target);
	} catch {
		// Cache writes are strictly advisory; live polling still works without them.
	} finally {
		await rm(temp, { force: true }).catch(() => {});
	}
}
