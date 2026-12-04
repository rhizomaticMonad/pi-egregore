/**
 * Minimal key decoding for the portal list.
 *
 * The surface is a plain object, so it can be driven headlessly in tests. The
 * sequences cover the two arrow encodings terminals use, Enter, Escape and the
 * page/home/end keys; no pi-tui import is needed.
 */

export type KeyAction =
	| { type: "up" }
	| { type: "down" }
	| { type: "enter" }
	| { type: "escape" }
	| { type: "pageUp" }
	| { type: "pageDown" }
	| { type: "home" }
	| { type: "end" }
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
		default:
			break;
	}
	if (data.startsWith("\x1b")) return undefined;
	return { type: "char", value: data };
}

/** True for the single-letter bindings (`j`, `k`, `r`), case-insensitively. */
export function isChar(action: KeyAction | undefined, letter: string): boolean {
	return !!action && action.type === "char" && action.value.toLowerCase() === letter.toLowerCase();
}
