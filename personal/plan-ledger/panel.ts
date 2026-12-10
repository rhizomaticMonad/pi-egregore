/**
 * The approval panel (D2 §C) and the framed prompts it shares with every other
 * plan surface (D3).
 *
 * Uses real `pi-embeddable-frame` primitives (`frameRows`, `hintBar`, `scrollWindow`,
 * `sectionHeader`, `inheritSurface`) and semantic copy projections so Plan Ledger
 * looks, scrolls, and copies identically to the rest of the suite on both desktop
 * and phone terminals.
 */

import { rememberFrameCopy } from "pi-agent-contracts/copy";
import { fitLabel, framePlacement, frameRows, hintBar, inheritSurface, placeWidth, railRows, scrollWindow, sectionHeader } from "./frame.ts";
import { decodeKey, isChar } from "./keys.ts";
import {
	PLAN_MARKS,
	boldFrom,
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
	private copyRevision = 0;
	focused = false;

	constructor(
		state: ReviewState,
		private done: (decision: ReviewDecision) => void,
		private theme?: UiTheme,
		private tui?: TuiLike,
	) {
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

	handleMouse(event: MouseEventLike): { handled: boolean } | undefined {
		if (event.type === "wheel" && event.wheelDelta) {
			const delta = event.wheelDelta < 0 ? -2 : 2;
			this.scroll = Math.max(0, this.scroll + delta);
			this.tui?.requestRender?.();
			return { handled: true };
		}
		return undefined;
	}

	handleInput(data: string): void {
		const key = decodeKey(data);
		if (!key) return;
		const page = Math.max(1, this.state.height - 4);

		if (isChar(key, "?")) {
			this.state.help = !this.state.help;
			this.scroll = 0;
			this.tui?.requestRender?.();
			return;
		}
		if (this.state.help) {
			if (key.type === "escape") {
				this.state.help = false;
				this.tui?.requestRender?.();
			}
			return;
		}
		switch (key.type) {
			case "escape":
				return this.done({ action: "cancel" });
			case "enter":
				if (this.state.issues.length > 0) return; // inline issues already explain why
				return this.done({ action: "approve", handoff: this.state.handoff, model: this.state.model });
			case "up":
				this.moveStep(-1);
				this.tui?.requestRender?.();
				return;
			case "down":
				this.moveStep(1);
				this.tui?.requestRender?.();
				return;
			case "pageUp":
				this.scroll = Math.max(0, this.scroll - page);
				this.tui?.requestRender?.();
				return;
			case "pageDown":
				this.scroll += page;
				this.tui?.requestRender?.();
				return;
			case "tab":
				this.scroll += page;
				this.tui?.requestRender?.();
				return;
			case "shiftTab":
				this.scroll = Math.max(0, this.scroll - page);
				this.tui?.requestRender?.();
				return;
			case "char":
				break;
			default:
				return;
		}
		if (isChar(key, "h")) {
			// Cycling handoff stays inside the panel: it is a field, not a dialog (D4).
			this.state.handoff = nextHandoff(this.state.handoff, this.state.allowFresh !== false);
			this.tui?.requestRender?.();
			return;
		}
		if (isChar(key, "m")) return this.done({ action: "model" });
		if (isChar(key, "a")) return this.done({ action: "note", stepId: this.state.selectedStep });
		if (isChar(key, "e")) return this.done({ action: "edit" });
		if (isChar(key, "r")) return this.done({ action: "refine" });
		if (isChar(key, "x")) return this.done({ action: "abandon" });
		if (isChar(key, "j")) {
			this.moveStep(1);
			this.tui?.requestRender?.();
		} else if (isChar(key, "k")) {
			this.moveStep(-1);
			this.tui?.requestRender?.();
		}
	}

	/** Body rows for the current width, before framing. */
	bodyRows(width: number): string[] {
		if (this.state.help) return this.helpRows(width);
		const paint = paintFrom(this.theme);
		const frameTheme = frameThemeFrom(this.theme);
		const sections = reviewSections({
			view: this.state.view,
			width,
			handoff: this.state.handoff,
			model: this.state.model,
			plannedModel: this.state.plannedModel,
			notes: this.state.notes.map((note) => `${note.stepId} · ${note.body}`),
			selectedStep: this.state.selectedStep,
			paint,
		});
		const rows: string[] = [];
		for (const section of sections) {
			const headerColor = section.key === "issues" ? "warning" : "accent";
			rows.push(sectionHeader(section.title, width, frameTheme, headerColor, "borderMuted"));
			for (const row of section.rows) rows.push(row);
			rows.push("");
		}
		return rows;
	}

	private helpRows(width: number): string[] {
		const paint = paintFrom(this.theme);
		const lines = [
			paint("accent", "Keys"),
			`${PLAN_MARKS.pending} ↑↓ / j k  move the selected step`,
			`${PLAN_MARKS.pending} PgUp / PgDn  scroll this panel`,
			`${PLAN_MARKS.pending} Enter  approve with the current handoff and model`,
			`${PLAN_MARKS.pending} h  cycle handoff: here → compact → fresh`,
			`${PLAN_MARKS.pending} m  choose the model that executes`,
			`${PLAN_MARKS.pending} a  add a review note to the selected step`,
			`${PLAN_MARKS.pending} e  edit the plan as Markdown`,
			`${PLAN_MARKS.pending} r  refine: send it back to the planner with notes`,
			`${PLAN_MARKS.pending} x  abandon this plan`,
			`${PLAN_MARKS.pending} Esc  cancel, keep planning`,
			"",
			paint("muted", "Approving records the handoff and model in the ledger, then executes."),
		];
		return lines.map((line) => fitLabel(line, width));
	}

	render(width: number): string[] {
		const box = Math.max(0, Math.floor(width));
		const cells = placeWidth(box);
		const inset = cells >= 28 ? 1 : 0;
		const inner = Math.max(8, cells - 2 - 2 * inset);
		const body = this.bodyRows(inner);
		const visible = Math.max(3, this.state.height - 2);
		const paint = paintFrom(this.theme);
		const bold = boldFrom(this.theme);

		this.scroll = Math.max(0, Math.min(this.scroll, Math.max(0, body.length - visible)));
		const needsMore = body.length - this.scroll > visible;
		const sliceHeight = needsMore && visible > 1 ? visible - 1 : visible;
		const windowRows = body.slice(this.scroll, this.scroll + sliceHeight);
		const hidden = body.length - windowRows.length - this.scroll;
		if (hidden > 0) windowRows.push(paint("muted", fitLabel(`↓ ${hidden} more · PgDn`, inner)));

		const counts = this.state.view.state.steps
			? `${this.state.view.state.steps.filter((step) => step.status === "done").length}/${this.state.view.state.steps.length}`
			: "";
		const blocked = this.state.issues.length > 0;
		const hint = blocked
			? paint("error", `${PLAN_MARKS.error} ${this.state.issues[0]}`)
			: paint(
				"muted",
				hintBar([
					{ key: "↵", label: "approve", pin: true },
					{ key: "h", label: "handoff", priority: 2 },
					{ key: "m", label: "model", priority: 3 },
					{ key: "a", label: "note", priority: 4 },
					{ key: "e", label: "edit", priority: 5 },
					{ key: "r", label: "refine", priority: 6 },
					{ key: "x", label: "abandon", priority: 7 },
					{ key: "Esc", label: "cancel", pin: true },
				], Math.max(12, inner - 2)),
			);

		if (cells < 16) {
			return railRows([...windowRows, fitLabel(hint, inner)].map((row) => row.trimEnd()), box);
		}

		const borderTone = blocked ? "warning" : "accent";
		const frameTheme = frameThemeFrom(this.theme);
		const rendered = railRows(
			frameRows({
				width: cells,
				theme: frameTheme,
				inset,
				weight: "heavy",
				color: borderTone,
				surface: frameTheme ? (text, w) => inheritSurface(frameTheme, text, w) : undefined,
				rows: windowRows,
				corners: {
					topLeft: `${bold(paint(borderTone, "Approve plan"))} · ${fitLabel(this.state.view.title, Math.max(6, inner - 20))}`,
					topRight: counts ? paint("muted", counts) : "",
					bottomLeft: fitLabel(hint, Math.max(8, inner - 2)),
				},
			}),
			box,
		);
		return rememberFrameCopy(this, "plan-ledger:review", box, rendered, ++this.copyRevision, { inset, rail: 1 });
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
	private scrollOffset = 0;
	private rowTargets = new Map<number, number>();
	private copyRevision = 0;
	focused = false;
	constructor(
		private title: string,
		private options: ChoiceOption[],
		private done: (value: string | undefined) => void,
		private tui?: TuiLike,
		private theme?: UiTheme,
		private detail?: string,
	) {}

	handleMouse(event: MouseEventLike): { handled: boolean } | undefined {
		const count = this.options.length;
		if (!count) return undefined;
		if (event.type === "wheel" && event.wheelDelta) {
			const delta = event.wheelDelta < 0 ? -1 : 1;
			this.selected = Math.max(0, Math.min(count - 1, this.selected + delta));
			this.tui?.requestRender?.();
			return { handled: true };
		}
		if (event.button === "left" && (event.type === "press" || event.type === "click") && typeof event.y === "number") {
			const target = this.rowTargets.get(event.y);
			if (target !== undefined) {
				this.selected = target;
				if (event.type === "click") this.done(this.options[target]?.label);
				else this.tui?.requestRender?.();
				return { handled: true };
			}
		}
		return undefined;
	}

	handleInput(data: string): void {
		const key = decodeKey(data);
		if (!key) return;
		const count = this.options.length;
		if (key.type === "escape") return this.done(undefined);
		if (count === 0) return;
		if (key.type === "enter") return this.done(this.options[this.selected]?.label);
		if (key.type === "up" || isChar(key, "k")) this.selected = (this.selected - 1 + count) % count;
		else if (key.type === "down" || isChar(key, "j")) this.selected = (this.selected + 1) % count;
		else if (key.type === "pageUp") this.selected = Math.max(0, this.selected - 5);
		else if (key.type === "pageDown") this.selected = Math.min(count - 1, this.selected + 5);
		else if (key.type === "char" && /^[1-9]$/.test(key.value) && Number(key.value) <= count) {
			return this.done(this.options[Number(key.value) - 1]?.label);
		}
		this.tui?.requestRender?.();
	}

	render(width: number): string[] {
		const box = Math.max(0, Math.floor(width));
		const cells = placeWidth(box);
		const inset = cells >= 28 ? 1 : 0;
		const paint = paintFrom(this.theme);
		if (cells < 16) {
			return railRows(choiceRows({ options: this.options, selected: this.selected, width: cells, paint }).map((row) => row.trimEnd()), box);
		}
		const inner = Math.max(10, cells - 2 - 2 * inset);
		const detailRows = this.detail ? wrapText(this.detail, inner).map((line) => paint("muted", line)) : [];
		const detailGap = detailRows.length ? 1 : 0;
		const budget = Math.max(3, INPUT.rows(this.tui?.terminal?.rows) - 2 - detailRows.length - detailGap);
		const win = scrollWindow(this.options.length, this.selected, budget, this.scrollOffset);
		this.scrollOffset = win.offset;
		const allRows = choiceRows({ options: this.options, selected: this.selected, width: inner, numbered: this.options.length <= 9, paint });
		const shownRows = allRows.slice(win.start, win.end);
		const body = [
			...detailRows,
			...(detailRows.length ? [""] : []),
			...shownRows,
		];
		this.rowTargets = new Map();
		const firstOptionY = 1 + detailRows.length + detailGap;
		for (let i = 0; i < shownRows.length; i++) this.rowTargets.set(firstOptionY + i, win.start + i);
		const hint = hintBar([
			{ key: "↑↓", label: "move", priority: 2 },
			{ key: "↵", label: "choose", pin: true },
			{ key: "Esc", label: "cancel", pin: true },
			...(win.position ? [{ label: win.position, priority: 1 }] : []),
		], Math.max(10, inner - 2));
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
					topLeft: paint("accent", fitLabel(this.title, Math.max(8, inner - 4))),
					bottomLeft: paint("muted", fitLabel(hint, Math.max(8, inner - 2))),
				},
			}),
			box,
		);
		return rememberFrameCopy(this, "plan-ledger:choice", box, rendered, ++this.copyRevision, { inset, rail: 1 });
	}
}

export class TextDialog implements Component {
	private value: string;
	private cursor: number;
	private copyRevision = 0;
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
		this.cursor = initial.length;
	}

	handleInput(data: string): void {
		// Support multi-character pasted text cleanly.
		if (data.length > 1 && !data.startsWith("\x1b")) {
			const clean = data.replace(/[\r\n]+/g, " ");
			this.value = this.value.slice(0, this.cursor) + clean + this.value.slice(this.cursor);
			this.cursor += clean.length;
			this.tui?.requestRender?.();
			return;
		}
		if (data === "\x1b[D") {
			this.cursor = Math.max(0, this.cursor - 1);
			this.tui?.requestRender?.();
			return;
		}
		if (data === "\x1b[C") {
			this.cursor = Math.min(this.value.length, this.cursor + 1);
			this.tui?.requestRender?.();
			return;
		}
		if (data === "\x1b[H" || data === "\x01") {
			this.cursor = 0;
			this.tui?.requestRender?.();
			return;
		}
		if (data === "\x1b[F" || data === "\x05") {
			this.cursor = this.value.length;
			this.tui?.requestRender?.();
			return;
		}
		if (data === "\x15") {
			this.value = this.value.slice(this.cursor);
			this.cursor = 0;
			this.tui?.requestRender?.();
			return;
		}
		const key = decodeKey(data);
		if (!key) return;
		if (key.type === "escape") return this.done(undefined);
		if (key.type === "enter") return this.done(this.value);
		if (key.type === "backspace") {
			if (this.cursor > 0) {
				this.value = this.value.slice(0, this.cursor - 1) + this.value.slice(this.cursor);
				this.cursor--;
			}
		} else if (key.type === "char") {
			this.value = this.value.slice(0, this.cursor) + key.value + this.value.slice(this.cursor);
			this.cursor += key.value.length;
		}
		this.tui?.requestRender?.();
	}

	render(width: number): string[] {
		const box = Math.max(0, Math.floor(width));
		const cells = placeWidth(box);
		const inset = cells >= 28 ? 1 : 0;
		const inner = Math.max(10, cells - 2 - 2 * inset);
		const paint = paintFrom(this.theme);
		const shown = this.value ? paint("text", this.value) : paint("muted", this.placeholder);
		const line = `${paint("accent", PLAN_MARKS.plan)} ${shown}`;
		const body = [fitLabel(line, inner), ""];
		if (cells < 16) return railRows(body.map((row) => row.trimEnd()), box);
		const frameTheme = frameThemeFrom(this.theme);
		const hint = hintBar([
			{ key: "↵", label: "save", pin: true },
			{ key: "Esc", label: "cancel", pin: true },
		], Math.max(10, inner - 2));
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
					topLeft: paint("accent", fitLabel(this.title, Math.max(8, inner - 4))),
					bottomLeft: paint("muted", fitLabel(hint, Math.max(8, inner - 2))),
				},
			}),
			box,
		);
		return rememberFrameCopy(this, "plan-ledger:text", box, rendered, ++this.copyRevision, { inset, rail: 1 });
	}
}

export class ConfirmDialog implements Component {
	private copyRevision = 0;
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
		const inset = cells >= 28 ? 1 : 0;
		const inner = Math.max(10, cells - 2 - 2 * inset);
		const paint = paintFrom(this.theme);
		const body = this.message ? wrapText(this.message, inner).map((line) => paint("text", line)) : [];
		if (cells < 16) return railRows(body.map((row) => row.trimEnd()), box);
		const frameTheme = frameThemeFrom(this.theme);
		const hint = hintBar([
			{ key: "↵ or y", label: "yes", pin: true },
			{ key: "Esc or n", label: "no", pin: true },
		], Math.max(10, inner - 2));
		const rendered = railRows(
			frameRows({
				width: cells,
				theme: frameTheme,
				inset,
				weight: "heavy",
				color: "warning",
				surface: frameTheme ? (text, w) => inheritSurface(frameTheme, text, w) : undefined,
				rows: body,
				corners: {
					topLeft: paint("warning", fitLabel(this.title, Math.max(8, inner - 4))),
					bottomLeft: paint("muted", fitLabel(hint, Math.max(8, inner - 2))),
				},
			}),
			box,
		);
		return rememberFrameCopy(this, "plan-ledger:confirm", box, rendered, ++this.copyRevision, { inset, rail: 1 });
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

/** Ask for one of `options`. Markers live in the row, never in the label (D3).
 * Always uses `input` placement with internal scrolling, keeping Law 2 intact. */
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
		INPUT.custom,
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
			const panel = new ReviewPanel({ ...state, height: state.height || PANEL.rows(tui.terminal?.rows) }, done, theme, tui);
			return panel;
		},
		{ ...PANEL.custom },
	);
	return decision ?? { action: "cancel" };
}

export { visibleWidth };
