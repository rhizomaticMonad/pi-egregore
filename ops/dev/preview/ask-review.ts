/** Live preview of Ask's Review and ask-back screens from this checkout.
 *
 * Run it in a Rex pane beside the work:
 *   ops/dev/pi -e ops/dev/preview/ask-review.ts
 *
 * It mounts the real `TabbedQuestions` inside the real frame, then drives the
 * sheet into a state through its own input path, so what you see is the screen
 * itself rather than a mock: Review on open, and `/ask-back-preview` for the
 * ask-back editor. Both once drew a blank row between the rail and their own
 * heading; the heading now leads the body, as a question does. No model turn,
 * no tool call, no recorded answers: closing records nothing.
 */
import { TabbedQuestions } from "../../../packages/pi-ask/extensions/ask-user-question/batch-ui.ts";
import { savedAskAppearance } from "../../../packages/pi-ask/extensions/ask-user-question/appearance.ts";
import { frameQuestion, questionTheme, questionViewport } from "../../../packages/pi-ask/extensions/ask-user-question/question-surface.ts";

const SAMPLE = [
	{
		question: "Which release boundary should the handoff keep?",
		label: "Boundary",
		mode: "single-select" as const,
		options: [
			{ label: "Keep the handoff local", value: "local", description: "Nothing leaves this machine." },
			{ label: "Send it to the studio", value: "studio", description: "The remote host does the work." },
		],
	},
	{ question: "What should the release notes emphasize?", label: "Notes", mode: "text" as const, options: [] },
	{
		question: "Does the claim need its supporting grounds?",
		label: "Claim",
		mode: "single-select" as const,
		options: [{ label: "Claim plus grounds", value: "with-grounds" }, { label: "Claim only", value: "claim-only" }],
	},
];

async function open(ctx: any, mode: "review" | "ask"): Promise<void> {
	if (ctx.mode !== "tui") return;
	await ctx.ui.custom((tui: any, theme: any, keybindings: any, done: (value: unknown) => void) => {
		const palette = questionTheme(theme, savedAskAppearance());
		const form: any = new TabbedQuestions(SAMPLE, questionViewport(tui), palette, keybindings, done, ctx.cwd);
		// Reaching the state through the sheet's own keys keeps this a real screen:
		// skipping every question opens Review, and the ask key opens the editor.
		if (mode === "review") for (let index = 0; index < SAMPLE.length; index++) form.handleInput("\x13");
		else form.handleInput("\x1b[47;5u");
		return frameQuestion(form, palette, tui);
	}, { overlay: false });
}

export default function askReviewPreview(pi: any) {
	pi.registerCommand("ask-review-preview", {
		description: "Open Ask's Review screen from this checkout",
		handler: async (_args: string, ctx: any) => { await open(ctx, "review"); },
	});
	pi.registerCommand("ask-back-preview", {
		description: "Open Ask's ask-back editor from this checkout",
		handler: async (_args: string, ctx: any) => { await open(ctx, "ask"); },
	});
	pi.on("session_start", (_event: any, ctx: any) => { setTimeout(() => { void open(ctx, "review"); }, 0); });
}
