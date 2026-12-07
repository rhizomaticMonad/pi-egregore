/**
 * Per-turn checkpoints for Pi.
 *
 * At the start of every turn, before the model can change anything, the
 * extension writes the checkout's tree into a shadow git repository. When the
 * person navigates `/tree` to a user message, or forks before one, it offers to
 * restore the code to that turn's start — with a preview, and always asking.
 *
 * It never restores silently, never touches `.git`, and never blocks a turn
 * because a snapshot failed. Conversation ownership stays with Pi; this
 * extension owns only the file snapshots and the sidecar map.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  addCheckpoint,
  checkpointDir,
  findCheckpoint,
  previewLines,
  previewRestore,
  readStore,
  restore,
  snapshot,
  writeStore,
  type CheckpointStore,
} from "./snapshot.ts";

type SessionEntryLike = {
  id: string;
  parentId?: string;
  timestamp?: number;
  type?: string;
  message?: { role?: string };
};

function isUserMessage(entry: SessionEntryLike): boolean {
  return entry.type === "message" && entry.message?.role === "user";
}

export default function (pi: ExtensionAPI) {
  let cwd = process.cwd();
  let dir: string | null = null;
  let store: CheckpointStore = { version: 1, checkpoints: [] };

  const init = async (ctx: { cwd: string; sessionManager: { getSessionId(): string } }): Promise<void> => {
    cwd = ctx.cwd;
    dir = checkpointDir(ctx.sessionManager.getSessionId());
    store = await readStore(dir);
  };

  pi.on("session_start", async (_event, ctx) => {
    await init(ctx);
  });

  pi.on("turn_start", async (_event, ctx) => {
    if (!dir) await init(ctx);
    if (!dir) return;
    try {
      const leaf = ctx.sessionManager.getLeafEntry() as SessionEntryLike | undefined;
      const tree = await snapshot(cwd, dir);
      store = addCheckpoint(store, { at: Date.now(), parent: leaf?.id ?? null, tree });
      await writeStore(dir, store);
    } catch {
      // A checkpoint is a courtesy; it must never stop the turn.
    }
  });

  const offerRestore = async (
    target: SessionEntryLike,
    ctx: {
      hasUI: boolean;
      ui: {
        confirm(title: string, message: string): Promise<boolean>;
        notify(message: string, level?: "info" | "warning" | "error"): void;
      };
    },
    signal?: AbortSignal,
  ): Promise<"restored" | "keep" | "skip" | "failed"> => {
    if (!dir || !ctx.hasUI || !isUserMessage(target)) return "skip";
    const parent = target.parentId ?? null;
    const checkpoint = findCheckpoint(store, parent, target.timestamp ?? Date.now());
    if (!checkpoint) return "skip";

    let preview;
    try {
      preview = await previewRestore(cwd, dir, checkpoint.tree, signal);
    } catch {
      return "skip";
    }
    if (preview.total === 0) return "skip"; // code is already at this point

    const files = `${preview.total} file${preview.total === 1 ? "" : "s"} change`;
    const choice = await ctx.ui.confirm(
      "Restore code to before this turn?",
      `${files}:\n\n${previewLines(preview).join("\n")}\n\nKeep current code to move only the conversation.`,
    );
    if (!choice) return "keep";

    try {
      const result = await restore(cwd, dir, checkpoint.tree, signal);
      if (result.skipped.length > 0) {
        ctx.ui.notify(
          `Restored ${result.restored} · ${result.removed} removed · ${result.skipped.length} skipped: ${result.skipped[0]}`,
          "warning",
        );
      } else {
        ctx.ui.notify(`Restored ${result.restored} · ${result.removed} removed`, "info");
      }
      return "restored";
    } catch (error) {
      ctx.ui.notify(`Restore failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      return "failed";
    }
  };

  pi.on("session_before_tree", async (event, ctx) => {
    const target = ctx.sessionManager.getEntry(event.preparation.targetId) as SessionEntryLike | undefined;
    if (!target) return;
    const result = await offerRestore(target, ctx, event.signal);
    if (result === "failed") return { cancel: true };
  });

  pi.on("session_before_fork", async (event, ctx) => {
    if (event.position !== "before") return;
    const target = ctx.sessionManager.getEntry(event.entryId) as SessionEntryLike | undefined;
    if (!target) return;
    const result = await offerRestore(target, ctx);
    if (result === "failed") return { cancel: true };
  });
}
