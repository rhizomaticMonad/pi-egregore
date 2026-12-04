/**
 * The plan inspector (`/plan open`).
 *
 * A full-screen overlay for reading the plan rather than deciding on it: every
 * step, its verification, its evidence, the notes attached to it, and the
 * ledger entries that mention it. Two panes at normal widths, one below 96
 * cells. Plain object, no pi-tui import, so it is driven headlessly in tests.
 */

import { fitLabel, framePlacement, frameRows, placeWidth, railRows } from "./frame.ts";
import { actionBar, decodeKey, isChar } from "./keys.ts";
import { statusMark, type LedgerEntry, type StepState, type StepStatus } from "./ledger.ts";
import { PLAN_MARKS, frameThemeFrom, paintFrom, wrapText, type Paint, type PlanView, type UiTheme } from "./presentation.ts";

export interface InspectorNote {
	stepId: string;
	body: string;
}

export interface InspectorInput {
	view: PlanView;
	entries: LedgerEntry[];
	notes?: InspectorNote[];
	height: number;
}

export interface Component {
	render(width: number): string[];
	handleInput?(data: string): void;
	invalidate?(): void;
	focused?: boolean;
}

const PANEL = framePlacement("panel");

export function statusWord(status: StepStatus): string {
	switch (status) {
		case "active":
			return "In progress";
		case "done":
			return "Done";
		case "blocked":
			return "Blocked";
		case "superseded":
			return "Dropped";
		default:
			return "Not started";
	}
}

/** Notes are ledger entries (`review-note`), so the inspector needs no session copy. */
export function notesFrom(entries: LedgerEntry[]): InspectorNote[] {
	return entries
		.filter((entry) => entry.verb === "review-note")
		.map((entry) => ({
			stepId: entry.refs[0] ?? "",
			body: entry.body.replace(/^\*\*Review note:\*\*\s*/i, "").trim(),
		}));
}

export class InspectorPanel implements Component {
	private index = 0;
	private pane: "steps" | "detail" = "steps";
	private leftScroll = 0;
	private rightScroll = 0;
	private query = "";
	private searching = false;
	private expanded = new Set<string>();
	private help = false;
	focused = false;

	constructor(
		private input: InspectorInput,
		private done: () => void,
		private theme?: UiTheme,
	) {}

	private allSteps(): StepState[] {
		return this.input.view.state.steps;
	}

	/** Steps matching the current query, by id, title, or files. */
	steps(): StepState[] {
		const query = this.query.trim().toLowerCase();
		if (!query) return this.allSteps();
		return this.allSteps().filter((step) =>
			`${step.step.id} ${step.step.title} ${step.step.files}`.toLowerCase().includes(query),
		);
	}

	selected(): StepState | undefined {
		const steps = this.steps();
		if (steps.length === 0) return undefined;
		return steps[Math.max(0, Math.min(steps.length - 1, this.index))];
	}

	get filter(): string {
		return this.query;
	}

	get isSearching(): boolean {
		return this.searching;
	}

	handleInput(data: string): void {
		const key = decodeKey(data);
		if (!key) return;

		if (this.searching) {
			if (key.type === "escape") {
				this.query = "";
				this.searching = false;
				this.index = 0;
			} else if (key.type === "enter") {
				this.searching = false;
			} else if (key.type === "backspace") {
				this.query = this.query.slice(0, -1);
				this.index = 0;
			} else if (key.type === "char") {
				this.query += key.value;
				this.index = 0;
			}
			return;
		}

		if (isChar(key, "?")) {
			this.help = !this.help;
			return;
		}
		if (this.help) {
			if (key.type === "escape") this.help = false;
			return;
		}

		switch (key.type) {
			case "escape":
				if (this.query) {
					this.query = "";
					this.index = 0;
					return;
				}
				return this.done();
			case "up":
				return this.move(-1);
			case "down":
				return this.move(1);
			case "tab":
				this.pane = this.pane === "steps" ? "detail" : "steps";
				return;
			case "pageUp":
				if (this.pane === "steps") this.leftScroll = Math.max(0, this.leftScroll - 5);
				else this.rightScroll = Math.max(0, this.rightScroll - 5);
				return;
			case "pageDown":
				if (this.pane === "steps") this.leftScroll += 5;
				else this.rightScroll += 5;
				return;
			case "enter": {
				const step = this.selected();
				if (!step) return;
				if (this.expanded.has(step.step.id)) this.expanded.delete(step.step.id);
				else this.expanded.add(step.step.id);
				return;
			}
			case "char":
				break;
			default:
				return;
		}
		if (key.type === "char" && key.value === "/") {
			this.searching = true;
			return;
		}
		if (isChar(key, "j")) return this.move(1);
		if (isChar(key, "k")) return this.move(-1);
	}

	private move(delta: number): void {
		const count = this.steps().length;
		if (count === 0) return;
		this.index = (this.index + delta + count) % count;
		this.rightScroll = 0;
	}

	/** Left pane: the step list with the shared glyphs. */
	stepRows(width: number): string[] {
		const steps = this.steps();
		if (steps.length === 0) return [fitLabel("No steps match", width)];
		return steps.map((step, index) => {
			const cursor = index === Math.max(0, Math.min(steps.length - 1, this.index)) ? "›" : " ";
			return fitLabel(`${cursor} ${statusMark(step.status)} ${step.step.id} ${step.step.title}`, width);
		});
	}

	/** Right pane: everything known about the selected step. */
	detailRows(step: StepState, width: number): string[] {
		const rows: string[] = [];
		const field = (label: string, value: string): void => {
			const wrapped = wrapText(value && value.trim() ? value : "—", Math.max(6, width - 11));
			rows.push(`${fitLabel(label, 9)} ${wrapped[0] ?? ""}`);
			for (const line of wrapped.slice(1)) rows.push(`${" ".repeat(9)} ${line}`);
		};

		rows.push(fitLabel(`${PLAN_MARKS.plan} ${step.step.id} · ${step.step.title}`, width));
		field("Status", statusWord(step.status));
		field("Files", step.step.files);
		field("Verify", step.step.verify);
		field("Evidence", step.evidence ?? "—");
		if (step.reason) field("Reason", step.reason);

		const notes = (this.input.notes ?? []).filter((note) => note.stepId === step.step.id);
		field("Notes", notes.length > 0 ? `${notes.length}` : "—");
		for (const note of notes) rows.push(fitLabel(`  · ${note.body}`, width));

		const entries = this.input.entries.filter((entry) => entry.refs.includes(step.step.id));
		rows.push("");
		rows.push(fitLabel(`Ledger · ${entries.length} entr${entries.length === 1 ? "y" : "ies"}`, width));
		const open = this.expanded.has(step.step.id);
		const shown = open ? entries : entries.slice(-3);
		for (const entry of shown) {
			rows.push(fitLabel(`  ${entry.id} · ${entry.verb} · ${entry.at}`, width));
			const first = entry.body.split("\n")[0]?.trim();
			if (first) rows.push(fitLabel(`    ${first}`, width));
		}
		if (!open && entries.length > 3) rows.push(fitLabel(`  ↵ show all ${entries.length}`, width));
		return rows.map((row) => fitLabel(row, width));
	}

	private helpRows(width: number): string[] {
		return [
			"Keys",
			"↑↓ / j k   move the selected step",
			"/          search by id, title, or files",
			"Tab        switch pane (steps / detail)",
			"PgUp PgDn  scroll the focused pane",
			"↵          expand or collapse this step's history",
			"?          toggle this help",
			"esc        clear the search, then close",
			"",
			"Evidence is the command and output recorded by plan_step(done).",
			"Review notes are the ledger entries left on a step before approval.",
		].map((line) => fitLabel(line, width));
	}

	render(width: number): string[] {
		const box = Math.max(0, Math.floor(width));
		const cells = placeWidth(box);
		const inset = cells >= 24 ? 1 : 0;
		const inner = Math.max(8, cells - 2 - 2 * inset);
		const visible = Math.max(4, this.input.height - 2);
		const paint = paintFrom(this.theme);
		const step = this.selected();

		if (this.help) {
			return this.frame(cells, inset, box, this.helpRows(inner), paint, "Keys", "");
		}

		const twoPane = inner >= 96 && step !== undefined;
		let body: string[];
		if (!twoPane) {
			const left = this.stepRows(inner).slice(0, 5);
			body = step ? [...left, "", ...this.detailRows(step, inner)] : left;
			body = this.slice(body, this.rightScroll, visible);
		} else {
			const leftWidth = Math.min(40, Math.max(28, Math.floor(inner * 0.38)));
			const rightWidth = Math.max(20, inner - leftWidth - 3);
			const left = this.stepRows(leftWidth);
			const right = step ? this.detailRows(step, rightWidth) : [];
			const leftWin = this.slice(left, this.leftScroll, visible);
			const rightWin = this.slice(right, this.rightScroll, visible);
			const height = Math.max(leftWin.length, rightWin.length);
			body = Array.from({ length: height }, (_, index) => {
				const a = fitLabel(leftWin[index] ?? "", leftWidth);
				const b = fitLabel(rightWin[index] ?? "", rightWidth);
				return `${a} ${paint("dim", "│")} ${b}`;
			});
		}

		const hint = this.searching
			? `/ ${this.query} · ↵ apply · esc clear`
			: actionBar(["↑↓ step", "/ search", "Tab pane", "↵ history", "? help", "esc close"], Math.max(16, inner - 2));
		const right = `${this.input.view.state.steps.filter((s) => s.status === "done").length}/${this.input.view.state.steps.length}`;
		return this.frame(cells, inset, box, body, paint, actionBar([`Plan · ${this.input.view.title}`], Math.max(16, inner)), right, hint);
	}

	private slice(rows: string[], scroll: number, visible: number): string[] {
		const max = Math.max(0, rows.length - visible);
		const start = Math.max(0, Math.min(scroll, max));
		return rows.slice(start, start + visible);
	}

	private frame(
		cells: number,
		inset: number,
		box: number,
		body: string[],
		paint: Paint,
		title: string,
		right: string,
		hint?: string,
	): string[] {
		if (cells < 16) return body.map((row) => row.trimEnd());
		return railRows(
			frameRows({
				width: cells,
				theme: frameThemeFrom(this.theme),
				inset,
				color: "accent",
				rows: body,
				corners: {
					topLeft: ` ${paint("accent", title)} `,
					topRight: right ? ` ${right} ` : "",
					bottomLeft: hint ? ` ${fitLabel(hint, Math.max(8, cells - 6))} ` : "",
				},
			}),
			box,
		);
	}
}

/** Mount the inspector and resolve when it closes. */
export async function showInspector(host: { mode?: string; ui: { custom?<T>(factory: (tui: unknown, theme: UiTheme, kb: unknown, done: (value: T) => void) => Component, options?: unknown): Promise<T> } }, input: InspectorInput): Promise<void> {
	if (host.mode !== "tui" || typeof host.ui.custom !== "function") return;
	await host.ui.custom<void>(
		(tui, theme, _kb, done) => new InspectorPanel({ ...input, height: input.height || PANEL.rows((tui as { terminal?: { rows?: number } })?.terminal?.rows) }, () => done(undefined), theme),
		{ ...PANEL.custom },
	);
}
