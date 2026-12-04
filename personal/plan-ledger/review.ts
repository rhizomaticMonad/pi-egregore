/**
 * The approval screen.
 *
 * The choice that matters is not only "may I write?" but "with how much context,
 * and on which model?". Both are recorded in the ledger before anything executes.
 *
 * In the terminal this is one framed panel (panel.ts): handoff and model are
 * fields inside it, not a chain of dialogs. Outside the terminal UI the same
 * decision is asked with pi's native dialogs, which know how to talk to RPC and
 * print hosts.
 */

import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Model } from "@earendil-works/pi-ai";
import { appendEntry, deriveState, parseDoc, setMeta } from "./ledger.ts";
import { formatValidation, validatePlan } from "./validate.ts";
import { EXECUTION_CONTEXT_TYPE, executionPrompt } from "./prompt.ts";
import { modelLabel, parseModelSpec, resolveModel } from "./model.ts";
import { STATE_ENTRY, type PlanSessionState } from "./state.ts";
import type { PlanRuntime } from "./runtime.ts";
import { askChoice, askConfirm, askText, canFrame, nextHandoff, showReviewPanel, type Handoff, type ReviewNote, type ReviewState, type UiHost } from "./panel.ts";
import type { PlanView } from "./presentation.ts";

export type { Handoff } from "./panel.ts";
export type ReviewContext = ExtensionContext & Partial<Pick<ExtensionCommandContext, "newSession">>;

const KEEP_CURRENT = "Keep the current model";
const OTHER_MODEL = "Other model… (provider/model[:thinking])";

function viewOf(md: string, fallbackSlug: string): PlanView {
	const parsed = parseDoc(md);
	const validation = validatePlan(md);
	return {
		title: parsed.title || fallbackSlug || "Plan",
		slug: parsed.meta.slug || fallbackSlug || "plan",
		status: parsed.meta.status,
		state: deriveState(md),
		goal: parsed.goal,
		doneWhen: parsed.doneWhen,
		errorCount: validation.issues.filter((issue) => issue.level === "error").length,
		warningCount: validation.issues.filter((issue) => issue.level === "warning").length,
	};
}

function blockingIssues(md: string): string[] {
	return validatePlan(md)
		.issues.filter((issue) => issue.level === "error")
		.map((issue) => issue.message);
}

function hostOf(ctx: ReviewContext): UiHost {
	return ctx as unknown as UiHost;
}

export async function runReview(
	pi: ExtensionAPI,
	ctx: ReviewContext,
	runtime: PlanRuntime,
	options: { allowFresh: boolean } = { allowFresh: true },
): Promise<void> {
	if (!ctx.hasUI) {
		ctx.ui.notify("Plan review needs interactive UI. Use /plan status to inspect the ledger.", "warning");
		return;
	}
	if (!canFrame(ctx)) {
		await runNativeReview(pi, ctx, runtime, options);
		return;
	}

	const allowFresh = options.allowFresh && !!ctx.newSession;
	let md = await runtime.requireDoc();
	let state: ReviewState = {
		view: viewOf(md, runtime.state().slug),
		handoff: "here",
		model: runtime.state().implementModel ?? undefined,
		plannedModel: runtime.state().planModel ?? undefined,
		notes: [],
		selectedStep: deriveState(md).steps[0]?.step.id ?? "",
		issues: blockingIssues(md),
		height: 0,
		allowFresh,
	};

	for (;;) {
		const decision = await (async () => {
			runtime.interaction?.(true);
			try {
				return await showReviewPanel(hostOf(ctx), state);
			} finally {
				runtime.interaction?.(false);
			}
		})();
		switch (decision.action) {
			case "cancel":
				return;
			case "approve": {
				if (state.issues.length > 0) continue;
				await approvePlan(pi, ctx, runtime, decision.handoff, decision.model ?? null, state.notes);
				return;
			}
			case "model": {
				const picked = await pickImplementModel(ctx, runtime, state);
				if (picked !== undefined) state = { ...state, model: picked ?? undefined };
				continue;
			}
			case "note": {
				const body = await askText(hostOf(ctx), `Review note on ${decision.stepId}`, "", "what should change?");
				if (body?.trim()) state = { ...state, notes: [...state.notes, { stepId: decision.stepId, body: body.trim() }] };
				continue;
			}
			case "edit": {
				md = await editPlan(ctx, runtime, md);
				state = { ...state, view: viewOf(md, runtime.state().slug), issues: blockingIssues(md) };
				continue;
			}
			case "refine":
				await refine(pi, ctx, runtime, md);
				return;
			case "abandon": {
				const sure = await askConfirm(hostOf(ctx), "Abandon this plan?", "It stays on disk, marked abandoned. Execution will not start.");
				if (!sure) continue;
				await abandon(runtime, md);
				runtime.exitPlanMode(ctx);
				ctx.ui.notify(`Plan ${state.view.slug} abandoned.`, "info");
				return;
			}
		}
	}
}

/** Non-TUI hosts keep pi's native dialogs: RPC and print have no terminal to draw. */
async function runNativeReview(
	pi: ExtensionAPI,
	ctx: ReviewContext,
	runtime: PlanRuntime,
	options: { allowFresh: boolean },
): Promise<void> {
	for (;;) {
		const md = await runtime.requireDoc();
		const view = viewOf(md, runtime.state().slug);
		const issues = blockingIssues(md);
		const header = [
			`${view.title}`,
			`${view.slug} · ${view.state.steps.filter((step) => step.status === "done").length}/${view.state.steps.length} verified`,
			issues.length > 0 ? `${issues.length} blocking issue(s): ${issues[0]}` : "",
		]
			.filter(Boolean)
			.join("\n");

		const choices = [
			"Approve · execute here (keep planning context)",
			"Approve · compact the transcript, then execute here",
			...(options.allowFresh && ctx.newSession ? ["Approve · execute in a fresh session"] : []),
			"Edit the plan in $EDITOR",
			"Refine with notes",
			"Keep planning (no execution)",
		];
		const choice = await ctx.ui.select(header, choices);
		if (!choice || choice.startsWith("Keep planning")) return;
		if (choice.startsWith("Edit")) {
			await editPlan(ctx, runtime, md);
			continue;
		}
		if (choice.startsWith("Refine")) {
			await refine(pi, ctx, runtime, md);
			return;
		}
		if (issues.length > 0) {
			ctx.ui.notify(`Cannot approve:\n${formatValidation(validatePlan(md))}`, "error");
			continue;
		}
		const handoff: Handoff = choice.includes("fresh") ? "fresh" : choice.includes("compact") ? "compact" : "here";
		const spec = await pickImplementModel(ctx, runtime, undefined);
		await approvePlan(pi, ctx, runtime, handoff, spec ?? null, []);
		return;
	}
}

/** Returns the chosen spec, `null` for "keep current", or `undefined` when the user backed out. */
async function pickImplementModel(
	ctx: ReviewContext,
	runtime: PlanRuntime,
	state: ReviewState | undefined,
): Promise<string | null | undefined> {
	const session = runtime.state();
	const current = modelLabel(ctx.model);
	const planned = session.planModel ?? session.implementModel ?? undefined;
	const candidates = [...new Set([state?.model, session.implementModel, session.planModel, current].filter((value): value is string => !!value))];
	const options = [
		...candidates.map((label) => ({
			label,
			marker: label === (state?.model ?? session.implementModel) ? ("current" as const) : label === planned ? ("recommended" as const) : ("none" as const),
			note: label === current ? "session model" : undefined,
		})),
		{ label: KEEP_CURRENT, marker: "none" as const },
		{ label: OTHER_MODEL, marker: "none" as const },
	];
	const choice = await askChoice(hostOf(ctx), "Execute the plan with which model?", options);
	if (!choice) return undefined;
	if (choice === KEEP_CURRENT) return null;
	if (choice === OTHER_MODEL) {
		const typed = await askText(hostOf(ctx), "Model", "", `provider/model[:thinking] — current: ${current}`);
		if (!typed?.trim()) return undefined;
		if (!parseModelSpec(typed)) {
			ctx.ui.notify(`Not a valid model spec: ${typed}`, "error");
			return undefined;
		}
		return typed.trim();
	}
	return choice;
}

async function editPlan(ctx: ReviewContext, runtime: PlanRuntime, md: string): Promise<string> {
	const edited = await ctx.ui.editor("Edit plan", md);
	if (edited === undefined || edited === md) return md;
	let next = edited;
	try {
		next = appendEntry(edited, {
			kind: "U",
			author: "user",
			verb: "edit",
			body: `User edited the plan (${md.length} → ${edited.length} chars).`,
			now: runtime.now(),
		}).doc;
	} catch {
		ctx.ui.notify("Edited plan has no ledger section; saved as-is.", "warning");
	}
	await runtime.writeDoc(next);
	ctx.ui.notify("Plan saved.", "info");
	return next;
}

async function refine(pi: ExtensionAPI, ctx: ReviewContext, runtime: PlanRuntime, md: string): Promise<void> {
	const notes = await ctx.ui.editor("Notes for the planner", "");
	if (!notes?.trim()) return;
	await runtime.mutateDoc((current) => {
		const next = appendEntry(current, { kind: "U", author: "user", verb: "refine", body: notes.trim(), now: runtime.now() });
		return { doc: next.doc, value: next.entry };
	});
	const state = runtime.state();
	runtime.setState({ ...state, status: "draft", enabled: true });
	await runtime.enterPlanMode(ctx);
	pi.sendUserMessage(`Refine the plan using these notes. Append what you learn, then call plan_propose again.\n\n${notes.trim()}`);
}

async function abandon(runtime: PlanRuntime, md: string): Promise<void> {
	await runtime.mutateDoc((current) => {
		let next = appendEntry(current, { kind: "P", author: "user", verb: "abandoned", body: "Plan abandoned; nothing executes.", now: runtime.now() });
		next = { ...next, doc: setMeta(next.doc, { status: "abandoned" }) };
		return { doc: next.doc, value: next.entry };
	});
	const state = runtime.state();
	runtime.setState({ ...state, status: "abandoned", enabled: false });
	await runtime.save();
}

/**
 * Approve a plan and start execution. Exported for headless use (`--plan-approve`),
 * which picks the implement role and the "here" handoff without a review screen.
 */
export async function approvePlan(
	pi: ExtensionAPI,
	ctx: ReviewContext,
	runtime: PlanRuntime,
	handoff: Handoff,
	spec: string | null,
	notes: ReviewNote[] = [],
): Promise<void> {
	const now = runtime.now();
	const state = runtime.state();
	const chosen = spec ?? state.implementModel ?? modelLabel(ctx.model);

	const { doc: next } = await runtime.mutateDoc((current) => {
		let doc = setMeta(current, { status: "approved", approved: now });
		for (const note of notes) {
			doc = appendEntry(doc, {
				kind: "N",
				author: "user",
				verb: "review-note",
				refs: [note.stepId],
				body: `**Review note:** ${note.body}`,
				now,
			}).doc;
		}
		doc = appendEntry(doc, {
			kind: "P",
			author: "user",
			verb: "approved",
			body: `Implement with \`${chosen || "current model"}\` · handoff: ${handoff}.`,
			now,
		}).doc;
		return { doc, value: doc };
	});

	const updated: PlanSessionState = {
		...state,
		status: "approved",
		enabled: false,
		implementModel: chosen ?? state.implementModel,
		approvedEntries: parseDoc(next).entries.length,
		tasksHandoff: true,
	};
	runtime.setState(updated);
	await runtime.save();
	runtime.exitPlanMode(ctx);

	if (chosen) {
		const applied = await runtime.applyModel(ctx, chosen, "implement");
		if (!applied.ok && applied.error) ctx.ui.notify(applied.error, "error");
	}

	if (!pi.getSessionName() && parseDoc(next).title) pi.setSessionName(parseDoc(next).title);

	const exec = executionPrompt(updated.path, next, { keepContext: handoff === "here", notes });
	const deliver = (): void => {
		pi.sendMessage({ customType: EXECUTION_CONTEXT_TYPE, content: exec, display: true }, { triggerTurn: true });
	};

	if (handoff === "fresh") {
		const runFresh = ctx.newSession;
		if (!runFresh) {
			ctx.ui.notify("Fresh-session handoff needs a command context: run /plan review.", "warning");
			return;
		}
		const parentSession = ctx.sessionManager.getSessionFile?.() ?? undefined;
		const model = chosen ? resolveModel(ctx.modelRegistry, chosen) : null;
		await runFresh({
			parentSession,
			withSession: async (replacementCtx) => {
				pi.appendEntry(STATE_ENTRY, updated);
				if (model) await pi.setModel(model);
				try {
					pi.sendUserMessage(exec);
				} catch {
					replacementCtx.ui.setEditorText(exec);
					replacementCtx.ui.notify("Plan ready — press Enter to execute.", "info");
				}
			},
		});
		return;
	}

	if (handoff === "compact") {
		// AgentSession.compact() aborts the current run and clears queued messages
		// before summarizing. Deliver from onComplete — never before — or the
		// approval silently ends the session with nothing running.
		ctx.compact({
			customInstructions: "Preserve the approved plan, its decisions, and open risks.",
			onComplete: () => deliver(),
			onError: (error) => {
				ctx.ui.notify(`Compaction failed (${error.message}); executing without it.`, "warning");
				deliver();
			},
		});
		return;
	}

	deliver();
}
