import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import {
	compactPrompt,
	composerRows,
	GHOST_DURATION_MS,
	GhostAnimation,
	ghostFrame,
	ghostWidth,
	motionOff,
	startGhost,
} from "../ghost.ts";

const THEME = { fg: (_color: string, text: string) => text };
const TUI = (columns = 80, rows = 24) => ({ terminal: { columns, rows }, requestRender() {} });

test("compactPrompt keeps one meaningful line and marks that more follow", () => {
	assert.equal(compactPrompt("  explain the bug  "), "explain the bug");
	assert.equal(compactPrompt("\n\nfirst line\nsecond line\n"), "first line …");
	assert.equal(compactPrompt("one\n  \ntwo"), "one …");
	assert.equal(compactPrompt("   \n\n"), "");
});

test("ghostWidth stays inside the terminal and leaves room for the marker", () => {
	assert.equal(ghostWidth("", 80), 0);
	assert.ok(ghostWidth("hello", 80) >= 20);
	assert.ok(ghostWidth("x".repeat(200), 80) <= 76);
	assert.ok(ghostWidth("hello", 24) <= 20);
});

test("ghostFrame shrinks without overflowing, including wide characters", () => {
	const prompt = "explain why the cache invalidation misses the second key";
	for (const width of [12, 20, 40, 80]) {
		const first = ghostFrame(prompt, width, 0);
		const middle = ghostFrame(prompt, width, 0.5);
		assert.ok(visibleWidth(first) <= width);
		assert.ok(visibleWidth(middle) <= width);
		assert.equal(ghostFrame(prompt, width, 1), "");
	}
	assert.match(ghostFrame(prompt, 40, 0), /explain/);
	assert.match(ghostFrame(prompt, 40, 0.5), /↓/);
	const cjk = ghostFrame("解释缓存为什么没有命中第二个键", 14, 0.3);
	assert.ok(visibleWidth(cjk) <= 14);
});

test("composerRows reserves the native frame", () => {
	assert.equal(composerRows(""), 3);
	assert.equal(composerRows("one\ntwo"), 4);
	assert.equal(composerRows("one\n"), 4);
});

test("motionOff reads the new authority, then the legacy fallback", () => {
	const dir = mkdtempSync(join(tmpdir(), "recall-motion-"));
	try {
		assert.equal(motionOff(dir), false, "no saved preference means the default motion");

		writeFileSync(join(dir, "pi-composer.json"), JSON.stringify({ motion: "off" }));
		assert.equal(motionOff(dir), true);
		writeFileSync(join(dir, "pi-composer.json"), JSON.stringify({ motion: "work" }));
		assert.equal(motionOff(dir), false);

		rmSync(join(dir, "pi-composer.json"));
		writeFileSync(join(dir, "pi-home.json"), JSON.stringify({ motion: "off" }));
		assert.equal(motionOff(dir), false, "a retired file is not read");

		writeFileSync(join(dir, "pi-composer.json"), JSON.stringify({}));
		assert.equal(motionOff(dir), false, "the new authority wins even without a motion field");

		writeFileSync(join(dir, "pi-composer.json"), "{");
		assert.equal(motionOff(dir), true, "malformed settings fail closed");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the ghost animation renders a shrinking frame and closes once", () => {
	let now = 0;
	let closed = 0;
	const animation = new GhostAnimation(TUI(), THEME, "explain the bug", () => { closed += 1; }, () => now);
	assert.equal(visibleWidth(animation.render(30)[0]), 30);
	assert.match(animation.render(30)[0], /explain/);
	now = GHOST_DURATION_MS;
	assert.equal(animation.render(30)[0].trim(), "");
	animation.dismiss();
	assert.equal(closed, 1);
	animation.dismiss();
	assert.equal(closed, 1);
});

test("the ghost animation closes itself when its crossing ends", () => {
	let now = 0;
	let closed = 0;
	const animation = new GhostAnimation(TUI(), THEME, "explain the bug", () => { closed += 1; }, () => now);
	animation.start();
	animation.dismiss();
	assert.equal(closed, 1);
});

test("startGhost opens a non-capturing band above the Composer and dismisses once", () => {
	let closed = 0;
	let options: { overlayOptions?: () => Record<string, unknown> } | undefined;
	const host = {
		custom<T>(factory: (...args: unknown[]) => { render(width: number): string[] }, next?: { overlayOptions?: () => Record<string, unknown> }) {
			options = next;
			const done = () => { closed += 1; };
			factory(TUI(), THEME, undefined, done);
			return Promise.resolve(undefined as T);
		},
	};
	const controller = startGhost(host as never, "", "explain the bug");
	controller.dismiss();
	assert.equal(closed, 1);
	assert.equal(options !== undefined, true);
	const overlay = options?.overlayOptions?.();
	assert.equal(overlay?.nonCapturing, true);
	assert.equal(overlay?.maxHeight, 1);
	assert.equal(overlay?.offsetY, -1);
	assert.ok(Number(overlay?.width) > 0);
});

test("a band that cannot open is absent, and still dismisses once", () => {
	const throwing = {
		custom() {
			throw new Error("no custom UI");
		},
	};
	const controller = startGhost(throwing as never, "", "explain the bug");
	controller.dismiss();
	controller.dismiss();

	let smallClosed = 0;
	const small = {
		custom<T>(factory: (...args: unknown[]) => { render(width: number): string[] }) {
			factory({ terminal: { columns: 20, rows: 5 }, requestRender() {} }, THEME, undefined, () => { smallClosed += 1; });
			return Promise.resolve(undefined as T);
		},
	};
	const tiny = startGhost(small as never, "", "explain the bug");
	assert.equal(smallClosed, 1, "a terminal too small closes the overlay it never drew");
	tiny.dismiss();
	assert.equal(smallClosed, 1, "dismissing after the fallback does not close twice");
});
