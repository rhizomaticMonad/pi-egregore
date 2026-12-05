/**
 * Pure view models for every plan surface. No pi imports, no I/O, no colours —
 * callers pass a `paint` function built from the live theme, so these functions
 * are testable at fixed widths.
 *
 * Vocabulary (single owner, D2): ○ not started · ◉ in progress · ✓ done ·
 * ! blocked · – dropped · ◆ plan identity · × error · ? question.
 */

import { visibleWidth } from "./text.ts";
import { fitLabel, frameRows, toolRows, type FrameTheme, type FrameMotion } from "./frame.ts";
import { progress, statusMark, type PlanState, type PlanStatus, type StepState } from "./ledger.ts";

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
	fg?(name: string, text: string): string;
	bold?(text: string): string;
}

/** Build a `Paint` from the live theme; identity when the theme is unavailable. */
export function paintFrom(theme: UiTheme | undefined): Paint {
	const fg = theme?.fg;
	if (typeof fg !== "function") return plainPaint;
	return (tone, text) => fg.call(theme, tone, text);
}

/** Adapt the live theme for the frame primitives (token names in, styled text out). */
export function frameThemeFrom(theme: UiTheme | undefined): FrameTheme | undefined {
	const fg = theme?.fg;
	if (typeof fg !== "function") return undefined;
	return {
		appearance: theme?.appearance,
		style: (text, options) => {
			const token = typeof options.fg === "string" ? options.fg : undefined;
			const styled = token ? fg.call(theme, token, text) : text;
			return options.bold && typeof theme?.bold === "function" ? theme.bold(styled) : styled;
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

/** Word-wrap to `width` cells; long words are hard-cut. */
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
				let rest = word;
				while (visibleWidth(rest) > cells) {
					out.push(rest.slice(0, cells));
					rest = rest.slice(cells);
				}
				line = rest;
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

function stepLine(step: StepState, width: number): string {
	const mark = statusMark(step.status);
	const id = width >= 24 ? `${step.step.id} ` : "";
	const files = width >= 40 && step.step.files && step.step.files !== "—" ? `  ${step.step.files}` : "";
	const why = step.status === "blocked" && step.reason ? ` · ${step.reason}` : "";
	return fitLabel(`${mark} ${id}${step.step.title}${why}${files}`, width - 2);
}

export function planFrame(input: PlanFrameInput): string[] {
	const { view, theme, paint = plainPaint, motion } = input;
	const width = Math.max(0, Math.floor(input.width));
	const inner = Math.max(0, width - 2);
	const budget = Math.max(1, (input.maxRows ?? 6) - 2);
	const { shown, hidden } = stepWindow(view.state.steps, budget);
	const rows = shown.map((step) => ` ${stepLine(step, width)}`);
	if (hidden > 0) {
		let extra = hidden;
		if (rows.length >= budget) {
			rows.pop();
			extra++;
		}
		rows.push(` ${fitLabel(`+ ${extra} more · /plan open`, inner)}`);
	}
	if (rows.length === 0) rows.push(` ${fitLabel("No steps yet · describe what to do", inner)}`);

	if (width < 16) return rows.map((row) => row.trim());
	const total = progressText(view.state);
	const hasSteps = progress(view.state).total > 0;
	return frameRows({
		theme,
		width,
		rows,
		color: "accent",
		corners: {
			topLeft: ` ${PLAN_MARKS.plan} ${paint("text", "Plan")} · ${fitLabel(view.title, Math.max(6, inner - 24))} `,
			topRight: hasSteps ? ` ${total} ${PLAN_MARKS.done} ` : "",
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
	const { view, handoff, model, plannedModel, notes = [], selectedStep } = input;
	const width = Math.max(16, Math.floor(input.width));
	const sections: ReviewSection[] = [];

	sections.push({ key: "goal", title: "Goal", rows: wrapText(view.goal || "(no goal recorded)", width) });

	if (view.doneWhen?.length) {
		sections.push({
			key: "doneWhen",
			title: "Done when",
			rows: view.doneWhen.map((item) => fitLabel(`${PLAN_MARKS.pending} ${item}`, width)),
		});
	}

	sections.push({
		key: "steps",
		title: "Steps",
		rows: view.state.steps.map((step) => {
			const cursor = step.step.id === selectedStep ? "›" : " ";
			const why = step.status === "blocked" && step.reason ? ` · ${step.reason}` : "";
			return fitLabel(`${cursor} ${statusMark(step.status)} ${step.step.id}  ${step.step.title}${why}`, width);
		}),
	});

	sections.push({
		key: "handoff",
		title: "Handoff",
		rows: [fitLabel(`${HANDOFF_COPY[handoff]}${input.handoffNote ? ` · ${input.handoffNote}` : ""}`, width)],
	});

	const modelLine = plannedModel && model && plannedModel !== model ? `planned ${plannedModel} → runs ${model}` : model || plannedModel || "current model";
	sections.push({ key: "model", title: "Model", rows: [fitLabel(modelLine, width)] });

	sections.push({
		key: "notes",
		title: `Notes ${notes.length > 0 ? `(${notes.length})` : ""}`.trim(),
		rows: notes.length > 0 ? notes.map((note) => fitLabel(`· ${note}`, width)) : [fitLabel("None yet · A to add one to the selected step", width)],
	});

	const issues: string[] = [];
	if (input.view.errorCount) issues.push(`${PLAN_MARKS.error} ${input.view.errorCount} blocking issue(s) — approve is disabled until fixed`);
	if (input.view.warningCount) issues.push(`${PLAN_MARKS.blocked} ${input.view.warningCount} warning(s)`);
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
}

export function choiceRows(input: ChoiceRowsInput): string[] {
	const width = Math.max(0, Math.floor(input.width));
	const numbered = input.numbered ?? input.options.length > 9;
	return input.options.map((option, index) => {
		const cursor = index === input.selected ? "›" : " ";
		const marker = PLAN_MARKS[option.marker ?? "none"];
		const number = numbered && index < 9 ? `${index + 1} ` : "";
		const note = option.note ?? (option.marker === "recommended" ? "recommended" : option.marker === "current" ? "current" : "");
		const left = `${cursor} ${number}${marker} ${option.label}`;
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
	width: number;
	theme?: FrameTheme;
}

/** Every suite row uses the same name column so targets line up across Tasks, Ask and Plan. */
const TOOL_NAME_WIDTH = 8;

const STEP_ROW: Record<string, { name: string; mark: string }> = {
	start: { name: "Started", mark: PLAN_MARKS.active },
	started: { name: "Started", mark: PLAN_MARKS.active },
	done: { name: "Done", mark: PLAN_MARKS.done },
	blocked: { name: "Blocked", mark: PLAN_MARKS.blocked },
	superseded: { name: "Dropped", mark: PLAN_MARKS.superseded },
	reset: { name: "Reopened", mark: PLAN_MARKS.pending },
};

function word(value: string | undefined): string {
	const text = (value ?? "").trim();
	return text ? text[0]!.toUpperCase() + text.slice(1).toLowerCase() : "Entry";
}

function target(id: string | undefined, detail: string | undefined): string {
	return [id?.trim(), detail?.trim()].filter(Boolean).join(" · ");
}

export function toolRow(input: ToolRowInput): string[] {
	const { tool, ok } = input;
	const marker = ok ? (tool === "plan_step" ? PLAN_MARKS.active : PLAN_MARKS.done) : PLAN_MARKS.error;
	if (!ok) {
		return toolRows({
			theme: input.theme,
			width: input.width,
			marker: PLAN_MARKS.error,
			name: "Plan",
			nameWidth: TOOL_NAME_WIDTH,
			detail: "",
			target: fitLabel(input.detail ?? "failed", Math.max(4, input.width - 20)),
		});
	}
	switch (tool) {
		case "plan_append":
			return toolRows({
				theme: input.theme,
				width: input.width,
				marker,
				name: word(input.verb),
				nameWidth: TOOL_NAME_WIDTH,
				target: target(input.entryId, input.detail),
			});
		case "plan_step": {
			const state = STEP_ROW[(input.verb ?? "").trim().toLowerCase()] ?? { name: word(input.verb), mark: marker };
			return toolRows({
				theme: input.theme,
				width: input.width,
				marker: state.mark,
				name: state.name,
				nameWidth: TOOL_NAME_WIDTH,
				target: target(input.target, input.detail),
			});
		}
		case "plan_propose":
			return toolRows({
				theme: input.theme,
				width: input.width,
				marker: PLAN_MARKS.plan,
				name: "Plan",
				nameWidth: TOOL_NAME_WIDTH,
				target: "proposed",
				detail: input.detail ?? "",
			});
		case "plan_ask":
			return toolRows({
				theme: input.theme,
				width: input.width,
				marker: PLAN_MARKS.question,
				name: "Asked",
				nameWidth: TOOL_NAME_WIDTH,
				target: target(input.entryId, input.detail),
			});
		case "plan_read":
			return toolRows({
				theme: input.theme,
				width: input.width,
				marker: PLAN_MARKS.plan,
				name: "Read",
				nameWidth: TOOL_NAME_WIDTH,
				target: input.detail ? `plan · ${input.detail}` : "plan",
			});
		default:
			return toolRows({ theme: input.theme, width: input.width, marker, name: "Plan", nameWidth: TOOL_NAME_WIDTH, target: input.detail ?? "" });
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
	const inner = Math.max(8, width - 4);
	const rows = [
		` ${wrapText(input.goal || input.title, inner)[0] ?? ""}`,
		` ${fitLabel(
			[
				input.plannedModel && input.model && input.plannedModel !== input.model ? `planned ${input.plannedModel} → running ${input.model}` : input.model ?? "",
				input.noteCount ? `${input.noteCount} note${input.noteCount === 1 ? "" : "s"}` : "",
			]
				.filter(Boolean)
				.join(" · ") || "no model recorded",
			inner,
		)}`,
	];
	if (width < 16) return rows.map((row) => row.trim());
	return frameRows({
		theme: input.theme,
		width,
		rows,
		color: "accent",
		corners: {
			topLeft: ` ${PLAN_MARKS.plan} ${paint("accent", "Executing plan")} · ${fitLabel(input.title, Math.max(6, inner - 22))} `,
			bottomLeft: ` ${fitLabel(`e expand · the plan stays on disk`, Math.max(6, inner - 4))} `,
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
