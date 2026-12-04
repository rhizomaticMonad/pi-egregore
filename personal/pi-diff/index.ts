// pi-diff: track this session's edit/write tool calls and review them with /diff.
//
// - First touch of a file snapshots its on-disk content as the baseline
//   (null = file did not exist) and persists it as a custom session entry,
//   so tracking survives /reload and session resume.
// - The diff shown is always baseline -> current disk content, computed fresh
//   when /diff opens: accurate across sequential edits and honest about
//   manual tweaks or reverts.
// - Notes annotate a file generally or a specific hunk; sending composes
//   plannotator-style markdown and delivers it to the agent as a user message.

import { readFileSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getLanguageFromPath, highlightCode } from "@earendil-works/pi-coding-agent";
import { computeFileDiff } from "./diff.ts";
import { runDiffViewer, type ViewerFile } from "./viewer.ts";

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

export default function (pi: ExtensionAPI) {
  const tracked = new Map<string, TrackedEntry>();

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
    description: "Review this session's file changes (pi-diff)",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("/diff requires interactive mode", "error");
        return;
      }

      const files: ViewerFile[] = [];
      for (const { path: abs, baseline } of tracked.values()) {
        let current: string | null = null;
        try {
          current = readFileSync(abs, "utf8");
        } catch {
          current = null;
        }
        const relative = path.relative(ctx.cwd, abs);
        const lang = getLanguageFromPath(abs);
        files.push({
          path: abs,
          displayPath: relative.startsWith("..") ? abs : relative,
          baseline,
          current,
          diff: computeFileDiff(baseline, current),
          oldHl: baseline !== null ? highlightCode(baseline, lang) : [],
          newHl: current !== null ? highlightCode(current, lang) : [],
        });
      }
      files.sort((a, b) => a.displayPath.localeCompare(b.displayPath));

      if (files.length === 0) {
        ctx.ui.notify("No file changes tracked this session yet", "info");
        return;
      }

      const sendFeedback = (text: string) => {
        if (ctx.isIdle()) pi.sendUserMessage(text);
        else pi.sendUserMessage(text, { deliverAs: "followUp" });
      };

      const result = await runDiffViewer(ctx.ui, files, sendFeedback);
      if (result === "sent") ctx.ui.notify("Review feedback sent to the agent", "info");
    },
  });
}
