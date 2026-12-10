/**
 * Frame bridge for `/portal`, backed directly by `pi-embeddable-frame`.
 *
 * Uses `frameRows({ paintBorder })` from the shared Frame package so `/portal`
 * shares `room()` auto-padding, `ATTRIBUTES_OFF` edge isolation, and the heavy
 * rule grammar (`┏━┓┃`) with zero duplicated frame-drawing code.
 */

import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const packageDirectory = dirname(createRequire(import.meta.url).resolve("pi-embeddable-frame"));
const primitives: typeof import("pi-embeddable-frame/primitives") = await import(
	pathToFileURL(join(packageDirectory, "primitives.js")).href
);

export interface FrameCorners {
	topLeft?: string;
	topCenter?: string;
	topRight?: string;
	bottomLeft?: string;
	bottomCenter?: string;
	bottomRight?: string;
}

export type Paint = (text: string, x: number, y: number) => string;

export interface FrameOptions {
	width: number;
	rows: string[];
	corners?: FrameCorners;
	paint: Paint;
	inset?: number;
}

export function frameRows({ width, rows, corners = {}, paint, inset = 1 }: FrameOptions): string[] {
	return primitives.frameRows({
		width,
		rows,
		corners,
		inset,
		weight: "heavy",
		paintBorder: (glyph, x, y) => paint(glyph, x, y),
	});
}
