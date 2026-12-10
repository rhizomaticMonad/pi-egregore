import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readFreshPortalCache, writePortalCache } from "../cache.ts";
import type { PortalData } from "../rex.ts";

describe("portal shared snapshot cache", () => {
	test("reuses fresh snapshots across sibling panes and expires stale ones", async () => {
		const root = mkdtempSync(join(tmpdir(), "pi-portal-cache-"));
		try {
			const data: PortalData = {
				session: { sessionId: "session:s1", label: "thoughts", blocks: [] },
				facts: {},
				now: 1000,
			};
			await writePortalCache("session:s1", data, 10_000, root);
			const hit = await readFreshPortalCache("session:s1", 15_000, 8_000, root);
			assert.deepEqual(hit, data);
			const stale = await readFreshPortalCache("session:s1", 20_000, 8_000, root);
			assert.equal(stale, undefined);
			const other = await readFreshPortalCache("session:other", 15_000, 8_000, root);
			assert.equal(other, undefined);
		} finally {
			rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
		}
	});
});
