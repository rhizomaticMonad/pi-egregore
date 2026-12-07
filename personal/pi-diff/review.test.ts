import assert from "node:assert/strict";
import { test } from "node:test";
import { computeFileDiff } from "./diff.ts";
import { hunkKey, ReviewBook, reviewHunks, reviewRail, type ReviewableFile } from "./review.ts";

function file(displayPath: string, baseline: string, current: string): ReviewableFile {
  return { path: `/repo/${displayPath}`, diff: computeFileDiff(baseline, current, displayPath) };
}

test("a hunk key follows the content, not the position", () => {
  const before = file("src/a.ts", "one\ntwo\n", "one\nTWO\n");
  const after = file("src/a.ts", "zero\none\n", "zero\nONE\n");
  const keyBefore = hunkKey(before.path, before.diff.hunks[0]!);
  const keyAfter = hunkKey(after.path, after.diff.hunks[0]!);
  assert.notEqual(keyBefore, keyAfter);
  assert.equal(keyBefore, hunkKey(before.path, before.diff.hunks[0]!));
});

test("coverage counts hunks and lines, and a changed hunk goes stale", () => {
  const first = file("src/a.ts", "a\nb\n", "a\nB\n");
  const second = file("src/b.ts", "x\n", "x\ny\n");
  const book = new ReviewBook();
  const files = [first, second];
  book.observe(files);
  for (const hunk of reviewHunks(files)) book.toggle(hunk.key);

  let totals = book.totals(files);
  assert.equal(totals.hunks, 2);
  assert.equal(totals.reviewedHunks, 2);
  assert.equal(totals.lines, totals.reviewedLines);
  assert.equal(totals.stale, 0);
  assert.equal(book.fileState(first), "done");

  // The agent rewrites b.ts; its old mark no longer covers the new content.
  const rewritten = file("src/b.ts", "x\n", "x\nz\n");
  book.observe([first, rewritten]);
  totals = book.totals([first, rewritten]);
  assert.equal(totals.hunks, 2);
  assert.equal(totals.reviewedHunks, 1);
  assert.equal(totals.stale, 1);
  assert.equal(book.fileState(rewritten), "todo");
  assert.equal(book.fileState(first), "done");
});

test("marking a file and clearing it move the rail", () => {
  const reviewable = file("src/a.ts", "a\n", "a\nb\n");
  const book = new ReviewBook();
  book.observe([reviewable]);
  book.setAll([reviewable], true);
  assert.equal(book.totals([reviewable]).reviewedHunks, 1);
  book.setAll([reviewable], false);
  assert.equal(book.totals([reviewable]).reviewedHunks, 0);
  assert.equal(book.totals([reviewable]).stale, 0);
});

test("the rail is text-backed and exact at the edges", () => {
  const reviewable = file("src/a.ts", "a\n", "a\nb\n");
  const book = new ReviewBook();
  const empty = reviewRail(book.totals([reviewable]));
  assert.equal(empty.bar, "▱▱▱▱▱▱▱▱▱▱");
  book.setAll([reviewable], true);
  const full = reviewRail(book.totals([reviewable]));
  assert.equal(full.bar, "▰▰▰▰▰▰▰▰▰▰");
  assert.equal(reviewRail({ hunks: 0, reviewedHunks: 0, lines: 0, reviewedLines: 0, stale: 0 }).bar, "··········");
});
