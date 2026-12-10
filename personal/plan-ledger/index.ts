/**
 * Plan Ledger — a read-only planning mode with an append-only plan document
 * and independent plan / implement model roles.
 *
 * Entry points: `/plan [goal|status|review|list|adopt|model|off]`, `--plan`,
 * `--plan-model`, `--implement-model`, and Ctrl+Alt+P.
 */

import * as path from "node:path";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Key } from "@earendil-works/pi-tui";
import { appendEntry, createShell, deriveState, detectEntryDrift, parseDoc, slugify } from "./ledger.ts";
import type { PlanState } from "./ledger.ts";
import {
	emptyState,
	listPlanFiles,
	loadState,
	moveTextFile,
	persistState,
	planFilePath,
	readTextFile,
	resolvePlanDir,
	STATE_ENTRY,
	updateTextFileAtomic,
	writeTextFileAtomic,
	type PlanSessionState,
} from "./state.ts";
import { ModelSwitcher, modelLabel, parseModelSpec, parseThinking, readSettings, resolveModel, type PlanLedgerSettings } from "./model.ts";
import { checkToolCall, planModeTools } from "./guard.ts";
import { EXECUTION_CONTEXT_TYPE, PLAN_CONTEXT_TYPE, executionPrompt, planModeNudge, planModePrompt } from "./prompt.ts";
import { recordConsultResult, registerPlanTools } from "./tools.ts";
import { validatePlan } from "./validate.ts";
import { PlanDock, LEGACY_WIDGET_ID, WIDGET_ID, clearSurfaces, planWidget } from "./dock.ts";
import { askChoice, askConfirm, askText, canFrame, type UiHost } from "./panel.ts";
import { notesFrom, showInspector } from "./inspector.ts";
import { executionRows, rowComponent, stateEntryRows, type StateEntryData } from "./render.ts";
import { PLAN_MARKS, dockSnapshot, statusLine, waitingStatusLine, type PlanPhase, type PlanView } from "./presentation.ts";
import { approvePlan, runReview } from "./review.ts";
import type { ModelApplication, PlanRuntime } from "./runtime.ts";
import { nowIso } from "./runtime.ts";

/** Plan tools that stay active after approval. */
const EXECUTE_TOOLS = ["plan_append", "plan_read"];

/** How many silent planning turns get a nudge before the harness stops asking. */
const MAX_NUDGES = 2;

export default function planLedgerExtension(pi: ExtensionAPI): void {
	let state: PlanSessionState = emptyState();
	let settings: PlanLedgerSettings = {};
	let toolsBeforePlanMode: string[] | null = null;
	let switcher = new ModelSwitcher();
	let reviewRequested = false;
	let cachedDoc: string | null = null;
	let lastCtx: ExtensionContext | null = null;
	let entriesAtTurnStart = 0;
	let nudgesSent = 0;
	const dock = new PlanDock(pi, () => refreshUi());

	const cwd = (): string => lastCtx?.cwd ?? process.cwd();
	const planDir = (): string => resolvePlanDir(cwd(), settings.dir);
	const roleModels = (): { plan?: string; implement?: string } => ({
		plan: state.planModel ?? settings.planModel,
		implement: state.implementModel ?? settings.implementModel,
	});

	/** The view model every surface renders from. */
	function currentView(): PlanView | null {
		if (!cachedDoc) return null;
		try {
			const parsed = parseDoc(cachedDoc);
			const validation = validatePlan(cachedDoc);
			return {
				title: parsed.title || state.slug || "Plan",
				slug: parsed.meta.slug || state.slug || "plan",
				status: parsed.meta.status,
				state: deriveState(cachedDoc),
				goal: parsed.goal,
				doneWhen: parsed.doneWhen,
				errorCount: validation.issues.filter((issue) => issue.level === "error").length,
				warningCount: validation.issues.filter((issue) => issue.level === "warning").length,
			};
		} catch {
			return null;
		}
	}

	function currentPhase(): PlanPhase {
		if (state.enabled) return reviewRequested ? "review" : "plan";
		if (state.status === "done") return "done";
		if (state.status === "approved" || state.status === "executing") return "execute";
		return "off";
	}

	function refreshUi(ctx?: Pick<ExtensionContext, "ui">): void {
		const ui = ctx?.ui ?? lastCtx?.ui;
		if (!ui) return;
		const view = currentView();
		const phase = currentPhase();
		if (phase === "off") {
			clearSurfaces(ui, dock);
			return;
		}
		// An upgrade may still have the v1 wall of text mounted.
		ui.setWidget(LEGACY_WIDGET_ID, undefined);
		if (!view) {
			ui.setStatus(WIDGET_ID, waitingStatusLine(phase));
			ui.setWidget(WIDGET_ID, undefined);
			dock.clear();
			return;
		}
		if (view.state.steps.length === 0) {
			ui.setStatus(WIDGET_ID, statusLine(view, phase));
			ui.setWidget(WIDGET_ID, undefined);
			dock.clear();
			return;
		}
		// While shaping or reviewing, the checklist owns the identity and progress;
		// the footer is not a second copy. After approval, Tasks owns live status
		// and the footer only points back at the spec.
		if ((phase === "execute" || phase === "done") && state.tasksHandoff) {
			ui.setStatus(WIDGET_ID, `${PLAN_MARKS.plan} spec · /plan open`);
			ui.setWidget(WIDGET_ID, undefined);
			dock.clear();
			return;
		}
		const mounted = dock.publish(dockSnapshot(view));
		ui.setStatus(WIDGET_ID, undefined);
		ui.setWidget(WIDGET_ID, mounted ? undefined : (planWidget(view) as never), { placement: "aboveEditor" });
	}

	/**
	 * An approved plan with no `T … start` entry means execution never began — the
	 * usual cause is a queued execution prompt lost to compaction or a crash.
	 * Offer to resume instead of leaving the session silently idle.
	 */
	async function offerResume(ctx: ExtensionContext): Promise<void> {
		if (!state.path || state.status !== "approved") return;
		const md = await readTextFile(state.path);
		if (!md) return;
		let parsed;
		try {
			parsed = parseDoc(md);
		} catch {
			return;
		}
		if (parsed.meta.status !== "approved") return;
		// Any substantive transition means execution began; only superseded/reset do not.
		const EXECUTION_VERBS = new Set(["start", "done", "blocked"]);
		if (parsed.entries.some((entry) => entry.kind === "T" && EXECUTION_VERBS.has(entry.verb))) return;

		const title = `Plan "${parsed.title || state.slug}" was approved, but execution never started.`;
		if (!ctx.hasUI) {
			ctx.ui.notify(`${title} Run /plan execute to start it.`, "warning");
			return;
		}
		const resume = await askConfirm(ctx as unknown as UiHost, title, "Resume execution now?");
		if (!resume) return;

		ensureExecuteTools();
		if (!state.tasksHandoff) {
			state = { ...state, tasksHandoff: true };
			persistState(pi, state, false);
		}
		const spec = state.implementModel ?? settings.implementModel;
		if (spec) {
			const applied = await applyModel(ctx, spec, "implement");
			if (!applied.ok && applied.error) ctx.ui.notify(applied.error, "warning");
		}
		pi.sendMessage(
			{ customType: EXECUTION_CONTEXT_TYPE, content: executionPrompt(state.path, md, { keepContext: true }), display: true },
			{ triggerTurn: true },
		);
	}

	/** Nudge a planning turn that ended without proposing. Two at most, per plan. */
	async function maybeNudge(): Promise<void> {
		if (!state.enabled || nudgesSent >= MAX_NUDGES) return;
		const md = state.path ? await runtime.doc() : null;
		if (md) {
			const entries = parseDoc(md).entries;
			const proposed = entries.slice(entriesAtTurnStart).some((e) => e.kind === "P" && e.verb === "propose");
			if (proposed) {
				nudgesSent = 0;
				return;
			}
		}
		nudgesSent++;
		pi.sendMessage({ customType: PLAN_CONTEXT_TYPE, content: planModeNudge(), display: false }, { triggerTurn: true });
	}

	/** After approval the plan tools stay available even outside plan mode. */
	function ensureExecuteTools(): void {
		if (state.status !== "approved" && state.status !== "executing" && state.status !== "done") return;
		const active = pi.getActiveTools();
		const merged = [...new Set([...active, ...EXECUTE_TOOLS])];
		if (merged.length !== active.length) pi.setActiveTools(merged);
	}

	/**
	 * Entries can only be appended through `plan_append`, so a smaller count after
	 * approval means the file was edited or restored outside the harness and every
	 * earlier claim needs re-checking.
	 */
	async function guardDrift(ctx: ExtensionContext): Promise<void> {
		if (state.approvedEntries === null || !state.path) return;
		const md = await runtime.doc();
		if (!md) return;
		const drift = detectEntryDrift(md, state.approvedEntries);
		if (!drift) return;
		const note =
			`The ledger shrank after approval (${drift.expected} → ${drift.actual} entries). ` +
			`Entries were removed outside \`plan_append\`; re-review the plan before trusting earlier claims.`;
		const { doc } = await runtime.mutateDoc((current) => {
			const result = appendEntry(current, { kind: "R", author: "harness", verb: "drift", body: note, now: nowIso() });
			return { doc: result.doc, value: result.entry };
		});
		state = { ...state, approvedEntries: parseDoc(doc).entries.length };
		persistState(pi, state);
		ctx.ui.notify("Plan ledger shrank after approval — recorded a risk entry.", "warning");
	}

	function planStateOf(md: string | null): PlanState | null {
		if (!md) return null;
		try {
			return deriveState(md);
		} catch {
			return null;
		}
	}

	/** A short human title from the goal's first sentence, never the whole prompt. */
	function planTitle(goal: string | undefined, fallback: string): string {
		const text = (goal ?? "").replace(/\s+/g, " ").trim();
		if (!text) return fallback.slice(0, 90);
		const first = text.split(/(?<=[.!?])\s+/)[0] ?? text;
		const title = first.replace(/[.!?]+$/, "").trim();
		return (title.length > 72 ? `${title.slice(0, 71).trimEnd()}…` : title) || fallback.slice(0, 90);
	}

	async function createDoc(titleHint: string | undefined, slugHint?: string): Promise<string> {
		const now = nowIso();
		const dir = planDir();
		const base = slugHint || slugify(titleHint || state.slug || "plan").slice(0, 48) || "plan";
		let slug = base;
		let file = planFilePath(dir, slug);
		for (let n = 2; (await readTextFile(file)) !== null; n++) {
			slug = `${base}-${n}`;
			file = planFilePath(dir, slug);
			if (n > 50) throw new Error(`Too many plans named "${base}" in ${dir}.`);
		}
		const title = planTitle(titleHint, slug);
		const md = createShell({
			title,
			slug,
			goal: titleHint?.trim() ?? "",
			now,
			planModel: roleModels().plan,
			implementModel: roleModels().implement,
		});
		await writeTextFileAtomic(file, md);
		cachedDoc = md;
		state = { ...state, title, slug, path: file, startedAt: state.startedAt ?? now };
		persistState(pi, state, false);
		return md;
	}

	const runtime: PlanRuntime = {
		state: () => state,
		setState: (next) => {
			state = next;
		},
		save: async () => {
			persistState(pi, state, false);
			refreshUi();
		},
		doc: async () => (state.path ? await readTextFile(state.path) : null),
		requireDoc: async () => {
			const md = await runtime.doc();
			if (!md) throw new Error("No active plan document. Run `/plan <goal>` or `/plan adopt <slug>` first.");
			return md;
		},
		ensureDoc: async (titleHint) => {
			const existing = await runtime.doc();
			if (existing) return existing;
			return createDoc(titleHint);
		},
		writeDoc: async (md) => {
			if (!state.path) throw new Error("No active plan document.");
			const target = state.path;
			await updateTextFileAtomic(target, () => md);
			cachedDoc = md;
			persistState(pi, state, false);
			refreshUi();
		},
		mutateDoc: async <T>(transform: (md: string) => { doc: string; value: T }) => {
			if (!state.path) throw new Error("No active plan document. Run `/plan <goal>` or `/plan adopt <slug>` first.");
			const target = state.path;
			let produced: { doc: string; value: T } | null = null;
			await updateTextFileAtomic(target, (current) => {
				if (current === null) throw new Error(`No plan document at ${target}.`);
				const next = transform(current);
				produced = next;
				return next.doc;
			});
			const result = produced as { doc: string; value: T } | null;
			if (!result) throw new Error("The document mutation did not run.");
			cachedDoc = result.doc;
			persistState(pi, state, false);
			refreshUi();
			return result;
		},
		moveDoc: async (to) => {
			if (!state.path) throw new Error("No active plan document.");
			const from = state.path;
			await moveTextFile(from, to);
			state = { ...state, path: to, slug: path.basename(to, ".md") };
			persistState(pi, state, false);
			cachedDoc = await readTextFile(to);
			refreshUi();
		},
		planState: () => planStateOf(cachedDoc),
		now: nowIso,
		models: roleModels,
		refreshUi,
		interaction: (active) => {
			const sessionId = (lastCtx?.sessionManager as { getSessionId?: () => string } | undefined)?.getSessionId?.();
			if (!sessionId) return;
			try {
				// Same shared event Ask and Tasks use, so a posted question does not
				// auto-open over the plan review panel and vice versa.
				pi.events.emit("pi-egregore:interaction:v1", { version: 1, sessionId, id: "plan-ledger:review", active });
			} catch {
				// No event bus: the panel still owns the terminal while it is open.
			}
		},
		enterPlanMode,
		exitPlanMode,
		applyModel,
		flagReview: () => {
			reviewRequested = true;
		},
		resetNudge: () => {
			nudgesSent = 0;
		},
		takeReviewFlag: () => {
			const value = reviewRequested;
			reviewRequested = false;
			return value;
		},
	};

	async function applyModel(
		ctx: Pick<ExtensionContext, "isIdle">,
		spec: string | null,
		reason: string,
	): Promise<ModelApplication> {
		if (!spec) return { ok: true };
		const parsed = parseModelSpec(spec);
		if (!parsed) return { ok: false, error: `Not a valid model spec: ${spec}` };
		const model = lastCtx ? resolveModel(lastCtx.modelRegistry, spec) : null;
		if (!model) return { ok: false, error: `Model not found: ${spec}` };
		return switcher.applyOrDefer(pi, ctx, model, parsed.thinking, reason);
	}

	async function enterPlanMode(ctx: Pick<ExtensionContext, "ui" | "isIdle">): Promise<void> {
		if (!toolsBeforePlanMode) toolsBeforePlanMode = pi.getActiveTools();
		const all = pi.getAllTools().map((tool) => tool.name);
		pi.setActiveTools(planModeTools(toolsBeforePlanMode, all, settings.strictTools));
		state = { ...state, enabled: true };
		persistState(pi, state);
		const spec = state.planModel ?? settings.planModel;
		if (spec) {
			const applied = await applyModel(ctx, spec, "plan");
			if (!applied.ok && applied.error) ctx.ui.notify(applied.error, "warning");
		}
		cachedDoc = await runtime.doc();
		refreshUi(ctx);
	}

	function exitPlanMode(ctx?: Pick<ExtensionContext, "ui">, options: { restoreModel?: boolean } = {}): void {
		const base = (toolsBeforePlanMode ?? pi.getActiveTools()).filter((name) => !name.startsWith("plan_"));
		pi.setActiveTools([...new Set([...base, ...EXECUTE_TOOLS])]);
		toolsBeforePlanMode = null;
		state = { ...state, enabled: false };
		persistState(pi, state);
		if (options.restoreModel !== false && state.preModel) {
			const model = lastCtx ? resolveModel(lastCtx.modelRegistry, state.preModel) : null;
			if (model) switcher.request(model, parseThinking(state.preThinking), "restore");
		}
		refreshUi(ctx);
	}

	// -----------------------------------------------------------------------
	// Flags
	// -----------------------------------------------------------------------

	pi.registerFlag("plan", { description: "Start in plan mode (read-only, append-only ledger)", type: "boolean", default: false });
	pi.registerFlag("plan-model", { description: "Model role used while planning (provider/model[:thinking])", type: "string" });
	pi.registerFlag("implement-model", { description: "Model role used to execute an approved plan", type: "string" });
	pi.registerFlag("plan-approve", {
		description: "Headless: approve the proposed plan and execute it in this session (no review screen)",
		type: "boolean",
		default: false,
	});

	// -----------------------------------------------------------------------
	// Tools
	// -----------------------------------------------------------------------

	registerPlanTools(pi, runtime);

	// Transcript surfaces: a collapsed execution card and one durable row per
	// mode transition, so an approved plan never lands as a wall of chat text.
	if (typeof pi.registerMessageRenderer === "function") {
		pi.registerMessageRenderer(
			EXECUTION_CONTEXT_TYPE,
			(message: { content?: unknown }, options?: { expanded?: boolean }, theme?: unknown) =>
				rowComponent(
					(width: number) => executionRows(String(message?.content ?? ""), width, options?.expanded === true, theme as never),
					"plan-ledger:execution",
					options?.expanded !== true,
				),
		);
	}
	if (typeof pi.registerEntryRenderer === "function") {
		pi.registerEntryRenderer(STATE_ENTRY, (entry: { data?: StateEntryData }, _options?: unknown, theme?: unknown) =>
			rowComponent((width: number) => stateEntryRows(entry?.data, width, theme as never), "plan-ledger:state"),
		);
	}

	// -----------------------------------------------------------------------
	// Commands
	// -----------------------------------------------------------------------

	pi.registerCommand("plan", {
		description: "Plan mode: /plan [goal | status | review | list | adopt <slug> | model [spec] | off]",
		getArgumentCompletions: (prefix) =>
			["status", "open", "review", "list", "adopt", "model", "off"]
				.filter((word) => word.startsWith(prefix))
				.map((word) => ({ value: word, label: word })),
		handler: async (args, ctx) => {
			lastCtx = ctx;
			const trimmed = args.trim();
			const [head, ...rest] = trimmed.split(/\s+/);
			const tail = rest.join(" ").trim();

			if (!trimmed) {
				if (state.enabled) {
					exitPlanMode(ctx);
					ctx.ui.notify("Plan mode off. Full access restored.", "info");
				} else {
					await enterPlanMode(ctx);
					ctx.ui.notify("Plan mode on — read-only. Describe the goal, or pass it: /plan <goal>.", "info");
				}
				return;
			}

			switch (head) {
				case "off": {
					exitPlanMode(ctx);
					ctx.ui.notify("Plan mode off. Full access restored.", "info");
					return;
				}
				case "status": {
					if (canFrame(ctx)) await openInspector(ctx);
					else await showStatus(ctx);
					return;
				}
				case "open": {
					await openInspector(ctx);
					return;
				}
				case "review":
				case "execute": {
					if (!(await runtime.doc())) {
						ctx.ui.notify("No plan document yet. Run /plan <goal> first.", "warning");
						return;
					}
					await runReview(pi, ctx, runtime, { allowFresh: true });
					return;
				}
				case "list": {
					await adoptInteractive(ctx);
					return;
				}
				case "adopt": {
					await adopt(ctx, tail);
					return;
				}
				case "model": {
					await choosePlanModel(ctx, tail);
					return;
				}
				case "refine": {
					if (!tail) {
						ctx.ui.notify("Usage: /plan refine <notes>", "warning");
						return;
					}
					await refineWithNotes(ctx, tail);
					return;
				}
				default: {
					await startPlan(ctx, trimmed);
					return;
				}
			}
		},
	});

	pi.registerShortcut(Key.ctrlAlt("p"), {
		description: "Toggle plan mode",
		handler: async (ctx) => {
			lastCtx = ctx as ExtensionContext;
			if (state.enabled) {
				exitPlanMode(ctx as ExtensionContext);
				(ctx as ExtensionContext).ui.notify("Plan mode off.", "info");
			} else {
				await enterPlanMode(ctx as ExtensionContext);
				(ctx as ExtensionContext).ui.notify("Plan mode on — read-only.", "info");
			}
		},
	});

	async function startPlan(ctx: ExtensionCommandContext, goal: string): Promise<void> {
		if (state.enabled && state.path) {
			const proceed = await askConfirm(
				ctx as unknown as UiHost,
				"Plan already active",
				`Start a new plan and leave "${state.slug}"? It stays on disk.`,
			);
			if (!proceed) return;
		}
		state = {
			...emptyState(),
			enabled: true,
			planModel: state.planModel ?? settings.planModel ?? null,
			implementModel: state.implementModel ?? settings.implementModel ?? null,
			preModel: modelLabel(ctx.model) || null,
			preThinking: pi.getThinkingLevel(),
			startedAt: nowIso(),
		};
		await createDoc(goal);
		persistState(pi, state);
		await enterPlanMode(ctx);
		pi.sendUserMessage(goal);
	}

	async function openInspector(ctx: ExtensionCommandContext): Promise<void> {
		const view = currentView();
		const md = await runtime.doc();
		if (!view || !md) {
			ctx.ui.notify("No plan document yet. Run /plan <goal> first.", "info");
			return;
		}
		if (!canFrame(ctx)) {
			ctx.ui.notify(statusLine(view, currentPhase()), "info");
			return;
		}
		const parsed = parseDoc(md);
		runtime.interaction?.(true);
		try {
			await showInspector(ctx as never, {
				view,
				entries: parsed.entries,
				notes: notesFrom(parsed.entries),
				height: 0,
			});
		} finally {
			runtime.interaction?.(false);
		}
	}

	async function showStatus(ctx: ExtensionCommandContext): Promise<void> {
		const view = currentView();
		if (!view) {
			ctx.ui.notify(state.path ? `Plan: ${state.path}` : "No plan document yet. Run /plan <goal> first.", "info");
			return;
		}
		ctx.ui.notify(statusLine(view, currentPhase()), "info");
	}

	/** Sentence-case status for lists, instead of raw meta values. */
	function statusWord(status: string): string {
		switch (status) {
			case "approved":
				return "Approved";
			case "executing":
				return "In progress";
			case "done":
				return "Done";
			case "abandoned":
				return "Abandoned";
			default:
				return "Draft";
		}
	}

	async function adoptInteractive(ctx: ExtensionCommandContext): Promise<void> {
		const files = await listPlanFiles(planDir());
		if (files.length === 0) {
			ctx.ui.notify(`No plans in ${planDir()}.`, "info");
			return;
		}
		const options = files.map((file) => ({
			label: `${file.slug} · ${statusWord(file.status)} · ${file.title}`,
			marker: file.slug === state.slug ? ("current" as const) : ("none" as const),
		}));
		const choice = await askChoice(ctx as unknown as UiHost, "Adopt a plan", options, `${files.length} plan${files.length === 1 ? "" : "s"} in ${planDir()}`);
		if (!choice) return;
		const file = files[options.findIndex((option) => option.label === choice)];
		if (file) await adopt(ctx, file.path);
	}

	async function adopt(ctx: ExtensionCommandContext, ref: string): Promise<void> {
		if (!ref) {
			await adoptInteractive(ctx);
			return;
		}
		let path = ref;
		let md = await readTextFile(path);
		if (!md) {
			path = planFilePath(planDir(), ref.replace(/\.md$/, ""));
			md = await readTextFile(path);
		}
		if (!md) {
			ctx.ui.notify(`No plan found at ${ref} or ${planFilePath(planDir(), ref)}.`, "error");
			return;
		}
		const parsed = parseDoc(md);
		if (!parsed.meta.slug) {
			ctx.ui.notify(`${path} is not a plan-ledger document (no plan:meta block).`, "error");
			return;
		}
		state = {
			...state,
			enabled: true,
			title: parsed.title || state.title,
			slug: parsed.meta.slug,
			path,
			status: parsed.meta.status,
			planModel: parsed.meta.planModel || state.planModel,
			implementModel: parsed.meta.implementModel || state.implementModel,
			preModel: state.preModel ?? (modelLabel(ctx.model) || null),
			startedAt: state.startedAt ?? nowIso(),
			tasksHandoff: state.tasksHandoff || parsed.meta.status !== "draft",
		};
		cachedDoc = md;
		persistState(pi, state, false);
		await enterPlanMode(ctx);
		ctx.ui.notify(`Adopted ${parsed.meta.slug} (${parsed.meta.status}).`, "info");
	}

	async function choosePlanModel(ctx: ExtensionCommandContext, spec: string): Promise<void> {
		let chosen = spec.trim();
		if (!chosen) {
			const available = lastCtx?.modelRegistry.getAvailable() ?? [];
			const current = modelLabel(ctx.model);
			const options = available.slice(0, 60).map((model) => {
				const label = modelLabel(model);
				return {
					label,
					marker: label === current ? ("current" as const) : label === settings.planModel ? ("recommended" as const) : ("none" as const),
					note: model.provider,
				};
			});
			const keep = "Keep the session model";
			const other = "Other… (type provider/model[:thinking])";
			const choice = await askChoice(
				ctx as unknown as UiHost,
				"Plan model",
				[...options, { label: keep, marker: "none" as const }, { label: other, marker: "none" as const }],
				"This session only. Edit planMode.planModel in settings for a default.",
			);
			if (!choice || choice === keep) return;
			if (choice === other) {
				const typed = await askText(ctx as unknown as UiHost, "Plan model", "", `provider/model[:thinking] — current: ${current}`);
				if (!typed?.trim()) return;
				chosen = typed.trim();
			} else {
				chosen = choice;
			}
		}
		if (!parseModelSpec(chosen)) {
			ctx.ui.notify(`Not a valid model spec: ${chosen}`, "error");
			return;
		}
		state = { ...state, planModel: chosen };
		persistState(pi, state);
		if (state.enabled) {
			const applied = await applyModel(ctx, chosen, "plan");
			if (!applied.ok && applied.error) ctx.ui.notify(applied.error, "error");
		}
		ctx.ui.notify(`Plan model: ${chosen} — session only (set planMode.planModel in settings for a default).`, "info");
		refreshUi(ctx);
	}

	async function refineWithNotes(ctx: ExtensionCommandContext, notes: string): Promise<void> {
		await runtime.ensureDoc(notes);
		await runtime.mutateDoc((md) => {
			const next = appendEntry(md, {
				kind: "U",
				author: "user",
				verb: "refine",
				body: notes,
				now: nowIso(),
			});
			return { doc: next.doc, value: next.entry };
		});
		if (!state.enabled) await enterPlanMode(ctx);
		pi.sendUserMessage(`Refine the plan using these notes, then call plan_propose again.\n\n${notes}`);
	}

	// -----------------------------------------------------------------------
	// Events
	// -----------------------------------------------------------------------

	pi.on("session_start", async (_event, ctx) => {
		lastCtx = ctx;
		settings = readSettings(pi.getSettings());
		dock.start(String((ctx.sessionManager as { getSessionId?: () => string }).getSessionId?.() ?? ""));
		const planModelFlag = pi.getFlag("plan-model");
		const implementFlag = pi.getFlag("implement-model");
		if (typeof planModelFlag === "string" && planModelFlag.trim()) settings.planModel = planModelFlag.trim();
		if (typeof implementFlag === "string" && implementFlag.trim()) settings.implementModel = implementFlag.trim();

		const restored = loadState(ctx);
		if (restored) state = restored;
		cachedDoc = state.path ? await readTextFile(state.path) : null;

		if (pi.getFlag("plan") === true) state = { ...state, enabled: true };
		if (state.enabled) {
			await enterPlanMode(ctx);
		} else {
			ensureExecuteTools();
			refreshUi(ctx);
			await guardDrift(ctx);
			await offerResume(ctx);
		}
	});

	pi.on("session_tree", async (_event, ctx) => {
		lastCtx = ctx;
		const restored = loadState(ctx);
		state = restored ?? emptyState();
		cachedDoc = state.path ? await readTextFile(state.path) : null;
		if (state.enabled) await enterPlanMode(ctx);
		else {
			ensureExecuteTools();
			refreshUi(ctx);
		}
	});

	pi.on("before_agent_start", async (event, ctx) => {
		lastCtx = ctx;
		if (!state.enabled) return;
		if (!state.path) {
			const hint = event.messageType === "user" ? event.prompt : undefined;
			await runtime.ensureDoc(hint);
		}
		const md = (await runtime.doc()) ?? cachedDoc;
		cachedDoc = md;
		try {
			entriesAtTurnStart = md ? parseDoc(md).entries.length : 0;
		} catch {
			entriesAtTurnStart = 0;
		}
		const planState = planStateOf(md);
		refreshUi(ctx);
		return {
			message: {
				customType: PLAN_CONTEXT_TYPE,
				content: planModePrompt(state, planState, roleModels()),
				display: false,
			},
		};
	});

	pi.on("context", async (event) => {
		let lastPlanContext = -1;
		event.messages.forEach((message, index) => {
			if ((message as { customType?: string }).customType === PLAN_CONTEXT_TYPE) lastPlanContext = index;
		});
		const filtered = event.messages.filter((message, index) => {
			if ((message as { customType?: string }).customType !== PLAN_CONTEXT_TYPE) return true;
			return state.enabled && index === lastPlanContext;
		});
		if (filtered.length !== event.messages.length) return { messages: filtered };
	});

	pi.on("tool_call", async (event) => {
		const decision = checkToolCall(event.toolName, (event.input ?? {}) as Record<string, unknown>, {
			mode: state.enabled ? "plan" : state.status === "approved" || state.status === "executing" ? "execute" : "off",
			planPath: state.path,
			planDir: planDir(),
			cwd: cwd(),
			strictTools: settings.strictTools,
		});
		if (decision.block) return { block: true, reason: decision.reason };
	});

	// Ask owns the question surface. Record what it asked and heard in the ledger
	// so the open-question check and the inspector stay complete without a second
	// question UI.
	pi.on("tool_result", async (event, ctx) => {
		if (!state.enabled) return;
		if (!["consult", "ask_user_question", "ask_questions"].includes(event.toolName)) return;
		try {
			await recordConsultResult(runtime, event.input, event.details);
		} catch (error) {
			ctx.ui.notify(`Plan ledger could not record the question: ${String(error)}`, "warning");
		}
	});

	pi.on("turn_end", async (_event, ctx) => {
		lastCtx = ctx;
		if (switcher.isPending) {
			const result = await switcher.flush(pi);
			if (!result.ok && result.error) ctx.ui.notify(result.error, "warning");
		}
		if (state.enabled) refreshUi(ctx);
	});

	pi.on("agent_end", async (_event, ctx) => {
		lastCtx = ctx;
		if (state.path) cachedDoc = (await runtime.doc()) ?? cachedDoc;
		await guardDrift(ctx);
		refreshUi(ctx);
		if (runtime.takeReviewFlag()) {
			if (pi.getFlag("plan-approve") === true) {
				const spec = state.implementModel ?? settings.implementModel ?? null;
				await approvePlan(pi, ctx, runtime, "here", spec);
			} else {
				await runReview(pi, ctx, runtime, { allowFresh: false });
			}
		} else if (state.enabled) {
			await maybeNudge();
		}
	});
}
