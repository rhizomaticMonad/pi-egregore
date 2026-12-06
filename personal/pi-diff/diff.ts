// Diff model for pi-diff, built on Pi's own diff presentation.
//
// The rows come from the host's public `generateDiffString` — the same
// function that draws the edit tool's card — so /diff and a transcript tool
// row show one grammar: a right-aligned line number, a "+"/"-"/" " prefix,
// four context lines, and "..." between distant changes. `generateUnifiedPatch`
// supplies each hunk's real header for notes and feedback.
//
// The diff is always baseline -> current disk content, so it stays honest
// across sequential edits, manual tweaks and reverts. A null baseline means the
// file did not exist; a null current means it no longer does.

import { generateDiffString, generateUnifiedPatch } from "@earendil-works/pi-coding-agent";

export type DiffLineKind = "add" | "del" | "ctx";

export interface DiffLine {
  kind: DiffLineKind;
  /** Pi's display prefix: `+`, `-` or a space. */
  prefix: string;
  /** Right-padded line-number field exactly as Pi printed it. */
  gutter: string;
  /** 1-based line in the file this line comes from: new for add/ctx, old for del. */
  line: number;
  /** 1-based old-file line, when the line exists there. */
  oldLine?: number;
  /** 1-based new-file line, when the line exists there. */
  newLine?: number;
  text: string;
}

export interface Hunk {
  /** Unified-diff header from Pi's patch, e.g. `@@ -12,5 +13,9 @@`. */
  header: string;
  lines: DiffLine[];
  /** Pi printed an elision row before this hunk. */
  elidedBefore: boolean;
  /** Pi printed an elision row after this hunk. */
  elidedAfter: boolean;
}

export type FileDiffStatus = "modified" | "created" | "deleted" | "unchanged";

export interface FileDiff {
  status: FileDiffStatus;
  hunks: Hunk[];
  additions: number;
  deletions: number;
  /** Unified patch of the whole change, used for feedback and copy-out. */
  patch: string;
}

/** Context lines shown around a change, matching the edit tool's card. */
export const CONTEXT_LINES = 4;

const DISPLAY_LINE = /^([+\- ])(\s*\d*)\s(.*)$/;

/** Parse one row of Pi's display diff; null for an elision or malformed row. */
function parseDisplayLine(raw: string): DiffLine | null {
  const match = DISPLAY_LINE.exec(raw);
  if (!match) return null;
  const [, prefix, gutter, text] = match;
  const line = Number.parseInt(gutter.trim(), 10);
  if (!Number.isFinite(line) || gutter.trim() === "") return null;
  const kind: DiffLineKind = prefix === "+" ? "add" : prefix === "-" ? "del" : "ctx";
  return { kind, prefix, gutter, line, text };
}

function unifiedHeaders(patch: string): string[] {
  const headers: string[] = [];
  for (const raw of patch.split("\n")) {
    if (raw.startsWith("@@ ")) headers.push(raw);
  }
  return headers;
}

const HUNK_HEADER = /^@@ -(\d+),\d+ \+(\d+),\d+ @@$/;

/**
 * Attach both file line numbers to every row. Pi's display prints only one
 * (old for context/removed, new for added), so a deletion-only hunk would
 * otherwise have no new-file anchor for a note. Walk from the patch header's
 * starts to recover the pair.
 */
function numberLines(hunk: Hunk): void {
  const match = HUNK_HEADER.exec(hunk.header);
  if (!match) return;
  let oldLine = Number(match[1]);
  let newLine = Number(match[2]);
  for (const line of hunk.lines) {
    if (line.kind === "ctx") {
      line.oldLine = oldLine++;
      line.newLine = newLine++;
    } else if (line.kind === "del") {
      line.oldLine = oldLine++;
    } else {
      line.newLine = newLine++;
    }
  }
}

/**
 * Header for a hunk whose patch header could not be matched by position.
 * Context rows carry both numbers, so the starts are recoverable by walking
 * back from the first context line by the removes and adds that precede it.
 */
function derivedHeader(lines: DiffLine[]): string {
  const firstContext = lines.find((l) => l.kind === "ctx");
  let oldStart: number;
  let newStart: number;
  if (firstContext) {
    const before = lines.slice(0, lines.indexOf(firstContext));
    oldStart = firstContext.line - before.filter((l) => l.kind === "del").length;
    newStart = firstContext.line - before.filter((l) => l.kind === "add").length;
  } else {
    oldStart = lines.some((l) => l.kind === "del") ? (lines.find((l) => l.kind === "del")?.line ?? 0) : 0;
    newStart = lines.some((l) => l.kind === "add") ? (lines.find((l) => l.kind === "add")?.line ?? 0) : 0;
  }
  const oldCount = lines.filter((l) => l.kind !== "add").length;
  const newCount = lines.filter((l) => l.kind !== "del").length;
  return `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`;
}

/**
 * Diff a baseline snapshot against the current file content.
 * `baseline === null` means the file did not exist (created);
 * `current === null` means the file no longer exists (deleted).
 *
 * Trailing-newline-only changes are changes: the bytes differ, and Pi's
 * display diff says so.
 */
export function computeFileDiff(
  baseline: string | null,
  current: string | null,
  displayPath = "file",
  context = CONTEXT_LINES,
): FileDiff {
  const oldText = baseline ?? "";
  const newText = current ?? "";
  const { diff } = generateDiffString(oldText, newText, context);
  const patch = generateUnifiedPatch(displayPath, oldText, newText, context);

  const groups: Array<{ lines: DiffLine[]; elidedBefore: boolean; elidedAfter: boolean }> = [];
  let group: DiffLine[] = [];
  let elidedBefore = false;
  let elidedAfter = false;
  for (const raw of diff === "" ? [] : diff.split("\n")) {
    const line = parseDisplayLine(raw);
    if (!line) {
      if (group.length > 0) {
        elidedAfter = true;
        groups.push({ lines: group, elidedBefore, elidedAfter });
        group = [];
        elidedBefore = true;
        elidedAfter = false;
      } else {
        // A marker before the first hunk, or after the last one.
        elidedBefore = true;
        if (groups.length > 0) groups[groups.length - 1]!.elidedAfter = true;
      }
      continue;
    }
    group.push(line);
  }
  if (group.length > 0) groups.push({ lines: group, elidedBefore, elidedAfter });

  const headers = unifiedHeaders(patch);
  const hunks: Hunk[] = groups.map((g, i) => ({
    header: headers[i] ?? derivedHeader(g.lines),
    lines: g.lines,
    elidedBefore: g.elidedBefore,
    elidedAfter: g.elidedAfter,
  }));
  for (const hunk of hunks) numberLines(hunk);

  let additions = 0;
  let deletions = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.kind === "add") additions++;
      else if (line.kind === "del") deletions++;
    }
  }

  if (additions === 0 && deletions === 0) {
    return { status: "unchanged", hunks: [], additions: 0, deletions: 0, patch };
  }

  let status: FileDiffStatus = "modified";
  if (baseline === null && current !== null) status = "created";
  else if (current === null && baseline !== null) status = "deleted";

  return { status, hunks, additions, deletions, patch };
}
