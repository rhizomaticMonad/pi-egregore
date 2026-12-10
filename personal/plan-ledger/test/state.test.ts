import { describe, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createDoc } from "../ledger.ts";
import {
	DEFAULT_PLAN_DIR,
	emptyState,
	listPlanFiles,
	loadState,
	moveTextFile,
	persistState,
	planFilePath,
	readTextFile,
	resolvePlanDir,
	writeTextFileAtomic,
	type PlanSessionState,
} from "../state.ts";

const NOW = "2025-11-30T13:10:00.000Z";

describe("paths", () => {
	const scratch = path.join(os.tmpdir(), "plan-ledger-paths");

	test("resolvePlanDir handles default, relative, absolute, and ~", () => {
		assert.equal(resolvePlanDir(scratch), path.join(scratch, DEFAULT_PLAN_DIR));
		assert.equal(resolvePlanDir(scratch, "docs/plans"), path.join(scratch, "docs", "plans"));
		const absolute = path.join(os.tmpdir(), "absolute-plans");
		assert.equal(resolvePlanDir(scratch, absolute), absolute);
		assert.equal(resolvePlanDir(scratch, "~/plans"), path.join(os.homedir(), "plans"));
	});

	test("does not nest .pi inside a cwd that is already .pi", () => {
		const agent = path.join(scratch, ".pi");
		assert.equal(resolvePlanDir(agent), path.join(agent, "plans"));
		assert.equal(resolvePlanDir(agent, ".pi/plans"), path.join(agent, "plans"));
		assert.equal(resolvePlanDir(agent, "docs/plans"), path.join(agent, "docs", "plans"));
	});

	test("planFilePath appends the slug", () => {
		assert.equal(planFilePath(path.join(scratch, ".pi", "plans"), "auth"), path.join(scratch, ".pi", "plans", "auth.md"));
	});
});

describe("session state", () => {
	test("loadState returns the last plan-ledger entry on the branch", () => {
		const first: Partial<PlanSessionState> = { enabled: true, slug: "one", path: "/a.md" };
		const second: Partial<PlanSessionState> = { enabled: true, slug: "two", path: "/b.md" };
		const ctx = {
			sessionManager: {
				getBranch: () => [
					{ type: "message" },
					{ type: "custom", customType: "other", data: { slug: "nope" } },
					{ type: "custom", customType: "plan-ledger", data: first },
					{ type: "custom", customType: "plan-ledger", data: second },
				],
			},
		};
		const state = loadState(ctx);
		assert.equal(state?.slug, "two");
		assert.equal(state?.status, "draft");
	});

	test("loadState returns null with no entry", () => {
		assert.equal(loadState({ sessionManager: { getBranch: () => [] } }), null);
	});

	test("persistState appends a plan-ledger entry", () => {
		const calls: Array<{ type: string; data: unknown }> = [];
		persistState({ appendEntry: (type, data) => calls.push({ type, data }) }, { ...emptyState(), slug: "x" });
		assert.equal(calls.length, 1);
		assert.equal(calls[0].type, "plan-ledger");
		assert.equal((calls[0].data as PlanSessionState).slug, "x");
	});
});

describe("files", () => {
	test("atomic write then read", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "plan-ledger-"));
		const file = path.join(dir, "nested", "plan.md");
		assert.equal(await readTextFile(file), null);
		await writeTextFileAtomic(file, "# hello\n");
		assert.equal(await readTextFile(file), "# hello\n");
		await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
	});

	test("listPlanFiles returns newest first and skips non-plans", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "plan-ledger-"));
		const mk = (slug: string, title: string) =>
			createDoc({
				title,
				slug,
				goal: "A goal that is long enough to be a real goal sentence.",
				doneWhen: ["x"],
				steps: [{ title: "s", verify: "v" }],
				now: NOW,
			});
		await writeTextFileAtomic(path.join(dir, "a.md"), mk("a", "Alpha"));
		await new Promise((r) => setTimeout(r, 10));
		await writeTextFileAtomic(path.join(dir, "b.md"), mk("b", "Beta"));
		await fs.writeFile(path.join(dir, "notes.txt"), "not a plan");
		await fs.writeFile(path.join(dir, "broken.md"), "not a plan doc");

		const files = await listPlanFiles(dir);
		assert.deepEqual(files.map((f) => f.slug), ["b", "a"]);
		assert.equal(files[0].title, "Beta");
		assert.equal(files[0].status, "draft");

		assert.deepEqual(await listPlanFiles(path.join(dir, "missing")), []);
		await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
	});

	test("moveTextFile moves without an orphan and refuses to clobber", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "plan-ledger-move-"));
		const from = path.join(dir, "a.md");
		const to = path.join(dir, "b.md");
		await writeTextFileAtomic(from, "# a\n");

		await moveTextFile(from, to);
		assert.equal(await readTextFile(from), null);
		assert.equal(await readTextFile(to), "# a\n");

		const occupied = path.join(dir, "c.md");
		await writeTextFileAtomic(occupied, "# c\n");
		await assert.rejects(() => moveTextFile(to, occupied), /already exists/i);
		assert.equal(await readTextFile(occupied), "# c\n");
		assert.equal(await readTextFile(to), "# a\n");

		await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
	});
});
