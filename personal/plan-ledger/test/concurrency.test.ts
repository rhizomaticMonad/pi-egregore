import { describe, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { appendEntry, createDoc, parseDoc, type EntryKind } from "../ledger.ts";
import { readTextFile, updateTextFileAtomic, writeTextFileAtomic } from "../state.ts";

const NOW = "2025-11-30T13:10:00.000Z";

function shell(title: string): string {
	return createDoc({
		title,
		slug: "concurrent",
		goal: "A goal that is long enough to be a real goal sentence.",
		doneWhen: ["x"],
		steps: [{ title: "s", verify: "v" }],
		now: NOW,
	});
}

async function withTempFile(): Promise<{ dir: string; file: string }> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "plan-ledger-race-"));
	return { dir, file: path.join(dir, "plan.md") };
}

describe("serialized document writes", () => {
	test("40 concurrent appends keep every entry", async () => {
		const { dir, file } = await withTempFile();
		await writeTextFileAtomic(file, shell("Concurrent"));

		await Promise.all(
			Array.from({ length: 40 }, (_, index) =>
				updateTextFileAtomic(file, (current) => {
					assert.ok(current, "the shell must exist before appending");
					const result = appendEntry(current, {
						kind: "F" as EntryKind,
						author: "plan",
						verb: "finding",
						body: `finding ${index + 1}`,
						now: NOW,
					});
					return result.doc;
				}),
			),
		);

		const md = await readTextFile(file);
		assert.ok(md);
		const entries = parseDoc(md).entries.filter((entry) => entry.kind === "F");
		assert.equal(entries.length, 40);
		assert.deepEqual(
			entries.map((entry) => entry.id),
			Array.from({ length: 40 }, (_, i) => `F${i + 1}`),
		);
		assert.equal(new Set(entries.map((entry) => entry.body)).size, 40);

		await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
	});

	test("concurrent appends of mixed kinds all survive", async () => {
		const { dir, file } = await withTempFile();
		await writeTextFileAtomic(file, shell("Mixed"));
		const kinds: EntryKind[] = ["F", "D", "R", "N"];

		await Promise.all(
			Array.from({ length: 24 }, (_, index) =>
				updateTextFileAtomic(file, (current) => {
					assert.ok(current);
					const result = appendEntry(current, {
						kind: kinds[index % kinds.length],
						author: "plan",
						verb: "note",
						body: `entry ${index}`,
						now: NOW,
					});
					return result.doc;
				}),
			),
		);

		const md = await readTextFile(file);
		assert.ok(md);
		assert.equal(parseDoc(md).entries.length, 24);
		await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
	});

	test("refuses to publish a document that loses ledger entries", async () => {
		const { dir, file } = await withTempFile();
		const base = shell("Guard");
		await writeTextFileAtomic(file, base);
		await updateTextFileAtomic(file, (current) => {
			assert.ok(current);
			return appendEntry(current, { kind: "F" as EntryKind, author: "plan", verb: "finding", body: "one", now: NOW }).doc;
		});
		const withEntry = await readTextFile(file);
		assert.ok(withEntry);
		assert.equal(parseDoc(withEntry).entries.length, 1);

		// A stale snapshot of the shell has zero entries — replacing the file with it
		// would silently delete a finding.
		await assert.rejects(
			() => updateTextFileAtomic(file, () => base),
			/refusing to write/i,
		);
		assert.equal(await readTextFile(file), withEntry);

		await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
	});

	test("a failed transform writes nothing and leaves the lock usable", async () => {
		const { dir, file } = await withTempFile();
		await writeTextFileAtomic(file, shell("Failing"));

		await assert.rejects(
			() =>
				updateTextFileAtomic(file, () => {
					throw new Error("boom");
				}),
			/boom/,
		);
		assert.equal(await readTextFile(file), shell("Failing"));

		const changed = await updateTextFileAtomic(file, (current) => {
			assert.ok(current);
			return appendEntry(current, { kind: "N" as EntryKind, author: "plan", verb: "note", body: "still works", now: NOW }).doc;
		});
		assert.equal(changed.changed, true);
		assert.equal(parseDoc((await readTextFile(file)) ?? "").entries.length, 1);

		await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
	});

	test("no temp files survive a burst of concurrent whole-file writes", async () => {
		const { dir, file } = await withTempFile();
		await Promise.all(Array.from({ length: 20 }, (_, index) => writeTextFileAtomic(file, `version ${index}\n`)));
		assert.deepEqual(await fs.readdir(dir), ["plan.md"]);
		assert.match((await readTextFile(file)) ?? "", /^version \d+\n$/);
		await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
	});
});
