// The review book: which hunks the person has actually reviewed.
//
// A mark is bound to the hunk's content, not its position. When the agent
// edits a hunk, its key changes, the old mark falls stale, and the coverage
// drops on its own — the honest version of "reviewed until it changed".
// Nothing here persists: the book belongs to the open surface.

import { createHash } from "node:crypto";
import type { Hunk } from "./diff.ts";

/** The part of a ViewerFile the review book reads. */
export interface ReviewableFile {
  path: string;
  diff: { hunks: Hunk[] };
}

export interface ReviewHunk {
  key: string;
  filePath: string;
  fileIndex: number;
  hunkIndex: number;
  lines: number;
  additions: number;
  deletions: number;
}

export interface ReviewTotals {
  hunks: number;
  reviewedHunks: number;
  lines: number;
  reviewedLines: number;
  /** Marks whose hunk content is no longer in the current files. */
  stale: number;
}

export type FileReviewState = "done" | "partial" | "todo";

/** A content key: the file path plus every byte of the hunk's shape and text. */
export function hunkKey(filePath: string, hunk: Hunk): string {
  const hash = createHash("sha1");
  hash.update(hunk.header);
  hash.update("\0");
  for (const line of hunk.lines) {
    hash.update(line.kind);
    hash.update("\0");
    hash.update(line.text);
    hash.update("\0");
  }
  return `${filePath}\0${hash.digest("hex")}`;
}

export function reviewHunks(files: readonly ReviewableFile[]): ReviewHunk[] {
  const out: ReviewHunk[] = [];
  files.forEach((file, fileIndex) => {
    file.diff.hunks.forEach((hunk, hunkIndex) => {
      out.push({
        key: hunkKey(file.path, hunk),
        filePath: file.path,
        fileIndex,
        hunkIndex,
        lines: hunk.lines.length,
        additions: hunk.lines.filter((line) => line.kind === "add").length,
        deletions: hunk.lines.filter((line) => line.kind === "del").length,
      });
    });
  });
  return out;
}

export class ReviewBook {
  private readonly marks = new Set<string>();
  private readonly stale = new Set<string>();

  /**
   * Re-evaluate marks for the files being looked at. Marks for other paths are
   * left alone: a commit view must not stale the working tree's review.
   */
  observe(files: readonly ReviewableFile[]): void {
    const paths = new Set(files.map((file) => file.path));
    const current = new Set(reviewHunks(files).map((hunk) => hunk.key));
    for (const key of this.marks) {
      const separator = key.indexOf("\0");
      const path = separator === -1 ? key : key.slice(0, separator);
      if (!paths.has(path)) continue;
      if (current.has(key)) this.stale.delete(key);
      else this.stale.add(key);
    }
  }

  isReviewed(key: string): boolean {
    return this.marks.has(key);
  }

  toggle(key: string): boolean {
    if (this.marks.delete(key)) {
      this.stale.delete(key);
      return false;
    }
    this.marks.add(key);
    return true;
  }

  /** Mark (or clear) every hunk in these files. */
  setAll(files: readonly ReviewableFile[], reviewed: boolean): void {
    for (const hunk of reviewHunks(files)) {
      if (reviewed) this.marks.add(hunk.key);
      else this.marks.delete(hunk.key);
      this.stale.delete(hunk.key);
    }
  }

  totals(files: readonly ReviewableFile[]): ReviewTotals {
    const hunks = reviewHunks(files);
    let reviewedHunks = 0;
    let reviewedLines = 0;
    let lines = 0;
    for (const hunk of hunks) {
      lines += hunk.lines;
      if (this.marks.has(hunk.key)) {
        reviewedHunks++;
        reviewedLines += hunk.lines;
      }
    }
    return { hunks: hunks.length, reviewedHunks, lines, reviewedLines, stale: this.stale.size };
  }

  fileState(file: ReviewableFile): FileReviewState {
    const hunks = reviewHunks([file]);
    if (hunks.length === 0) return "todo";
    const reviewed = hunks.filter((hunk) => this.marks.has(hunk.key)).length;
    if (reviewed === 0) return "todo";
    return reviewed === hunks.length ? "done" : "partial";
  }

  /** Keys currently marked but no longer present, for the "changed" notice. */
  staleCount(): number {
    return this.stale.size;
  }
}

/** The 10-cell rail: a compact, text-backed reading of the same fraction. */
export function reviewRail(totals: ReviewTotals, cells = 10): { bar: string; filled: number } {
  if (totals.hunks === 0) return { bar: "·".repeat(cells), filled: 0 };
  const ratio = totals.reviewedHunks / totals.hunks;
  const filled = Math.round(ratio * cells);
  return { bar: "▰".repeat(filled) + "▱".repeat(cells - filled), filled };
}
