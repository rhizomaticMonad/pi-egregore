/** Live preview of answered Ask rows in the transcript from this checkout.
 *
 * Run it in a Rex pane beside the work:
 *   ops/dev/pi -e ops/dev/preview/ask-history.ts
 *
 * It mounts the real `ActivityBlocks` adapter over real `ToolExecutionComponent`s:
 * Pi's own Read and Bash rows around the rows pi-ask draws for a finished `consult`.
 * Two rules this preview exists for are visible at a glance — every row shares one
 * rail column, and `✓` marks an option you picked, so a written answer carries no
 * check at all. Resize the pane: the rails stay together and the answers keep their
 * columns at every width. The questions and answers are synthetic: nothing is asked,
 * recorded or answered, and no model turn starts.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ToolExecutionComponent, createBashToolDefinition, createReadToolDefinition } from "@earendil-works/pi-coding-agent";
import { Container } from "@earendil-works/pi-tui";
import { ActivityBlocks } from "../../../extensions/pi-egregore/activity-blocks.ts";
import { activeTranscript } from "../../../extensions/pi-egregore/transcript-presentation.ts";
import { questionResult } from "../../../packages/pi-ask/extensions/ask-user-question/question-history.ts";
import { readEgregoreSettings } from "../../../extensions/pi-egregore/settings-files.ts";

const WIDGET = "pi-ask:ask-history-preview";

/** Three answer shapes: a picked option with a note, a written answer, and a skip. */
const questions = [
	{ question: "Should a fold you make stick?", mode: "single-select" },
	{ question: "Which cut-off is actually biting, and roughly how bad does the layout get when a long question meets a phone-width pane?", mode: "text" },
	{ question: "How much freedom should the layout give?", mode: "single-select" },
];
const details = {
	questions,
	status: "answered",
	skippedQuestionIndexes: [2],
	answers: [
		{ questionIndex: 0, answer: { type: "option", label: "Persist it in terminal.json" }, note: "auto-fold must not override a fold you made" },
		{ questionIndex: 1, answer: "The day frame is missing entirely and just in general. I would like to see all frames, or to have the ability to see all frames, without having that taken away unless I am deliberately collapsing things." },
	],
};
const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], isError: false });

/** pi-ask's own tool definition shape: the result renderer narrows and rails itself. */
const askDefinition = () => ({
	name: "consult", label: "Consult", renderShell: "self",
	renderCall: () => ({ invalidate() {}, render: () => [] }),
	renderResult: (result: any, options: any, theme: any, context: any) => questionResult(result, options, theme, context),
});

async function mount(ctx: ExtensionContext): Promise<void> {
	if (ctx.mode !== "tui") return;
	const prefs = readEgregoreSettings().prefs;
	ctx.ui.setWidget(WIDGET, (tui: any) => {
		const root = new Container(), theme = () => ctx.ui.theme;
		const blocks = new ActivityBlocks(theme, () => tui.requestRender(), () => activeTranscript(prefs).tools.identity, () => activeTranscript(prefs));
		let id = 0;
		const add = (name: string, args: unknown, definition: unknown, result: unknown) => {
			const node = new ToolExecutionComponent(name, `preview-${++id}`, args as any, { showImages: false } as any, definition as any, tui, ctx.cwd);
			node.updateResult(result as any);
			root.addChild(node);
		};
		add("read", { path: `${ctx.cwd}/README.md` }, createReadToolDefinition(ctx.cwd), text("Read 120 lines"));
		add("consult", { questions }, askDefinition(), { ...text("{}"), details });
		add("bash", { command: "cargo fmt" }, createBashToolDefinition(ctx.cwd), text("Formatted 24 files"));
		blocks.sync(root);
		return { invalidate() {}, render(width: number) {
			if (width <= 0) return [];
			blocks.sync(root);
			return root.render(width);
		} };
	}, { placement: "aboveEditor" });
}

export default function askHistoryPreview(pi: any) {
	pi.registerCommand("ask-history-preview", {
		description: "Mount answered Ask rows in the transcript beside native tool rows",
		handler: async (_args: string, ctx: ExtensionContext) => { await mount(ctx); },
	});
	pi.on("session_start", (_event: unknown, ctx: ExtensionContext) => { setTimeout(() => { void mount(ctx); }, 0); });
}
