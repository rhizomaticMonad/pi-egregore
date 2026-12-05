/**
 * The ghost band that carries an interrupted prompt into the Composer.
 *
 * It is a one-row, non-capturing overlay just above the native editor. The
 * prompt's first line compresses in place and a downward marker leads it into
 * the Composer; the real text is set only when the animation ends. Nothing
 * here knows about Egregore or pi-vim, so it cannot replace their editor.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { sliceByColumn, truncateToWidth, visibleWidth, type OverlayOptions } from "@earendil-works/pi-tui";

export const GHOST_DURATION_MS = 280;
export const GHOST_FRAME_MS = 16;
export const GHOST_MAX_WIDTH = 80;
export const GHOST_MIN_COLUMNS = 36;
export const GHOST_MIN_ROWS = 10;
export const GHOST_MAX_DRAFT_LINES = 4;

export interface GhostTheme {
	fg(color: string, text: string): string;
}

export interface GhostTui {
	terminal: { columns: number; rows: number };
	requestRender(): void;
}

export interface GhostComponent {
	render(width: number): string[];
	dispose?(): void;
}

export interface GhostHost {
	custom<T>(
		factory: (tui: GhostTui, theme: GhostTheme, keybindings: unknown, done: (result: T) => void) => GhostComponent,
		options?: { overlay?: boolean; overlayOptions?: OverlayOptions | (() => OverlayOptions) },
	): Promise<T>;
}

export interface GhostController {
	finish(): void;
	cancel(): void;
}

/** The shortest readable copy of a prompt: first non-empty line, one line. */
export function compactPrompt(prompt: string): string {
	const lines = prompt.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
	if (lines.length === 0) return "";
	const first = lines[0].replace(/\s+/g, " ");
	return lines.length > 1 ? `${first} …` : first;
}

/** Width of the ghost band, including room for the downward marker. */
export function ghostWidth(prompt: string, columns: number): number {
	const text = compactPrompt(prompt);
	if (!text) return 0;
	const room = Math.max(1, columns - 4);
	return Math.min(GHOST_MAX_WIDTH, room, Math.max(20, visibleWidth(text) + 4));
}

/** One frame: a centered slice of the prompt that shrinks as progress nears 1. */
export function ghostFrame(prompt: string, width: number, progress: number): string {
	const text = compactPrompt(prompt);
	if (!text || width <= 0 || progress >= 1) return "";
	const base = Math.min(width, visibleWidth(text));
	const keep = Math.max(1, Math.round(base * (1 - progress)));
	const start = Math.max(0, Math.floor((base - keep) / 2));
	const head = sliceByColumn(text, start, keep, false);
	const marker = progress >= 0.18 ? " ↓" : "";
	return truncateToWidth(`${head}${marker}`, width, "");
}

/** Editor content rows plus the native top and bottom border. */
export function composerRows(draft: string): number {
	const lines = draft.length === 0 ? 1 : draft.split(/\r?\n/).length;
	return lines + 2;
}

/** Read-only: the Composer's own motion preference decides whether this runs. */
export function motionOff(directory: string = getAgentDir()): boolean {
	for (const name of ["pi-composer.json", "pi-home.json"]) {
		let raw: string;
		try {
			raw = readFileSync(join(directory, name), "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			return true;
		}
		try {
			const parsed: unknown = JSON.parse(raw);
			return Boolean(parsed && typeof parsed === "object" && (parsed as { motion?: unknown }).motion === "off");
		} catch {
			return true;
		}
	}
	return false;
}

export class GhostAnimation implements GhostComponent {
	readonly columns: number;
	private startedAt = 0;
	private timer: ReturnType<typeof setInterval> | undefined;
	private finished = false;

	constructor(
		private tui: GhostTui,
		private theme: GhostTheme,
		private prompt: string,
		private done: () => void,
		private onComplete: () => void,
		private now: () => number = Date.now,
		private duration = GHOST_DURATION_MS,
	) {
		this.columns = tui.terminal.columns;
	}

	start(): void {
		this.startedAt = this.now();
		this.tick();
		this.timer = setInterval(() => this.tick(), GHOST_FRAME_MS);
	}

	render(width: number): string[] {
		const line = ghostFrame(this.prompt, width, this.progress());
		const padded = line + " ".repeat(Math.max(0, width - visibleWidth(line)));
		return [this.theme.fg(this.progress() > 0.72 ? "dim" : "accent", padded)];
	}

	finish(): void {
		if (this.finished) return;
		this.finished = true;
		this.stop();
		try {
			this.onComplete();
		} finally {
			this.done();
		}
	}

	cancel(): void {
		if (this.finished) return;
		this.finished = true;
		this.stop();
		this.done();
	}

	dispose(): void {
		this.stop();
	}

	private progress(): number {
		return this.duration <= 0 ? 1 : Math.min(1, (this.now() - this.startedAt) / this.duration);
	}

	private tick(): void {
		if (this.finished) return;
		if (this.progress() >= 1) {
			this.finish();
			return;
		}
		this.tui.requestRender();
	}

	private stop(): void {
		if (this.timer === undefined) return;
		clearInterval(this.timer);
		this.timer = undefined;
	}
}

/**
 * Show the ghost band and return a handle. `undefined` means the caller must
 * restore the prompt immediately because no animation could be opened.
 */
export function startGhost(
	host: GhostHost,
	draft: string,
	prompt: string,
	onComplete: () => void,
	now: () => number = Date.now,
): GhostController | undefined {
	let animation: GhostAnimation | undefined;
	let done: (() => void) | undefined;
	let completed = false;

	const complete = (): void => {
		if (completed) return;
		completed = true;
		try {
			onComplete();
		} catch {
			// The editor can disappear during session teardown; never let that escape a paint.
		}
	};
	const close = (): void => {
		try {
			done?.();
		} catch {
			// The overlay may already have been removed by Pi.
		}
	};

	const controller: GhostController = {
		finish: () => {
			if (completed) return;
			if (animation) animation.finish();
			else {
				complete();
				close();
			}
		},
		cancel: () => {
			if (completed) return;
			if (animation) animation.cancel();
			else {
				completed = true;
				close();
			}
		},
	};

	try {
		const promise = host.custom<void>(
			(tui, theme, _keybindings, doneCallback) => {
				done = doneCallback;
				const columns = tui.terminal.columns ?? 80;
				const rows = tui.terminal.rows ?? 24;
				if (completed || columns < GHOST_MIN_COLUMNS || rows < GHOST_MIN_ROWS) {
					complete();
					close();
					return { render: () => [] };
				}
				animation = new GhostAnimation(tui, theme, prompt, close, complete, now);
				animation.start();
				return animation;
			},
			{
				overlay: true,
				overlayOptions: () => {
					const columns = animation?.columns ?? process.stdout.columns ?? 80;
					return {
						anchor: "bottom-left",
						width: ghostWidth(prompt, columns),
						maxHeight: 1,
						margin: 0,
						col: 2,
						offsetY: -(composerRows(draft) - 2),
						nonCapturing: true,
					};
				},
			},
		);
		promise.catch(() => {
			if (animation) animation.cancel();
			complete();
		});
	} catch {
		complete();
		close();
		return undefined;
	}

	return controller;
}
