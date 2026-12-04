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

/** The reported shape: one free answer, one choice, two tabs. */
const SAMPLE = [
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
	}, { overlay: false });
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
