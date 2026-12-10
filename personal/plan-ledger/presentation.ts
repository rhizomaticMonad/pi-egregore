/**
 * Pure view models for every plan surface. No pi imports, no I/O, no colours —
 * callers pass a `paint` function built from the live theme, so these functions
 * are testable at fixed widths.
 *
 * Vocabulary (single owner, D2): ○ not started · ◉ in progress · ✓ done ·
 * ! blocked · – dropped · ◆ plan identity · × error · ? question.
 */

import { foregroundAnsi } from "@earendil-works/pi-tui";
import { visibleWidth } from "./text.ts";
import { fitLabel, frameRows, inheritSurface, toolRows, type FrameTheme, type FrameMotion } from "./frame.ts";
import { progress, statusMark, type PlanState, type PlanStatus, type StepState, type StepStatus } from "./ledger.ts";

export const PLAN_MARKS = {
	pending: "○",
	active: "◉",
	done: "✓",
	blocked: "!",
	superseded: "–",
	plan: "◆",
	error: "×",
	question: "?",
	recommended: "●",
	current: "◆",
	none: "○",
} as const;

export type Tone = "text" | "muted" | "accent" | "success" | "warning" | "error" | "dim";

/** `(token, text) => styled text`; an identity function is a valid implementation. */
export type Paint = (tone: Tone, text: string) => string;

export const plainPaint: Paint = (_tone, text) => text;

/** The slice of pi's theme this module needs. */
export interface UiTheme {
	appearance?: "dark" | "light";
	colors?: Record<string, unknown>;
	fg?(name: string, text: string): string;
	bold?(text: string): string;
	style?(text: string, options: Record<string, unknown>): string;
	getColorMode?(): any;
}

/** Build a `Paint` from the live theme; identity when the theme is unavailable. */
export function paintFrom(theme: UiTheme | undefined): Paint {
	const fg = theme?.fg;
	if (typeof fg !== "function") return plainPaint;
	return (tone, text) => fg.call(theme, tone, text);
}

export function boldFrom(theme: UiTheme | undefined): (text: string) => string {
	const bold = theme?.bold;
	return typeof bold === "function" ? (text) => bold.call(theme, text) : (text) => text;
}

export function stepTone(status: StepStatus): Tone {
	switch (status) {
		case "active":
			return "accent";
		case "done":
			return "success";
		case "blocked":
			return "warning";
		case "superseded":
			return "dim";
		default:
			return "muted";
	}
}

/** Adapt the live theme for the frame primitives (both token names and Color/Rgb objects). */
export function frameThemeFrom(theme: UiTheme | undefined): FrameTheme | undefined {
	if (!theme) return undefined;
	const styleFn = theme.style;
	const fg = theme.fg;
	if (typeof styleFn !== "function" && typeof fg !== "function") return undefined;
	return {
		colors: theme.colors,
		getColorMode: theme.getColorMode ? () => theme.getColorMode!() : undefined,
		style: (text, options) => {
			const rawFg = options?.fg;
			const bold = options?.bold === true;
			if (typeof styleFn === "function") {
				const resolved = typeof rawFg === "string" && theme.colors && rawFg in theme.colors ? theme.colors[rawFg] : rawFg;
				if (resolved !== undefined) return styleFn.call(theme, text, { ...options, fg: resolved });
				if (bold) return styleFn.call(theme, text, { bold: true });
				return text;
			}
			let styled = text;
			if (typeof rawFg === "string" && typeof fg === "function") {
				styled = fg.call(theme, rawFg, text);
			} else if (rawFg && typeof rawFg === "object" && typeof theme.getColorMode === "function") {
				styled = foregroundAnsi(rawFg as any, theme.getColorMode()) + text + "\x1b[39m";
			}
			return bold && typeof theme.bold === "function" ? theme.bold(styled) : styled;
		},
	};
}

export interface PlanView {
	title: string;
	slug: string;
	status: PlanStatus;
	state: PlanState;
	goal?: string;
	doneWhen?: string[];
	errorCount?: number;
	warningCount?: number;
}

export type PlanPhase = "plan" | "review" | "execute" | "done" | "off";

export function progressText(state: PlanState): string {
	const { done, total } = progress(state);
	return `${done}/${total}`;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Grapheme/cell-safe word-wrap to `width` terminal cells; long words break cleanly by cell width. */
export function wrapText(text: string, width: number): string[] {
	const cells = Math.max(1, Math.floor(width));
	const out: string[] = [];
	for (const paragraph of String(text ?? "").split("\n")) {
		let line = "";
		for (const word of paragraph.split(/\s+/).filter(Boolean)) {
			const candidate = line ? `${line} ${word}` : word;
			if (visibleWidth(candidate) <= cells) {
				line = candidate;
				continue;
			}
			if (line) out.push(line);
			if (visibleWidth(word) <= cells) {
				line = word;
			} else {
				let chunk = "";
				let chunkWidth = 0;
				for (const { segment } of graphemes.segment(word)) {
					const segW = visibleWidth(segment);
					if (chunk && chunkWidth + segW > cells) {
						out.push(chunk);
						chunk = segment;
						chunkWidth = segW;
					} else {
						chunk += segment;
						chunkWidth += segW;
					}
				}
				line = chunk;
			}
		}
		out.push(line);
	}
	return out.length > 0 ? out : [""];
}

/** Left label with an optional right-aligned note, padded to `width`. */
export function padRow(left: string, right: string, width: number): string {
	const cells = Math.max(0, Math.floor(width));
	if (!right) return fitLabel(left, cells);
	const room = Math.max(0, cells - visibleWidth(right) - 1);
	const head = fitLabel(left, room);
	const gap = Math.max(1, cells - visibleWidth(head) - visibleWidth(right));
	return head + " ".repeat(gap) + right;
}

// ---------------------------------------------------------------------------
// A. Footer status
// ---------------------------------------------------------------------------

/** Footer text before a plan document exists. */
export function waitingStatusLine(phase: PlanPhase): string {
	if (phase === "off") return "";
	if (phase === "review" || phase === "execute" || phase === "done") return `${PLAN_MARKS.plan} ${phase} · waiting for a plan`;
	return `${PLAN_MARKS.plan} plan · describe the goal to begin`;
}

/** A title short enough for the footer; the document keeps the full one. */
function statusTitle(view: PlanView): string {
	return fitLabel(view.title?.trim() || "Untitled plan", 44);
}

export function statusLine(view: PlanView, phase: PlanPhase): string {
	if (phase === "off") return "";
	const { done, total } = progress(view.state);
	const counts = total > 0 ? `${done}/${total}` : "";
	const title = statusTitle(view);
	const blocked = view.state.steps.filter((step) => step.status === "blocked").map((step) => step.step.id);
	let line: string;
	switch (phase) {
		case "review":
			line = `${PLAN_MARKS.plan} review · ${title}${counts ? ` · ${counts}` : ""}`;
			break;
		case "execute": {
			const active = view.state.steps.find((step) => step.status === "active");
			line = `${PLAN_MARKS.plan} exec · ${title}${counts ? ` · ${counts}` : ""}${active ? ` · ${PLAN_MARKS.active} ${active.step.id}` : ""}`;
			break;
		}
		case "done":
			line = `${PLAN_MARKS.plan} done · ${title}${counts ? ` · ${counts}` : ""}`;
			break;
		default:
			line = `${PLAN_MARKS.plan} plan · ${title}${counts ? ` · ${counts}` : " · drafting"}`;
	}
	if (blocked.length > 0) line += ` · ${PLAN_MARKS.blocked} ${blocked.join(" ")}`;
	// Validation errors are normal while drafting; name them only when a
	// decision or execution is on the table, and say what they are.
	if (phase !== "plan" && view.errorCount) {
		line += ` · ${view.errorCount} issue${view.errorCount === 1 ? "" : "s"}`;
	}
	return line;
}

// ---------------------------------------------------------------------------
// B. Live plan frame
// ---------------------------------------------------------------------------

export interface PlanFrameInput {
	view: PlanView;
	width: number;
	/** Payload rows; the two rails are added on top of this. */
	maxRows?: number;
	theme?: FrameTheme;
	paint?: Paint;
	motion?: FrameMotion;
}

interface StepWindow {
	shown: StepState[];
	hidden: number;
}

function stepWindow(steps: StepState[], budget: number): StepWindow {
	const chosen: StepState[] = steps.filter((step) => step.status === "blocked");
	const add = (step?: StepState): void => {
		if (step && !chosen.includes(step)) chosen.push(step);
	};
	const active = steps.findIndex((step) => step.status === "active");
	if (active >= 0) {
		add(steps[active - 1]);
		add(steps[active]);
		add(steps[active + 1]);
		add(steps[active + 2]);
	} else {
		for (const step of steps) {
			if (chosen.length >= budget) break;
			if (step.status === "pending") add(step);
		}
		for (const step of steps) {
			if (chosen.length >= budget) break;
			add(step);
		}
	}
	const room = Math.max(1, budget);
	while (chosen.length > room) chosen.pop();
	return { shown: chosen, hidden: Math.max(0, steps.length - chosen.length) };
}

function stepLine(step: StepState, innerWidth: number, paint: Paint): string {
	const mark = paint(stepTone(step.status), statusMark(step.status));
	const id = innerWidth >= 24 ? `${paint("muted", step.step.id)} ` : "";
	const files = innerWidth >= 44 && step.step.files && step.step.files !== "—" ? `  ${paint("dim", step.step.files)}` : "";
	const why = step.status === "blocked" && step.reason ? ` · ${paint("warning", step.reason)}` : "";
	const title = step.status === "superseded" ? paint("dim", step.step.title) : paint("text", step.step.title);
	return fitLabel(`${mark} ${id}${title}${why}${files}`, innerWidth);
}

export function planFrame(input: PlanFrameInput): string[] {
	const { view, theme, paint = plainPaint, motion } = input;
	const width = Math.max(0, Math.floor(input.width));
	const inset = width >= 24 ? 1 : 0;
	const inner = Math.max(1, width - 2 - 2 * inset);
	const budget = Math.max(1, (input.maxRows ?? 6) - 2);
	const { shown, hidden } = stepWindow(view.state.steps, budget);
	const rows = shown.map((step) => stepLine(step, inner, paint));
	if (hidden > 0) {
		let extra = hidden;
		if (rows.length >= budget) {
			rows.pop();
			extra++;
		}
		rows.push(paint("muted", fitLabel(`+ ${extra} more · /plan open`, inner)));
	}
	if (rows.length === 0) rows.push(paint("muted", fitLabel("No steps yet · describe what to do", inner)));

	if (width < 16) return rows.map((row) => row.trim());
	const total = progressText(view.state);
	const hasSteps = progress(view.state).total > 0;
	const blocked = view.state.steps.some((step) => step.status === "blocked");
	const border = blocked ? "warning" : "accent";
	const titleLabel = `${paint(border, PLAN_MARKS.plan)} ${paint(border, "Plan")} · ${fitLabel(view.title, Math.max(6, inner - 18))}`;
	return frameRows({
		theme,
		width,
		rows,
		inset,
		weight: "heavy",
		color: border,
		surface: theme ? (text, w) => inheritSurface(theme, text, w) : undefined,
		corners: {
			topLeft: titleLabel,
			topRight: hasSteps ? paint("muted", `${total} ${PLAN_MARKS.done}`) : "",
		},
		motion,
	});
}

// ---------------------------------------------------------------------------
// C. Approval panel sections
// ---------------------------------------------------------------------------

export interface ReviewInput {
	view: PlanView;
	width: number;
	handoff: "here" | "compact" | "fresh";
	handoffNote?: string;
	model?: string;
	plannedModel?: string;
	notes?: string[];
	selectedStep?: string;
	paint?: Paint;
}

export interface ReviewSection {
	key: "goal" | "doneWhen" | "steps" | "handoff" | "model" | "notes" | "issues";
	title: string;
	rows: string[];
}

const HANDOFF_COPY: Record<ReviewInput["handoff"], string> = {
	here: "here · keeps this transcript",
	compact: "compact · summarises first (one extra model call)",
	fresh: "fresh · clean session; the plan must stand alone",
};

export function reviewSections(input: ReviewInput): ReviewSection[] {
	const { view, handoff, model, plannedModel, notes = [], selectedStep, paint = plainPaint } = input;
	const width = Math.max(16, Math.floor(input.width));
	const sections: ReviewSection[] = [];

	sections.push({ key: "goal", title: "Goal", rows: wrapText(view.goal || "(no goal recorded)", width).map((line) => paint("text", line)) });

	if (view.doneWhen?.length) {
		sections.push({
			key: "doneWhen",
			title: "Done when",
			rows: view.doneWhen.map((item) => fitLabel(`${paint("muted", PLAN_MARKS.pending)} ${paint("text", item)}`, width)),
		});
	}

	sections.push({
		key: "steps",
		title: "Steps",
		rows: view.state.steps.map((step) => {
			const selected = step.step.id === selectedStep;
			const cursor = selected ? paint("accent", "›") : " ";
			const mark = paint(stepTone(step.status), statusMark(step.status));
			const id = paint(selected ? "accent" : "muted", step.step.id);
			const title = paint(selected ? "accent" : "text", step.step.title);
			const why = step.status === "blocked" && step.reason ? ` · ${paint("warning", step.reason)}` : "";
			return fitLabel(`${cursor} ${mark} ${id}  ${title}${why}`, width);
		}),
	});

	sections.push({
		key: "handoff",
		title: "Handoff",
		rows: [fitLabel(`${paint("text", HANDOFF_COPY[handoff])}${input.handoffNote ? ` · ${paint("muted", input.handoffNote)}` : ""}`, width)],
	});

	const modelLine = plannedModel && model && plannedModel !== model ? `planned ${plannedModel} → runs ${model}` : model || plannedModel || "current model";
	sections.push({ key: "model", title: "Model", rows: [paint("text", fitLabel(modelLine, width))] });

	sections.push({
		key: "notes",
		title: `Notes ${notes.length > 0 ? `(${notes.length})` : ""}`.trim(),
		rows: notes.length > 0
			? notes.map((note) => fitLabel(`${paint("accent", "·")} ${paint("text", note)}`, width))
			: [paint("muted", fitLabel("None yet · a to add one to the selected step", width))],
	});

	const issues: string[] = [];
	if (input.view.errorCount) issues.push(paint("error", `${PLAN_MARKS.error} ${input.view.errorCount} blocking issue(s) — approve is disabled until fixed`));
	if (input.view.warningCount) issues.push(paint("warning", `${PLAN_MARKS.blocked} ${input.view.warningCount} warning(s)`));
	if (issues.length > 0) sections.push({ key: "issues", title: "Issues", rows: issues.map((line) => fitLabel(line, width)) });

	return sections;
}

// ---------------------------------------------------------------------------
// D. Choice list (D3: every option list lives inside a frame)
// ---------------------------------------------------------------------------

export type ChoiceMarker = "current" | "recommended" | "none";

export interface ChoiceOption {
	label: string;
	marker?: ChoiceMarker;
	note?: string;
}

export interface ChoiceRowsInput {
	options: ChoiceOption[];
	selected: number;
	width: number;
	numbered?: boolean;
	paint?: Paint;
}

export function choiceRows(input: ChoiceRowsInput): string[] {
	const width = Math.max(0, Math.floor(input.width));
	const paint = input.paint ?? plainPaint;
	const numbered = input.numbered ?? input.options.length > 9;
	return input.options.map((option, index) => {
		const selected = index === input.selected;
		const cursor = selected ? paint("accent", "›") : " ";
		const markerTone: Tone = option.marker === "current" ? "accent" : option.marker === "recommended" ? "success" : "muted";
		const marker = paint(markerTone, PLAN_MARKS[option.marker ?? "none"]);
		const number = numbered && index < 9 ? paint("muted", `${index + 1} `) : "";
		const noteText = option.note ?? (option.marker === "recommended" ? "recommended" : option.marker === "current" ? "current" : "");
		const note = noteText ? paint("muted", noteText) : "";
		const label = selected ? paint("accent", option.label) : paint("text", option.label);
		const left = `${cursor} ${number}${marker} ${label}`;
		if (width < 32) return fitLabel(left, width);
		return padRow(left, note, width);
	});
}

// ---------------------------------------------------------------------------
// E. Tool rows
// ---------------------------------------------------------------------------

export interface ToolRowInput {
	tool: "plan_append" | "plan_step" | "plan_propose" | "plan_ask" | "plan_read";
	ok: boolean;
	entryId?: string;
	verb?: string;
	target?: string;
	detail?: string;
	notes?: string[];
	width: number;
	theme?: FrameTheme;
}

/** Every suite row uses the same name column so targets line up across Tasks, Ask and Plan. */
const TOOL_NAME_WIDTH = 8;

const STEP_ROW: Record<string, { name: string; mark: string; color: string }> = {
	start: { name: "Started", mark: PLAN_MARKS.active, color: "accent" },
	started: { name: "Started", mark: PLAN_MARKS.active, color: "accent" },
	done: { name: "Done", mark: PLAN_MARKS.done, color: "success" },
	blocked: { name: "Blocked", mark: PLAN_MARKS.blocked, color: "warning" },
	superseded: { name: "Dropped", mark: PLAN_MARKS.superseded, color: "muted" },
	reset: { name: "Reopened", mark: PLAN_MARKS.pending, color: "muted" },
};

function word(value: string | undefined): string {
	const text = (value ?? "").trim();
	return text ? text[0]!.toUpperCase() + text.slice(1).toLowerCase() : "Entry";
}

function target(id: string | undefined, detail: string | undefined): string {
	return [id?.trim(), detail?.trim()].filter(Boolean).join(" · ");
}

export function toolRow(input: ToolRowInput): string[] {
	const { tool, ok, notes = [] } = input;
	const railColor = "borderMuted";
	const marker = ok ? (tool === "plan_step" ? PLAN_MARKS.active : PLAN_MARKS.done) : PLAN_MARKS.error;
	if (!ok) {
		return toolRows({
			theme: input.theme,
			width: input.width,
			railColor,
			marker: PLAN_MARKS.error,
			markerColor: "error",
			name: "Plan",
			nameWidth: TOOL_NAME_WIDTH,
			detail: "",
			target: fitLabel(input.detail ?? "failed", Math.max(4, input.width - 20)),
			notes,
		});
	}
	switch (tool) {
		case "plan_append":
			return toolRows({
				theme: input.theme,
				width: input.width,
				railColor,
				marker,
				markerColor: "success",
				name: word(input.verb),
				nameWidth: TOOL_NAME_WIDTH,
				target: target(input.entryId, input.detail),
				notes,
			});
		case "plan_step": {
			const state = STEP_ROW[(input.verb ?? "").trim().toLowerCase()] ?? { name: word(input.verb), mark: marker, color: "accent" };
			return toolRows({
				theme: input.theme,
				width: input.width,
				railColor,
				marker: state.mark,
				markerColor: state.color,
				name: state.name,
				nameWidth: TOOL_NAME_WIDTH,
				target: target(input.target, input.detail),
				notes,
			});
		}
		case "plan_propose":
			return toolRows({
				theme: input.theme,
				width: input.width,
				railColor,
				marker: PLAN_MARKS.plan,
				markerColor: "accent",
				name: "Plan",
				nameWidth: TOOL_NAME_WIDTH,
				target: "proposed",
				detail: input.detail ?? "",
				notes,
			});
		case "plan_ask":
			return toolRows({
				theme: input.theme,
				width: input.width,
				railColor,
				marker: PLAN_MARKS.question,
				markerColor: "accent",
				name: "Asked",
				nameWidth: TOOL_NAME_WIDTH,
				target: target(input.entryId, input.detail),
				notes,
			});
		case "plan_read":
			return toolRows({
				theme: input.theme,
				width: input.width,
				railColor,
				marker: PLAN_MARKS.plan,
				markerColor: "muted",
				name: "Read",
				nameWidth: TOOL_NAME_WIDTH,
				target: input.detail ? `plan · ${input.detail}` : "plan",
				notes,
			});
		default:
			return toolRows({ theme: input.theme, width: input.width, railColor, marker, markerColor: "muted", name: "Plan", nameWidth: TOOL_NAME_WIDTH, target: input.detail ?? "", notes });
	}
}

// ---------------------------------------------------------------------------
// F. Execution card
// ---------------------------------------------------------------------------

export interface ExecutionCardInput {
	title: string;
	goal?: string;
	plannedModel?: string;
	model?: string;
	noteCount?: number;
	stepCount?: number;
	width: number;
	theme?: FrameTheme;
	paint?: Paint;
}

export function executionCard(input: ExecutionCardInput): string[] {
	const width = Math.max(0, Math.floor(input.width));
	const paint = input.paint ?? plainPaint;
	const inset = width >= 24 ? 1 : 0;
	const inner = Math.max(8, width - 2 - 2 * inset);
	const rows = [
		paint("text", wrapText(input.goal || input.title, inner)[0] ?? ""),
		paint(
			"muted",
			fitLabel(
				[
					input.plannedModel && input.model && input.plannedModel !== input.model ? `planned ${input.plannedModel} → running ${input.model}` : input.model ?? "",
					input.noteCount ? `${input.noteCount} note${input.noteCount === 1 ? "" : "s"}` : "",
				]
					.filter(Boolean)
					.join(" · ") || "no model recorded",
				inner,
			),
		),
	];
	if (width < 16) return rows.map((row) => row.trim());
	return frameRows({
		theme: input.theme,
		width,
		rows,
		inset,
		weight: "light",
		color: "accent",
		surface: input.theme ? (text, w) => inheritSurface(input.theme, text, w) : undefined,
		corners: {
			topLeft: `${paint("accent", PLAN_MARKS.plan)} ${paint("accent", "Executing plan")} · ${fitLabel(input.title, Math.max(6, inner - 22))}`,
			bottomLeft: paint("muted", fitLabel("e expand · the plan stays on disk", Math.max(6, inner - 4))),
		},
	});
}

// ---------------------------------------------------------------------------
// G. Dock snapshot (host contract; S7 publishes it)
// ---------------------------------------------------------------------------

export interface DockRow {
	text: string;
	tone: Tone;
}

export interface DockSnapshot {
	version: 1;
	id: string;
	title: string;
	rows: DockRow[];
	hint: string;
	summary: string;
	overview: { done: number; total: number; active: string | null; activeTitle: string | null; blocked: number };
}

export function dockSnapshot(view: PlanView, maxRows = 12): DockSnapshot {
	const { shown, hidden } = stepWindow(view.state.steps, Math.max(1, maxRows));
	const rows: DockRow[] = shown.map((step) => ({
		text: `${statusMark(step.status)} ${step.step.id} ${step.step.title}`,
		tone: step.status === "blocked" ? "warning" : step.status === "active" ? "accent" : step.status === "done" ? "success" : "muted",
	}));
	if (hidden > 0) {
		let extra = hidden;
		if (rows.length >= maxRows) {
			rows.pop();
			extra++;
		}
		rows.push({ text: `+ ${extra} more`, tone: "muted" });
	}
	const { done, total } = progress(view.state);
	const active = view.state.steps.find((step) => step.status === "active") ?? null;
	const blocked = view.state.steps.filter((step) => step.status === "blocked").length;
	return {
		version: 1,
		id: "plan-ledger",
		title: view.title || view.slug,
		rows,
		hint: "/plan open",
		summary: total > 0 ? `${done}/${total}${blocked ? ` · ${blocked} blocked` : ""}` : "drafting",
		overview: {
			done,
			total,
			active: active?.step.id ?? null,
			activeTitle: active?.step.title ?? null,
			blocked,
		},
	};
}
