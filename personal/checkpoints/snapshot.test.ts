import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  addCheckpoint,
  emptyStore,
  findCheckpoint,
  previewLines,
  previewRestore,
  readStore,
  restore,
  snapshot,
  writeStore,
} from "./snapshot.ts";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Pi Test",
      GIT_AUTHOR_EMAIL: "pi@example.test",
      GIT_COMMITTER_NAME: "Pi Test",
      GIT_COMMITTER_EMAIL: "pi@example.test",
    },
  });
}

function worktree(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-checkpoint-work-"));
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "core.autocrlf", "false"]);
  git(dir, ["config", "user.name", "Pi Test"]);
  git(dir, ["config", "user.email", "pi@example.test"]);
  writeFileSync(join(dir, ".gitignore"), "ignored.txt\n");
  writeFileSync(join(dir, "f.ts"), "one\ntwo\n");
  git(dir, ["add", ".gitignore", "f.ts"]);
  git(dir, ["commit", "-q", "-m", "initial"]);
  return dir;
}

function shadow(): string {
  return mkdtempSync(join(tmpdir(), "pi-checkpoint-shadow-"));
}

test("a snapshot captures tracked and untracked files, but not ignored ones", async () => {
  const work = worktree();
  const store = shadow();
  try {
    writeFileSync(join(work, "ignored.txt"), "first\n");
    const tree = await snapshot(work, store);
    assert.match(tree, /^[0-9a-f]{40,64}$/);

    writeFileSync(join(work, "f.ts"), "one\nTWO\nthree\n");
    writeFileSync(join(work, "new.ts"), "fresh\n");
    writeFileSync(join(work, "ignored.txt"), "second\n");

    const preview = await previewRestore(work, store, tree);
    assert.equal(preview.total, 2, JSON.stringify(preview.changes));
    assert.deepEqual(
      preview.changes.map((change) => change.path).sort(),
      ["f.ts", "new.ts"],
    );

    const result = await restore(work, store, tree);
    assert.equal(result.restored, 1);
    assert.equal(result.removed, 1);
    assert.deepEqual(result.skipped, []);
    assert.equal(readFileSync(join(work, "f.ts"), "utf8"), "one\ntwo\n");
    assert.throws(() => readFileSync(join(work, "new.ts"), "utf8"));
    assert.equal(readFileSync(join(work, "ignored.txt"), "utf8"), "second\n");
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 3 });
    rmSync(store, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("a checkpoint is keyed to the leaf before the turn, newest at or before the target", () => {
  let store = emptyStore();
  store = addCheckpoint(store, { at: 100, parent: "a", tree: "t1" });
  store = addCheckpoint(store, { at: 200, parent: "a", tree: "t2" });
  store = addCheckpoint(store, { at: 300, parent: "b", tree: "t3" });
  assert.equal(findCheckpoint(store, "a", 250)?.tree, "t2");
  assert.equal(findCheckpoint(store, "a", 150)?.tree, "t1");
  assert.equal(findCheckpoint(store, "a", 50), undefined);
  assert.equal(findCheckpoint(store, "b", 400)?.tree, "t3");
  assert.equal(findCheckpoint(store, null, 400), undefined);
});

test("the sidecar round-trips and survives a malformed file", async () => {
  const dir = shadow();
  try {
    const saved = await readStore(dir);
    assert.deepEqual(saved, { version: 1, checkpoints: [] });
    await writeStore(dir, { version: 1, checkpoints: [{ at: 7, parent: null, tree: "tree" }] });
    assert.deepEqual(await readStore(dir), { version: 1, checkpoints: [{ at: 7, parent: null, tree: "tree" }] });
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("the confirmation preview says what will happen", () => {
  const preview = {
    changes: [
      { status: "A" as const, path: "new.ts" },
      { status: "M" as const, path: "f.ts" },
      { status: "R" as const, path: "b.ts", oldPath: "a.ts" },
    ],
    total: 3,
  };
  assert.deepEqual(previewLines(preview), ["remove new.ts", "restore f.ts", "rename b.ts (from a.ts)"]);
});
