/** Live preview of the posted-question summary and sheet from this checkout.
 *
 * Run it in a Rex pane beside the work:
 *   ops/dev/pi -e ops/dev/preview/ask-posted.ts
 *
 * The automatic offer now starts on the full-width summary. This module mounts the
 * real postedSheetUI with that same startCollapsed path, so `Enter` opens the sheet
 * and `Collapse` returns to the summary with drafts intact. Answers go nowhere: the
 * promise resolves to this preview and is discarded, so no model turn runs and no
 * record is written. `/ask-posted-preview` reopens it after a close.
 */
import { postedSheetUI } from "../../../packages/pi-ask/extensions/ask-user-question/posted-ui.ts";
import { emptyPostedBook, postQuestion } from "../../../packages/pi-ask/extensions/ask-user-question/posted-state.ts";

const blocking = { question: "Keep the release handoff local, or send it to the studio?",
  details: "The last response proposed a local handoff and a remote run. Either can ship; the choice changes where the record lives.",
  options: [
    { label: "Keep it local", value: "local", description: "Nothing leaves this machine.", tradeoff: "The studio cannot reproduce the run from its own machines." },
    { label: "Send it to the studio", value: "studio", description: "The remote host does the work.", tradeoff: "A local copy is no longer the source of truth." },
  ],
  call: { option: "Keep it local", why: "The handoff is the boundary this release is about.", buys: "A record the local machine can audit later.", reversible: true, confidence: "high" as const, revisit: "the studio needs to reproduce the run" },
  urgency: "blocking" as const, why: "The release boundary belongs to you.",
  boundary: "Publishing waits. Local checks and notes can continue." };
const deferred = { question: "What should the release notes emphasize?",
  urgency: "deferred" as const, why: "The wording follows from the boundary you choose.",
  boundary: "Only the release notes wait.", details: "This stays in the dock until the notes are due." };

const book = postQuestion(postQuestion(emptyPostedBook(), blocking), deferred);
const sheet = book.questions.map(question => ({ question, links: () => [] }));

async function open(ctx: any): Promise<void> {
  if (ctx.mode !== "tui") return;
  await postedSheetUI(ctx, sheet, () => true, () => {}, 0, true);
}

export default function askPostedPreview(pi: any) {
  pi.registerCommand("ask-posted-preview", {
    description: "Open the posted-question summary and sheet preview",
    handler: async (_args: string, ctx: any) => { await open(ctx); },
  });
  pi.on("session_start", (_event: any, ctx: any) => { setTimeout(() => { void open(ctx); }, 0); });
}
