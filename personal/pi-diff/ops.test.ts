import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  checkoutBranch,
  commit,
  createBranch,
  deleteBranch,
  discardChange,
  stageFile,
  stageHunk,
  stashApply,
  stashCreate,
  stashDrop,
  unstageFile,
  unstageHunk,
  undoCommit,
} from "./ops.ts";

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

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-diff-ops-"));
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "core.autocrlf", "false"]);
  git(dir, ["config", "user.name", "Pi Test"]);
  git(dir, ["config", "user.email", "pi@example.test"]);
  return dir;
}

function initial(dir: string, content: string): void {
  writeFileSync(join(dir, "f.ts"), content);
  git(dir, ["add", "f.ts"]);
  git(dir, ["commit", "-q", "-m", "initial"]);
}

test("stage and unstage one file without touching the rest", async () => {
  const dir = repo();
  try {
    initial(dir, "one\n");
    writeFileSync(join(dir, "f.ts"), "one\ntwo\n");
    const staged = await stageFile(dir, "f.ts");
    assert.equal(staged.ok, true);
    assert.match(git(dir, ["diff", "--cached", "--name-only"]), /f\.ts/);
    const unstaged = await unstageFile(dir, "f.ts");
    assert.equal(unstaged.ok, true);
    assert.equal(git(dir, ["diff", "--cached", "--name-only"]).trim(), "");
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("stage and unstage exactly one hunk of a two-hunk change", async () => {
  const dir = repo();
  try {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
    initial(dir, before);
    const after = before.replace("line 2", "line TWO").replace("line 18", "line EIGHTEEN");
    writeFileSync(join(dir, "f.ts"), after);

    const staged = await stageHunk(dir, "f.ts", 18, "new");
    assert.equal(staged.ok, true, staged.stderr);
    const cached = git(dir, ["diff", "--cached"]);
    assert.match(cached, /EIGHTEEN/);
    assert.doesNotMatch(cached, /TWO/);
    const unstaged = git(dir, ["diff"]);
    assert.match(unstaged, /TWO/);
    assert.doesNotMatch(unstaged, /EIGHTEEN/);

    const back = await unstageHunk(dir, "f.ts", 18, "new");
    assert.equal(back.ok, true, back.stderr);
    assert.equal(git(dir, ["diff", "--cached"]).trim(), "");
    assert.match(git(dir, ["diff"]), /TWO/);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("commit, amend and undo keep the changes in the right place", async () => {
  const dir = repo();
  try {
    initial(dir, "one\n");
    const before = git(dir, ["rev-parse", "HEAD"]).trim();
    writeFileSync(join(dir, "f.ts"), "one\ntwo\n");
    await stageFile(dir, "f.ts");
    const made = await commit(dir, "add two", false);
    assert.equal(made.ok, true, made.stderr);
    assert.notEqual(git(dir, ["rev-parse", "HEAD"]).trim(), before);

    const undone = await undoCommit(dir);
    assert.equal(undone.ok, true, undone.stderr);
    assert.equal(git(dir, ["rev-parse", "HEAD"]).trim(), before);
    assert.match(git(dir, ["diff", "--cached"]), /\+two/);

    const amended = await commit(dir, "add two, again", true);
    assert.equal(amended.ok, true, amended.stderr);
    assert.match(git(dir, ["log", "-1", "--format=%s"]), /add two, again/);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("stash create, apply and drop return to a clean tree", async () => {
  const dir = repo();
  try {
    initial(dir, "one\n");
    writeFileSync(join(dir, "f.ts"), "one\ntwo\n");
    const made = await stashCreate(dir, "work in progress");
    assert.equal(made.ok, true, made.stderr);
    assert.equal(git(dir, ["status", "--porcelain"]).trim(), "");
    assert.match(git(dir, ["stash", "list"]), /work in progress/);

    const applied = await stashApply(dir, "stash@{0}", false);
    assert.equal(applied.ok, true, applied.stderr);
    assert.match(git(dir, ["status", "--porcelain"]), /f\.ts/);

    const dropped = await stashDrop(dir, "stash@{0}");
    assert.equal(dropped.ok, true, dropped.stderr);
    assert.equal(git(dir, ["stash", "list"]).trim(), "");
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("discard restores a tracked file and removes an untracked one", async () => {
  const dir = repo();
  try {
    initial(dir, "one\n");
    writeFileSync(join(dir, "f.ts"), "one\ntwo\n");
    const tracked = await discardChange(dir, { path: "f.ts", untracked: false });
    assert.equal(tracked.ok, true, tracked.stderr);
    assert.equal(readFileSync(join(dir, "f.ts"), "utf8"), "one\n");

    writeFileSync(join(dir, "new.ts"), "fresh\n");
    const untracked = await discardChange(dir, { path: "new.ts", untracked: true });
    assert.equal(untracked.ok, true, untracked.stderr);
    assert.throws(() => readFileSync(join(dir, "new.ts"), "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("branches are created, checked out and deleted by their own owner", async () => {
  const dir = repo();
  try {
    initial(dir, "one\n");
    const created = await createBranch(dir, "feature/x");
    assert.equal(created.ok, true, created.stderr);
    assert.equal(git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]).trim(), "feature/x");
    const main = await checkoutBranch(dir, "main");
    assert.equal(main.ok, true, main.stderr);
    const deleted = await deleteBranch(dir, "feature/x");
    assert.equal(deleted.ok, true, deleted.stderr);
    assert.equal(git(dir, ["branch", "--list", "feature/x"]).trim(), "");
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});
