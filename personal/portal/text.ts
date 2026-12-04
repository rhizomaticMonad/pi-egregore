/**
 * Terminal text measurement for the portal surface.
 *
 * The measurement and truncation helpers are vendored from pi-egregore's
 * pi-frame primitives (MIT) so the extension and its tests do not need
 * pi-tui to be resolvable from this directory. The portal has no colour
 * authority of its own; callers pass a paint function built from the host
 * theme.
 */

const ANSI =
	/[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d\/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

/** Zero-width: combining marks, joiners, variation selectors. */
const ZERO_WIDTH =
	/[\u0300-\u036F\u0483-\u0489\u0591-\u05BD\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u200B-\u200F\u20D0-\u20F0\uFE00-\uFE0F\uFE20-\uFE2F]/;

/** East Asian wide and fullwidth ranges. */
const WIDE =
	/[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6\u{1F000}-\u{1FAFF}]/u;

/** Code points Unicode gives emoji presentation, which occupy two cells. */
const EMOJI_WIDE =
	/[\u231A\u231B\u2329\u232A\u23E9-\u23EC\u23F0\u23F3\u25FD\u25FE\u2614\u2615\u2648-\u2653\u267F\u2693\u26A1\u26AA\u26AB\u26BD\u26BE\u26C4\u26C5\u26CE\u26D4\u26EA\u26F2\u26F3\u26F5\u26FA\u26FD\u2705\u270A\u270B\u2728\u274C\u274E\u2753-\u2755\u2757\u2795-\u2797\u27B0\u27BF\u2B1B\u2B1C\u2B50\u2B55]/;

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
 * where the cut happened (see `fitLabel`).
 */
export function truncateToWidth(text: string, width: number, ellipsis = "…"): string {
	const cells = Math.max(0, Math.floor(width));
	if (cells === 0) return "";
	if (visibleWidth(text) <= cells) return text;
	const ellipsisWidth = Math.min(visibleWidth(ellipsis), cells);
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
	return out + `\x1b[0m${ellipsis}\x1b[0m`;
}

const SGR = /\x1b\[[0-9;:]*m/g;

/** Truncate a styled label while keeping the style that was live at the cut. */
export function fitLabel(value: string, width: number): string {
	const out = truncateToWidth(value, Math.max(0, width), "…");
	if (!out.endsWith(CUT)) return out;
	const kept = out.slice(0, -CUT.length);
	// Unstyled text needs no reset, so a caller's surrounding style also colours the ellipsis.
	if (!kept.includes("\x1b")) return kept + "…";
	const codes = kept.match(SGR) ?? [];
	const live = codes.slice(codes.findLastIndex((code) => code === "\x1b[0m" || code === "\x1b[m") + 1);
	return kept + "\x1b[0m" + live.join("") + "…\x1b[0m";
}

/** Pad with spaces to exactly `width` cells. */
export function padToWidth(text: string, width: number): string {
	return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
}

/**
 * Strip terminal control and directionality characters from program-reported
 * text. The status message is data from another program, never markup.
 */
export function sanitizeDisplayText(value: unknown): string {
	return stripAnsi(String(value ?? ""))
		.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

/** Cut a plain string to `width` cells without adding a truncation marker. */
function cutPlain(text: string, width: number): string {
	let out = "";
	let used = 0;
	for (const { segment } of graphemes.segment(stripAnsi(text))) {
		const cluster = clusterWidth(segment);
		if (used + cluster > width) {
			if (!out) out = segment;
			break;
		}
		out += segment;
		used += cluster;
	}
	return out;
}

/** Word-wrap to `width` cells; long words are hard-cut, and the last line ends with an ellipsis. */
export function wrapText(text: string, width: number, maxLines = Number.POSITIVE_INFINITY): string[] {
	const cells = Math.max(1, Math.floor(width));
	const lines: string[] = [];
	for (const paragraph of sanitizeDisplayText(text).split("\n")) {
		let line = "";
		for (const word of paragraph.split(/\s+/).filter(Boolean)) {
			const candidate = line ? `${line} ${word}` : word;
			if (visibleWidth(candidate) <= cells) {
				line = candidate;
				continue;
			}
			if (line) lines.push(line);
			if (visibleWidth(word) <= cells) {
				line = word;
			} else {
				let rest = word;
				while (visibleWidth(rest) > cells) {
					const head = cutPlain(rest, cells);
					lines.push(head);
					rest = rest.slice(head.length);
				}
				line = rest;
			}
		}
		if (line) lines.push(line);
	}
	if (lines.length <= maxLines) return lines;
	const kept = lines.slice(0, Math.max(1, maxLines));
	kept[kept.length - 1] = truncateToWidth(`${kept[kept.length - 1]}…`, cells);
	return kept;
}

/** Compact age for a status report. No ticking: the caller passes its snapshot time. */
export function formatAge(updatedAt: number, now: number): string {
	if (!Number.isFinite(updatedAt) || updatedAt <= 0) return "";
	const seconds = Math.max(0, Math.floor((now - updatedAt) / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h`;
	return `${Math.floor(hours / 24)}d`;
}

/** Last component of a POSIX or Windows path. */
export function lastPathPart(value: string | undefined): string | undefined {
	const part = String(value ?? "").trim().split(/[\\/]/).filter(Boolean).at(-1);
	return part || undefined;
}

/** Rex's generated window labels are not names; the portal derives its own tab label from them. */
export function isDefaultWindowLabel(label: string): boolean {
	return !label || /^Window [0-9a-f]{8}$/i.test(label) || /^Window \d+$/i.test(label);
}

/** A shell's generated label is not an agent name. */
export function isDefaultBlockLabel(label: string): boolean {
	return !label || /^shell( \d+)?$/i.test(label);
}
