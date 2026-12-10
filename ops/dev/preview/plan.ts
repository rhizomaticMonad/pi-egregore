/** Live preview of Plan Ledger's framed review and inspector surfaces.
 *
 * Run it in a Rex pane beside the work:
 *   ops/dev/pi -e ops/dev/preview/plan.ts
 *
 * Mounts the real `ReviewPanel` and `InspectorPanel` with a synthetic plan so
 * you can inspect frame colors, phone-width layouts, scrolling, and keyboard/mouse
 * navigation without touching disk or starting a model turn.
 */
import { appendEntry, createDoc, deriveState, parseDoc } from "../../../personal/plan-ledger/ledger.ts";
import { showInspector, notesFrom } from "../../../personal/plan-ledger/inspector.ts";
import { showReviewPanel, type ReviewState } from "../../../personal/plan-ledger/panel.ts";
import type { PlanView } from "../../../personal/plan-ledger/presentation.ts";

const NOW = "2026-12-09T14:00:00.000Z";

function samplePlan() {
	let md = createDoc({
		title: "Build a solar-powered weather station",
		goal: "Design and test a small backyard weather station that logs temperature and light every 5 minutes and shows today's graph in the terminal.",
		doneWhen: [
			"Sensor reader prints valid Celsius and lux readings",
			"Unit tests pass on narrow phone and desktop widths",
		],
		steps: [
			{ title: "Wire temperature & light sensor mock", files: "src/sensors.ts", verify: "npm test" },
			{ title: "Log readings into local SQLite timeline", files: "src/store.ts", verify: "npm test" },
			{ title: "Draw sparkline chart in terminal frame", files: "src/chart.ts", verify: "npm test" },
			{ title: "Test battery sleep timer on low power", files: "src/power.ts", verify: "npm test" },
			{ title: "Package one-command launcher", files: "package.json", verify: "npm run pack:check" },
			{ title: "Write beginner build guide", files: "README.md", verify: "manual review" },
		],
		now: NOW,
	});
	md = appendEntry(md, { kind: "T", author: "implement", verb: "done", refs: ["S1"], body: "**Evidence:** 12 passed in 0.4s", now: NOW }).doc;
	md = appendEntry(md, { kind: "T", author: "implement", verb: "start", refs: ["S2"], body: "Building local store", now: NOW }).doc;
	md = appendEntry(md, { kind: "T", author: "implement", verb: "blocked", refs: ["S4"], body: "Waiting on real LiPo cell measurement", now: NOW }).doc;
	md = appendEntry(md, { kind: "N", author: "user", verb: "review-note", refs: ["S3"], body: "**Review note:** Make sure the sparkline fits 38 columns on Rex mobile.", now: NOW }).doc;
	const parsed = parseDoc(md);
	const view: PlanView = {
		title: parsed.title,
		slug: parsed.meta.slug,
		status: parsed.meta.status,
		state: deriveState(md),
		goal: parsed.goal,
		doneWhen: parsed.doneWhen,
	};
	return { parsed, view };
}

async function openReview(ctx: any): Promise<void> {
	if (ctx.mode !== "tui") return;
	const { view } = samplePlan();
	const state: ReviewState = {
		view,
		handoff: "here",
		model: "anthropic/claude-sonnet-4",
		plannedModel: "anthropic/claude-opus-4",
		notes: [{ stepId: "S3", body: "Keep the sparkline legible on a 38-col phone screen." }],
		selectedStep: "S2",
		issues: [],
		allowFresh: true,
		height: 0,
	};
	const decision = await showReviewPanel(ctx, state);
	if (decision.action !== "cancel") ctx.ui.notify(`Preview decision: ${decision.action} (nothing written)`, "info");
}

async function openInspector(ctx: any): Promise<void> {
	if (ctx.mode !== "tui") return;
	const { parsed, view } = samplePlan();
	await showInspector(ctx, {
		view,
		entries: parsed.entries,
		notes: notesFrom(parsed.entries),
		height: 0,
	});
}

export default function planPreview(pi: any) {
	pi.registerCommand("plan-preview", {
		description: "Open the Plan Ledger review preview (pass 'open' for inspector)",
		handler: async (args: string, ctx: any) => {
			if (args.trim() === "open") await openInspector(ctx);
			else await openReview(ctx);
		},
	});
	pi.on("session_start", (_event: any, ctx: any) => {
		setTimeout(() => { void openReview(ctx); }, 0);
	});
}
