import assert from "node:assert/strict";
import { test } from "node:test";
import { computeFileDiff, hunkHeader } from "./diff.ts";

test("created file: single hunk of additions with oldStart 0", () => {
  const d = computeFileDiff(null, "a\nb\nc");
  assert.equal(d.status, "created");
  assert.equal(d.additions, 3);
  assert.equal(d.deletions, 0);
  assert.equal(d.hunks.length, 1);
  const h = d.hunks[0]!;
  assert.equal(h.oldStart, 0);
  assert.equal(h.newStart, 1);
  assert.ok(h.lines.every((l) => l.kind === "add"));
  assert.deepEqual(h.lines.map((l, i) => l.newLine), [1, 2, 3]);
});

test("deleted file: single hunk of deletions with newStart 0", () => {
  const d = computeFileDiff("a\nb", null);
  assert.equal(d.status, "deleted");
  assert.equal(d.additions, 0);
  assert.equal(d.deletions, 2);
  const h = d.hunks[0]!;
  assert.equal(h.oldStart, 1);
  assert.equal(h.newStart, 0);
  assert.ok(h.lines.every((l) => l.kind === "del"));
});

test("identical content is unchanged with no hunks", () => {
  const d = computeFileDiff("a\nb\nc", "a\nb\nc");
  assert.equal(d.status, "unchanged");
  assert.equal(d.hunks.length, 0);
});

test("trailing newline does not produce a phantom line", () => {
  assert.equal(computeFileDiff("a\n", "a").status, "unchanged");
  assert.equal(computeFileDiff(null, "a\n").additions, 1);
});

test("single line replacement: one del + one add with context and correct numbers", () => {
  const baseline = ["l1", "l2", "l3", "l4", "l5", "l6", "l7"].join("\n");
  const current = baseline.replace("l4", "CHANGED");
  const d = computeFileDiff(baseline, current);
  assert.equal(d.status, "modified");
  assert.equal(d.additions, 1);
  assert.equal(d.deletions, 1);
  assert.equal(d.hunks.length, 1);
  const h = d.hunks[0]!;
  assert.equal(h.oldStart, 1);
  assert.equal(h.newStart, 1);
  const kinds = h.lines.map((l) => l.kind);
  // l1..l3 ctx, l4 del, CHANGED add, l5..l7 ctx
  assert.deepEqual(kinds, ["ctx", "ctx", "ctx", "del", "add", "ctx", "ctx", "ctx"]);
  const del = h.lines.find((l) => l.kind === "del")!;
  assert.equal(del.oldLine, 4);
  assert.equal(del.text, "l4");
  const add = h.lines.find((l) => l.kind === "add")!;
  assert.equal(add.newLine, 4);
  assert.equal(add.text, "CHANGED");
});

test("addition in the middle keeps new-file numbering shifted after the hunk", () => {
  const d = computeFileDiff("a\nb\nc", "a\nb\nX\nc");
  const h = d.hunks[0]!;
  const add = h.lines.find((l) => l.kind === "add")!;
  assert.equal(add.newLine, 3);
  const lastCtx = h.lines[h.lines.length - 1]!;
  assert.equal(lastCtx.oldLine, 3);
  assert.equal(lastCtx.newLine, 4);
  assert.equal(d.additions, 1);
});

test("changes far apart produce two hunks; near changes merge into one", () => {
  const farBaseline = Array.from({ length: 40 }, (_, i) => `line${i + 1}`).join("\n");
  const farCurrent = farBaseline.replace("line2", "EDIT2").replace("line38", "EDIT38");
  const far = computeFileDiff(farBaseline, farCurrent);
  assert.equal(far.hunks.length, 2);
  assert.deepEqual(far.hunks.map((h) => h.oldStart), [1, 35]);

  const nearCurrent = farBaseline.replace("line2", "EDIT2").replace("line8", "EDIT8");
  const near = computeFileDiff(farBaseline, nearCurrent);
  assert.equal(near.hunks.length, 1); // gap of 5 <= 2*context merges

  // Boundary: changes 8 lines apart (gap 6 context lines... windows [1..5] vs [7..13]) stay separate
  const apartCurrent = farBaseline.replace("line2", "EDIT2").replace("line10", "EDIT10");
  const apart = computeFileDiff(farBaseline, apartCurrent);
  assert.equal(apart.hunks.length, 2);
});

test("second hunk numbering uses correct old/new starts", () => {
  const baseline = Array.from({ length: 30 }, (_, i) => `line${i + 1}`).join("\n");
  const current = baseline.replace("line28", "EDIT28");
  const d = computeFileDiff(baseline, current);
  assert.equal(d.hunks.length, 1);
  const h = d.hunks[0]!;
  assert.equal(h.oldStart, 25); // 28 - 3 context
  assert.equal(h.newStart, 25);
  assert.equal(hunkHeader(h), "@@ -25,6 +25,6 @@");
});

test("addition at top of file: oldStart falls on first old line", () => {
  const d = computeFileDiff("b\nc", "a\nb\nc");
  const h = d.hunks[0]!;
  assert.equal(h.oldStart, 1);
  assert.equal(h.newStart, 1);
  assert.equal(h.lines[0]!.kind, "add");
  assert.equal(h.lines[0]!.newLine, 1);
});

test("deletion at top of file keeps new numbering", () => {
  const d = computeFileDiff("a\nb\nc", "b\nc");
  const h = d.hunks[0]!;
  assert.equal(d.deletions, 1);
  assert.equal(h.oldStart, 1);
  assert.equal(h.newStart, 1);
  const del = h.lines.find((l) => l.kind === "del")!;
  assert.equal(del.oldLine, 1);
  const ctx = h.lines.find((l) => l.kind === "ctx")!;
  assert.equal(ctx.newLine, 1);
});

test("empty string means existing empty file (modified); null means absent (created/deleted)", () => {
  const created = computeFileDiff(null, "x");
  assert.equal(created.status, "created");
  const filled = computeFileDiff("", "x");
  assert.equal(filled.status, "modified");
  const emptied = computeFileDiff("x", "");
  assert.equal(emptied.status, "modified");
  const deleted = computeFileDiff("x", null);
  assert.equal(deleted.status, "deleted");
  const bothEmpty = computeFileDiff("", "");
  assert.equal(bothEmpty.status, "unchanged");
});

test("reverted file (edited then changed back) is unchanged vs baseline", () => {
  const d = computeFileDiff("a\nb", "a\nb");
  assert.equal(d.status, "unchanged");
  assert.equal(d.hunks.length, 0);
});
