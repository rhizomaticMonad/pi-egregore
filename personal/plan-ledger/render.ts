/**
 * Transcript surfaces (D2 §E-G): one row per tool result, a collapsed execution
 * card, and one dim row per mode transition.
 *
 * Pure row builders plus a tiny component shim with semantic copy projection,
 * so `plan_*` rows share the suite's unified left rail and copy cleanly without
 * border glyphs. `details` on a tool result is what these render from — no
 * renderer reads the plan file.
 */

import { projectRailCopy, rememberCopyProjection, rememberFrameCopy } from "pi-agent-contracts/copy";
import { fitLabel, placeWidth, railRows, toolRows } from "./frame.ts";
import { PLAN_MARKS, executionCard, frameThemeFrom, paintFrom, toolRow, wrapText, type ToolRowInput, type UiTheme } from "./presentation.ts";

export interface RowComponent {
	render(width: number): string[];
	invalidate(): void;
	focused?: boolean;
}

/** Wrap a row builder as a pi Component. Draw inside the place: one blank rail
 * stays at each side, so Plan's rows share the same left edge and scrollbar
 * column as Egregore's transcript rows. */
export function rowComponent(render: (width: number) => string[], surfaceId = "plan-ledger:row", framed = false): RowComponent {
	let revision = 0;
	const component: RowComponent = {
		render(width: number) {
			const box = Math.max(0, Math.floor(width));
			if (box < 4) return render(box);
			const inner = placeWidth(box);
			const rows = railRows(render(inner), box);
			if (framed) {
				return rememberFrameCopy(component, surfaceId, box, rows, ++revision, { inset: inner >= 24 ? 1 : 0, rail: 1 });
			}
			return rememberCopyProjection(component, box, rows, projectRailCopy(surfaceId, box, rows, ++revision, 1));
		},
		invalidate() {},
	};
	return component;
}

export type PlanToolName = "plan_append" | "plan_step" | "plan_propose" | "plan_ask" | "plan_read";

export interface ToolDetails {
	tool: PlanToolName;
	ok: boolean;
	entryId?: string;
	verb?: string;
	stepId?: string;
	evidence?: string;
	reason?: string;
	body?: string;
	detail?: string;
	error?: string;
}

/**
 * One row when collapsed; the row plus wrapped rail-aligned notes when expanded.
 * Keeps the continuous `┃` vertical rail across both collapsed and expanded output.
 */
export function toolResultRows(details: ToolDetails | undefined, width: number, expanded: boolean, result?: ToolResultLike, theme?: UiTheme): string[] {
	const cells = Math.max(12, Math.floor(width));
	if (!details) return [];
	const paint = paintFrom(theme);
	const noteWidth = Math.max(8, cells - 4);
	const notes: string[] = [];

	if (!details.ok && details.error) {
		for (const line of wrapText(details.error, noteWidth)) notes.push(paint("error", line));
	}
	if (details.ok && expanded) {
		const extra = [details.body, details.evidence, details.reason].filter(Boolean).join("\n\n");
		if (extra) {
			for (const line of wrapText(extra, noteWidth)) notes.push(paint("muted", line));
		}
		if (details.tool === "plan_read") {
			const content = (result?.content ?? []).filter((part) => part.type === "text").map((part) => part.text ?? "").join("\n").trimEnd();
			if (content) {
				for (const line of content.split("\n")) {
					for (const wrapped of wrapText(line, noteWidth)) notes.push(paint("muted", wrapped));
				}
			}
		}
	}

	const outcome = details.tool === "plan_append" ? firstLine(details.body ?? "")
		: details.tool === "plan_step" ? firstLine(details.reason || details.evidence || "")
		: "";
	const input: ToolRowInput = {
		tool: details.tool,
		ok: details.ok,
		entryId: details.entryId,
		verb: details.verb,
		target: details.stepId ?? details.entryId,
		detail: details.ok ? details.detail ?? outcome : details.error ?? "failed",
		notes,
		width: cells,
		theme: frameThemeFrom(theme),
	};
	return toolRow(input);
}

export interface ExecutionSummary {
	title: string;
	goal: string;
	notes: number;
	steps: number;
}

/** Read the card straight from the prompt the model receives. */
export function parseExecutionPrompt(content: string): ExecutionSummary {
	const plan = content.split("<plan>")[1]?.split("</plan>")[0] ?? content;
	const title = /^#\s+(.+)$/m.exec(plan)?.[1]?.trim() ?? "Plan";
	const goalSection = /##\s+Goal\s*\n([\s\S]*?)(?:\n##\s|$)/.exec(plan)?.[1] ?? "";
	const goal = goalSection.replace(/\s+/g, " ").trim();
	const steps = [...plan.matchAll(/^\|\s*S\d+\s*\|/gm)].length;
	const noteSection = /##\s+Review notes\s*\n([\s\S]*?)(?:\n##\s|$)/.exec(content)?.[1] ?? "";
	const notes = noteSection.split("\n").filter((line) => /^-\s+\S/.test(line.trim())).length;
	return { title, goal, notes, steps };
}

interface ToolResultLike {
	details?: ToolDetails;
	content?: Array<{ type?: string; text?: string }>;
}

const CALL_VERBS: Record<PlanToolName, string> = {
	plan_append: "Recording",
	plan_step: "Updating",
	plan_propose: "Proposing",
	plan_ask: "Asking",
	plan_read: "Reading",
};

/** The same eight-cell name column every suite tool row uses. */
const TOOL_NAME_WIDTH = 8;

function arg(args: Record<string, unknown>, key: string): string {
	const value = args[key];
	return typeof value === "string" ? value.trim() : "";
}

function firstLine(value: string): string {
	return value.split("\n")[0]?.trim() ?? "";
}

/** The row shown while a plan tool is running, before its result exists. */
export function toolCallRows(tool: PlanToolName, args: Record<string, unknown>, width: number, theme?: UiTheme): string[] {
	const cells = Math.max(12, Math.floor(width));
	const name = CALL_VERBS[tool];
	const frameTheme = frameThemeFrom(theme);
	const row = (target: string, detail = "", marker: string = PLAN_MARKS.active): string[] =>
		toolRows({ theme: frameTheme, width: cells, railColor: "borderMuted", marker, markerColor: "accent", name, nameWidth: TOOL_NAME_WIDTH, target, detail });
	switch (tool) {
		case "plan_append":
			return row(arg(args, "kind") || "entry", firstLine(arg(args, "body")));
		case "plan_step": {
			const id = arg(args, "id");
			const status = arg(args, "status");
			return row([id, status].filter(Boolean).join(" ") || "step", firstLine(arg(args, "note") || arg(args, "evidence")));
		}
		case "plan_propose":
			return row(firstLine(arg(args, "title")) || "plan");
		case "plan_ask":
			return row(firstLine(arg(args, "question")) || "question", "", PLAN_MARKS.question);
		default: {
			const section = arg(args, "section");
			return row(section && section !== "all" ? `plan · ${section}` : "plan");
		}
	}
}

/** Call/result renderers for the plan tools, wired by tools.ts. Uses `renderShell: "self"`
 * so Pi does not wrap Plan's unified rail rows inside a second padded tinted box. */
export function toolRenderers(tool: PlanToolName) {
	return {
		renderShell: "self" as const,
		renderCall: (args: Record<string, unknown>, theme?: UiTheme) =>
			rowComponent((width: number) => toolCallRows(tool, args, width, theme), `plan-ledger:${tool}:call`),
		renderResult: (result: ToolResultLike | undefined, options?: { expanded?: boolean }, theme?: UiTheme) =>
			rowComponent((width: number) => toolResultRows(result?.details, width, options?.expanded === true, result, theme), `plan-ledger:${tool}:result`),
	};
}

export function executionRows(content: string, width: number, expanded: boolean, theme?: UiTheme): string[] {
	const cells = Math.max(12, Math.floor(width));
	const summary = parseExecutionPrompt(content);
	if (expanded) {
		const plan = content.split("<plan>")[1]?.split("</plan>")[0] ?? content;
		return plan
			.trimEnd()
			.split("\n")
			.flatMap((line) => wrapText(line, cells - 1))
			.map((line) => line.trimEnd());
	}
	return executionCard({
		title: summary.title,
		goal: summary.goal,
		noteCount: summary.notes,
		stepCount: summary.steps,
		width: cells,
		theme: frameThemeFrom(theme),
		paint: paintFrom(theme),
	});
}

export interface StateEntryData {
	enabled?: boolean;
	title?: string;
	slug?: string;
	status?: string;
	planModel?: string | null;
	implementModel?: string | null;
	/** Quiet records keep state without adding transcript noise. */
	display?: boolean;
}

/** One durable row per transition; scrollback keeps the history, not a widget. */
export function stateEntryRows(data: StateEntryData | undefined, width: number, theme?: UiTheme): string[] {
	if (data?.display === false) return [];
	const cells = Math.max(12, Math.floor(width));
	const paint = paintFrom(theme);
	const title = data?.title || data?.slug || "plan";
	const status = data?.status ?? "draft";
	const label = data?.enabled === true ? "plan" : status === "approved" ? "approved" : status === "done" ? "done" : status === "abandoned" ? "abandoned" : "off";
	const model = data?.implementModel || data?.planModel;
	return [fitLabel(`${paint("accent", PLAN_MARKS.plan)} ${paint("muted", label)} · ${paint("text", title)}${model ? paint("muted", ` · ${model}`) : ""}`, cells)];
}
