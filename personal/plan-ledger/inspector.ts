/**
 * The plan inspector (`/plan open`).
 *
 * A bottom-anchored panel for reading the plan: every step, its verification,
 * its evidence, the notes attached to it, and the ledger entries that mention
 * it. Two panes at desktop widths (>= 96 cells), and a clean scrollable
 * single-column layout on phones and narrow splits.
 */

import { rememberFrameCopy } from "pi-agent-contracts/copy";
import { fitLabel, framePlacement, frameRows, hintBar, inheritSurface, placeWidth, railRows, scrollWindow, sectionHeader } from "./frame.ts";
import { decodeKey, isChar } from "./keys.ts";
import { statusMark, type LedgerEntry, type StepState, type StepStatus } from "./ledger.ts";
import { PLAN_MARKS, boldFrom, frameThemeFrom, paintFrom, stepTone, wrapText, type Paint, type PlanView, type UiTheme } from "./presentation.ts";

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

export interface MouseEventLike {
	type?: string;
	button?: string;
	wheelDelta?: number;
	y?: number;
}

export interface Component {
	render(width: number): string[];
	handleInput?(data: string): void;
	handleMouse?(event: MouseEventLike): { handled: boolean } | undefined;
	invalidate?(): void;
	focused?: boolean;
}

export interface InspectorTui {
	requestRender?(): void;
	terminal?: { rows?: number };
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
	private copyRevision = 0;
	private stepTargets = new Map<number, number>();
	focused = false;

	constructor(
		private input: InspectorInput,
		private done: () => void,
		private theme?: UiTheme,
		private tui?: InspectorTui,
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

	handleMouse(event: MouseEventLike): { handled: boolean } | undefined {
		if (event.type === "wheel" && event.wheelDelta) {
			const delta = event.wheelDelta < 0 ? -1 : 1;
			if (this.pane === "detail") this.rightScroll = Math.max(0, this.rightScroll + delta * 2);
			else this.move(delta);
			this.tui?.requestRender?.();
			return { handled: true };
		}
		if (event.button === "left" && (event.type === "press" || event.type === "click") && typeof event.y === "number") {
			const idx = this.stepTargets.get(event.y);
			if (idx !== undefined) {
				this.index = idx;
				this.rightScroll = 0;
				this.tui?.requestRender?.();
				return { handled: true };
			}
		}
		return undefined;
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
			this.tui?.requestRender?.();
			return;
		}

		if (isChar(key, "?")) {
			this.help = !this.help;
			this.tui?.requestRender?.();
			return;
		}
		if (this.help) {
			if (key.type === "escape") {
				this.help = false;
				this.tui?.requestRender?.();
			}
			return;
		}

		switch (key.type) {
			case "escape":
				if (this.query) {
					this.query = "";
					this.index = 0;
					this.tui?.requestRender?.();
					return;
				}
				return this.done();
			case "up":
				this.move(-1);
				this.tui?.requestRender?.();
				return;
			case "down":
				this.move(1);
				this.tui?.requestRender?.();
				return;
			case "tab":
				this.pane = this.pane === "steps" ? "detail" : "steps";
				this.tui?.requestRender?.();
				return;
			case "pageUp":
				if (this.pane === "steps") this.leftScroll = Math.max(0, this.leftScroll - 5);
				else this.rightScroll = Math.max(0, this.rightScroll - 5);
				this.tui?.requestRender?.();
				return;
			case "pageDown":
				if (this.pane === "steps") this.leftScroll += 5;
				else this.rightScroll += 5;
				this.tui?.requestRender?.();
				return;
			case "enter": {
				const step = this.selected();
				if (!step) return;
				if (this.expanded.has(step.step.id)) this.expanded.delete(step.step.id);
				else this.expanded.add(step.step.id);
				this.tui?.requestRender?.();
				return;
			}
			case "char":
				break;
			default:
				return;
		}
		if (key.type === "char" && key.value === "/") {
			this.searching = true;
			this.tui?.requestRender?.();
			return;
		}
		if (isChar(key, "j")) {
			this.move(1);
			this.tui?.requestRender?.();
		} else if (isChar(key, "k")) {
			this.move(-1);
			this.tui?.requestRender?.();
		}
	}

	private move(delta: number): void {
		const count = this.steps().length;
		if (count === 0) return;
		this.index = (this.index + delta + count) % count;
		this.rightScroll = 0;
	}

	/** Left pane: the step list with shared glyphs and semantic colors. */
	stepRows(width: number): string[] {
		const paint = paintFrom(this.theme);
		const bold = boldFrom(this.theme);
		const steps = this.steps();
		if (steps.length === 0) return [paint("muted", fitLabel("No steps match", width))];
		const activeIndex = Math.max(0, Math.min(steps.length - 1, this.index));
		return steps.map((step, index) => {
			const on = index === activeIndex;
			const cursor = on ? paint("accent", "›") : " ";
			const mark = paint(stepTone(step.status), statusMark(step.status));
			const id = paint(on ? "accent" : "muted", step.step.id);
			const title = on ? bold(paint("text", step.step.title)) : paint("text", step.step.title);
			return fitLabel(`${cursor} ${mark} ${id} ${title}`, width);
		});
	}

	/** Right pane: everything known about the selected step. */
	detailRows(step: StepState, width: number): string[] {
		const paint = paintFrom(this.theme);
		const bold = boldFrom(this.theme);
		const frameTheme = frameThemeFrom(this.theme);
		const rows: string[] = [];
		const labelWidth = width < 38 ? 8 : 9;
		const field = (label: string, value: string, tone: "text" | "warning" | "success" | "muted" = "text"): void => {
			const wrapped = wrapText(value && value.trim() ? value : "—", Math.max(6, width - labelWidth - 1));
			const paddedLabel = fitLabel(label, labelWidth).padEnd(labelWidth);
			rows.push(`${paint("muted", paddedLabel)} ${paint(tone, wrapped[0] ?? "")}`);
			for (const line of wrapped.slice(1)) rows.push(`${" ".repeat(labelWidth)} ${paint(tone, line)}`);
		};

		rows.push(fitLabel(`${paint("accent", PLAN_MARKS.plan)} ${bold(paint("text", `${step.step.id} · ${step.step.title}`))}`, width));
		field("Status", statusWord(step.status), step.status === "blocked" ? "warning" : step.status === "done" ? "success" : "text");
		field("Files", step.step.files);
		field("Verify", step.step.verify);
		field("Evidence", step.evidence ?? "—");
		if (step.reason) field("Reason", step.reason, "warning");

		const notes = (this.input.notes ?? []).filter((note) => note.stepId === step.step.id);
		field("Notes", notes.length > 0 ? `${notes.length}` : "—");
		for (const note of notes) rows.push(fitLabel(`  ${paint("accent", "·")} ${paint("text", note.body)}`, width));

		const entries = this.input.entries.filter((entry) => entry.refs.includes(step.step.id));
		rows.push("");
		rows.push(sectionHeader(`Ledger · ${entries.length} entr${entries.length === 1 ? "y" : "ies"}`, width, frameTheme, "accent", "borderMuted"));
		const open = this.expanded.has(step.step.id);
		const shown = open ? entries : entries.slice(-3);
		for (const entry of shown) {
			rows.push(paint("muted", fitLabel(`  ${entry.id} · ${entry.verb} · ${entry.at}`, width)));
			const first = entry.body.split("\n")[0]?.trim();
			if (first) rows.push(paint("text", fitLabel(`    ${first}`, width)));
		}
		if (!open && entries.length > 3) rows.push(paint("accent", fitLabel(`  Enter show all ${entries.length}`, width)));
		return rows.map((row) => fitLabel(row, width));
	}

	private helpRows(width: number): string[] {
		const paint = paintFrom(this.theme);
		return [
			paint("accent", "Keys"),
			"↑↓ / j k   move the selected step",
			"/          search by id, title, or files",
			"Tab        switch pane (steps / detail)",
			"PgUp PgDn  scroll the focused pane",
			"Enter      expand or collapse this step's history",
			"?          toggle this help",
			"Esc        clear the search, then close",
			"",
			paint("muted", "Evidence is the command and output recorded by plan_step(done)."),
			paint("muted", "Review notes are the ledger entries left on a step before approval."),
		].map((line) => fitLabel(line, width));
	}

	render(width: number): string[] {
		const box = Math.max(0, Math.floor(width));
		const cells = placeWidth(box);
		const inset = cells >= 28 ? 1 : 0;
		const inner = Math.max(8, cells - 2 - 2 * inset);
		const visible = Math.max(4, this.input.height - 2);
		const paint = paintFrom(this.theme);
		const step = this.selected();
		this.stepTargets = new Map();

		if (this.help) {
			return this.frame(cells, inset, box, this.helpRows(inner), paint, "Keys", "", "Esc close");
		}

		const twoPane = inner >= 96 && step !== undefined;
		let body: string[];
		if (!twoPane) {
			// Phone / narrow split: keep the selected step always visible inside a compact window.
			const allStepRows = this.stepRows(inner);
			const listBudget = Math.min(allStepRows.length, Math.max(2, Math.min(5, Math.floor(visible * 0.35))));
			const stepWin = scrollWindow(allStepRows.length, this.index, listBudget, this.leftScroll);
			this.leftScroll = stepWin.offset;
			const shownSteps = allStepRows.slice(stepWin.start, stepWin.end);
			for (let i = 0; i < shownSteps.length; i++) this.stepTargets.set(1 + i, stepWin.start + i);
			const detailBudget = Math.max(1, visible - shownSteps.length - (step ? 1 : 0));
			const detail = step ? this.slice(this.detailRows(step, inner), this.rightScroll, detailBudget) : [];
			body = step ? [...shownSteps, "", ...detail] : shownSteps;
		} else {
			const leftWidth = Math.min(40, Math.max(28, Math.floor(inner * 0.38)));
			const rightWidth = Math.max(20, inner - leftWidth - 3);
			const left = this.stepRows(leftWidth);
			const right = step ? this.detailRows(step, rightWidth) : [];
			const leftWinBounds = scrollWindow(left.length, this.index, visible, this.leftScroll);
			this.leftScroll = leftWinBounds.offset;
			const leftWin = left.slice(leftWinBounds.start, leftWinBounds.end);
			for (let i = 0; i < leftWin.length; i++) this.stepTargets.set(1 + i, leftWinBounds.start + i);
			const rightWin = this.slice(right, this.rightScroll, visible);
			const height = Math.max(leftWin.length, rightWin.length);
			body = Array.from({ length: height }, (_, index) => {
				const a = fitLabel(leftWin[index] ?? "", leftWidth);
				const b = fitLabel(rightWin[index] ?? "", rightWidth);
				return `${a} ${paint("dim", "│")} ${b}`;
			});
		}

		const hint = this.searching
			? `/ ${this.query} · Enter apply · Esc clear`
			: hintBar([
				{ key: "↑↓", label: "step", priority: 2 },
				{ key: "/", label: "search", priority: 3 },
				...(twoPane ? [{ key: "Tab", label: "pane", priority: 4 }] : []),
				{ key: "Enter", label: "history", pin: true },
				{ key: "?", label: "help", priority: 1 },
				{ key: "Esc", label: "close", pin: true },
			], Math.max(12, inner - 2));
		const doneCount = this.input.view.state.steps.filter((s) => s.status === "done").length;
		const totalCount = this.input.view.state.steps.length;
		const right = `${doneCount}/${totalCount}`;
		return this.frame(cells, inset, box, body, paint, `Plan · ${this.input.view.title}`, right, hint);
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
		if (cells < 16) return railRows(body.map((row) => row.trimEnd()), box);
		const frameTheme = frameThemeFrom(this.theme);
		const rendered = railRows(
			frameRows({
				width: cells,
				theme: frameTheme,
				inset,
				weight: "heavy",
				color: "accent",
				surface: frameTheme ? (text, w) => inheritSurface(frameTheme, text, w) : undefined,
				rows: body,
				corners: {
					topLeft: paint("accent", fitLabel(title, Math.max(8, cells - 14))),
					topRight: right ? paint("muted", right) : "",
					bottomLeft: hint ? paint("muted", fitLabel(hint, Math.max(8, cells - 6))) : "",
				},
			}),
			box,
		);
		return rememberFrameCopy(this, "plan-ledger:inspector", box, rendered, ++this.copyRevision, { inset, rail: 1 });
	}
}

/** Mount the inspector and resolve when it closes. */
export async function showInspector(host: { mode?: string; ui: { custom?<T>(factory: (tui: unknown, theme: UiTheme, kb: unknown, done: (value: T) => void) => Component, options?: unknown): Promise<T> } }, input: InspectorInput): Promise<void> {
	if (host.mode !== "tui" || typeof host.ui.custom !== "function") return;
	await host.ui.custom<void>(
		(tui, theme, _kb, done) => new InspectorPanel(
			{ ...input, height: input.height || PANEL.rows((tui as InspectorTui)?.terminal?.rows) },
			() => done(undefined),
			theme,
			tui as InspectorTui,
		),
		{ ...PANEL.custom },
	);
}
