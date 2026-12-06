// Composes plannotator-style review feedback from pi-diff annotations.
// Anchors carry the file, the hunk's real unified header, and the quoted
// changed lines so the agent can locate each note exactly.

import type { FileDiff } from "./diff.ts";

export interface DiffComment {
  /** Absolute file path (map key shared with tracked files). */
  file: string;
  /** Index into the file's hunks, or -1 for a file-level general note. */
  hunkIndex: number;
  text: string;
}

export interface FeedbackFile {
  path: string;
  displayPath: string;
  diff: FileDiff;
}

const MAX_QUOTED_LINES = 8;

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

export function composeFeedback(files: FeedbackFile[], comments: DiffComment[]): string {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const out: string[] = [];
  out.push(
    "Review feedback from `/diff` on this session's file changes. Line numbers are new-file lines; quoted lines come from the current diff.",
  );

  for (const file of byPath.values()) {
    const fileComments = comments.filter((c) => c.file === file.path);
    if (fileComments.length === 0) continue;

    out.push("", `## \`${file.displayPath}\``);

    const general = fileComments.filter((c) => c.hunkIndex === -1);
    if (general.length > 0) {
      out.push("", "**General notes:**");
      for (const c of general) out.push("", `- ${c.text}`);
    }

    const hunkComments = fileComments.filter((c) => c.hunkIndex >= 0);
    for (const c of hunkComments) {
      const hunk = file.diff.hunks[c.hunkIndex];
      if (!hunk) continue;
      const adds = hunk.lines.filter((l) => l.kind === "add").length;
      const dels = hunk.lines.filter((l) => l.kind === "del").length;
      const anchor =
        hunk.lines.find((l) => l.kind === "add")?.newLine ??
        hunk.lines.find((l) => l.kind === "ctx")?.newLine ??
        1;
      out.push("", `**Hunk @ new line ${anchor}** — \`${hunk.header}\` (+${adds} −${dels}):`);
      const quoted = quoteHunk(file.diff, c.hunkIndex);
      if (quoted.length > 0) {
        out.push("", "```", ...quoted, "```");
      }
      out.push("", `- ${c.text}`);
    }
  }

  return out.join("\n");
}
