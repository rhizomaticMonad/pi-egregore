/**
 * Frame primitives, vendored from pi-egregore.
 *
 * Source: https://github.com/pi-egregore/pi-egregore → packages/pi-frame
 * (package `pi-embeddable-frame`), MIT License. Copied rather than imported
 * because the package lives outside this extension's resolution root, so a
 * clean install could not resolve it.
 *
 * Changes from upstream: TypeScript types, the presentation-settings layer
 * (readFramePresentation) dropped, and `createFrameController` reduced to an
 * external-clock snapshot — callers already know whether the session is idle,
 * so this module never owns a timer.
 *
 * Copyright (c) pi-egregore contributors. Permission is hereby granted, free of
 * charge, to any person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the Software without
 * restriction, including without limitation the rights to use, copy, modify,
 * merge, publish, distribute, sublicense, and/or sell copies of the Software,
 * subject to the following conditions: the above copyright notice and this
 * permission notice shall be included in all copies or substantial portions of
 * the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.
 */

import { mixColors, parseColor, truncateToWidth, visibleWidth, type Rgb } from "./text.ts";

export interface FrameTheme {
	appearance?: "dark" | "light";
	colors?: Record<string, unknown>;
	style?(text: string, options: Record<string, unknown>): string;
}

export interface FrameCorners {
	topLeft?: string;
	topCenter?: string;
	topRight?: string;
	bottomLeft?: string;
	bottomCenter?: string;
	bottomRight?: string;
}

export type FrameWeight = "light" | "heavy";

export interface FrameMotion {
	active: boolean;
	now: number;
	accent?: string;
	startAt?: number;
	periodMs?: number;
	speed?: number;
	quiet?: boolean;
	labels?: boolean;
	intensity?: number;
	direction?: "clockwise" | "counterclockwise";
	effect?: "shimmer" | "pulse";
}

export interface FrameOptions {
	theme?: FrameTheme;
	width: number;
	rows: string[];
	corners?: FrameCorners;
	color?: string;
	textColor?: string;
	inset?: number;
	minWidth?: number;
	surface?: (text: string, width: number) => string;
	motion?: FrameMotion;
	weight?: FrameWeight;
}

const toColor = (value: string | undefined): Rgb | string | undefined => (value && value.startsWith("#") ? parseColor(value) : value);
const SGR = /\x1b\[[0-9;:]*m/g;
const CUT = "\x1b[0m…\x1b[0m";

/**
 * Truncate a styled label to terminal cells. pi-tui resets every style before
 * its ellipsis, which would draw it in the terminal's default color; this keeps
 * the style in effect where the label was cut, so a shortened title stays in
 * its own color.
 */
export function fitLabel(value: string, width: number): string {
	const out = truncateToWidth(value, Math.max(0, width), "…");
	if (!out.endsWith(CUT)) return out;
	const kept = out.slice(0, -CUT.length);
	if (!kept.includes("\x1b")) return kept + "…";
	const codes = kept.match(SGR) ?? [];
	const live = codes.slice((codes as string[]).findLastIndex((code) => code === "\x1b[0m" || code === "\x1b[m") + 1);
	return kept + "\x1b[0m" + live.join("") + "…\x1b[0m";
}

const ink = (theme: FrameTheme | undefined, glyph: string, color: string | undefined, bold = false): string =>
	color && theme?.style ? theme.style(glyph, { fg: toColor(color), bold }) : glyph;

// Row content may leave text attributes open (thinking text pads in italics); the
// frame owns its edge, so close them before drawing it. Colors stay.
const ATTRIBUTES_OFF = "\x1b[22;23;24;27;29m";
const edge = (theme: FrameTheme | undefined, glyph: string, color?: string): string => ATTRIBUTES_OFF + ink(theme, glyph, color);
const cover = (row: string, width: number, surface?: (text: string, width: number) => string): string =>
	surface ? surface(row, width) : row + " ".repeat(Math.max(0, width - visibleWidth(row)));

// Bounded drawing metadata, not application state. Ambiguous identical rails keep
// only cells owned by both layouts; unknown rails fall back to physical edges.
const railMasks = new Map<string, { width: number; columns: Set<number> }>();
const rememberRail = (row: string, width: number, columns: Set<number>): string => {
	const previous = railMasks.get(row);
	const mask = previous?.width === width ? new Set([...columns].filter((x) => previous.columns.has(x))) : columns;
	railMasks.set(row, { width, columns: mask });
	if (railMasks.size > 256) railMasks.delete(railMasks.keys().next().value as string);
	return row;
};

const HEAVY = Object.freeze({
	topLeft: "┏",
	topRight: "┓",
	bottomLeft: "┗",
	bottomRight: "┛",
	horizontal: "━",
	vertical: "┃",
});

/** One weight all the way round: rounded corners exist only in the thin weight. */
export const FRAME_GLYPHS: Readonly<Record<FrameWeight, typeof HEAVY>> = Object.freeze({ light: HEAVY, heavy: HEAVY });

export function frameGlyphs(weight?: FrameWeight): typeof HEAVY {
	return FRAME_GLYPHS[weight === "heavy" ? "heavy" : "light"];
}

export type FrameStatus = "preparing" | "running" | "returned" | "failed" | "cancelled" | "observed";

export interface StatusPresetOptions {
	state?: FrameStatus;
	appearance?: "dark" | "light";
	attention?: boolean;
	markers?: Partial<Record<"failed" | "cancelled" | "attention" | "returned" | "running" | "quiet", string>>;
	colors?: Partial<Record<"failed" | "attention" | "returned" | "running" | "quiet", string>>;
	labels?: Partial<Record<FrameStatus, string>>;
}

/** Pure visual mapping. The caller classifies its own state and rerenders. */
export function statusPreset(
	options: StatusPresetOptions = {},
): { marker: string; color: string; label: string } {
	const { state = "observed", appearance = "dark", attention = false } = options;
	const tone: "failed" | "attention" | "returned" | "running" | "quiet" =
		state === "failed"
			? "failed"
			: state === "cancelled" || attention
				? "attention"
				: state === "returned"
					? "returned"
					: state === "running"
						? "running"
						: "quiet";
	const symbol = tone;
	const palette =
		appearance === "light"
			? { failed: "#b4233b", attention: "#895600", returned: "#187444", running: "#096caf", quiet: "#636975" }
			: { failed: "#ff879b", attention: "#efc16c", returned: "#8ed6a7", running: "#80caff", quiet: "#a2a9b5" };
	const defaults = { failed: "×", cancelled: "■", attention: "!", returned: "✓", running: "◉", quiet: "·" };
	const markerKey = (state === "failed" ? "failed" : state === "cancelled" ? "cancelled" : tone) as keyof typeof defaults;
	return {
		marker: options.markers?.[markerKey] ?? defaults[markerKey],
		color: options.colors?.[tone] ?? palette[tone],
		label: options.labels?.[state] ?? state,
	};
}

/** Draw a single rail. Labels may contain ANSI styling; every position is optional. */
export function frameRail(
	options: Omit<FrameOptions, "rows" | "corners" | "motion"> & {
		left?: string;
		center?: string;
		right?: string;
		side?: "top" | "bottom";
	},
): string {
	const { theme, left = "", center = "", right = "", side = "top", color, textColor, surface, weight } = options;
	const g = frameGlyphs(weight);
	const width = Math.max(0, Math.floor(options.width));
	if (width < 4) return cover(fitLabel(left, width), width, surface);
	const inner = width - 2;
	const label = (text: string): string => (textColor ? ink(theme, text, textColor) : text);
	const columns = new Set([0, width - 1]);
	const rule = (count: number, start: number): string => {
		for (let x = start; x < start + count; x++) columns.add(x);
		return ink(theme, g.horizontal.repeat(count), color);
	};
	let content: string;
	if (center) {
		// Center stays centered in terminal cells even when the side labels differ.
		const fittedCenter = fitLabel(center, inner);
		const start = Math.floor((inner - visibleWidth(fittedCenter)) / 2);
		const end = start + visibleWidth(fittedCenter);
		const fittedLeft = fitLabel(left, Math.max(0, start - (start > 0 ? 1 : 0)));
		const fittedRight = fitLabel(right, Math.max(0, inner - end - (end < inner ? 1 : 0)));
		content =
			label(fittedLeft) +
			rule(Math.max(0, start - visibleWidth(fittedLeft)), 1 + visibleWidth(fittedLeft)) +
			label(fittedCenter) +
			rule(Math.max(0, inner - end - visibleWidth(fittedRight)), 1 + end) +
			label(fittedRight);
	} else {
		const fittedRight = fitLabel(right, Math.max(0, inner - 2));
		const fittedLeft = fitLabel(left, inner - visibleWidth(fittedRight));
		content =
			label(fittedLeft) +
			rule(Math.max(0, inner - visibleWidth(fittedLeft) - visibleWidth(fittedRight)), 1 + visibleWidth(fittedLeft)) +
			label(fittedRight);
	}
	return rememberRail(
		cover(
			ink(theme, side === "top" ? g.topLeft : g.bottomLeft, color) +
				content +
				ink(theme, side === "top" ? g.topRight : g.bottomRight, color),
			width,
			surface,
		),
		width,
		columns,
	);
}

/** Frame pre-rendered content without taking over its input, mouse, or focus. */
export function frameRows(options: FrameOptions): string[] {
	const { theme, rows, corners = {}, color, textColor, surface, motion, weight } = options;
	const g = frameGlyphs(weight);
	const width = Math.max(0, Math.floor(options.width));
	const minWidth = options.minWidth ?? 4;
	if (width < minWidth || width < 4) return rows.map((row) => cover(fitLabel(row, width), width, surface));
	const inset = Math.max(0, Math.min(Math.floor(options.inset ?? 0), Math.floor((width - 4) / 2)));
	const inner = width - 2 - 2 * inset;
	const content = rows.map((row) =>
		cover(
			ink(theme, g.vertical, color) +
				" ".repeat(inset) +
				cover(fitLabel(row, inner), inner, surface) +
				" ".repeat(inset) +
				edge(theme, g.vertical, color),
			width,
			surface,
		),
	);
	const result = [
		frameRail({ theme, width, left: corners.topLeft, center: corners.topCenter, right: corners.topRight, color, textColor, surface, weight }),
		...content,
		frameRail({ theme, width, left: corners.bottomLeft, center: corners.bottomCenter, right: corners.bottomRight, side: "bottom", color, textColor, surface, weight }),
	];
	return motion?.active ? paintFramePerimeter(result, { theme, width, bottom: result.length - 1, color, ...motion, surface }) : result;
}

/** Travel pace of every moving frame, in columns per second. A row counts as two
 * columns because terminal cells are about twice as tall as wide. */
export const FRAME_SWEEP_SPEED = 60;
const ROW_COLUMNS = 2;
const FAINT = 0.05;
const ESCAPE = /(\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\)))/;
const BORDER = /^[╭╮╰╯─┏┓┗┛━│┃]$/;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Foreground (when it is a 24-bit color) and weight in effect after a run of SGR codes. */
function sgrState(codes: string[]): { fg: string | undefined; bold: boolean } {
	let fg: string | undefined;
	let bold = false;
	for (const code of codes) {
		const params = code.slice(2, -1).split(/[;:]/);
		for (let i = 0; i < params.length; i++) {
			const p = params[i];
			if (p === "" || p === "0") {
				fg = undefined;
				bold = false;
			} else if (p === "1") bold = true;
			else if (p === "22") bold = false;
			else if (p === "39" || /^(3[0-7]|9[0-7])$/.test(p)) fg = undefined;
			else if (p === "38" || p === "48") {
				const rgb = params[i + 1] === "2";
				const end = i + (rgb ? 4 : 2);
				if (p === "38") {
					fg = rgb
						? "#" + params.slice(i + 2, i + 5).map((v) => Number(v).toString(16).padStart(2, "0")).join("")
						: undefined;
				}
				i = end;
			}
		}
	}
	return { fg, bold };
}

/**
 * Recolor the perimeter of an existing frame: its rails and the side edge of each
 * body row. Leaves every cell the light does not reach byte-identical.
 */
export function paintFramePerimeter(
	rows: string[],
	options: Omit<FrameOptions, "rows" | "corners" | "inset" | "minWidth" | "textColor"> & FrameMotion & { bottom?: number },
): string[] {
	const { theme, width, color, accent, active = false, effect = "shimmer", direction = "clockwise", quiet = false, labels = false, surface } = options;
	const bottom = options.bottom ?? rows.length - 1;
	if (!active || width < 4 || bottom < 1 || !accent) return rows;
	// Mixing needs concrete colors; token names have no numeric value to blend.
	if (!parseColor(color ?? "") || !parseColor(accent)) return rows;
	const periodMs = Number.isFinite(options.periodMs) && (options.periodMs as number) > 0 ? (options.periodMs as number) : 3000;
	const speed = Number.isFinite(options.speed) && (options.speed as number) > 0 ? (options.speed as number) : FRAME_SWEEP_SPEED;
	const intensity = Number.isFinite(options.intensity) ? Math.max(0, Math.min(1, options.intensity as number)) : 1;
	const now = options.now;
	const startAt = options.startAt ?? 0;
	if (!Number.isFinite(now) || !Number.isFinite(startAt)) return rows;

	const across = width - 1;
	const down = bottom * ROW_COLUMNS;
	const perimeter = 2 * (across + down);
	const elapsed = now - startAt;
	const scale = (quiet ? 0.4 : 1) * intensity;
	const pulse = (0.5 - 0.5 * Math.cos((((elapsed % periodMs) + periodMs) % periodMs) / periodMs * 2 * Math.PI)) * scale;
	const travelled = (((elapsed / 1000) * speed) % perimeter + perimeter) % perimeter;
	const sign = direction === "counterclockwise" ? -1 : 1;
	const head = sign < 0 ? perimeter - travelled : travelled;
	const strength = (x: number, y: number): number => {
		if (effect === "pulse") return pulse;
		const position = y === 0 ? x : x === width - 1 ? across + y * ROW_COLUMNS : y === bottom ? 2 * across + down - x : perimeter - y * ROW_COLUMNS;
		const behind = (sign * (head - position) + perimeter) % perimeter;
		const ahead = (sign * (position - head) + perimeter) % perimeter;
		return Math.max(Math.exp(-behind / 12), Math.exp((-ahead * ahead) / 5)) * scale;
	};
	const glow = (base: string | undefined, value: number): string => (base ? mixColors(base, accent, value) : accent);
	const paint = (glyph: string, value: number): string => ink(theme, glyph, glow(color, value), !quiet && value > 0.7);
	const tint = (glyph: string, value: number, codes: string[]): string => {
		const { fg, bold } = sgrState(codes);
		return ink(theme, glyph, glow(fg ?? color, value), bold);
	};
	const repaint = (row: string, y: number, owns: (x: number) => boolean, throughLabels: boolean): string => {
		let out = "";
		let prefix = "";
		let x = 0;
		let changed = false;
		for (const part of row.split(ESCAPE)) {
			if (!part) continue;
			if (part.startsWith("\x1b")) {
				out += part;
				prefix += part;
				continue;
			}
			for (const { segment } of graphemes.segment(part)) {
				const border = BORDER.test(segment) && owns(x);
				const label = !border && throughLabels && segment.trim() !== "";
				const value = border || label ? strength(x, y) : 0;
				if (value >= FAINT) {
					const codes = prefix.match(SGR) ?? [];
					out += (border ? paint(segment, value) : tint(segment, value, codes)) + "\x1b[0m" + codes.join("");
					changed = true;
				} else out += segment;
				prefix += segment;
				x += visibleWidth(segment);
			}
		}
		return changed ? cover(out, width, surface) : row;
	};

	return rows.map((row, y) => {
		if (y > bottom) return row;
		if (y === 0 || y === bottom) {
			const mask = railMasks.get(row);
			return repaint(row, y, (x) => (mask?.width === width ? mask.columns.has(x) : x === 0 || x === width - 1), labels);
		}
		if (strength(0, y) < FAINT && strength(width - 1, y) < FAINT) return row;
		return repaint(row, y, (x) => x === 0 || x === width - 1, false);
	});
}

/** One collapsed tool call: rail, status marker, name, target and a quiet detail. */
export interface ToolRowOptions {
	theme?: FrameTheme;
	width: number;
	marker?: string;
	markerColor?: string;
	rail?: string;
	railColor?: string;
	name?: string;
	nameWidth?: number;
	target?: string;
	detail?: string;
	notes?: string[];
	indent?: number;
	bold?: boolean;
	surface?: (text: string, width: number) => string;
}

export function toolRows(options: ToolRowOptions): string[] {
	const { theme, marker = "", markerColor, railColor, name = "", target = "", detail = "", notes = [], surface } = options;
	const width = Math.max(0, Math.floor(options.width));
	const rail = options.rail ?? HEAVY.vertical;
	const indent = Math.max(0, options.indent ?? 0);
	const lead = ink(theme, rail, railColor) + " " + " ".repeat(indent);
	const leadWidth = 2 + indent;
	if (width < leadWidth + 6) return [cover(fitLabel(lead + name, width), width, surface)];
	const bold = options.bold ?? true;
	const head = (marker ? ink(theme, marker, markerColor, true) + " " : "") + (bold && theme?.style ? theme.style(name, { bold: true }) : name);
	const headWidth = visibleWidth(head);
	const pad = Math.max(1, (marker ? 2 : 0) + (options.nameWidth ?? 8) - headWidth + 1);
	const room = width - leadWidth - headWidth - pad;
	const quietDetail = visibleWidth(detail) > Math.floor(room / 2) ? "" : detail;
	const targetRoom = Math.max(0, room - (quietDetail ? visibleWidth(quietDetail) + 2 : 0));
	const shown = fitLabel(target, targetRoom);
	const gap = Math.max(quietDetail ? 2 : 0, room - visibleWidth(shown) - visibleWidth(quietDetail));
	const rows = [
		cover(fitLabel(lead + head + " ".repeat(pad) + shown + (quietDetail ? " ".repeat(gap) + quietDetail : ""), width), width, surface),
	];
	const noteLead = lead + " ".repeat(marker ? 2 : 0);
	const noteRoom = width - leadWidth - (marker ? 2 : 0);
	for (const note of notes) rows.push(cover(noteLead + fitLabel(note, noteRoom), width, surface));
	return rows;
}

/** The blank column kept at each side of a place. The right column belongs to the
 * host's scrollbar; the left mirrors it so frames sit between equal margins. */
export const RAIL = 1;

/** The place's drawing width: the host's width less both rails. */
export function placeWidth(width: number): number {
	const cells = Math.floor(Number(width));
	if (!Number.isFinite(cells) || cells <= 0) return 0;
	return Math.max(1, cells - 2 * RAIL);
}

/** Pad rows to the width of the place, so both rails are blank in the row itself. */
export function railRows(rows: string[], width: number): string[] {
	const cells = Math.max(0, Math.floor(Number(width)));
	const lead = " ".repeat(RAIL);
	return rows.map((row) => {
		const rowWidth = visibleWidth(row);
		// A row that already fills the place (an image or a full-width host row)
		// keeps its bytes; a leading cell would push it past the host's width.
		if (rowWidth >= cells) return row;
		const pad = cells - RAIL - rowWidth;
		return lead + row + (pad > 0 ? " ".repeat(pad) : "");
	});
}

export type FramePlacementKind = "input" | "panel" | "dock" | "transcript";

export const FRAME_PLACEMENTS: Readonly<Record<FramePlacementKind, { weight: FrameWeight; share: number; custom: { overlay?: boolean; overlayOptions?: Record<string, unknown> } }>> = Object.freeze({
	input: Object.freeze({ weight: "heavy" as const, share: 0.55, custom: Object.freeze({}) }),
	panel: Object.freeze({
		weight: "heavy" as const,
		share: 0.85,
		custom: Object.freeze({ overlay: true, overlayOptions: Object.freeze({ anchor: "bottom-center", width: "100%", maxHeight: "85%" }) }),
	}),
	dock: Object.freeze({ weight: "heavy" as const, share: 0.25, custom: Object.freeze({}) }),
	transcript: Object.freeze({ weight: "light" as const, share: 1, custom: Object.freeze({}) }),
});

/** A placement with its content-row budget for the current terminal height. */
export function framePlacement(kind: FramePlacementKind) {
	const placement = FRAME_PLACEMENTS[kind] ?? FRAME_PLACEMENTS.panel;
	return {
		...placement,
		rows: (terminalRows?: number): number =>
			Math.max(4, Math.floor((Number.isFinite(terminalRows) ? (terminalRows as number) : 30) * placement.share) - 3),
	};
}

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
