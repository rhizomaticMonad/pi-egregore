/** Live preview of one transcript tool run through Egregore's activity blocks.
 *
 * Run it in a Rex pane beside the work:
 *   ops/dev/pi -e ops/dev/preview/tool-rail.ts
 *
 * It mounts the real adapter (`ActivityBlocks`) over real `ToolExecutionComponent`s:
 * Pi's own read and Bash rows beside the Tasks card, whose `renderShell: "self"`
 * renderer draws its own place rail exactly as pi-tasks does. The rule this preview
 * exists for is the rail: every row in a run shares one column, so a self-rendering
 * suite tool must not be narrowed and railed a second time by the host. Resize the
 * pane: the rails stay together at every width. The synthetic Edit and Write cards
 * show the other rule here: their content is the call, so they draw open with no
 * disclosure, and the Edit's counts wear /diff's green/red. The calls and the plan are
 * synthetic: nothing is executed, recorded or answered, and no model turn starts.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	ToolExecutionComponent,
	createBashToolDefinition,
	createEditToolDefinition,
	createReadToolDefinition,
	createWriteToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Container } from "@earendil-works/pi-tui";
import { ActivityBlocks } from "../../../extensions/pi-egregore/activity-blocks.ts";
import { activeTranscript } from "../../../extensions/pi-egregore/transcript-presentation.ts";
import { taskResultRows } from "../../../extensions/pi-tasks/transcript.ts";
import { placeWidth, railRows } from "../../../lib/frame.ts";
import { loadEgregorePrefs } from "../../../extensions/pi-egregore/settings-files.ts";

const WIDGET = "pi-egregore:tool-rail-preview";

/** The two Tasks calls beside a native tool call: the run the rail fix was found in. */
const plan = {
	revision: "preview",
	tasks: [
		{ id: "t1", title: "Replace the retry loop", status: "done", reason: "", note: "", dependsOn: [], phase: "" },
		{ id: "t2", title: "Verify source, nadir", status: "active", reason: "", note: "", dependsOn: [], phase: "" },
		{ id: "t3", title: "Checkpoint the energy", status: "pending", reason: "", note: "", dependsOn: [], phase: "" },
	],
};
const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], isError: false });
/** The edit's own unified patch, as the tool reports it: two lines changed, one added. */
/** The edit's own `details.diff` grammar, as Pi reports it: a gutter prefix, the line
 * number, then the content. The numbers are not decoration — the diff grammar keys its
 * colours off them, so a sample without them draws every line as context (grey). */
const EDIT_DIFF = [
	" 33 // does.",
	"-34 // Click a collapsed row to expand it into a framed card.",
	"+34 // Editing and writing draw open: the diff is the call.",
	"+35 // Nothing behind a click needs finding.",
	" 35 const body: string[] = [];",
].join("\n");
const tasks = (op: string, id: string, status: string) => ({ op, id, changes: { status } });

/** pi-tasks' own tool definition shape: the result renderer narrows and rails itself. */
const tasksDefinition = (theme: () => any) => ({
	name: "tasks", label: "Plan", renderShell: "self",
	renderCall: () => ({ invalidate() {}, render: () => [] }),
	renderResult: (result: any, options: any) => ({ invalidate() {}, render: (width: number) => {
		// pi-tasks' renderResult verbatim: narrow to the place, then rail its own rows.
		const box = width;
		return railRows(taskResultRows(result.details, result.details.args ?? options.args ?? {}, theme(), placeWidth(box)), box);
	} }),
});

async function mount(ctx: ExtensionContext): Promise<void> {
	if (ctx.mode !== "tui") return;
	const prefs = await loadEgregorePrefs();
	ctx.ui.setWidget(WIDGET, (tui: any) => {
		const root = new Container(), theme = () => ctx.ui.theme;
		const blocks = new ActivityBlocks(theme, () => tui.requestRender(), () => activeTranscript(prefs).tools.identity, () => activeTranscript(prefs));
		let id = 0;
		const add = (name: string, args: unknown, definition: unknown, details: unknown) => {
			const node = new ToolExecutionComponent(name, `preview-${++id}`, args as any, { showImages: false } as any, definition as any, tui, ctx.cwd);
			node.updateResult(details as any);
			root.addChild(node);
		};
		// Pi's own rows keep Egregore's rail; the Tasks card must land on the same column.
		add("read", { path: `${ctx.cwd}/README.md` }, createReadToolDefinition(ctx.cwd), text("Read 120 lines"));
		const card = tasksDefinition(theme);
		for (const [id, status] of [["t1", "done"], ["t2", "active"]] as const) {
			const args = tasks("update", id, status);
			add("tasks", args, card, { ...text("{}"), details: { plan, title: "Checkpoint the energy", args } });
		}
		add("bash", { command: "cargo fmt" }, createBashToolDefinition(ctx.cwd), text("Formatted 24 files"));
		// Edit and Write draw open: what they changed is the call, not a detail behind a click.
		add("edit", { path: `${ctx.cwd}/extensions/pi-egregore/activity-blocks.ts`, edits: [{ oldText: "collapsed", newText: "open" }] },
			createEditToolDefinition(ctx.cwd), { ...text("Applied exact edit"), details: { diff: EDIT_DIFF } });
		add("write", { path: `${ctx.cwd}/notes/example.ts`, content: "export const still = true;\nexport const open = true;\n" },
			createWriteToolDefinition(ctx.cwd), text("Wrote 2 lines"));
		blocks.sync(root);
		return { invalidate() {}, render(width: number) {
			if (width <= 0) return [];
			blocks.sync(root);
			return root.render(width);
		} };
	}, { placement: "aboveEditor" });
}

export default function toolRailPreview(pi: any) {
	pi.registerCommand("tool-rail-preview", {
		description: "Mount the transcript tool-run preview (one shared rail beside a Tasks card)",
		handler: async (_args: string, ctx: ExtensionContext) => { await mount(ctx); },
	});
	pi.on("session_start", (_event: unknown, ctx: ExtensionContext) => { setTimeout(() => { void mount(ctx); }, 0); });
}
