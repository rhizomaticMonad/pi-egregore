/**
 * Transcript surfaces (D2 §E-G): one row per tool result, a collapsed execution
 * card, and one dim row per mode transition.
 *
 * Pure row builders plus a tiny component shim, so the shapes are testable and
 * the extension never imports pi-tui here. `details` on a tool result is what
 * these render from — no renderer reads the plan file.
 */

import { fitLabel } from "./frame.ts";
import { PLAN_MARKS, executionCard, toolRow, wrapText, type ToolRowInput } from "./presentation.ts";

export interface RowComponent {
	render(width: number): string[];
	invalidate(): void;
	focused?: boolean;
}

/** Wrap a row builder as a pi Component. */
export function rowComponent(render: (width: number) => string[]): RowComponent {
	return {
		render,
		invalidate() {},
	};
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
 * One row when collapsed; the row plus wrapped detail when expanded. No state
 * line, no paragraph — a tool result should never push the conversation down.
 */
export function toolResultRows(details: ToolDetails | undefined, width: number, expanded: boolean): string[] {
	const cells = Math.max(12, Math.floor(width));
	if (!details) return [];
	const input: ToolRowInput = {
		tool: details.tool,
		ok: details.ok,
		entryId: details.entryId,
		verb: details.verb,
		target: details.stepId ?? details.entryId,
		detail: details.ok
			? details.tool === "plan_propose"
				? details.detail
				: details.detail ?? details.verb
			: details.error ?? "failed",
		width: cells,
	};
	const rows = toolRow(input);
	if (!details.ok && details.error) rows.push(...wrapText(details.error, cells - 4).map((line) => fitLabel(`  ${line}`, cells)));
	if (details.ok && expanded) {
		const extra = [details.body, details.evidence, details.reason].filter(Boolean).join("\n\n");
		if (extra) {
			for (const line of wrapText(extra, cells - 4)) rows.push(fitLabel(`  ${line}`, cells));
			rows.push("");
		}
	}
	return rows;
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

/** Call/result renderers for the plan tools, wired by tools.ts. */
export function toolRenderers(tool: PlanToolName) {
	return {
		renderCall: (args: Record<string, unknown>) => {
			const label = callLabel(tool, args);
			return rowComponent((width: number) => [fitLabel(`· ${tool}${label ? ` ${label}` : ""}`, Math.max(4, Math.floor(width)))]);
		},
		renderResult: (result: { details?: ToolDetails } | undefined, options?: { expanded?: boolean }) =>
			rowComponent((width: number) => toolResultRows(result?.details, width, options?.expanded === true)),
	};
}

function callLabel(tool: PlanToolName, args: Record<string, unknown>): string {
	const text = (value: unknown): string => (typeof value === "string" ? value : "");
	switch (tool) {
		case "plan_append":
			return text(args.kind);
		case "plan_step":
			return [text(args.id), text(args.status)].filter(Boolean).join(" ");
		case "plan_propose":
			return text(args.title);
		case "plan_ask":
			return text(args.question);
		default:
			return text(args.section);
	}
}
export function executionRows(content: string, width: number, expanded: boolean): string[] {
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
	});
}

export interface StateEntryData {
	enabled?: boolean;
	slug?: string;
	status?: string;
	planModel?: string | null;
	implementModel?: string | null;
}

/** One durable row per transition; scrollback keeps the history, not a widget. */
export function stateEntryRows(data: StateEntryData | undefined, width: number): string[] {
	const cells = Math.max(12, Math.floor(width));
	const slug = data?.slug || "plan";
	const status = data?.status ?? "draft";
	const label = data?.enabled === true ? "plan" : status === "approved" ? "approved" : status === "done" ? "done" : status === "abandoned" ? "abandoned" : "off";
	const model = data?.implementModel || data?.planModel;
	return [fitLabel(`${PLAN_MARKS.plan} ${label} · ${slug}${model ? ` · ${model}` : ""}`, cells)];
}
