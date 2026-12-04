import { copyToClipboard, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Copy the current session's ID, so it can be pasted into `pi --resume` or a bug report. */
export default function sessionId(pi: ExtensionAPI) {
  pi.registerCommand("sid", {
    description: "Copy this session's ID to the clipboard",
    handler: async (_args, ctx) => {
      const id = ctx.sessionManager.getSessionId();
      try {
        await copyToClipboard(id);
      } catch (error) {
        // A headless or container host may have no clipboard at all; the ID still has to be usable.
        const reason = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Session ID: ${id} (clipboard unavailable: ${reason})`, "warning");
        return;
      }
      ctx.ui.notify(`Session ID copied: ${id}`, "info");
    },
  });
}
