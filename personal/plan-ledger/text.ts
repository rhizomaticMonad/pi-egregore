/**
 * Terminal text measurement, vendored alongside the frame primitives.
 *
 * `@earendil-works/pi-tui` is injected by pi when it loads an extension, but it
 * is not resolvable from this directory under a plain Node/jiti runner. Keeping
 * the three primitives the frame needs here makes the extension self-contained
 * and its renderers testable without pi's alias map.
 */

const ANSI = /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d\/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

/** Zero-width: combining marks, joiners, variation selectors. */
const ZERO_WIDTH = /[\u0300-\u036F\u0483-\u0489\u0591-\u05BD\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u200B-\u200F\u20D0-\u20F0\uFE00-\uFE0F\uFE20-\uFE2F]/;

/** East Asian wide and fullwidth ranges. */
const WIDE = /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6\u{1F000}-\u{1FAFF}]/u;

/** Code points Unicode gives emoji presentation, which occupy two cells. */
const EMOJI_WIDE = /[\u231A\u231B\u2329\u232A\u23E9-\u23EC\u23F0\u23F3\u25FD\u25FE\u2614\u2615\u2648-\u2653\u267F\u2693\u26A1\u26AA\u26AB\u26BD\u26BE\u26C4\u26C5\u26CE\u26D4\u26EA\u26F2\u26F3\u26F5\u26FA\u26FD\u2705\u270A\u270B\u2728\u274C\u274E\u2753-\u2755\u2757\u2795-\u2797\u27B0\u27BF\u2B1B\u2B1C\u2B50\u2B55]/;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function stripAnsi(text: string): string {
	return text.replace(ANSI, "");
}

function charWidth(ch: string): number {
	if (ZERO_WIDTH.test(ch)) return 0;
	if (WIDE.test(ch) || EMOJI_WIDE.test(ch)) return 2;
	return 1;
}

/** Width of one grapheme cluster in terminal cells. */
function clusterWidth(cluster: string): number {
	const first = [...cluster][0] ?? "";
	let width = charWidth(first);
	// A variation selector-16 requests emoji presentation: one glyph, two cells.
	if (cluster.includes("\uFE0F")) width = Math.max(width, 2);
	return width;
}

/** Cells a string occupies, ignoring ANSI escapes. */
export function visibleWidth(text: string): number {
	let width = 0;
	for (const { segment } of graphemes.segment(stripAnsi(text))) width += clusterWidth(segment);
	return width;
}

const CUT = "\x1b[0m…\x1b[0m";

/**
 * Cut to `width` cells. A truncated string ends with a style-reset, the
 * ellipsis, and another reset, so callers can restore the style that was live
 * where the cut happened (see `fitLabel` in frame.ts).
 */
export function truncateToWidth(text: string, width: number, ellipsis = "…"): string {
	const cells = Math.max(0, Math.floor(width));
	if (visibleWidth(text) <= cells) return text;
	const ellipsisWidth = visibleWidth(ellipsis);
	const target = Math.max(0, cells - ellipsisWidth);
	let out = "";
	let used = 0;
	// Keep escapes verbatim while measuring only visible clusters.
	for (const part of text.split(/(\x1b\[[0-9;:]*m)/)) {
		if (!part) continue;
		if (part.startsWith("\x1b")) {
			out += part;
			continue;
		}
		for (const { segment } of graphemes.segment(part)) {
			const cluster = clusterWidth(segment);
			if (used + cluster > target) break;
			out += segment;
			used += cluster;
		}
		if (used >= target) break;
	}
	return out + "\x1b[0m" + ellipsis + "\x1b[0m";
}

export interface Rgb {
	r: number;
	g: number;
	b: number;
}

/** Parse `#rrggbb`; anything else returns undefined. */
export function parseColor(value: string): Rgb | undefined {
	const match = /^#([0-9a-f]{6})$/i.exec(String(value ?? "").trim());
	if (!match) return undefined;
	const hex = match[1];
	return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16) };
}

/** Linear blend `from → to` at `t` (0…1), returned as `#rrggbb`. */
export function mixColors(from: string, to: string, t: number): string {
	const a = parseColor(from) ?? { r: 255, g: 255, b: 255 };
	const b = parseColor(to) ?? { r: 255, g: 255, b: 255 };
	const ratio = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
	const channel = (x: number, y: number): string => Math.round(x + (y - x) * ratio).toString(16).padStart(2, "0");
	return `#${channel(a.r, b.r)}${channel(a.g, b.g)}${channel(a.b, b.b)}`;
}

export { CUT as TRUNCATION_SUFFIX };
