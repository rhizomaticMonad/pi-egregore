/**
 * Minimal key decoding for the plan surfaces.
 *
 * The panel and dialogs are plain objects — no pi-tui import, so they can be
 * driven and asserted headlessly. Terminals send arrows in two encodings
 * (`\x1b[A` and application-mode `\x1bOA`); a lone `\x1b` is Escape because a
 * key sequence arrives as one string.
 */

export type KeyAction =
	| { type: "up" }
	| { type: "down" }
	| { type: "left" }
	| { type: "right" }
	| { type: "enter" }
	| { type: "escape" }
	| { type: "tab" }
	| { type: "shiftTab" }
	| { type: "pageUp" }
	| { type: "pageDown" }
	| { type: "home" }
	| { type: "end" }
	| { type: "backspace" }
	| { type: "char"; value: string };

export function decodeKey(data: string): KeyAction | undefined {
	if (!data) return undefined;
	switch (data) {
		case "\x1b[A":
		case "\x1bOA":
			return { type: "up" };
		case "\x1b[B":
		case "\x1bOB":
			return { type: "down" };
		case "\x1b[C":
		case "\x1bOC":
			return { type: "right" };
		case "\x1b[D":
		case "\x1bOD":
			return { type: "left" };
		case "\x1b[Z":
			return { type: "shiftTab" };
		case "\x1b[5~":
			return { type: "pageUp" };
		case "\x1b[6~":
			return { type: "pageDown" };
		case "\x1b[H":
		case "\x1b[1~":
		case "\x1bOH":
			return { type: "home" };
		case "\x1b[F":
		case "\x1b[4~":
		case "\x1bOF":
			return { type: "end" };
		case "\r":
		case "\n":
			return { type: "enter" };
		case "\x1b":
			return { type: "escape" };
		case "\t":
			return { type: "tab" };
		case "\x7f":
		case "\b":
			return { type: "backspace" };
		default:
			break;
	}
	if (data.startsWith("\x1b")) return undefined;
	// One grapheme is one keystroke for our purposes (mnemonics are ASCII).
	return { type: "char", value: data };
}

/** True for the letters we bind to actions (`H`, `M`, `A`, …), case-insensitively. */
export function isChar(action: KeyAction | undefined, letter: string): boolean {
	return !!action && action.type === "char" && action.value.toLowerCase() === letter.toLowerCase();
}

/**
 * Fit `verb · verb · …` segments into `width` cells, dropping from the end.
 * Under 16 cells every action bar collapses to `? help`.
 */
export function actionBar(segments: string[], width: number): string {
	const joined = (parts: string[]): string => parts.join(" · ");
	if (width < 16) return "? help";
	const kept = [...segments];
	while (kept.length > 0 && joined(kept).length > width) kept.pop();
	return kept.length > 0 ? joined(kept) : "? help";
}
