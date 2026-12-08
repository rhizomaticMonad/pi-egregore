/** Live preview of the Tasks checklist dock from this checkout.
 *
 * Run it in a Rex pane beside the work:
 *   ops/dev/pi -e ops/dev/preview/tasks.ts
 *
 * It mounts the real Egregore dock (`createDock`) with a sample plan when the
 * session starts; `/tasks-preview` reopens the default plan and
 * `/tasks-preview long` shows a plan taller than the fixed dock. The plan rows
 * are synthetic: no task is created, completed or recorded, no question is
 * posted, and no model turn starts. Resize or split the pane to see the rule
 * this preview exists for — the checklist keeps one height instead of folding
 * to a summary line, so the transcript keeps the rest.
 */
import type { DockSnapshot } from "pi-agent-contracts/dock";
import { createDock } from "../../../extensions/pi-egregore/dock.ts";
import { readEgregoreSettings } from "../../../extensions/pi-egregore/settings-files.ts";
import { DEFAULTS, RunClock, type EgregoreState } from "../../../extensions/pi-egregore/state.ts";

const WIDGET = "pi-tasks:preview";

/** The sample from the Tasks README: a waiting question, finished work, an active task. */
function samplePlan(long: boolean): DockSnapshot {
	const rows: DockSnapshot["rows"] = [
		{ text: "? Which cover photo?", tone: "warning", kind: "question", ref: "preview-q1" },
		{ text: "✓ Gather the photos", tone: "muted", kind: "task" },
		{ text: "◉ Print 4×6 copies · paused", tone: "accent", kind: "task" },
		{ text: "! Order the album · waiting for the shop to reopen", tone: "warning", kind: "task" },
		...(long
			? Array.from({ length: 6 }, (_, i) => ({ text: `○ Later step ${i + 1}`, tone: "text" as const, kind: "task" as const }))
			: [{ text: "○ Mail it", tone: "text" as const, kind: "task" as const }]),
	];
	return {
		version: 1, sessionId: "preview", id: "pi-tasks", title: "Photos for Mom",
		summary: long ? "1 of 10 done" : "1 waiting on you · 1 of 5 done",
		hint: "Alt+A answer",
		rows,
		overview: { revision: "preview", planId: "p1", total: long ? 10 : 5, done: 1, cancelled: 0, blocked: 1,
			activeId: "t3", activeTitle: "Print 4×6 copies" },
	};
}

async function mount(ctx: any, long = false): Promise<void> {
	if (ctx.mode !== "tui") return;
	// The saved appearance and the live host theme, so the preview is the surface the
	// person would get. The plan itself is synthetic.
	const prefs = readEgregoreSettings().prefs;
	const clock = new RunClock();
	const state: EgregoreState = {
		prefs: { ...DEFAULTS, enabled: true, motion: prefs.motion === "off" ? "off" : "work" },
		clock, phase: "idle", tools: new Map(), promptDepth: 0, compacting: false, lastInputAt: 0,
		layout: prefs,
	} as EgregoreState;
	const docks = new Map([["pi-tasks", samplePlan(long)]]);
	const mounted = ctx.ui.setWidget(WIDGET, (tui: any) => createDock(tui, () => ctx, state, docks, () => true, () => Date.now,
		() => ctx.ui.notify("Preview only: no question is posted", "info")), { placement: "aboveEditor" });
	// `setWidget` returns nothing; the widget stays until the session ends or it is replaced.
	void mounted;
}

export default function tasksPreview(pi: any) {
	pi.registerCommand("tasks-preview", {
		description: "Mount the Tasks checklist preview (pass \"long\" for a taller plan)",
		handler: async (args: string, ctx: any) => { await mount(ctx, args.trim() === "long"); },
	});
	pi.on("session_start", (_event: any, ctx: any) => { setTimeout(() => { void mount(ctx); }, 0); });
}
