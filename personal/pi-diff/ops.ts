// Git mutations for the workbench. Every operation is one argv-only `git`
// call, returns the exact command it ran for the ledger, and never throws for
// an expected refusal: the caller shows the stderr and keeps the surface alive.

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { computeFileDiff } from "./diff.ts";

const MAX_BUFFER = 16 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

export interface OpResult {
  ok: boolean;
  command: string;
  stdout: string;
  stderr: string;
  code: number | string | undefined;
}

function quote(arg: string): string {
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, "'\\''")}'`;
}

export function commandLine(args: string[]): string {
  return ["git", ...args].map(quote).join(" ");
}

function failure(error: unknown, command: string): OpResult {
  const code =
    typeof error === "object" && error !== null && "code" in error ? (error as { code: number | string }).code : undefined;
  const stderr =
    typeof error === "object" && error !== null && "stderr" in error ? String((error as { stderr: unknown }).stderr) : "";
  return {
    ok: false,
    command,
    stdout: "",
    stderr: (stderr || (error instanceof Error ? error.message : String(error))).trim(),
    code,
  };
}

async function git(root: string, args: string[], signal?: AbortSignal): Promise<OpResult> {
  const command = commandLine(args);
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { cwd: root, signal, timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (error && (error.name === "AbortError" || error.name === "TimeoutError")) {
          reject(error);
          return;
        }
        if (error) {
          resolve({
            ok: false,
            command,
            stdout: stdout ?? "",
            stderr: (stderr || error.message).trim(),
            code: (error as { code?: number | string }).code,
          });
          return;
        }
        resolve({ ok: true, command, stdout: stdout ?? "", stderr: stderr ?? "", code: 0 });
      },
    );
  });
}

async function gitShow(root: string, spec: string, signal?: AbortSignal): Promise<string | null> {
  const result = await git(root, ["show", spec], signal);
  return result.ok ? result.stdout : null;
}

async function disk(root: string, rel: string): Promise<string | null> {
  try {
    return await readFile(path.join(root, rel), "utf8");
  } catch {
    return null;
  }
}

function patchForHunk(patch: string, hunkIndex: number, header: string): string | undefined {
  const lines = patch.split("\n");
  const first = lines.findIndex((line) => line.startsWith("@@ "));
  if (first < 0) return undefined;
  let start = -1;
  let seen = 0;
  for (let i = first; i < lines.length; i++) {
    if (!lines[i]!.startsWith("@@ ")) continue;
    if (seen === hunkIndex) {
      start = i;
      break;
    }
    seen++;
  }
  if (start < 0 || lines[start] !== header) return undefined;
  let end = lines.findIndex((line, i) => i > start && line.startsWith("@@ "));
  if (end < 0) end = lines.length;
  return [...lines.slice(0, first), ...lines.slice(start, end)].join("\n") + "\n";
}

async function applyPatch(
  root: string,
  filePath: string,
  patch: string,
  reverse: boolean,
  signal?: AbortSignal,
): Promise<OpResult> {
  const dir = await mkdtemp(path.join(tmpdir(), "pi-diff-patch-"));
  const file = path.join(dir, "hunk.patch");
  try {
    await writeFile(file, patch, "utf8");
    const args = ["apply", "--cached", ...(reverse ? ["-R"] : []), file];
    const result = await git(root, args, signal);
    return { ...result, command: `git apply --cached${reverse ? " -R" : ""} -- ${filePath}` };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function stageFile(root: string, filePath: string, signal?: AbortSignal): Promise<OpResult> {
  return git(root, ["add", "--", filePath], signal);
}

export async function unstageFile(root: string, filePath: string, signal?: AbortSignal): Promise<OpResult> {
  const result = await git(root, ["restore", "--staged", "--", filePath], signal);
  if (result.ok) return result;
  // A repository with no commit has no HEAD to restore from; the index entry
  // is still the thing to remove.
  return git(root, ["rm", "--cached", "--", filePath], signal);
}

/** Stage the working-tree hunk containing `line` (1-based, on `side`). */
export async function stageHunk(
  root: string,
  filePath: string,
  line: number,
  side: "new" | "old",
  signal?: AbortSignal,
): Promise<OpResult> {
  const indexText = (await gitShow(root, `:${filePath}`, signal)) ?? "";
  const worktree = (await disk(root, filePath)) ?? "";
  const diff = computeFileDiff(indexText, worktree, filePath);
  const hunkIndex = diff.hunks.findIndex((hunk) =>
    hunk.lines.some((entry) => (side === "old" ? entry.oldLine : entry.newLine) === line),
  );
  if (hunkIndex < 0) {
    return {
      ok: false,
      command: `git apply --cached -- ${filePath}`,
      stdout: "",
      stderr: "That line is already staged or outside the unstaged diff.",
      code: "ENOHUNK",
    };
  }
  const patch = patchForHunk(diff.patch, hunkIndex, diff.hunks[hunkIndex]!.header);
  if (!patch) {
    return {
      ok: false,
      command: `git apply --cached -- ${filePath}`,
      stdout: "",
      stderr: "Could not isolate that hunk.",
      code: "ENOPATCH",
    };
  }
  return applyPatch(root, filePath, patch, false, signal);
}

/** Unstage the index hunk containing `line`. */
export async function unstageHunk(
  root: string,
  filePath: string,
  line: number,
  side: "new" | "old",
  signal?: AbortSignal,
): Promise<OpResult> {
  const headText = (await gitShow(root, `HEAD:${filePath}`, signal)) ?? "";
  const indexText = (await gitShow(root, `:${filePath}`, signal)) ?? "";
  const diff = computeFileDiff(headText, indexText, filePath);
  const hunkIndex = diff.hunks.findIndex((hunk) =>
    hunk.lines.some((entry) => (side === "old" ? entry.oldLine : entry.newLine) === line),
  );
  if (hunkIndex < 0) {
    return {
      ok: false,
      command: `git apply --cached -R -- ${filePath}`,
      stdout: "",
      stderr: "That line is not in the staged diff.",
      code: "ENOHUNK",
    };
  }
  const patch = patchForHunk(diff.patch, hunkIndex, diff.hunks[hunkIndex]!.header);
  if (!patch) {
    return {
      ok: false,
      command: `git apply --cached -R -- ${filePath}`,
      stdout: "",
      stderr: "Could not isolate that staged hunk.",
      code: "ENOPATCH",
    };
  }
  return applyPatch(root, filePath, patch, true, signal);
}

export function commit(root: string, message: string, amend: boolean, signal?: AbortSignal): Promise<OpResult> {
  const args = ["commit", "-m", message];
  if (amend) args.push("--amend");
  return git(root, args, signal);
}

export function stashCreate(root: string, message: string, signal?: AbortSignal): Promise<OpResult> {
  return git(root, ["stash", "push", "-m", message], signal);
}

export function stashApply(root: string, ref: string, pop: boolean, signal?: AbortSignal): Promise<OpResult> {
  return git(root, ["stash", pop ? "pop" : "apply", ref], signal);
}

export function stashDrop(root: string, ref: string, signal?: AbortSignal): Promise<OpResult> {
  return git(root, ["stash", "drop", ref], signal);
}

/** Discard one changed path. Untracked files are removed; tracked ones return to HEAD. */
export async function discardChange(
  root: string,
  change: { path: string; untracked: boolean },
  signal?: AbortSignal,
): Promise<OpResult> {
  if (change.untracked) {
    try {
      await rm(path.join(root, change.path), { force: true });
      return { ok: true, command: `rm -- ${change.path}`, stdout: "", stderr: "", code: 0 };
    } catch (error) {
      return failure(error, `rm -- ${change.path}`);
    }
  }
  return git(root, ["restore", "--source=HEAD", "--staged", "--worktree", "--", change.path], signal);
}

export function checkoutBranch(root: string, name: string, signal?: AbortSignal): Promise<OpResult> {
  return git(root, ["switch", name], signal);
}

export function createBranch(root: string, name: string, signal?: AbortSignal): Promise<OpResult> {
  return git(root, ["switch", "-c", name], signal);
}

export function deleteBranch(root: string, name: string, signal?: AbortSignal): Promise<OpResult> {
  return git(root, ["branch", "-d", name], signal);
}

export function undoCommit(root: string, signal?: AbortSignal): Promise<OpResult> {
  return git(root, ["reset", "--soft", "HEAD^"], signal);
}
