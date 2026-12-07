// Composes the review hand-off from pi-diff annotations.
//
// A note can sit on one exact line, on a whole hunk, or on the file. The
// message keeps the hunk's real unified header and a `path:line` anchor so the
// agent can find the place without re-reading the diff and guessing.

import type { DiffLine, FileDiff, Hunk } from "./diff.ts";

export interface DiffComment {
  /** Absolute file path (map key shared with tracked files). */
  file: string;
  /** Index into the file's hunks, or -1 for a file-level general note. */
  hunkIndex: number;
  /** New-file line (side "new") or old-file line (side "old"). */
  line?: number;
  side?: "new" | "old";
  text: string;
}

/** A line the person is asking about, independent of a saved note. */
export interface ReviewAnchor {
  file: string;
  displayPath: string;
  line: number;
  side: "new" | "old";
  text: string;
}

export interface ComposeOptions {
  /** The person's question or instruction, before the notes. */
  lead?: string;
  /** The line under the cursor when no note anchors it. */
  anchor?: ReviewAnchor;
}

export interface FeedbackFile {
  path: string;
  displayPath: string;
  diff: FileDiff;
}

const MAX_QUOTED_LINES = 8;
const MAX_INLINE = 180;

function quoteHunk(diff: FileDiff, hunkIndex: number): string[] {
  const hunk = diff.hunks[hunkIndex];
  if (!hunk) return [];
  const changed = hunk.lines
    .filter((l) => l.kind !== "ctx")
    .map((l) => `${l.kind === "add" ? "+" : "-"}${l.text}`);
  if (changed.length === 0) return [];
  if (changed.length > MAX_QUOTED_LINES) {
    return [...changed.slice(0, MAX_QUOTED_LINES), `… (${changed.length - MAX_QUOTED_LINES} more changed lines)`];
  }
  return changed;
}

function findLine(hunk: Hunk, comment: DiffComment): DiffLine | undefined {
  if (comment.line === undefined) return undefined;
  return hunk.lines.find((line) =>
    comment.side === "old" ? line.oldLine === comment.line : line.newLine === comment.line,
  );
}

function lineName(file: FeedbackFile, comment: { line: number; side?: "new" | "old" }): string {
  return comment.side === "old"
    ? `${file.displayPath} · old line ${comment.line}`
    : `${file.displayPath}:${comment.line}`;
}

function quoteLine(text: string): string {
  const clean = text.replace(/`/g, "ˋ");
  return clean.length > MAX_INLINE ? `${clean.slice(0, MAX_INLINE - 1)}…` : clean;
}

function anchorBlock(anchor: ReviewAnchor): string[] {
  const name = anchor.side === "old" ? `${anchor.displayPath} · old line ${anchor.line}` : `${anchor.displayPath}:${anchor.line}`;
  return [`**\`${name}\`**`, "", "```diff", quoteLine(anchor.text), "```"];
}

/**
 * Compose one message for the agent: an optional lead, an optional line
 * anchor, then every note grouped by file. `## path` headings stay stable so
 * the agent can map each block back to the stream.
 */
export function composeFeedback(
  files: FeedbackFile[],
  comments: DiffComment[],
  options: ComposeOptions = {},
): string {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const lead = options.lead?.trim();
  const out: string[] = [];
  const hasNotes = comments.length > 0;
  out.push(
    hasNotes
      ? "Review feedback from `/diff` on this session's file changes. Line numbers are new-file lines; quoted lines come from the current diff."
      : "A question from `/diff` about this session's file changes. Line numbers are new-file lines.",
  );

  if (lead) out.push("", lead);

  if (options.anchor) {
    const duplicate = comments.some(
      (comment) =>
        comment.file === options.anchor!.file &&
        comment.line === options.anchor!.line &&
        (comment.side ?? "new") === options.anchor!.side,
    );
    if (!duplicate) out.push("", ...anchorBlock(options.anchor));
  }

  for (const file of byPath.values()) {
    const fileComments = comments.filter((comment) => comment.file === file.path);
    if (fileComments.length === 0) continue;

    out.push("", `## \`${file.displayPath}\``);

    const general = fileComments.filter((comment) => comment.hunkIndex === -1);
    if (general.length > 0) {
      out.push("", "**General notes:**");
      for (const comment of general) out.push("", `- ${comment.text}`);
    }

    const anchored = fileComments
      .filter((comment) => comment.hunkIndex >= 0)
      .sort((a, b) => a.hunkIndex - b.hunkIndex || (a.line ?? 0) - (b.line ?? 0));

    for (const comment of anchored) {
      const hunk = file.diff.hunks[comment.hunkIndex];
      if (!hunk) {
        out.push("", `- ${comment.text} _(the hunk changed since this note was written)_`);
        continue;
      }
      const line = findLine(hunk, comment);
      if (line && comment.line !== undefined) {
        out.push(
          "",
          `**\`${lineName(file, { line: comment.line, ...(comment.side ? { side: comment.side } : {}) })}\`**`,
          "",
          "```diff",
          quoteLine(`${line.prefix}${line.text}`),
          "```",
          "",
          `- ${comment.text}`,
        );
        continue;
      }

      const adds = hunk.lines.filter((l) => l.kind === "add").length;
      const dels = hunk.lines.filter((l) => l.kind === "del").length;
      const anchor =
        hunk.lines.find((l) => l.kind === "add")?.newLine ??
        hunk.lines.find((l) => l.kind === "ctx")?.newLine ??
        1;
      out.push("", `**Hunk @ new line ${anchor}** — \`${hunk.header}\` (+${adds} −${dels}):`);
      const quoted = quoteHunk(file.diff, comment.hunkIndex);
      if (quoted.length > 0) out.push("", "```", ...quoted, "```");
      out.push("", `- ${comment.text}`);
    }
  }

  return out.join("\n");
}
