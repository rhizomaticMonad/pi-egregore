import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	formatAge,
	isDefaultBlockLabel,
	isDefaultWindowLabel,
	lastPathPart,
	sanitizeDisplayText,
	truncateToWidth,
	visibleWidth,
	wrapText,
} from "../text.ts";

describe("portal text", () => {
	test("measures terminal cells, not code units", () => {
		assert.equal(visibleWidth("abc"), 3);
		assert.equal(visibleWidth("界面"), 4);
		assert.equal(visibleWidth("\x1b[31mred\x1b[0m"), 3);
		assert.equal(visibleWidth("👩‍💻"), 2);
	});

	test("truncates to a cell budget", () => {
		for (const width of [0, 1, 3, 8]) assert.ok(visibleWidth(truncateToWidth("界面abc", width)) <= width);
	});

	test("strips ANSI, newlines and direction overrides from program text", () => {
		assert.equal(sanitizeDisplayText("\x1b[31mAllow\nnow\x1b[0m"), "Allow now");
		assert.equal(sanitizeDisplayText("a\u202eb"), "a b");
		assert.equal(sanitizeDisplayText("\x00\x1f"), "");
	});

	test("wraps a reason and marks a bounded last line", () => {
		const lines = wrapText("Allow npm test in the release worktree?", 14, 2);
		assert.equal(lines.length, 2);
		for (const line of lines) assert.ok(visibleWidth(line) <= 14);
		assert.match(lines[1], /…/);
	});

	test("formats snapshot ages without ticking", () => {
		const now = 10_000_000;
		assert.equal(formatAge(now - 12_000, now), "12s");
		assert.equal(formatAge(now - 120_000, now), "2m");
		assert.equal(formatAge(now - 7_200_000, now), "2h");
		assert.equal(formatAge(0, now), "");
	});

	test("distinguishes generated labels from named ones", () => {
		assert.equal(isDefaultWindowLabel("Window 04900f90"), true);
		assert.equal(isDefaultWindowLabel("api"), false);
		assert.equal(isDefaultBlockLabel("shell 2"), true);
		assert.equal(isDefaultBlockLabel("api"), false);
		assert.equal(lastPathPart("/code/pi-egregore"), "pi-egregore");
		assert.equal(lastPathPart("C:\\code\\pi-egregore"), "pi-egregore");
	});
});
