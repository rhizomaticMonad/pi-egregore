/** Live preview of the Ask answer sheet from this checkout.
 *
 * Run it in a Rex pane beside the work:
 *   ops/dev/pi -e ops/dev/preview/ask.ts
 *
 * It mounts the real TabbedQuestions + frameQuestion surface with sample
 * questions when the session starts, and /ask-preview opens it again. No
 * model turn, no tool call, no recorded answers: this is the screen itself,
 * so a person can type into a change before it ships.
 */
import { TabbedQuestions } from "../../../packages/pi-ask/extensions/ask-user-question/batch-ui.ts";
import { savedAskAppearance } from "../../../packages/pi-ask/extensions/ask-user-question/appearance.ts";
import { frameQuestion, questionTheme, questionViewport } from "../../../packages/pi-ask/extensions/ask-user-question/question-surface.ts";
import { waitingQuestions } from "../../../packages/pi-ask/extensions/ask-user-question/standalone-ui.ts";

/**
 * The reported shapes: a long question with its grounds (the phone sheet and the
 * fair-share question window), a free answer, and a short choice with tabs.
 */
const SAMPLE = [
	{
		question: "Does the claim as stated need the supporting grounds?",
		label: "Claim",
		mode: "single-select" as const,
		details: "A reviewer asked whether the stated claim as written can stand without the supporting grounds attached to it. The claim bounds what this release may do; the grounds record why that boundary is the right one, and the reviewer read both before answering. Two constraints follow from that: any answer here changes a boundary downstream work already treats as settled, and the reasoning trail is what makes that boundary auditable later.",
		options: [
			{ label: "Claim plus grounds", value: "with-grounds", description: "Keep the boundary and the reasoning that produced it.", tradeoff: "A page the release notes have to carry and keep current." },
			{ label: "Claim only", value: "claim-only", description: "Carry the boundary on its own." },
			{ label: "Claim plus the next question it opens", value: "with-next", description: "Carry the boundary and the question it makes askable." },
		],
		call: {
			option: "Claim plus grounds",
			why: "The claim bounds what this release may do, and only the grounds say why that boundary is the right one.",
			buys: "A boundary anyone can audit later without reopening this conversation.",
			reversible: true,
			confidence: "high" as const,
			revisit: "Flip to claim only once the reasoning lives somewhere a reviewer already reads.",
		},
	},
	{ question: "What should I look for?", label: "Target", mode: "text" as const, options: [] },
	{
		question: "Which release boundary?", label: "Boundary", mode: "single-select" as const,
		options: [
			{ label: "Keep the handoff local", value: "local", description: "Nothing leaves this machine." },
			{ label: "Send it to the studio", value: "studio", description: "The remote host does the work." },
		],
	},
];

async function open(ctx: any): Promise<void> {
	if (ctx.mode !== "tui") return;
	await ctx.ui.custom((tui: any, theme: any, keybindings: any, done: (value: unknown) => void) => {
		// The saved Ask density/appearance and the live host theme, so the preview
		// is the surface the person would get, not a restyled approximation.
		const palette = questionTheme(theme, savedAskAppearance());
		const form = new TabbedQuestions(SAMPLE, questionViewport(tui), palette, keybindings, done, ctx.cwd, undefined, false, {});
		return frameQuestion(form, palette, tui);
		// The same blocked report the real sheet sends, so the pane shows what Rex shows.
	}, { overlay: false, blocked: waitingQuestions(SAMPLE.length) });
}

export default function askPreview(pi: any) {
	pi.registerCommand("ask-preview", {
		description: "Open the Ask answer sheet preview",
		handler: async (_args: string, ctx: any) => { await open(ctx); },
	});
	// A pane opened for the preview should already show the preview; `/ask-preview`
	// reopens it after a close. Deferring one turn lets the interactive UI mount.
	pi.on("session_start", (_event: any, ctx: any) => { setTimeout(() => { void open(ctx); }, 0); });
}
