import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { describe, test } from "node:test";
import { hasSeen, markSeen, readVisits, visitPath } from "../visits.ts";

const SESSION = "session:s";
const BLOCK = "block:b1";
const STAMP = Date.parse("2026-12-04T13:08:00.000Z");
const STATUS = new Date(STAMP).toISOString();

function scratch(): string {
	const base = mkdtempSync(join(tmpdir(), "pi-portal-visits-"));
	return base;
}

describe("portal visits", () => {
	test("records one exact status and reads it back", async () => {
		const base = scratch();
		try {
			assert.deepEqual(await readVisits(SESSION, base), new Map());
			const first = await markSeen(SESSION, BLOCK, STAMP, STATUS, base);
			assert.equal(first.seenAt, STAMP);
			assert.equal(first.seenStatus, STATUS);
			assert.ok(first.visitedAt > 0);
			const visits = await readVisits(SESSION, base);
			assert.equal(visits.size, 1);
			assert.deepEqual(visits.get(BLOCK), first);
		} finally {
			rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
		}
	});

	test("same status stays read; a newer one becomes unread", async () => {
		const base = scratch();
		try {
			const visit = await markSeen(SESSION, BLOCK, STAMP, STATUS, base);
			assert.equal(hasSeen(visit, STAMP, STATUS), true);
			assert.equal(hasSeen(visit, STAMP + 1, new Date(STAMP + 1).toISOString()), false);
			assert.equal(hasSeen(undefined, STAMP, STATUS), false);
			assert.equal(hasSeen(visit, STAMP, undefined), true, "the same millisecond is still the seen status");
		} finally {
			rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
		}
	});

	test("two panes marking different blocks do not overwrite each other", async () => {
		const base = scratch();
		try {
			await Promise.all([
				markSeen(SESSION, BLOCK, STAMP, STATUS, base),
				markSeen(SESSION, "block:b2", STAMP, STATUS, base),
			]);
			const visits = await readVisits(SESSION, base);
			assert.deepEqual([...visits.keys()].sort(), ["block:b1", "block:b2"]);
		} finally {
			rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
		}
	});

	test("a malformed or foreign visit is ignored instead of failing the roster", async () => {
		const base = scratch();
		try {
			const path = visitPath(SESSION, BLOCK, base);
			await markSeen(SESSION, BLOCK, STAMP, STATUS, base);
			writeFileSync(path, "{not json", "utf8");
			assert.deepEqual(await readVisits(SESSION, base), new Map());
			writeFileSync(path, JSON.stringify({ version: 2, sessionId: SESSION, blockId: BLOCK }), "utf8");
			assert.deepEqual(await readVisits(SESSION, base), new Map());
		} finally {
			rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
		}
	});

	test("an older status cannot move the read marker backwards", async () => {
		const base = scratch();
		try {
			await markSeen(SESSION, BLOCK, STAMP + 1_000, new Date(STAMP + 1_000).toISOString(), base);
			const older = await markSeen(SESSION, BLOCK, STAMP, STATUS, base);
			assert.equal(older.seenAt, STAMP + 1_000);
			assert.equal(hasSeen(older, STAMP, STATUS), true);
		} finally {
			rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
		}
	});

	test("a visit path is safe for separators and reserved characters", () => {
		const root = join(tmpdir(), "portal");
		const prefix = `${root}${sep}`;
		const path = visitPath("session:s", "block:b/1", root);
		assert.ok(path.startsWith(prefix));
		assert.doesNotMatch(path.slice(prefix.length), /[/\\]1/);
	});
});
