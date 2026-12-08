/** Live preview of /questions — the inbox, the summary and the answer sheet — from this checkout.
 *
 * Run it in a Rex pane beside the work:
 *   ops/dev/pi -e ops/dev/preview/ask-posted.ts
 *
 * It mounts the real `postedInboxUI` first, exactly what `/questions` opens, so the
 * first thing on screen is the surface that used to float as a gray overlay over the
 * transcript: it should now sit in the composer's place, on the terminal's own
 * background, with the draft you had typed waiting underneath it. Choosing a question
 * opens the real sheet on that question; collapsing it returns to the summary with
 * every draft intact. Answers go nowhere: the promise resolves to this preview and is
 * discarded, so no model turn runs and no record is written. `/ask-posted-preview`
 * reopens the inbox after a close.
 */
import { postedInboxUI, postedSheetUI } from "../../../packages/pi-ask/extensions/ask-user-question/posted-ui.ts";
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
  const chosen = await postedInboxUI(ctx, () => book.questions, () => undefined, () => {});
  const start = Math.max(0, book.questions.findIndex(question => question.id === chosen));
  await postedSheetUI(ctx, sheet, () => true, () => {}, start, true);
}

export default function askPostedPreview(pi: any) {
  pi.registerCommand("ask-posted-preview", {
    description: "Open the /questions inbox, summary and answer-sheet preview",
    handler: async (_args: string, ctx: any) => { await open(ctx); },
  });
  pi.on("session_start", (_event: any, ctx: any) => { setTimeout(() => { void open(ctx); }, 0); });
}
