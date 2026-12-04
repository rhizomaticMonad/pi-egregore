/**
 * A small frame renderer for the portal surface.
 *
 * It keeps the one heavy rule the suite uses (┏━┓┃) and the six rail slots the
 * portal needs: title, session, attention summary, hints and position. The
 * caller paints the rails; body rows are already styled by the surface.
 */

import { fitLabel, padToWidth, visibleWidth } from "./text.ts";

export interface FrameCorners {
	topLeft?: string;
	topCenter?: string;
	topRight?: string;
	bottomLeft?: string;
	bottomCenter?: string;
	bottomRight?: string;
}

export type Paint = (text: string, x: number, y: number) => string;

const GLYPHS = Object.freeze({
	topLeft: "┏",
	topRight: "┓",
	bottomLeft: "┗",
	bottomRight: "┛",
	horizontal: "━",
	vertical: "┃",
});

function rail(
	width: number,
	left: string,
	center: string,
	right: string,
	side: "top" | "bottom",
	paint: Paint,
	y: number,
): string {
	const inner = Math.max(0, width - 2);
	if (inner === 0)
		return (
			paint(side === "top" ? GLYPHS.topLeft : GLYPHS.bottomLeft, 0, y) +
			paint(side === "top" ? GLYPHS.topRight : GLYPHS.bottomRight, width - 1, y)
		);
	let content: string;
	if (center) {
		const fittedCenter = fitLabel(center, inner);
		const start = Math.floor((inner - visibleWidth(fittedCenter)) / 2);
		const end = start + visibleWidth(fittedCenter);
		const fittedLeft = fitLabel(left, Math.max(0, start - (start > 0 ? 1 : 0)));
		const fittedRight = fitLabel(right, Math.max(0, inner - end - (end < inner ? 1 : 0)));
		const gapLeft = Math.max(0, start - visibleWidth(fittedLeft));
		const gapRight = Math.max(0, inner - end - visibleWidth(fittedRight));
		content =
			fittedLeft +
			paint(GLYPHS.horizontal.repeat(gapLeft), 1 + visibleWidth(fittedLeft), y) +
			fittedCenter +
			paint(GLYPHS.horizontal.repeat(gapRight), 1 + end, y) +
			fittedRight;
	} else {
		const fittedRight = fitLabel(right, Math.max(0, inner - 2));
		const fittedLeft = fitLabel(left, Math.max(0, inner - visibleWidth(fittedRight)));
		const gap = Math.max(0, inner - visibleWidth(fittedLeft) - visibleWidth(fittedRight));
		content = fittedLeft + paint(GLYPHS.horizontal.repeat(gap), 1 + visibleWidth(fittedLeft), y) + fittedRight;
	}
	const cornerLeft = paint(side === "top" ? GLYPHS.topLeft : GLYPHS.bottomLeft, 0, y);
	const cornerRight = paint(side === "top" ? GLYPHS.topRight : GLYPHS.bottomRight, width - 1, y);
	return cornerLeft + padToWidth(content, inner) + cornerRight;
}

export interface FrameOptions {
	width: number;
	rows: string[];
	corners?: FrameCorners;
	paint: Paint;
	inset?: number;
}

export function frameRows({ width, rows, corners = {}, paint, inset = 1 }: FrameOptions): string[] {
	const w = Math.max(0, Math.floor(width));
	if (w < 4) return rows.map((row) => padToWidth(fitLabel(row, w), w));
	const side = Math.max(0, Math.min(Math.floor(inset), Math.floor((w - 4) / 2)));
	const inner = w - 2 - 2 * side;
	const body = rows.map(
		(row, index) =>
			paint(GLYPHS.vertical, 0, index + 1) +
			" ".repeat(side) +
			padToWidth(fitLabel(row, inner), inner) +
			" ".repeat(side) +
			paint(GLYPHS.vertical, w - 1, index + 1),
	);
	return [
		rail(w, corners.topLeft ?? "", corners.topCenter ?? "", corners.topRight ?? "", "top", paint, 0),
		...body,
		rail(w, corners.bottomLeft ?? "", corners.bottomCenter ?? "", corners.bottomRight ?? "", "bottom", paint, rows.length + 1),
	];
}
