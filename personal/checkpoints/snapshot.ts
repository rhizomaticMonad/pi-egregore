// Per-turn workspace snapshots in a shadow git repository.
//
// The shadow lives outside the person's checkout (under the Pi agent
// directory), uses the checkout only as its work tree, and commits nothing —
// it writes trees, which are content-addressed and cheap after the first turn.
//
// A snapshot is keyed to the session entry that was the leaf when the turn
// started. That entry is the parent of the user message the turn belongs to,
// so `/tree` can resolve a selected user message to "the state before this
// turn" without guessing from timestamps alone.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";

const MAX_BUFFER = 64 * 1024 * 1024;
const TIMEOUT_MS = 60_000;
const MAX_CHECKPOINTS = 200;

export interface Checkpoint {
  at: number;
  /** Session entry id (the leaf before the turn), or null for the first turn. */
  parent: string | null;
  /** Git tree object in the shadow repository. */
  tree: string;
}

export interface CheckpointStore {
  version: 1;
  checkpoints: Checkpoint[];
}

export interface PreviewChange {
  status: "A" | "M" | "D" | "R" | "C" | "T" | "U";
  path: string;
  oldPath?: string;
}

export interface RestorePreview {
  changes: PreviewChange[];
  /** Files that would be restored, removed or renamed. */
  total: number;
}

export interface RestoreResult {
  restored: number;
  removed: number;
  skipped: string[];
}

export function agentDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.PI_CODING_AGENT_DIR || path.join(env.HOME || homedir(), ".pi", "agent");
}

/** Checkpoints are per session, under the agent directory, never in the repo. */
export function checkpointDir(sessionId: string, env: NodeJS.ProcessEnv = process.env): string {
  const safe = sessionId.replace(/[^A-Za-z0-9._-]/g, "_") || "session";
  return path.join(agentDir(env), "checkpoints", safe);
}

function repoDir(dir: string): string {
  return path.join(dir, "repo.git");
}

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

function run(
  cwd: string,
  dir: string,
  args: string[],
  options: { signal?: AbortSignal; index?: string; encoding?: "utf8" | "buffer" } = {},
): Promise<GitResult & { buffer?: Buffer }> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_DIR: repoDir(dir),
    GIT_WORK_TREE: cwd,
    ...(options.index ? { GIT_INDEX_FILE: options.index } : {}),
  };
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      {
        cwd,
        env,
        signal: options.signal,
        timeout: TIMEOUT_MS,
        maxBuffer: MAX_BUFFER,
        encoding: options.encoding === "buffer" ? "buffer" : "utf8",
      },
      (error, stdout, stderr) => {
        if (error && (error.name === "AbortError" || error.name === "TimeoutError")) {
          reject(error);
          return;
        }
        const text = typeof stdout === "string" ? stdout : "";
        resolve({
          ok: !error,
          stdout: text,
          stderr: String(stderr ?? (error instanceof Error ? error.message : "")).trim(),
          ...(Buffer.isBuffer(stdout) ? { buffer: stdout } : {}),
        });
      },
    );
  });
}

async function ensureShadow(cwd: string, dir: string, signal?: AbortSignal): Promise<void> {
  const repo = repoDir(dir);
  if (existsSync(path.join(repo, "HEAD"))) return;
  await mkdir(dir, { recursive: true });
  await new Promise<void>((resolve, reject) => {
    execFile("git", ["init", "--bare", repo], { signal, timeout: TIMEOUT_MS }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
  void cwd;
}

/** Write one tree for the current work tree. Returns the tree hash. */
export async function snapshot(cwd: string, dir: string, signal?: AbortSignal): Promise<string> {
  await ensureShadow(cwd, dir, signal);
  const added = await run(cwd, dir, ["add", "-A"], { signal });
  if (!added.ok) throw new Error(added.stderr || "git add failed");
  const tree = await run(cwd, dir, ["write-tree"], { signal });
  if (!tree.ok) throw new Error(tree.stderr || "git write-tree failed");
  const hash = tree.stdout.trim();
  if (!hash) throw new Error("empty tree");
  return hash;
}

function parseNameStatus(raw: string): PreviewChange[] {
  const tokens = raw.split("\0");
  const out: PreviewChange[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const status = tokens[i]!;
    if (!status) continue;
    const letter = (status[0] ?? "M") as PreviewChange["status"];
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

/** What restoring `tree` would change in the live work tree, without touching it. */
export async function previewRestore(
  cwd: string,
  dir: string,
  tree: string,
  signal?: AbortSignal,
): Promise<RestorePreview> {
  await ensureShadow(cwd, dir, signal);
  const index = path.join(dir, `preview-${randomUUID()}.index`);
  try {
    const read = await run(cwd, dir, ["read-tree", tree], { signal, index });
    if (!read.ok) throw new Error(read.stderr || "git read-tree failed");
    const add = await run(cwd, dir, ["add", "-A"], { signal, index });
    if (!add.ok) throw new Error(add.stderr || "git add failed");
    const diff = await run(cwd, dir, ["diff", "--cached", "--name-status", "-z", tree], { signal, index });
    if (!diff.ok) throw new Error(diff.stderr || "git diff failed");
    const changes = parseNameStatus(diff.stdout);
    return { changes, total: changes.length };
  } finally {
    await rm(index, { force: true });
  }
}

interface TreeEntry {
  mode: string;
  sha: string;
  path: string;
}

function parseLsTree(raw: string): TreeEntry[] {
  const out: TreeEntry[] = [];
  for (const record of raw.split("\0")) {
    if (!record) continue;
    const tab = record.indexOf("\t");
    if (tab === -1) continue;
    const meta = record.slice(0, tab).split(" ");
    const filePath = record.slice(tab + 1);
    const [mode, , sha] = meta;
    if (mode && sha && filePath) out.push({ mode, sha, path: filePath });
  }
  return out;
}

async function treeEntries(cwd: string, dir: string, tree: string, signal?: AbortSignal): Promise<Map<string, TreeEntry>> {
  const result = await run(cwd, dir, ["ls-tree", "-r", "-z", tree], { signal });
  if (!result.ok) throw new Error(result.stderr || "git ls-tree failed");
  return new Map(parseLsTree(result.stdout).map((entry) => [entry.path, entry]));
}

function safePath(cwd: string, rel: string): string {
  const base = path.resolve(cwd);
  const abs = path.resolve(base, rel);
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new Error(`path escapes the checkout: ${rel}`);
  if (rel === ".git" || rel.startsWith(".git/") || rel.split("/").includes(".git")) {
    throw new Error(`refusing to touch git metadata: ${rel}`);
  }
  return abs;
}

async function writeTreeEntry(cwd: string, dir: string, entry: TreeEntry, signal?: AbortSignal): Promise<void> {
  const abs = safePath(cwd, entry.path);
  if (entry.mode === "160000") throw new Error(`submodule not restored: ${entry.path}`);
  const blob = await run(cwd, dir, ["cat-file", "blob", entry.sha], { signal, encoding: "buffer" });
  if (!blob.ok || !blob.buffer) throw new Error(blob.stderr || `cannot read ${entry.path}`);
  await mkdir(path.dirname(abs), { recursive: true });
  await rm(abs, { force: true });
  if (entry.mode === "120000") {
    const target = blob.buffer.toString("utf8");
    try {
      await symlink(target, abs);
    } catch {
      await writeFile(abs, blob.buffer);
    }
    return;
  }
  await writeFile(abs, blob.buffer);
  if (entry.mode === "100755") await chmod(abs, 0o755);
}

/**
 * Restore exactly the changed paths. Files added after the checkpoint are
 * removed; files it contained are written from the tree; ignored files are not
 * in the diff and are left alone.
 */
export async function restore(
  cwd: string,
  dir: string,
  tree: string,
  signal?: AbortSignal,
): Promise<RestoreResult> {
  const preview = await previewRestore(cwd, dir, tree, signal);
  const entries = await treeEntries(cwd, dir, tree, signal);
  let restored = 0;
  let removed = 0;
  const skipped: string[] = [];
  for (const change of preview.changes) {
    const entry = entries.get(change.path);
    try {
      if (entry) {
        await writeTreeEntry(cwd, dir, entry, signal);
        restored++;
      } else {
        await rm(safePath(cwd, change.path), { force: true });
        removed++;
      }
      if (change.oldPath && !entries.has(change.oldPath)) {
        await rm(safePath(cwd, change.oldPath), { force: true });
      }
    } catch (error) {
      skipped.push(`${change.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { restored, removed, skipped };
}

// ----- the sidecar map -------------------------------------------------------

export function emptyStore(): CheckpointStore {
  return { version: 1, checkpoints: [] };
}

export async function readStore(dir: string): Promise<CheckpointStore> {
  try {
    const raw = JSON.parse(await readFile(path.join(dir, "index.json"), "utf8")) as Partial<CheckpointStore>;
    if (raw.version !== 1 || !Array.isArray(raw.checkpoints)) return emptyStore();
    return {
      version: 1,
      checkpoints: raw.checkpoints.filter(
        (entry): entry is Checkpoint =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as Checkpoint).at === "number" &&
          typeof (entry as Checkpoint).tree === "string" &&
          ((entry as Checkpoint).parent === null || typeof (entry as Checkpoint).parent === "string"),
      ),
    };
  } catch {
    return emptyStore();
  }
}

export async function writeStore(dir: string, store: CheckpointStore): Promise<void> {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "index.json");
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(store, null, 2) + "\n", "utf8");
  await rename(temporary, file);
}

export function addCheckpoint(store: CheckpointStore, checkpoint: Checkpoint): CheckpointStore {
  const checkpoints = [...store.checkpoints, checkpoint].slice(-MAX_CHECKPOINTS);
  return { version: 1, checkpoints };
}

/** The newest checkpoint at or before `at` whose parent is `parent`. */
export function findCheckpoint(
  store: CheckpointStore,
  parent: string | null,
  at: number,
): Checkpoint | undefined {
  return store.checkpoints
    .filter((checkpoint) => checkpoint.parent === parent && checkpoint.at <= at)
    .sort((a, b) => b.at - a.at)[0];
}

/** A short preview for the confirmation prompt. */
export function previewLines(preview: RestorePreview, limit = 8): string[] {
  const order: Record<PreviewChange["status"], string> = {
    A: "remove",
    M: "restore",
    D: "restore",
    R: "rename",
    C: "copy",
    T: "replace",
    U: "resolve",
  };
  const lines = preview.changes.slice(0, limit).map((change) => {
    const verb = order[change.status];
    return `${verb} ${change.path}${change.oldPath ? ` (from ${change.oldPath})` : ""}`;
  });
  if (preview.changes.length > limit) lines.push(`… and ${preview.changes.length - limit} more`);
  return lines;
}

/** The workbench's read-only view of the checkpoint record. */
export interface CheckpointEvent {
  at: number;
  tree: string;
}

export function recentCheckpoints(store: CheckpointStore, limit = 4): CheckpointEvent[] {
  return store.checkpoints.slice(-limit).map((checkpoint) => ({ at: checkpoint.at, tree: checkpoint.tree }));
}
