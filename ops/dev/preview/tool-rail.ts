/** Live preview of one transcript tool run through Egregore's activity blocks.
 *
 * Run it in a Rex pane beside the work:
 *   ops/dev/pi -e ops/dev/preview/tool-rail.ts
 *
 * It mounts the real adapter (`ActivityBlocks`) over real `ToolExecutionComponent`s:
 * Pi's own read, Bash, Edit and Write rows beside the Tasks cards, whose
 * `renderShell: "self"` renderer draws its own place rail exactly as pi-tasks does.
 * The rules this preview exists for: every row in a run shares one column, so a
 * self-rendering suite tool must not be narrowed and railed a second time by the host in
 * either state; a refused call must name the next call in its row and show the whole
 * report in its card; and Edit and Write sit collapsed on the same rail (`+n −n` in
 * `/diff`'s green/red on Edit, input line count on Write) and expand on click or Ctrl+O.
 * Click any row to expand or collapse it; resize the pane and the rails stay together at
 * every width. The calls and the plan are synthetic: nothing is executed, recorded or
 * answered, and no model turn starts.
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
import { taskFailureRows, taskResultRows } from "../../../extensions/pi-tasks/transcript.ts";
import { placeWidth, railRows } from "../../../lib/frame.ts";
import { readEgregoreSettings } from "../../../extensions/pi-egregore/settings-files.ts";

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
/** The edit's own `details.diff` grammar, as Pi reports it: a gutter prefix, the line
 * number, then the content. The numbers are not decoration — the diff grammar keys its
 * colours off them, so a sample without them draws every line as context (grey). */
const EDIT_DIFF = [
	" 33 // does.",
	"-34 // Edit and Write were pinned open with no collapse.",
	"+34 // Edit and Write collapse to one rail row like every other tool.",
	"+35 // Click the row or press Ctrl+O to inspect the diff or source.",
	" 35 const body: string[] = [];",
].join("\n");
const tasks = (op: string, id: string, status: string) => ({ op, id, status });

/** pi-tasks' own tool definition shape: the result renderer narrows and rails itself. */
const tasksDefinition = (theme: () => any) => ({
	name: "tasks", label: "Plan", renderShell: "self",
	renderCall: () => ({ invalidate() {}, render: () => [] }),
	renderResult: (result: any, options: any) => ({ invalidate() {}, render: (width: number) => {
		// pi-tasks' renderResult verbatim: narrow to the place, then rail its own rows.
		const box = width;
		if (!result.details?.plan) {
			const message = (result.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
			return railRows(taskFailureRows(message, options.expanded, theme(), placeWidth(box)), box);
		}
		return railRows(taskResultRows(result.details, result.details.args ?? options.args ?? {}, theme(), placeWidth(box)), box);
	} }),
});

async function mount(ctx: ExtensionContext): Promise<void> {
	if (ctx.mode !== "tui") return;
	const prefs = readEgregoreSettings().prefs;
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
		// Two refusals of the class this preview exists for: a call the schema accepted while the
		// tool ignored the argument, and one that names no task. Both are pi-tasks' own words.
		add("tasks", { op: "update", id: "t3", statuss: "done" }, card, {
			content: [{ type: "text" as const, text: "update does not take statuss. Send title, status, phase, doneWhen, dependsOn, reason, blockerOwner, unblockWhen, note, evidence beside id." }],
			isError: true,
		});
		add("tasks", { op: "update", status: "done" }, card, {
			content: [{ type: "text" as const, text: "update needs the task id. Open: t2 Verify source, nadir, t3 Checkpoint the energy" }],
			isError: true,
		});
		add("bash", { command: "cargo fmt" }, createBashToolDefinition(ctx.cwd), text("Formatted 24 files"));
		// Edit and Write collapse to the same rail: Edit carries +n −n, Write carries its line count.
		add("edit", { path: `${ctx.cwd}/extensions/pi-egregore/activity-blocks.ts`, edits: [{ oldText: "open", newText: "collapsed" }] },
			createEditToolDefinition(ctx.cwd), { ...text("Applied exact edit"), details: { diff: EDIT_DIFF } });
		add("write", { path: `${ctx.cwd}/notes/example.ts`, content: "export const still = true;\nexport const collapsed = true;\n" },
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
