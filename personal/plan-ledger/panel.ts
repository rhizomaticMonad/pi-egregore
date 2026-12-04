/**
 * The approval panel (D2 §C) and the option lists it shares with every other
 * surface (D3).
 *
 * Plain objects, no pi-tui import: `render(width)` and `handleInput(data)` are
 * the whole contract, so the panel can be driven headlessly in tests and mounted
 * with `ctx.ui.custom` at runtime. Everything visual comes from
 * `presentation.ts`, so the panel cannot drift from the widget or the inspector.
 */

import { fitLabel, framePlacement, frameRows, placeWidth, railRows } from "./frame.ts";
import { actionBar, decodeKey, isChar, type KeyAction } from "./keys.ts";
import {
	PLAN_MARKS,
	choiceRows,
	frameThemeFrom,
	paintFrom,
	reviewSections,
	wrapText,
	type ChoiceOption,
	type PlanView,
	type UiTheme,
} from "./presentation.ts";
import { visibleWidth } from "./text.ts";

export type Handoff = "here" | "compact" | "fresh";

export interface ReviewNote {
	stepId: string;
	body: string;
}

export interface ReviewState {
	view: PlanView;
	handoff: Handoff;
	model?: string;
	plannedModel?: string;
	notes: ReviewNote[];
	selectedStep: string;
	/** Blocking validation messages; approve stays disabled while these exist. */
	issues: string[];
	/** Whether the fresh-session handoff is available in this context. */
	allowFresh?: boolean;
	height: number;
	help?: boolean;
}

export type ReviewDecision =
	| { action: "approve"; handoff: Handoff; model?: string }
	| { action: "cancel" }
	| { action: "model" }
	| { action: "note"; stepId: string }
	| { action: "edit" }
	| { action: "refine" }
	| { action: "abandon" };

export interface Component {
	render(width: number): string[];
	handleInput?(data: string): void;
	invalidate?(): void;
	focused?: boolean;
}

const HANDOFF_ORDER: Handoff[] = ["here", "compact", "fresh"];

export function nextHandoff(current: Handoff, allowFresh = true): Handoff {
	const order = allowFresh ? HANDOFF_ORDER : HANDOFF_ORDER.filter((value) => value !== "fresh");
	const index = order.indexOf(current);
	return order[(index + 1) % order.length] ?? "here";
}

/**
 * The review screen as a state machine: keys in, one decision out. Async work
 * (picking a model, typing a note, opening the editor) belongs to the caller,
 * which reopens the panel with the updated state.
 */
export class ReviewPanel implements Component {
	private state: ReviewState;
	private scroll = 0;
	focused = false;

	constructor(state: ReviewState, private done: (decision: ReviewDecision) => void, private theme?: UiTheme) {
		this.state = state;
	}

	setState(state: ReviewState): void {
		this.state = state;
	}

	get help(): boolean {
		return this.state.help === true;
	}

	private stepIndex(): number {
		const index = this.state.view.state.steps.findIndex((step) => step.step.id === this.state.selectedStep);
		return index < 0 ? 0 : index;
	}

	private moveStep(delta: number): void {
		const steps = this.state.view.state.steps;
		if (steps.length === 0) return;
		const index = Math.max(0, Math.min(steps.length - 1, this.stepIndex() + delta));
		this.state.selectedStep = steps[index].step.id;
	}

	handleInput(data: string): void {
		const key = decodeKey(data);
		if (!key) return;
		const page = Math.max(1, this.state.height - 4);

		if (isChar(key, "?")) {
			this.state.help = !this.state.help;
			this.scroll = 0;
			return;
		}
		if (this.state.help) {
			if (key.type === "escape") this.state.help = false;
			return;
		}
		switch (key.type) {
			case "escape":
				return this.done({ action: "cancel" });
			case "enter":
				if (this.state.issues.length > 0) return; // inline issues already explain why
				return this.done({ action: "approve", handoff: this.state.handoff, model: this.state.model });
			case "up":
				return this.moveStep(-1);
			case "down":
				return this.moveStep(1);
			case "pageUp":
				this.scroll = Math.max(0, this.scroll - page);
				return;
			case "pageDown":
				this.scroll += page;
				return;
			case "tab":
				this.scroll += page;
				return;
			case "shiftTab":
				this.scroll = Math.max(0, this.scroll - page);
				return;
			case "char":
				break;
			default:
				return;
		}
		if (isChar(key, "h")) {
			// Cycling handoff stays inside the panel: it is a field, not a dialog (D4).
			this.state.handoff = nextHandoff(this.state.handoff, this.state.allowFresh !== false);
			return;
		}
		if (isChar(key, "m")) return this.done({ action: "model" });
		if (isChar(key, "a")) return this.done({ action: "note", stepId: this.state.selectedStep });
		if (isChar(key, "e")) return this.done({ action: "edit" });
		if (isChar(key, "r")) return this.done({ action: "refine" });
		if (isChar(key, "x")) return this.done({ action: "abandon" });
		if (isChar(key, "j")) return this.moveStep(1);
		if (isChar(key, "k")) return this.moveStep(-1);
	}

	/** Body rows for the current width, before framing. */
	bodyRows(width: number): string[] {
		if (this.state.help) return this.helpRows(width);
		const sections = reviewSections({
			view: this.state.view,
			width,
			handoff: this.state.handoff,
			model: this.state.model,
			plannedModel: this.state.plannedModel,
			notes: this.state.notes.map((note) => `${note.stepId} · ${note.body}`),
			selectedStep: this.state.selectedStep,
		});
		const rows: string[] = [];
		for (const section of sections) {
			rows.push(fitLabel(section.title, width));
			for (const row of section.rows) rows.push(row);
			rows.push("");
		}
		return rows;
	}

	private helpRows(width: number): string[] {
		const lines = [
			"Keys",
			`${PLAN_MARKS.pending} ↑↓ / j k  move the selected step`,
			`${PLAN_MARKS.pending} PgUp / PgDn  scroll this panel`,
			`${PLAN_MARKS.pending} ↵  approve with the current handoff and model`,
			`${PLAN_MARKS.pending} H  cycle handoff: here → compact → fresh`,
			`${PLAN_MARKS.pending} M  choose the model that executes`,
			`${PLAN_MARKS.pending} A  add a review note to the selected step`,
			`${PLAN_MARKS.pending} E  edit the plan as Markdown`,
			`${PLAN_MARKS.pending} R  refine: send it back to the planner with notes`,
			`${PLAN_MARKS.pending} X  abandon this plan`,
			`${PLAN_MARKS.pending} esc  cancel, keep planning`,
			"",
			"Approving records the handoff and model in the ledger, then executes.",
		];
		return lines.map((line) => fitLabel(line, width));
	}

	render(width: number): string[] {
		const box = Math.max(0, Math.floor(width));
		const cells = placeWidth(box);
		const inset = cells >= 24 ? 1 : 0;
		const inner = Math.max(8, cells - 2 - 2 * inset);
		const body = this.bodyRows(inner);
		const visible = Math.max(3, this.state.height - 2);
		this.scroll = Math.max(0, Math.min(this.scroll, Math.max(0, body.length - visible)));
		const window = body.slice(this.scroll, this.scroll + visible);
		const hidden = body.length - window.length - this.scroll;
		if (hidden > 0) window.push(fitLabel(`↓ ${hidden} more · PgDn`, inner));

		const paint = paintFrom(this.theme);
		const counts = this.state.view.state.steps
			? `${this.state.view.state.steps.filter((step) => step.status === "done").length}/${this.state.view.state.steps.length}`
			: "";
		const blocked = this.state.issues.length > 0;
		const hint = blocked
			? `${PLAN_MARKS.error} ${this.state.issues[0]}`
			: actionBar(["↵ approve", "H handoff", "M model", "A note", "E edit", "R refine", "X abandon", "esc cancel"], Math.max(16, inner - 2));

		if (cells < 16) {
			// Too narrow for rails: keep the content, drop the frame.
			return [...window, fitLabel(hint, inner)].map((row) => row.trimEnd());
		}

		return railRows(
			frameRows({
				width: cells,
				theme: frameThemeFrom(this.theme),
				inset,
				color: blocked ? "warning" : "accent",
				rows: window,
				corners: {
					topLeft: ` ${paint("accent", "Approve plan")} · ${fitLabel(this.state.view.title, Math.max(6, inner - 20))} `,
					topRight: ` ${counts} `,
					bottomLeft: ` ${fitLabel(hint, Math.max(8, inner - 2))} `,
				},
			}),
			box,
		);
	}
}

// ---------------------------------------------------------------------------
// Dialogs (D3: every option list is rows inside a frame)
// ---------------------------------------------------------------------------

export interface UiHost {
	mode?: string;
	hasUI?: boolean;
	ui: {
		// Method-bivariant on purpose: the host's `custom` has its own TUI/Theme types,
	// and this interface only needs callability, not structural identity.
	custom?<T>(factory: (...args: any[]) => any, options?: any): Promise<T>;
		select?(title: string, options: string[]): Promise<string | undefined>;
		confirm?(title: string, message?: string): Promise<boolean>;
		input?(title: string, placeholder?: string): Promise<string | undefined>;
		notify?(message: string, level?: string): void;
	};
}

export interface TuiLike {
	requestRender?(): void;
	terminal?: { rows?: number };
}

const INPUT = framePlacement("input");
const PANEL = framePlacement("panel");

export class ChoiceDialog implements Component {
	private selected = 0;
	focused = false;
	constructor(
		private title: string,
		private options: ChoiceOption[],
		private done: (value: string | undefined) => void,
		private tui?: TuiLike,
		private theme?: UiTheme,
		private detail?: string,
	) {}

	handleInput(data: string): void {
		const key = decodeKey(data);
		if (!key) return;
		const count = this.options.length;
		if (key.type === "escape") return this.done(undefined);
		if (key.type === "enter") return this.done(this.options[this.selected]?.label);
		if (key.type === "up") this.selected = (this.selected - 1 + count) % count;
		else if (key.type === "down") this.selected = (this.selected + 1) % count;
		else if (key.type === "char" && /^[1-9]$/.test(key.value) && Number(key.value) <= count) {
			return this.done(this.options[Number(key.value) - 1]?.label);
		}
		this.tui?.requestRender?.();
	}

	render(width: number): string[] {
		const box = Math.max(0, Math.floor(width));
		const cells = placeWidth(box);
		if (cells < 16) return choiceRows({ options: this.options, selected: this.selected, width: cells }).map((row) => row.trimEnd());
		const inner = Math.max(10, cells - 4);
		const paint = paintFrom(this.theme);
		const body = [
			...(this.detail ? wrapText(this.detail, inner) : []),
			...(this.detail ? [""] : []),
			...choiceRows({ options: this.options, selected: this.selected, width: inner, numbered: this.options.length <= 9 }),
		];
		return railRows(
			frameRows({
				width: cells,
				theme: frameThemeFrom(this.theme),
				inset: 1,
				color: "accent",
				rows: body,
				corners: {
					topLeft: ` ${paint("accent", fitLabel(this.title, Math.max(8, inner - 4)))} `,
					bottomLeft: ` ${fitLabel("↑↓ move · ↵ choose · esc cancel", Math.max(8, inner - 2))} `,
				},
			}),
			box,
		);
	}
}

export class TextDialog implements Component {
	private value: string;
	focused = false;
	constructor(
		private title: string,
		initial: string,
		private placeholder: string,
		private done: (value: string | undefined) => void,
		private tui?: TuiLike,
		private theme?: UiTheme,
	) {
		this.value = initial;
	}

	handleInput(data: string): void {
		const key = decodeKey(data);
		if (!key) return;
		if (key.type === "escape") return this.done(undefined);
		if (key.type === "enter") return this.done(this.value);
		if (key.type === "backspace") this.value = this.value.slice(0, -1);
		else if (key.type === "char") this.value += key.value;
		this.tui?.requestRender?.();
	}

	render(width: number): string[] {
		const box = Math.max(0, Math.floor(width));
		const cells = placeWidth(box);
		const inner = Math.max(10, cells - 4);
		const paint = paintFrom(this.theme);
		const shown = this.value || this.placeholder;
		const line = `${PLAN_MARKS.plan} ${shown}`;
		const body = [fitLabel(this.placeholder && !this.value ? line : line, inner), ""];
		if (cells < 16) return body.map((row) => row.trimEnd());
		return railRows(
			frameRows({
				width: cells,
				theme: frameThemeFrom(this.theme),
				inset: 1,
				color: "accent",
				rows: body,
				corners: {
					topLeft: ` ${paint("accent", fitLabel(this.title, Math.max(8, inner - 4)))} `,
					bottomLeft: ` ${fitLabel("↵ save · esc cancel", Math.max(8, inner - 2))} `,
				},
			}),
			box,
		);
	}
}

export class ConfirmDialog implements Component {
	focused = false;
	constructor(
		private title: string,
		private message: string,
		private done: (value: boolean) => void,
		private theme?: UiTheme,
	) {}

	handleInput(data: string): void {
		const key = decodeKey(data);
		if (!key) return;
		if (key.type === "enter" || isChar(key, "y")) return this.done(true);
		if (key.type === "escape" || isChar(key, "n")) return this.done(false);
	}

	render(width: number): string[] {
		const box = Math.max(0, Math.floor(width));
		const cells = placeWidth(box);
		const inner = Math.max(10, cells - 4);
		const paint = paintFrom(this.theme);
		const body = this.message ? wrapText(this.message, inner) : [];
		if (cells < 16) return body.map((row) => row.trimEnd());
		return railRows(
			frameRows({
				width: cells,
				theme: frameThemeFrom(this.theme),
				inset: 1,
				color: "warning",
				rows: body,
				corners: {
					topLeft: ` ${paint("warning", fitLabel(this.title, Math.max(8, inner - 4)))} `,
					bottomLeft: ` ${fitLabel("↵ or y yes · esc or n no", Math.max(8, inner - 2))} `,
				},
			}),
			box,
		);
	}
}

/** True when this host can mount a framed component instead of a native dialog. */
export function canFrame(host: UiHost): boolean {
	return host.mode === "tui" && typeof host.ui.custom === "function";
}

/** Ask for one line of text. Resolves undefined when cancelled. */
export async function askText(host: UiHost, title: string, initial = "", placeholder = ""): Promise<string | undefined> {
	if (!canFrame(host)) return host.ui.input ? host.ui.input(title, initial || placeholder) : undefined;
	return host.ui.custom!<string | undefined>((tui, theme, _kb, done) => new TextDialog(title, initial, placeholder, done, tui, theme), INPUT.custom);
}

/** Ask for one of `options`. Markers live in the row, never in the label (D3). */
export async function askChoice(
	host: UiHost,
	title: string,
	options: ChoiceOption[],
	detail?: string,
): Promise<string | undefined> {
	if (options.length === 0) return undefined;
	if (!canFrame(host)) {
		if (!host.ui.select) return undefined;
		return host.ui.select(title, options.map((option) => option.label));
	}
	return host.ui.custom!<string | undefined>(
		(tui, theme, _kb, done) => new ChoiceDialog(title, options, done, tui, theme, detail),
		(options.length > 9 ? PANEL : INPUT).custom,
	);
}

/** Yes or no. Cancelling is no, matching every terminal confirm. */
export async function askConfirm(host: UiHost, title: string, message = ""): Promise<boolean> {
	if (!canFrame(host)) return host.ui.confirm ? host.ui.confirm(title, message) : false;
	return (await host.ui.custom!<boolean>((_tui, theme, _kb, done) => new ConfirmDialog(title, message, done, theme), INPUT.custom)) === true;
}

/** Mount the review panel and resolve with the user's first decision. */
export async function showReviewPanel(
	host: UiHost,
	state: ReviewState,
): Promise<ReviewDecision> {
	if (!canFrame(host)) return { action: "cancel" };
	const decision = await host.ui.custom!<ReviewDecision>(
		(tui, theme, _kb, done) => {
			const panel = new ReviewPanel({ ...state, height: state.height || PANEL.rows(tui.terminal?.rows) }, done, theme);
			return panel;
		},
		{ ...PANEL.custom },
	);
	return decision ?? { action: "cancel" };
}

export { visibleWidth };
