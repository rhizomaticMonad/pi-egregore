import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  parseBranches,
  parseLog,
  parseNameStatus,
  parseStashList,
  parseStatus,
  readChange,
  readCommit,
  readSnapshot,
  readStash,
  type RepoChange,
} from "./repo.ts";

test("status v2 records branch facts and every change shape", () => {
  const raw = [
    "# branch.oid 0123456789abcdef",
    "# branch.head main",
    "# branch.upstream origin/main",
    "# branch.ab +2 -1",
    "1 M. N... 100644 100644 100644 aaa bbb src/changed.ts",
    "1 MM N... 100644 100644 100644 aaa bbb src/both.ts",
    "2 R. N... 100644 100644 100644 aaa bbb src/new name.ts",
    "src/old name.ts",
    "? notes.md",
    "u UU N... 100644 100644 100644 100644 aaa bbb ccc src/conflict.ts",
  ].join("\0");
  const status = parseStatus(raw);
  assert.equal(status.head, "0123456789abcdef");
  assert.equal(status.branch, "main");
  assert.equal(status.upstream, "origin/main");
  assert.equal(status.ahead, 2);
  assert.equal(status.behind, 1);
  assert.deepEqual(
    status.changes.map((c) => [c.path, c.oldPath ?? "", c.index, c.worktree, c.untracked, c.unmerged]),
    [
      ["src/changed.ts", "", "M", " ", false, false],
      ["src/both.ts", "", "M", "M", false, false],
      ["src/new name.ts", "src/old name.ts", "R", " ", false, false],
      ["notes.md", "", "?", "?", true, false],
      ["src/conflict.ts", "", "U", "U", false, true],
    ],
  );
});

test("status v2 tolerates an empty repository and detached head", () => {
  const empty = parseStatus("# branch.oid (initial)\0# branch.head main\0");
  assert.equal(empty.head, null);
  assert.equal(empty.branch, "main");
  assert.deepEqual(empty.changes, []);
  const detached = parseStatus("# branch.oid abc\0# branch.head (detached)\0");
  assert.equal(detached.branch, null);
});

test("branches, log and stash parse their tab and unit-separator fields", () => {
  const branches = parseBranches("main\torigin/main\tLatest work\nfeature/x\t\tA subject\n", "main");
  assert.deepEqual(branches[0], { name: "main", current: true, upstream: "origin/main", subject: "Latest work" });
  assert.deepEqual(branches[1], { name: "feature/x", current: false, upstream: "", subject: "A subject" });

  const commits = parseLog("abc1234\x1fabc1234def\x1fJordan\x1f2 hours ago\x1fFix the parser\n");
  assert.deepEqual(commits[0], {
    hash: "abc1234def",
    short: "abc1234",
    author: "Jordan",
    relative: "2 hours ago",
    subject: "Fix the parser",
  });

  const stashes = parseStashList("stash@{0}\x1fWIP on main: 1234 work\nstash@{1}\x1fOn main: notes\n");
  assert.deepEqual(stashes[0], { ref: "stash@{0}", subject: "WIP on main: 1234 work" });
  assert.equal(stashes.length, 2);
});

test("name-status keeps rename pairs in order", () => {
  const entries = parseNameStatus("M\0src/a.ts\0R100\0src/old.ts\0src/new.ts\0A\0src/added.ts\0");
  assert.deepEqual(entries, [
    { status: "M", path: "src/a.ts" },
    { status: "R", path: "src/new.ts", oldPath: "src/old.ts" },
    { status: "A", path: "src/added.ts" },
  ]);
});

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

test("a real repository reads a snapshot, a change, a commit and a stash", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-diff-repo-"));
  try {
    git(dir, ["init", "-q", "-b", "main"]);
    git(dir, ["config", "core.autocrlf", "false"]);
    writeFileSync(join(dir, "tracked.ts"), "one\ntwo\n");
    git(dir, ["add", "tracked.ts"]);
    git(dir, ["commit", "-q", "-m", "initial"]);
    writeFileSync(join(dir, "tracked.ts"), "one\nTWO\nthree\n");
    writeFileSync(join(dir, "untracked.ts"), "fresh\n");

    const snapshot = await readSnapshot(dir);
    assert.equal(snapshot.branch, "main");
    assert.equal(snapshot.branches.find((branch) => branch.current)?.name, "main");
    assert.equal(snapshot.commits.length, 1);
    assert.deepEqual(
      snapshot.changes.map((change) => change.path).sort(),
      ["tracked.ts", "untracked.ts"],
    );

    const change = snapshot.changes.find((entry) => entry.path === "tracked.ts") as RepoChange;
    const read = await readChange(snapshot.root, change);
    assert.equal(read.baseline, "one\ntwo\n");
    assert.equal(read.current, "one\nTWO\nthree\n");

    const fresh = snapshot.changes.find((entry) => entry.path === "untracked.ts") as RepoChange;
    const untracked = await readChange(snapshot.root, fresh);
    assert.equal(untracked.baseline, null);
    assert.equal(untracked.current, "fresh\n");

    const commit = await readCommit(snapshot.root, snapshot.commits[0]!.hash);
    assert.equal(commit.files.length, 1);
    assert.equal(commit.files[0]!.path, "tracked.ts");
    assert.equal(commit.files[0]!.baseline, null);
    assert.equal(commit.files[0]!.current, "one\ntwo\n");
    assert.equal(commit.truncated, 0);

    git(dir, ["stash", "push", "-q", "-m", "work in progress"]);
    const stashed = await readSnapshot(dir);
    assert.equal(stashed.stashes.length, 1);
    const stash = await readStash(stashed.root, stashed.stashes[0]!.ref);
    assert.equal(stash.files.length, 1);
    assert.equal(stash.files[0]!.path, "tracked.ts");
    assert.equal(stash.files[0]!.baseline, "one\ntwo\n");
    assert.equal(stash.files[0]!.current, "one\nTWO\nthree\n");
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});
