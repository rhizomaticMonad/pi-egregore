// pi-diff: review the repository (or this session's edits) with /diff.
//
// - In a git work tree, /diff reads one repository snapshot and lets the person
//   move through Changes, Branches, Commits and Stash while the review stream
//   loads only the selection. Everything it shows is read-only.
// - The first touch of a file by `edit`/`write` snapshots its on-disk content
//   as a session baseline and persists it as a custom session entry, so the
//   session fallback survives /reload and resume. When the working directory is
//   not a git work tree, /diff reviews those baselines instead.
// - Notes annotate a file or a hunk; sending composes one message and delivers
//   it to the live agent. Nothing is persisted by the surface.

import { readFileSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { computeFileDiff } from "./diff.ts";
import {
  GitError,
  readChange,
  readCommit,
  readCommits,
  readSnapshot,
  readStash,
  type RepoFile,
  type RepoSnapshot,
} from "./repo.ts";
import {
  runWorkbench,
  type RepoView,
  type ViewerFile,
  type WorkbenchData,
  type WorkbenchOps,
} from "./viewer.ts";
import * as ops from "./ops.ts";
import type { LedgerEvent } from "./ledger.ts";
import { checkpointDir, readStore } from "../checkpoints/snapshot.ts";

const ENTRY_TYPE = "pi-diff-file";

interface TrackedEntry {
  path: string;
  baseline: string | null;
}

function isTrackedEntry(data: unknown): data is TrackedEntry {
  return (
    typeof data === "object" &&
    data !== null &&
    typeof (data as TrackedEntry).path === "string" &&
    ((data as TrackedEntry).baseline === null || typeof (data as TrackedEntry).baseline === "string")
  );
}

/** A repo path as the person sees it from the session's working directory. */
function displayPath(cwd: string, root: string, rel: string): string {
  const relative = path.relative(cwd, path.join(root, rel));
  return relative.startsWith("..") ? rel : relative;
}

function toViewer(file: RepoFile, cwd: string, root: string): ViewerFile {
  const shown = displayPath(cwd, root, file.path);
  return {
    path: path.join(root, file.path),
    displayPath: shown,
    baseline: file.baseline,
    current: file.current,
    binary: file.binary,
    diff: computeFileDiff(file.baseline, file.current, shown),
  };
}

function toViewerFiles(files: RepoFile[], cwd: string, root: string): ViewerFile[] {
  return files.map((file) => toViewer(file, cwd, root));
}

function toRepoView(snapshot: RepoSnapshot, cwd: string): RepoView {
  return {
    branch: snapshot.branch,
    head: snapshot.head,
    upstream: snapshot.upstream,
    ahead: snapshot.ahead,
    behind: snapshot.behind,
    changes: snapshot.changes.map((change) => ({
      path: change.path,
      displayPath: displayPath(cwd, snapshot.root, change.path),
      ...(change.oldPath ? { oldPath: change.oldPath } : {}),
      letters: `${change.index}${change.worktree}`,
      untracked: change.untracked,
      unmerged: change.unmerged,
    })),
    branches: snapshot.branches,
    commits: snapshot.commits,
    stashes: snapshot.stashes,
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function (pi: ExtensionAPI) {
  const tracked = new Map<string, TrackedEntry>();
  const activity: LedgerEvent[] = [];
  let checkpointsSeeded = false;

  pi.on("session_start", (_event, ctx) => {
    tracked.clear();
    for (const entry of ctx.sessionManager.getEntries()) {
      if (entry.type === "custom" && entry.customType === ENTRY_TYPE && isTrackedEntry(entry.data)) {
        tracked.set(entry.data.path, { path: entry.data.path, baseline: entry.data.baseline });
      }
    }
  });

  pi.on("tool_call", (event, ctx) => {
    if (event.toolName !== "edit" && event.toolName !== "write") return;
    const inputPath = (event.input as { path?: unknown } | undefined)?.path;
    if (typeof inputPath !== "string" || inputPath.length === 0) return;
    // tool_call fires before execution, so the on-disk content here is the pre-edit state.
    const abs = path.resolve(ctx.cwd, inputPath);
    const relative = path.relative(ctx.cwd, abs);
    activity.push({
      at: Date.now(),
      actor: "agent",
      verb: event.toolName,
      target: relative.startsWith("..") ? abs : relative,
    });
    if (activity.length > 200) activity.splice(0, activity.length - 200);
    if (tracked.has(abs)) return;
    let baseline: string | null = null;
    try {
      baseline = readFileSync(abs, "utf8");
    } catch {
      baseline = null;
    }
    const entry: TrackedEntry = { path: abs, baseline };
    tracked.set(abs, entry);
    pi.appendEntry(ENTRY_TYPE, entry);
  });

  pi.registerCommand("diff", {
    description: "Review the repository and this session's changes (pi-diff)",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("/diff requires interactive mode", "error");
        return;
      }

      const sessionFiles: ViewerFile[] = [];
      for (const { path: abs, baseline } of tracked.values()) {
        let current: string | null = null;
        try {
          current = readFileSync(abs, "utf8");
        } catch {
          current = null;
        }
        const relative = path.relative(ctx.cwd, abs);
        const shown = relative.startsWith("..") ? abs : relative;
        sessionFiles.push({
          path: abs,
          displayPath: shown,
          baseline,
          current,
          diff: computeFileDiff(baseline, current, shown),
        });
      }
      sessionFiles.sort((a, b) => a.displayPath.localeCompare(b.displayPath));

      let snapshot: RepoSnapshot | null = null;
      let repoError: unknown;
      try {
        snapshot = await readSnapshot(ctx.cwd);
      } catch (error) {
        repoError = error;
      }

      if (!snapshot && sessionFiles.length === 0) {
        if (repoError) ctx.ui.notify(`/diff: ${message(repoError)}`, "error");
        else ctx.ui.notify("No file changes tracked this session yet", "info");
        return;
      }
      if (!snapshot && repoError && !(repoError instanceof GitError && repoError.code === "ENOTREPO")) {
        ctx.ui.notify(`git read failed: ${message(repoError)} — showing this session's edits`, "warning");
      }

      let current = snapshot;
      const root = snapshot?.root;
      const gitOps: WorkbenchOps | undefined = (() => {
        if (!snapshot) return undefined;
        const repoRoot = snapshot.root;
        return {
          stageFile: (change, signal) => ops.stageFile(repoRoot, change.path, signal),
          unstageFile: (change, signal) => ops.unstageFile(repoRoot, change.path, signal),
          stageHunk: (filePath, line, side, signal) => ops.stageHunk(repoRoot, filePath, line, side, signal),
          unstageHunk: (filePath, line, side, signal) => ops.unstageHunk(repoRoot, filePath, line, side, signal),
          commit: (message, amend, signal) => ops.commit(repoRoot, message, amend, signal),
          stashCreate: (message, signal) => ops.stashCreate(repoRoot, message, signal),
          stashApply: (stash, pop, signal) => ops.stashApply(repoRoot, stash.ref, pop, signal),
          stashDrop: (stash, signal) => ops.stashDrop(repoRoot, stash.ref, signal),
          discard: (change, signal) => ops.discardChange(repoRoot, change, signal),
          checkout: (branch, signal) => ops.checkoutBranch(repoRoot, branch.name, signal),
          createBranch: (name, signal) => ops.createBranch(repoRoot, name, signal),
          deleteBranch: (branch, signal) => ops.deleteBranch(repoRoot, branch.name, signal),
          undoCommit: (signal) => ops.undoCommit(repoRoot, signal),
        };
      })();

      if (!checkpointsSeeded) {
        try {
          const checkpoints = await readStore(checkpointDir(ctx.sessionManager.getSessionId()));
          for (const checkpoint of checkpoints.checkpoints.slice(-4)) {
            activity.push({ at: checkpoint.at, actor: "checkpoint", verb: "checkpoint", target: "before turn" });
          }
          activity.sort((a, b) => a.at - b.at);
        } catch {
          // A missing checkpoint record is not an error; the ledger simply has no rows.
        }
        checkpointsSeeded = true;
      }

      const data: WorkbenchData = {
        repo: snapshot ? toRepoView(snapshot, ctx.cwd) : null,
        sessionFiles,
        activity,
        confirm: (title, message) => ctx.ui.confirm(title, message),
        ...(gitOps ? { ops: gitOps } : {}),
        async loadChange(change, signal) {
          if (!root) throw new Error("not in a git work tree");
          return toViewer(await readChange(root, change, signal), ctx.cwd, root);
        },
        async loadCommit(commit, signal) {
          if (!root) return [];
          const diff = await readCommit(root, commit.hash, signal);
          return toViewerFiles(diff.files, ctx.cwd, root);
        },
        async loadStash(stash, signal) {
          if (!root) return [];
          const diff = await readStash(root, stash.ref, signal);
          return toViewerFiles(diff.files, ctx.cwd, root);
        },
        async loadBranch(branch, signal) {
          if (!root) return { commits: [], files: [] };
          const commits = await readCommits(root, branch.name, signal);
          const tip = commits[0];
          if (!tip) return { commits, files: [] };
          const diff = await readCommit(root, tip.hash, signal);
          return { commits, files: toViewerFiles(diff.files, ctx.cwd, root) };
        },
        async refresh(signal) {
          const next = await readSnapshot(ctx.cwd, signal);
          current = next;
          return toRepoView(next, ctx.cwd);
        },
      };

      const sendFeedback = (text: string) => {
        if (ctx.isIdle()) pi.sendUserMessage(text);
        else pi.sendUserMessage(text, { deliverAs: "followUp" });
      };

      const result = await runWorkbench(ctx.ui, data, sendFeedback);
      if (result === "sent") ctx.ui.notify("Review feedback sent to the agent", "info");
      else if (current && sessionFiles.length === 0 && current.changes.length === 0) {
        ctx.ui.notify("No changes reviewed", "info");
      }
    },
  });
}
