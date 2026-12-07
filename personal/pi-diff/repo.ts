// The workbench's git read model. One snapshot of the repository, then lazy
// per-selection reads: a change, a commit, a stash or a branch's log.
//
// Everything here is read-only. The parsers are pure and exported so the
// fixtures can prove them without a repository; the runners use `git` with
// argv arrays (never a shell), a bounded buffer and an abort signal.
//
// Diffs are always a real pair of blobs — HEAD -> working tree for a change,
// parent -> commit for a commit — so the review stream uses the same text
// diffing as the edit tool and never parses a patch by eye.

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";

const MAX_BUFFER = 16 * 1024 * 1024;
const GIT_TIMEOUT_MS = 20_000;
/** Files shown for one commit or stash before the stream says it truncated. */
export const MAX_DIFF_FILES = 120;
const BINARY_SNIFF = 8000;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export interface RepoChange {
  /** Repository-relative path as git prints it. */
  path: string;
  oldPath?: string;
  /** Index status: one of " MADRCU?" or a space. */
  index: string;
  /** Worktree status: one of " MADRCU?" or a space. */
  worktree: string;
  untracked: boolean;
  unmerged: boolean;
}

export interface RepoBranch {
  name: string;
  current: boolean;
  upstream: string;
  subject: string;
}

export interface RepoCommit {
  hash: string;
  short: string;
  author: string;
  relative: string;
  subject: string;
}

export interface RepoStash {
  ref: string;
  subject: string;
}

export interface RepoStatus {
  head: string | null;
  branch: string | null;
  upstream: string;
  ahead: number;
  behind: number;
  changes: RepoChange[];
}

export interface RepoSnapshot extends RepoStatus {
  root: string;
  branches: RepoBranch[];
  commits: RepoCommit[];
  stashes: RepoStash[];
}

/** A file pair ready for the diff grammar. `null` means the side did not exist. */
export interface RepoFile {
  path: string;
  oldPath?: string;
  baseline: string | null;
  current: string | null;
  binary: boolean;
}

export interface RepoDiff {
  files: RepoFile[];
  /** Files omitted past MAX_DIFF_FILES. */
  truncated: number;
}

export class GitError extends Error {
  constructor(
    message: string,
    readonly code: number | string | undefined,
  ) {
    super(message);
    this.name = "GitError";
  }
}

function failure(error: unknown, args: string[]): GitError {
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) throw error;
  const stderr =
    typeof error === "object" && error !== null && "stderr" in error ? String((error as { stderr: unknown }).stderr) : "";
  const code =
    typeof error === "object" && error !== null && "code" in error ? (error as { code: number | string }).code : undefined;
  const message = (stderr.trim().split("\n")[0] || (error instanceof Error ? error.message : String(error))).trim();
  return new GitError(`git ${args[0] ?? ""}: ${message}`, code);
}

function git(root: string, args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { cwd: root, signal, timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: "utf8" },
      (error, stdout) => {
        if (error) reject(failure(error, args));
        else resolve(stdout);
      },
    );
  });
}

function gitBuffer(root: string, args: string[], signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { cwd: root, signal, timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: "buffer" },
      (error, stdout) => {
        if (error) reject(failure(error, args));
        else resolve(stdout as Buffer);
      },
    );
  });
}

// ----- status ---------------------------------------------------------------

function unmodified(status: string): string {
  return status === "." || status === "" ? " " : status;
}

/**
 * Parse `git status --porcelain=v2 --branch -z`.
 *
 * The v2 format separates records with NUL. A rename record ("2") carries the
 * original path as the next NUL token, which is why this walks tokens instead
 * of splitting lines.
 */
export function parseStatus(raw: string): RepoStatus {
  const out: RepoStatus = { head: null, branch: null, upstream: "", ahead: 0, behind: 0, changes: [] };
  const tokens = raw.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token === "") continue;
    if (token.startsWith("# branch.oid ")) {
      const value = token.slice("# branch.oid ".length);
      out.head = value === "(initial)" ? null : value;
    } else if (token.startsWith("# branch.head ")) {
      const value = token.slice("# branch.head ".length);
      out.branch = value === "(detached)" ? null : value;
    } else if (token.startsWith("# branch.upstream ")) {
      out.upstream = token.slice("# branch.upstream ".length);
    } else if (token.startsWith("# branch.ab ")) {
      const match = /\+(\d+) -(\d+)/.exec(token);
      if (match) {
        out.ahead = Number(match[1]);
        out.behind = Number(match[2]);
      }
    } else if (token.startsWith("1 ")) {
      const parts = token.split(" ");
      const status = parts[1] ?? "..";
      const changePath = parts.slice(8).join(" ");
      if (changePath) {
        out.changes.push({
          path: changePath,
          index: unmodified(status[0] ?? " "),
          worktree: unmodified(status[1] ?? " "),
          untracked: false,
          unmerged: false,
        });
      }
    } else if (token.startsWith("2 ")) {
      const parts = token.split(" ");
      const status = parts[1] ?? "..";
      const changePath = parts.slice(8).join(" ");
      const oldPath = tokens[i + 1];
      if (oldPath !== undefined) i++;
      if (changePath) {
        out.changes.push({
          path: changePath,
          ...(oldPath ? { oldPath } : {}),
          index: unmodified(status[0] ?? " "),
          worktree: unmodified(status[1] ?? " "),
          untracked: false,
          unmerged: false,
        });
      }
    } else if (token.startsWith("u ")) {
      const parts = token.split(" ");
      const status = parts[1] ?? "UU";
      const changePath = parts.slice(10).join(" ");
      if (changePath) {
        out.changes.push({
          path: changePath,
          index: unmodified(status[0] ?? "U"),
          worktree: unmodified(status[1] ?? "U"),
          untracked: false,
          unmerged: true,
        });
      }
    } else if (token.startsWith("? ")) {
      out.changes.push({
        path: token.slice(2),
        index: "?",
        worktree: "?",
        untracked: true,
        unmerged: false,
      });
    }
  }
  return out;
}

// ----- lists ----------------------------------------------------------------

/** Parse the `for-each-ref` list; tab-separated name, upstream, subject. */
export function parseBranches(raw: string, current: string | null): RepoBranch[] {
  const branches: RepoBranch[] = [];
  for (const line of raw.split("\n")) {
    if (!line) continue;
    const [name = "", upstream = "", subject = ""] = line.split("\t");
    if (!name) continue;
    branches.push({ name, current: name === current, upstream, subject });
  }
  return branches;
}

/** Parse log lines: short hash, full hash, author, relative time, subject. */
export function parseLog(raw: string): RepoCommit[] {
  const commits: RepoCommit[] = [];
  for (const line of raw.split("\n")) {
    if (!line) continue;
    const [short = "", hash = "", author = "", relative = "", subject = ""] = line.split("\x1f");
    if (!hash) continue;
    commits.push({ hash, short: short || hash.slice(0, 7), author, relative, subject });
  }
  return commits;
}

/** Parse `git stash list --format=%gd%x1f%s`. */
export function parseStashList(raw: string): RepoStash[] {
  const stashes: RepoStash[] = [];
  for (const line of raw.split("\n")) {
    if (!line) continue;
    const [ref = "", subject = ""] = line.split("\x1f");
    if (ref) stashes.push({ ref, subject });
  }
  return stashes;
}

export interface NameStatus {
  status: string;
  path: string;
  oldPath?: string;
}

/** Parse `git diff-tree`/`git diff --name-status -z` output. */
export function parseNameStatus(raw: string): NameStatus[] {
  const tokens = raw.split("\0");
  const out: NameStatus[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const status = tokens[i]!;
    if (!status) continue;
    const letter = status[0] ?? "M";
    if (letter === "R" || letter === "C") {
      const oldPath = tokens[++i];
      const newPath = tokens[++i];
      if (newPath) out.push({ status: letter, path: newPath, ...(oldPath ? { oldPath } : {}) });
    } else {
      const filePath = tokens[++i];
      if (filePath) out.push({ status: letter, path: filePath });
    }
  }
  return out;
}

// ----- repository reads -----------------------------------------------------

/** The repository root for `cwd`, or null when it is not inside a work tree. */
export async function repoRoot(cwd: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const root = (await git(cwd, ["rev-parse", "--show-toplevel"], signal)).trim();
    return root || null;
  } catch {
    return null;
  }
}

const LOG_FORMAT = "%h%x1f%H%x1f%an%x1f%ar%x1f%s";

export function logArgs(ref?: string): string[] {
  const args = ["log", "-n", "50", `--format=${LOG_FORMAT}`];
  if (ref) args.push(ref);
  return args;
}

export function statusArgs(): string[] {
  return ["status", "--porcelain=v2", "--branch", "-z"];
}

export function branchesArgs(): string[] {
  return ["for-each-ref", "--format=%(refname:short)%09%(upstream:short)%09%(subject)", "--sort=-committerdate", "refs/heads"];
}

export function stashListArgs(): string[] {
  return ["stash", "list", "--format=%gd%x1f%s"];
}

/** Read the snapshot that opens the workbench. Fails when `cwd` is not a repo. */
export async function readSnapshot(cwd: string, signal?: AbortSignal): Promise<RepoSnapshot> {
  const root = await repoRoot(cwd, signal);
  if (!root) throw new GitError(`${cwd} is not inside a git work tree`, "ENOTREPO");
  const [statusRaw, branchRaw, logRaw, stashRaw] = await Promise.all([
    git(root, statusArgs(), signal),
    git(root, branchesArgs(), signal),
    git(root, logArgs(), signal).catch((error: unknown) => {
      // An empty repository has no commits; that is a state, not a failure.
      if (error instanceof GitError) return "";
      throw error;
    }),
    git(root, stashListArgs(), signal).catch((error: unknown) => {
      if (error instanceof GitError) return "";
      throw error;
    }),
  ]);
  const status = parseStatus(statusRaw);
  return {
    ...status,
    root,
    branches: parseBranches(branchRaw, status.branch),
    commits: parseLog(logRaw),
    stashes: parseStashList(stashRaw),
  };
}

/** Commits of one branch (or the current history when `name` is null). */
export async function readCommits(root: string, name: string | null, signal?: AbortSignal): Promise<RepoCommit[]> {
  try {
    return parseLog(await git(root, logArgs(name ?? undefined), signal));
  } catch (error) {
    if (error instanceof GitError) return [];
    throw error;
  }
}

function inside(root: string, rel: string): string {
  const abs = path.resolve(root, rel);
  const base = path.resolve(root);
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new GitError(`path escapes the repository: ${rel}`, "EPATH");
  return abs;
}

function binary(buffer: Buffer): boolean {
  return buffer.subarray(0, BINARY_SNIFF).includes(0);
}

async function readBlob(
  root: string,
  spec: string,
  signal?: AbortSignal,
): Promise<{ text: string | null; binary: boolean }> {
  try {
    await git(root, ["cat-file", "-e", spec], signal);
  } catch {
    return { text: null, binary: false };
  }
  const buffer = await gitBuffer(root, ["cat-file", "-p", spec], signal);
  if (binary(buffer)) return { text: "", binary: true };
  return { text: buffer.toString("utf8"), binary: false };
}

async function readDisk(
  root: string,
  rel: string,
  signal?: AbortSignal,
): Promise<{ text: string | null; binary: boolean }> {
  try {
    const buffer = await readFile(inside(root, rel), signal ? { signal } : undefined);
    if (binary(buffer)) return { text: "", binary: true };
    return { text: buffer.toString("utf8"), binary: false };
  } catch (error) {
    if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) throw error;
    return { text: null, binary: false };
  }
}

async function pair(
  root: string,
  oldRev: string | null,
  newRev: string | null,
  filePath: string,
  oldPath: string | undefined,
  signal?: AbortSignal,
): Promise<RepoFile> {
  const [oldSide, newSide] = await Promise.all([
    oldRev ? readBlob(root, `${oldRev}:${oldPath ?? filePath}`, signal) : Promise.resolve({ text: null, binary: false }),
    newRev ? readBlob(root, `${newRev}:${filePath}`, signal) : Promise.resolve({ text: null, binary: false }),
  ]);
  return {
    path: filePath,
    ...(oldPath && oldPath !== filePath ? { oldPath } : {}),
    baseline: oldSide.text,
    current: newSide.text,
    binary: oldSide.binary || newSide.binary,
  };
}

/**
 * The working-tree review for one change: HEAD (or the old path) against the
 * file on disk. Staged and unstaged edits show as they will land in a commit,
 * and the status letters still say which side carries them.
 */
export async function readChange(
  root: string,
  change: Pick<RepoChange, "path" | "oldPath" | "untracked">,
  signal?: AbortSignal,
): Promise<RepoFile> {
  const base = change.untracked ? Promise.resolve({ text: null, binary: false }) : readBlob(root, `HEAD:${change.oldPath ?? change.path}`, signal);
  const [oldSide, disk] = await Promise.all([base, readDisk(root, change.path, signal)]);
  return {
    path: change.path,
    ...(change.oldPath && change.oldPath !== change.path ? { oldPath: change.oldPath } : {}),
    baseline: oldSide.text,
    current: disk.text,
    binary: oldSide.binary || disk.binary,
  };
}

async function readNameStatus(root: string, args: string[], signal?: AbortSignal): Promise<NameStatus[]> {
  return parseNameStatus(await git(root, args, signal));
}

/** Files changed by a commit, parent side against the commit. */
export async function readCommit(root: string, hash: string, signal?: AbortSignal): Promise<RepoDiff> {
  let parent = EMPTY_TREE;
  try {
    parent = (await git(root, ["rev-parse", "--verify", `${hash}^`], signal)).trim() || EMPTY_TREE;
  } catch {
    parent = EMPTY_TREE;
  }
  const entries = await readNameStatus(
    root,
    ["diff-tree", "--root", "--no-commit-id", "--name-status", "-r", "-z", hash],
    signal,
  );
  const files = await Promise.all(
    entries.slice(0, MAX_DIFF_FILES).map((entry) => pair(root, parent, hash, entry.path, entry.oldPath, signal)),
  );
  return { files, truncated: Math.max(0, entries.length - MAX_DIFF_FILES) };
}

/** Files changed by a stash entry, its base parent against the stash tree. */
export async function readStash(root: string, ref: string, signal?: AbortSignal): Promise<RepoDiff> {
  const entries = await readNameStatus(root, ["stash", "show", "--name-status", "-z", ref], signal);
  const files = await Promise.all(
    entries.slice(0, MAX_DIFF_FILES).map((entry) => pair(root, `${ref}^1`, ref, entry.path, entry.oldPath, signal)),
  );
  return { files, truncated: Math.max(0, entries.length - MAX_DIFF_FILES) };
}
