/**
 * The /portal surface: one waiting-first list of Pi agents in the current Rex
 * session. It owns presentation and input only; Rex reads and focus live in
 * rex.ts, and all ordering and naming lives in model.ts.
 *
 * There is deliberately one column at every width. Rows carry status, age and
 * tab inline; Space expands the selected row for full detail. No permanent
 * side-by-side pane.
 */

import { rememberFrameCopy } from "pi-agent-contracts/copy";
import { frameRows } from "./frame.ts";
import { decodeKey, isChar } from "./keys.ts";
import { targetFor, type PortalSnapshot, type PortalTarget } from "./model.ts";
import { fitLabel, padToWidth, sanitizeDisplayText, visibleWidth, wrapText } from "./text.ts";

export interface PortalTheme {
	fg?(role: string, text: string): string;
	bold?(text: string): string;
	bg?(role: string, text: string): string;
}

export type PortalResult = { action: "focus"; blockId: string } | { action: "stay" } | undefined;

export type FocusResult = { ok: true } | { ok: false; message: string };

/** The subset of Pi's keybindings the surface needs; injected so tests stay headless. */
export interface PortalKeys {
	up(data: string): boolean;
	down(data: string): boolean;
	pageUp(data: string): boolean;
	pageDown(data: string): boolean;
	confirm(data: string): boolean;
	cancel(data: string): boolean;
}

export interface PortalSurfaceOptions {
	theme: PortalTheme;
	height: () => number;
	requestRender: () => void;
	load: (signal: AbortSignal) => Promise<PortalSnapshot>;
	focus: (target: PortalTarget, signal: AbortSignal) => Promise<FocusResult>;
	close: (result?: PortalResult) => void;
	keys?: PortalKeys;
	/** Paint one frame cell from the wall-clock energy; labels are not passed here. */
	paintBorder?: (text: string, x: number, y: number, width: number, height: number) => string;
	/** Whether the energy is turning right now; false leaves a still rainbow. */
	animate?: () => boolean;
}

interface BodyEntry {
	text: string;
	targetId?: string;
}

interface Body {
	lines: string[];
	hint: string;
	scrolling: boolean;
	position: string;
}

const INDENT = "     ";
const MAX_FRAME = 110;

function errorMessage(error: unknown): string {
	return sanitizeDisplayText(error instanceof Error ? error.message : String(error)) || "Rex could not complete that call.";
}

function glyph(target: PortalTarget): string {
	if (target.attention === "unread" && target.state === "done") return "●";
	if (target.state === "blocked") return "!";
	if (target.state === "error") return "×";
	if (target.state === "done") return "✓";
	if (target.state === "working") return "◉";
	return "·";
}

function tone(target: PortalTarget): "warning" | "error" | "success" | "mdLink" | "muted" {
	if (target.state === "blocked") return "warning";
	if (target.state === "error") return "error";
	if (target.attention === "unread") return "success";
	if (target.state === "done") return "muted";
	if (target.state === "working") return "mdLink";
	return "muted";
}

function stateLabel(target: PortalTarget): string {
	if (target.state === "blocked") return target.kind ?? "waiting";
	if (target.state === "error") return target.attention === "read" ? "failed · read" : "failed";
	if (target.state === "done") return target.attention === "read" ? "read" : "unread";
	if (target.state === "working") return "working";
	if (target.state === "idle") return "idle";
	return "not reporting";
}

function shortId(blockId: string): string {
	return blockId.replace(/^block:/, "").slice(0, 8);
}

export class PortalSurface {
	focused = false;
	private snapshot: PortalSnapshot | undefined;
	private loading = true;
	private error: string | undefined;
	private inlineError: string | undefined;
	private busy = false;
	private closed = false;
	private selectedBlockId: string | undefined;
	private expandedBlockId: string | undefined;
	private searching = false;
	private query = "";
	private controller: AbortController | undefined;
	private focusController: AbortController | undefined;
	private timer: ReturnType<typeof setInterval> | undefined;
	private rowTargets = new Map<number, string>();
	private copyRevision = 0;

	constructor(private readonly options: PortalSurfaceOptions) {}

	start(): void {
		if (this.options.animate) {
			this.timer = setInterval(() => {
				if (!this.closed && this.options.animate?.()) this.options.requestRender();
			}, 100);
		}
		void this.reload();
	}

	dispose(): void {
		if (this.closed) return;
		this.closed = true;
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
		this.controller?.abort();
		this.focusController?.abort();
	}

	invalidate(): void {
		// The surface renders from its snapshot; there is no cached row layout.
	}

	close(result?: PortalResult): void {
		if (this.closed) return;
		this.closed = true;
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
		this.controller?.abort();
		this.focusController?.abort();
		this.options.close(result);
	}

	handleMouse(event: { type?: string; button?: string; wheelDelta?: number; y?: number }): { handled: boolean } | undefined {
		if (this.busy || this.closed) return undefined;
		if (event.type === "wheel" && event.wheelDelta) {
			this.move(event.wheelDelta < 0 ? -1 : 1);
			this.options.requestRender();
			return { handled: true };
		}
		if (event.button === "left" && (event.type === "press" || event.type === "click") && typeof event.y === "number") {
			const blockId = this.rowTargets.get(event.y);
			if (blockId) {
				this.selectedBlockId = blockId;
				this.inlineError = undefined;
				if (event.type === "click") void this.portalSelected();
				else this.options.requestRender();
				return { handled: true };
			}
		}
		return undefined;
	}

	private visibleTargets(): PortalTarget[] {
		const all = this.snapshot?.targets ?? [];
		const query = this.query.trim().toLowerCase();
		if (!query) return all;
		return all.filter((target) =>
			[target.name, target.message, target.kind, target.state, target.tabLabel]
				.filter(Boolean)
				.join(" ")
				.toLowerCase()
				.includes(query),
		);
	}

	private selectedTarget(): PortalTarget | undefined {
		const target = targetFor(this.snapshot, this.selectedBlockId);
		if (!target) return undefined;
		return this.visibleTargets().find((candidate) => candidate.blockId === target.blockId);
	}

	private ensureSelection(): void {
		const visible = this.visibleTargets();
		if (!visible.length) {
			this.selectedBlockId = undefined;
			return;
		}
		if (this.selectedBlockId && visible.some((target) => target.blockId === this.selectedBlockId)) return;
		const preferred = this.snapshot?.selectionBlockId;
		this.selectedBlockId = visible.find((target) => target.blockId === preferred)?.blockId ?? visible[0].blockId;
	}

	private setQuery(next: string): void {
		this.query = next.slice(0, 80);
		this.expandedBlockId = undefined;
		this.ensureSelection();
		this.options.requestRender();
	}

	async reload(options: { preserveInlineError?: boolean } = {}): Promise<void> {
		if (this.closed || this.busy) return;
		this.controller?.abort();
		const controller = new AbortController();
		this.controller = controller;
		this.loading = true;
		this.error = undefined;
		if (!options.preserveInlineError) this.inlineError = undefined;
		this.options.requestRender();
		try {
			const snapshot = await this.options.load(controller.signal);
			if (this.closed || controller.signal.aborted) return;
			this.snapshot = snapshot;
			this.loading = false;
			this.ensureSelection();
			if (this.expandedBlockId && !snapshot.targets.some((target) => target.blockId === this.expandedBlockId)) {
				this.expandedBlockId = undefined;
			}
		} catch (error) {
			if (this.closed || controller.signal.aborted) return;
			this.loading = false;
			const message = errorMessage(error);
			if (this.snapshot) this.inlineError = message;
			else this.error = message;
		}
		this.options.requestRender();
	}

	private move(delta: number): void {
		const targets = this.visibleTargets();
		if (!targets.length) return;
		let index = targets.findIndex((target) => target.blockId === this.selectedBlockId);
		if (index < 0) index = 0;
		const next = Math.max(0, Math.min(targets.length - 1, index + delta));
		this.selectedBlockId = targets[next].blockId;
		this.expandedBlockId = undefined;
		this.inlineError = undefined;
		this.options.requestRender();
	}

	private toggleExpand(): void {
		const target = this.selectedTarget();
		if (!target) return;
		this.expandedBlockId = this.expandedBlockId === target.blockId ? undefined : target.blockId;
		this.options.requestRender();
	}

	handleInput(data: string): void {
		if (this.closed) return;
		const key = decodeKey(data);
		const keys = this.options.keys;
		const cancel = keys ? keys.cancel(data) : key?.type === "escape";
		const confirm = keys ? keys.confirm(data) : key?.type === "enter";
		const up = keys ? keys.up(data) : key?.type === "up";
		const down = keys ? keys.down(data) : key?.type === "down";
		const pageUp = keys ? keys.pageUp(data) : key?.type === "pageUp";
		const pageDown = keys ? keys.pageDown(data) : key?.type === "pageDown";

		if (this.searching) {
			if (cancel) {
				this.searching = false;
				this.setQuery("");
				return;
			}
			if (confirm) {
				this.searching = false;
				this.options.requestRender();
				return;
			}
			if (data === "\x7f" || data === "\b") {
				this.setQuery([...this.query].slice(0, -1).join(""));
				return;
			}
			if (!data.startsWith("\x1b") && data.length > 0) {
				const text = data.replace(/[\x00-\x1f\x7f-\x9f]/g, "");
				if (text) this.setQuery(this.query + text);
			}
			return;
		}

		if (data === "/") {
			this.searching = true;
			this.options.requestRender();
			return;
		}
		if (data === " ") {
			this.toggleExpand();
			return;
		}
		if (cancel) {
			if (this.query) {
				this.setQuery("");
				return;
			}
			this.close();
			return;
		}
		if (this.busy) return;
		if (this.loading && !this.snapshot) return;
		if (!this.snapshot) return;
		if (data === "r" || data === "R") {
			void this.reload();
			return;
		}
		if (up || data === "k" || data === "K") this.move(-1);
		else if (down || data === "j" || data === "J") this.move(1);
		else if (pageUp) this.move(-5);
		else if (pageDown) this.move(5);
		else if (key?.type === "home") this.move(-this.visibleTargets().length);
		else if (key?.type === "end") this.move(this.visibleTargets().length);
		else if (confirm) void this.portalSelected();
	}

	private async portalSelected(): Promise<void> {
		const target = this.selectedTarget();
		if (!target || this.busy || this.closed) return;
		if (target.isCurrent) {
			this.close({ action: "stay" });
			return;
		}
		this.busy = true;
		this.inlineError = undefined;
		this.options.requestRender();
		const controller = new AbortController();
		this.focusController = controller;
		try {
			const result = await this.options.focus(target, controller.signal);
			if (this.closed) return;
			if (result.ok) {
				this.close({ action: "focus", blockId: target.blockId });
				return;
			}
			this.busy = false;
			this.inlineError = result.message;
			this.options.requestRender();
			void this.reload({ preserveInlineError: true });
		} catch (error) {
			if (this.closed) return;
			this.busy = false;
			this.inlineError = errorMessage(error);
			this.options.requestRender();
			void this.reload({ preserveInlineError: true });
		}
	}

	private fg(role: string, text: string): string {
		return this.options.theme.fg?.(role, text) ?? text;
	}

	private bold(text: string): string {
		return this.options.theme.bold?.(text) ?? text;
	}

	private border(text: string, bold = false): string {
		const styled = this.fg("mdLink", text);
		return bold ? this.bold(styled) : styled;
	}

	private selected(text: string): string {
		return this.options.theme.bg?.("selectedBg", text) ?? text;
	}

	private maxContentRows(): number {
		const terminalRows = Number(this.options.height());
		const total = Math.max(8, Math.floor((Number.isFinite(terminalRows) ? terminalRows : 30) * 0.55));
		return Math.max(4, total - 2);
	}

	private hint(width: number, parts: string[]): string {
		const kept = [...parts];
		const fits = (items: string[]) => visibleWidth(` ${items.join(" · ")} `) <= Math.max(4, width - 2);
		while (kept.length > 0 && !fits(kept)) kept.pop();
		return kept.length ? kept.join(" · ") : "esc";
	}

	private styleReason(target: PortalTarget, line: string, first: boolean): string {
		if (!line) return "";
		const split = line.indexOf(" · ");
		const head = split < 0 ? "" : line.slice(0, split);
		const headTone = target.state === "error" ? "error" : "warning";
		if (first && head && ["question", "permission", "auth", "waiting", "needs you", "failed"].includes(head)) {
			return this.fg(headTone, head) + this.fg("muted", line.slice(head.length));
		}
		return this.fg("muted", line);
	}

	private reasonText(target: PortalTarget): string {
		if (target.message) {
			if (target.state === "blocked") return `${target.kind ?? "waiting"} · ${target.message}`;
			if (target.state === "error") return `failed · ${target.message}`;
			return target.message;
		}
		if (target.state === "blocked") return target.kind ?? "needs you";
		if (target.state === "error") return "failed";
		return "";
	}

	private addHeader(entries: BodyEntry[], key: string, label: string, count: number, width: number): void {
		const headerTone = key === "waiting" ? "warning" : key === "working" ? "mdLink" : "muted";
		const header = this.bold(this.fg(headerTone, label));
		const tail = key === "waiting" ? "" : this.fg("muted", `  ${count}`);
		entries.push({ text: padToWidth(header + tail, width) });
	}

	private addWrapped(entries: BodyEntry[], text: string, width: number, role = "muted"): void {
		for (const line of wrapText(text, width, 2)) entries.push({ text: padToWidth(this.fg(role, line), width) });
	}

	private filterLine(width: number): string {
		const prompt = this.fg("mdLink", "Filter: ");
		const cursor = this.searching ? this.fg("dim", "▌") : "";
		const room = Math.max(0, width - visibleWidth(prompt) - (this.searching ? 1 : 0));
		return padToWidth(prompt + this.fg("text", fitLabel(this.query, room)) + cursor, width);
	}

	private row(target: PortalTarget, inner: number, isSelected: boolean, expanded: boolean): BodyEntry[] {
		const entries: BodyEntry[] = [];
		const marker = isSelected ? this.bold(this.border("›")) : " ";
		const mark = this.fg(tone(target), glyph(target));
		const prefix = `${marker} ${mark}  `;
		const push = (text: string) => {
			const padded = padToWidth(text, inner);
			entries.push({ text: isSelected ? this.selected(padded) : padded, targetId: target.blockId });
		};
		const state = stateLabel(target);
		const age = target.age;
		const meta = [state, age].filter(Boolean).join(" · ");
		const tail = [target.tabLabel, target.isCurrent ? "here" : ""].filter(Boolean).join(" · ");
		const message = this.reasonText(target);

		if ((target.state === "blocked" || target.state === "error") && message) {
			const ageText = age ? this.fg("muted", age) : "";
			const nameWidth = Math.max(4, inner - visibleWidth(prefix) - (ageText ? visibleWidth(ageText) + 3 : 0));
			const name = this.fg("text", fitLabel(target.name, nameWidth));
			push(`${prefix}${isSelected ? this.bold(name) : name}${ageText ? ` · ${ageText}` : ""}`);
			const tailWidth = tail ? visibleWidth(this.fg("muted", tail)) + 3 : 0;
			const reasonWidth = Math.max(4, inner - INDENT.length - tailWidth);
			const lines = wrapText(message, reasonWidth, 2);
			lines.forEach((line, index) => {
				const styled = this.styleReason(target, line, index === 0);
				const suffix = index === lines.length - 1 && tail ? ` · ${this.fg("muted", tail)}` : "";
				push(`${INDENT}${styled}${suffix}`);
			});
		} else {
			const note = target.message && target.state !== "blocked" && target.state !== "error" ? this.fg("muted", target.message) : "";
			const metaStyled = [
				this.fg(tone(target), state),
				note,
				age ? this.fg("muted", age) : "",
				tail ? this.fg("muted", tail) : "",
			]
				.filter(Boolean)
				.join(this.fg("muted", " · "));
			const metaWidth = visibleWidth(metaStyled);
			const nameWidth = Math.max(4, inner - visibleWidth(prefix) - (metaWidth ? metaWidth + 3 : 0));
			const name = this.fg("text", fitLabel(target.name, nameWidth));
			const line = `${prefix}${isSelected ? this.bold(name) : name}${metaWidth ? ` · ${metaStyled}` : ""}`;
			if (visibleWidth(line) <= inner) {
				push(line);
			} else {
				const head = [this.fg(tone(target), state), age ? this.fg("muted", age) : ""].filter(Boolean).join(this.fg("muted", " · "));
				const headWidth = Math.max(4, inner - visibleWidth(prefix) - (head ? visibleWidth(head) + 3 : 0));
				const shortName = this.fg("text", fitLabel(target.name, headWidth));
				push(`${prefix}${isSelected ? this.bold(shortName) : shortName}${head ? ` · ${head}` : ""}`);
				if (tail) push(`${INDENT}${this.fg("muted", tail)}`);
			}
		}

		if (expanded) {
			const details: string[] = [];
			if (target.message) details.push(target.message);
			details.push(`${target.tabLabel}${target.isCurrent ? " · here" : ""}`);
			details.push(`block ${shortId(target.blockId)}`);
			if (age) details.push(`updated ${age}`);
			for (const line of wrapText(details.join(" · "), Math.max(4, inner - INDENT.length), 4)) {
				push(`${INDENT}${this.fg("muted", line)}`);
			}
		}
		return entries;
	}

	private body(width: number, maxRows: number): Body {
		const snapshot = this.snapshot!;
		const inner = Math.max(1, width - 4);
		const entries: BodyEntry[] = [];
		const visible = this.visibleTargets();
		const ids = new Set(visible.map((target) => target.blockId));
		const query = this.query.trim();

		if (query && visible.length === 0) {
			entries.push({ text: padToWidth(this.fg("muted", `No agents match “${fitLabel(this.query, Math.max(0, inner - 18))}”.`), inner) });
		} else {
			const others = visible.some((target) => !target.isCurrent);
			if (!query && !others) {
				if (visible.length === 0) {
					this.addWrapped(entries, "No Pi agents reported in this Rex session.", inner);
					this.addWrapped(entries, "Open a Pi pane, then press r.", inner);
				} else {
					this.addWrapped(entries, "You’re the only Pi agent in this Rex session.", inner);
					this.addWrapped(entries, "Open another Pi pane, then press r.", inner);
				}
			} else {
				if (!query && !snapshot.statusAvailable) {
					this.addWrapped(entries, "Pi is not reporting its state to Rex. Panes are still reachable.", inner);
				}
				if (!query && snapshot.waiting.length === 0 && snapshot.unread.length === 0 && snapshot.statusAvailable) {
					entries.push({
						text: padToWidth(`${this.fg("success", "✓")} ${this.fg("muted", "Nothing is waiting on you.")}`, inner),
					});
				}
				for (const section of snapshot.sections) {
					const targets = section.targets.filter((target) => ids.has(target.blockId));
					if (!targets.length) continue;
					this.addHeader(entries, section.key, section.label, targets.length, inner);
					for (const target of targets) {
						entries.push(...this.row(target, inner, target.blockId === this.selectedBlockId, target.blockId === this.expandedBlockId));
					}
				}
			}
		}

		const filterLine = this.searching || this.query ? this.filterLine(inner) : undefined;
		const available = Math.max(1, maxRows - (filterLine ? 1 : 0) - (this.inlineError ? 1 : 0));
		const selectedLine = entries.findIndex((entry) => entry.targetId === this.selectedBlockId);
		let start = 0;
		if (entries.length > available) start = Math.max(0, Math.min(entries.length - available, selectedLine - Math.floor(available / 2)));
		const listEntries = entries.slice(start, start + available);
		this.rowTargets = new Map();
		const firstRowY = 1 + (filterLine ? 1 : 0);
		for (let i = 0; i < listEntries.length; i++) {
			const targetId = listEntries[i]?.targetId;
			if (targetId) this.rowTargets.set(firstRowY + i, targetId);
		}
		const listLines = listEntries.map((entry) => padToWidth(entry.text, inner));
		const lines = filterLine ? [filterLine, ...listLines] : listLines;
		if (this.inlineError) lines.push(padToWidth(this.fg("error", ` ${fitLabel(this.inlineError, Math.max(0, inner - 1))}`), inner));
		const selectedIndex = visible.findIndex((target) => target.blockId === this.selectedBlockId);
		const position = `${visible.length ? Math.max(1, selectedIndex + 1) : 0}/${visible.length}`;
		const selected = this.selectedTarget();
		const expanded = !!selected && selected.blockId === this.expandedBlockId;
		const compact = inner < 56;
		const keys = this.searching
			? ["type to filter", "↵ done", "Esc clear"]
			: this.busy
				? ["Portaling…"]
				: this.loading
					? ["Refreshing…"]
					: compact
						? ["↑↓", "↵", expanded ? "space close" : "space detail", "/", this.query ? "Esc clear" : "Esc"]
						: [
								"↑↓ move",
								selected?.isCurrent ? "↵ stay" : "↵ jump",
								expanded ? "space close" : "space detail",
								"/ filter",
								this.query ? "Esc clear" : "Esc close",
								"r refresh",
							];
		return { lines, hint: this.hint(inner, keys), scrolling: entries.length > available, position };
	}

	private summary(): string {
		const snapshot = this.snapshot;
		if (!snapshot) return "";
		if (!snapshot.statusAvailable) return ` ${this.fg("muted", "status unavailable")} `;
		const parts: string[] = [];
		if (snapshot.waitingCount > 0) parts.push(this.bold(this.fg("warning", `${snapshot.waitingCount} waiting`)));
		if (snapshot.failedCount > 0) parts.push(this.fg("error", `${snapshot.failedCount} failed`));
		if (snapshot.unreadCount > 0) parts.push(this.fg("success", `${snapshot.unreadCount} unread`));
		// A read result stays in the body and section count; the narrow top-right keeps
		// only the two most urgent facts so waiting/unread never clip into an ellipsis.
		if (!parts.length && snapshot.readCount > 0) parts.push(this.fg("muted", `${snapshot.readCount} read`));
		if (!parts.length) parts.push(this.fg("success", "all clear"));
		return ` ${parts.join(this.fg("muted", " · "))} `;
	}

	private frame(width: number, rows: string[], options: { topCenter?: string; topRight?: string; hint?: string; bottomRight?: string }): string[] {
		const total = rows.length + 2;
		return frameRows({
			width,
			rows,
			corners: {
				topLeft: this.border(" Portal ", true),
				topCenter: options.topCenter ?? "",
				topRight: options.topRight ?? "",
				bottomLeft: this.fg("muted", ` ${options.hint ?? ""} `),
				bottomRight: options.bottomRight ?? "",
			},
			paint: (text, x, y) => this.options.paintBorder?.(text, x, y, width, total) ?? this.border(text),
			inset: 1,
		});
	}

	render(width: number): string[] {
		const terminalWidth = Math.max(1, Math.floor(width));
		const frameWidth = Math.max(1, Math.min(terminalWidth, MAX_FRAME));
		const left = Math.max(0, Math.floor((terminalWidth - frameWidth) / 2));
		const maxRows = this.maxContentRows();
		let lines: string[];
		if (!this.snapshot) {
			if (this.error) {
				const rows = [
					this.fg("error", "Rex did not answer."),
					this.fg("muted", ` ${fitLabel(this.error, Math.max(0, frameWidth - 6))}`),
				];
				lines = this.frame(frameWidth, rows, { topRight: ` ${this.fg("error", "unavailable")} `, hint: "r retry · Esc close" });
			} else {
				const rows = [
					this.fg("muted", " Looking for agents in this Rex session…"),
					this.fg("dim", " This should be quick."),
				];
				lines = this.frame(frameWidth, rows, { topRight: ` ${this.fg("muted", "looking…")} `, hint: "Esc close" });
			}
		} else {
			const body = this.body(frameWidth, maxRows);
			lines = this.frame(frameWidth, body.lines, {
				topCenter: frameWidth >= 56 ? this.fg("muted", ` ${fitLabel(this.snapshot.sessionLabel, 28)} `) : "",
				topRight: this.summary(),
				hint: body.hint,
				bottomRight: body.scrolling ? this.fg("muted", ` ${body.position} `) : "",
			});
		}
		const padded = lines.map((line) => " ".repeat(left) + line + " ".repeat(Math.max(0, terminalWidth - left - visibleWidth(line))));
		return rememberFrameCopy(this, "portal:roster", terminalWidth, padded, ++this.copyRevision, { inset: 1, rail: left });
	}
}
