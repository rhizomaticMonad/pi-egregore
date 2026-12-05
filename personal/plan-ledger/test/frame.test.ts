import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { visibleWidth } from "../text.ts";
import { FRAME_GLYPHS, createFrameController, fitLabel, frameRail, frameRows, placeWidth, railRows, statusPreset } from "../frame.ts";

const fits = (rows: string[], width: number): void => {
	for (const row of rows) {
		assert.ok(visibleWidth(row) <= width, `row is ${visibleWidth(row)} cells, expected <= ${width}: ${JSON.stringify(row)}`);
	}
};

describe("frame primitives", () => {
	test("draws a closed frame that fits every width", () => {
		for (const width of [120, 80, 40, 20]) {
			const rows = frameRows({ width, rows: ["hello", "world"], corners: { topLeft: " Title ", topRight: " 2/6 " } });
			assert.equal(rows.length, 4);
			assert.ok(rows[0].startsWith(FRAME_GLYPHS.heavy.topLeft), `top rail at ${width}`);
			assert.ok(rows[rows.length - 1].startsWith(FRAME_GLYPHS.heavy.bottomLeft), `bottom rail at ${width}`);
			assert.ok(rows[0].includes("Title"));
			fits(rows, width);
		}
	});

	test("falls back to plain rows below the minimum width", () => {
		const rows = frameRows({ width: 3, rows: ["wide content here"] });
		assert.equal(rows.length, 1);
		assert.ok(!rows[0].includes(FRAME_GLYPHS.heavy.topLeft));
		fits(rows, 3);
	});

	test("honours an explicit minWidth", () => {
		const rows = frameRows({ width: 12, minWidth: 16, rows: ["hello"] });
		assert.equal(rows.length, 1);
		fits(rows, 12);
	});

	test("frameRail centers a label and keeps the rail blank", () => {
		const rail = frameRail({ width: 40, left: " Left ", center: " mid ", right: " Right " });
		assert.ok(rail.startsWith("┏"));
		assert.ok(rail.endsWith("┓"));
		assert.ok(visibleWidth(rail) <= 40);
	});

	test("placeWidth reserves one rail column at each side", () => {
		assert.equal(placeWidth(120), 118);
		assert.equal(placeWidth(2), 1);
		assert.equal(placeWidth(0), 0);
		assert.equal(railRows(["abc"], 6)[0], " abc  ");
	});

	test("fitLabel truncates with an ellipsis inside the width", () => {
		const cut = fitLabel("a very long title that will not fit", 12);
		assert.ok(visibleWidth(cut) <= 12);
		assert.ok(cut.endsWith("…"));
	});

	test("statusPreset maps states to one vocabulary", () => {
		assert.equal(statusPreset({ state: "running" }).marker, "◉");
		assert.equal(statusPreset({ state: "returned" }).marker, "✓");
		assert.equal(statusPreset({ state: "failed" }).marker, "×");
		assert.equal(statusPreset({ state: "cancelled" }).marker, "■");
	});

	test("the motion controller is external-clock and honours reduced motion", () => {
		const controller = createFrameController();
		const working = controller.update({ state: "working" }, 1000);
		assert.equal(working.active, true);
		assert.equal(controller.update({ state: "working" }, 1500).elapsed, 500);
		assert.equal(controller.update({ state: "idle" }, 1600).active, false);

		const still = createFrameController();
		assert.equal(still.update({ state: "working", reducedMotion: true }, 1000).active, false);
		assert.equal(still.update({ state: "working", suspended: true }, 2000).active, false);
	});
});
