/** Live preview of Recall's echo from this checkout.
 *
 * Run it in a Rex pane beside the work:
 *   ops/dev/pi -e ops/dev/preview/recall.ts
 *
 * It runs the sequence `restore` now runs, against the real Composer and the real
 * band: the prompt is set in the editor in this tick, and only then does
 * `startGhost` draw its crossing above it. The order is the whole change — the
 * band used to sit between the key and the words, which made `Shift+Escape`
 * slower than the `/tree` move it replaces. Watch the editor: the words are
 * already there when the band appears, and the band leaving takes nothing back.
 * `/recall-preview` replays it, including the second abort that takes the band
 * from the first.
 *
 * The key itself is live in this pane, because `ops/dev/pi` loads the personal
 * package: open a session that has a turn (this checkout's own sessions are
 * enough), press `Shift+Escape`, and the last message comes back the same instant
 * the branch moves. The sample prompt here is fabricated, as `ask-preview`'s
 * questions are: nothing is executed, sent, recorded or written, no preference is
 * read for it, and no model turn starts.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { GHOST_MAX_DRAFT_LINES, composerRows, startGhost, type GhostController, type GhostHost } from "../../../personal/recall/ghost.ts";

/** Long enough to be cut by the band, one line, so the crossing is readable. */
const PROMPT = "the ghost band echoes the arrival, it never stands in front of the words";

let band: GhostController | undefined;

async function replay(ctx: {
	mode: string;
	ui: { getEditorText(): string; setEditorText(text: string): void };
}): Promise<void> {
	if (ctx.mode !== "tui") return;
	// A second replay takes the band from the first; the words were never its to hold.
	band?.dismiss();
	band = undefined;
	const draft = ctx.ui.getEditorText();
	// The words land now, in the same tick as the branch move `restore` makes.
	ctx.ui.setEditorText([PROMPT, draft].filter((text) => text.trim()).join("\n\n"));
	// What is left is the echo of that arrival, with nothing riding on it.
	if (composerRows(draft) - 2 > GHOST_MAX_DRAFT_LINES) return;
	band = startGhost(ctx.ui as unknown as GhostHost, draft, PROMPT);
}

export default function recallPreview(pi: ExtensionAPI) {
	pi.registerCommand("recall-preview", {
		description: "Replay Recall's echo: the words land, then the band",
		handler: async (_args, ctx) => { await replay(ctx as never); },
	});
	// A pane opened for the preview should already show it; `/recall-preview` replays it.
	pi.on("session_start", (_event, ctx) => {
		setTimeout(() => {
			void replay(ctx as never);
			ctx.ui?.notify?.("Preview: /recall-preview replays the echo · Shift+Escape is the real key", "info");
		}, 0);
	});
}
