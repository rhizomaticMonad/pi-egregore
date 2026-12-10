/**
 * Frame primitives for Plan Ledger, backed directly by `pi-embeddable-frame`.
 *
 * Loads the installed `pi-embeddable-frame` package by file URL (the same
 * reload-safe bootstrap the suite uses) so Plan Ledger shares every upgrade —
 * `room()` auto-padding, `placeFrame`, `hintBar`, `scrollWindow`, `viewportMode`,
 * `paintBorder`, and `toolRows` — instead of maintaining a drifted 500-line copy.
 */

import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const packageDirectory = dirname(createRequire(import.meta.url).resolve("pi-embeddable-frame"));
const primitives: typeof import("pi-embeddable-frame/primitives") = await import(
	pathToFileURL(join(packageDirectory, "primitives.js")).href
);

export const {
	fitLabel,
	FRAME_GLYPHS,
	frameGlyphs,
	statusPreset,
	frameRail,
	frameRows,
	FRAME_SWEEP_SPEED,
	paintFramePerimeter,
	toolRows,
	RAIL,
	placeWidth,
	railRows,
	FRAME_PLACEMENTS,
	framePlacement,
	viewportMode,
	isPhoneWidth,
	placeFrame,
	hintBar,
	scrollWindow,
	frameDivider,
	sectionHeader,
	inheritSurface,
} = primitives;

export type {
	FrameTheme,
	FrameCorners,
	FrameWeight,
	FrameMotion,
	FrameOptions,
	FrameStatus,
	StatusPresetOptions,
	ToolRowOptions,
	FramePlacementKind,
	FramePlacement,
	ViewportMode,
	HintItem,
	ScrollWindow,
	BorderPainter,
} from "pi-embeddable-frame/primitives";

export interface FrameFacts {
	state: "idle" | "working" | "waiting" | "done" | "blocked" | "error";
	revision?: string | number;
	suspended?: boolean;
	reducedMotion?: boolean;
	visible?: boolean;
}

export interface FrameTick {
	active: boolean;
	elapsed: number;
	state: string;
}

/**
 * External-clock motion state. Nothing is scheduled: the caller says whether the
 * session is working, and pulses only while `working` (or for one lap after a
 * revision change). `reducedMotion` disables it entirely.
 */
export function createFrameController() {
	let facts: FrameFacts | undefined;
	let last: number | undefined;
	let elapsed = 0;
	let active = false;
	let previousState: string | undefined;
	let previousRevision: string | number | undefined;
	let initialized = false;

	const sample = (now: number): FrameTick => {
		if (last !== undefined && active) elapsed += Math.max(0, now - last);
		last = now;
		return { active: active && !facts?.suspended, elapsed, state: facts?.state ?? "idle" };
	};

	return {
		update(next: FrameFacts, now: number): FrameTick {
			sample(now);
			const allowed = !next.suspended && !next.reducedMotion && next.visible !== false;
			const stateChanged = initialized && next.state !== previousState;
			const changed = initialized && next.revision !== undefined && next.revision !== previousRevision;
			if (!allowed) {
				active = false;
				elapsed = 0;
			} else if (next.state === "working" || changed) {
				if (!active || stateChanged || changed) elapsed = 0;
				active = true;
			} else {
				active = false;
			}
			facts = next;
			previousState = next.state;
			previousRevision = next.revision;
			initialized = true;
			return sample(now);
		},
		sample(now: number): FrameTick {
			return sample(now);
		},
		get active(): boolean {
			return active;
		},
		reset(): void {
			facts = undefined;
			last = undefined;
			elapsed = 0;
			active = false;
			previousState = undefined;
			previousRevision = undefined;
			initialized = false;
		},
	};
}
