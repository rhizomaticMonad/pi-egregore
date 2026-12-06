import assert from "node:assert/strict";
import { test } from "node:test";
import { computeFileDiff, CONTEXT_LINES } from "./diff.ts";

const numbered = (count: number) => Array.from({ length: count }, (_, i) => `l${i + 1}`).join("\n");

test("created file is additions only, with Pi's numbers and a real header", () => {
  const d = computeFileDiff(null, "a\nb", "new.ts");
  assert.equal(d.status, "created");
  assert.equal(d.additions, 2);
  assert.equal(d.deletions, 0);
  assert.equal(d.hunks.length, 1);
  const h = d.hunks[0]!;
  assert.equal(h.header, "@@ -0,0 +1,2 @@");
  assert.equal(h.elidedBefore, false);
  assert.equal(h.elidedAfter, false);
  assert.deepEqual(h.lines.map((l) => l.kind), ["add", "add"]);
  assert.deepEqual(h.lines.map((l) => l.gutter), ["1", "2"]);
  assert.deepEqual(h.lines.map((l) => l.line), [1, 2]);
  assert.deepEqual(h.lines.map((l) => l.newLine), [1, 2]);
  assert.deepEqual(h.lines.map((l) => l.prefix), ["+", "+"]);
});

test("deleted file is removals only and keeps old-file numbers", () => {
  const d = computeFileDiff("a\nb", null, "gone.ts");
  assert.equal(d.status, "deleted");
  assert.equal(d.additions, 0);
  assert.equal(d.deletions, 2);
  const h = d.hunks[0]!;
  assert.equal(h.header, "@@ -1,2 +0,0 @@");
  assert.deepEqual(h.lines.map((l) => l.kind), ["del", "del"]);
  assert.deepEqual(h.lines.map((l) => l.line), [1, 2]);
  assert.deepEqual(h.lines.map((l) => l.oldLine), [1, 2]);
});

test("identical content is unchanged with no hunks", () => {
  const d = computeFileDiff("a\nb\nc", "a\nb\nc");
  assert.equal(d.status, "unchanged");
  assert.equal(d.hunks.length, 0);
  assert.equal(d.additions, 0);
  assert.equal(d.deletions, 0);
});

test("a trailing-newline change is a change, not silence", () => {
  // Pi's display diff diffs bytes; /diff reports what the model did.
  const d = computeFileDiff("a\n", "a", "f.ts");
  assert.equal(d.status, "modified");
  assert.equal(d.additions, 1);
  assert.equal(d.deletions, 1);
  assert.deepEqual(
    d.hunks[0]!.lines.map((l) => `${l.prefix}${l.gutter} ${l.text}`),
    ["-1 a", "+1 a"],
  );
});

test("a single-line replacement shows one removed and one added line at the same number", () => {
  const d = computeFileDiff(numbered(8), numbered(8).replace("l4", "CHANGED"), "f.ts");
  const h = d.hunks[0]!;
  assert.deepEqual(
    h.lines.map((l) => l.kind),
    ["ctx", "ctx", "ctx", "del", "add", "ctx", "ctx", "ctx", "ctx"],
  );
  const del = h.lines.find((l) => l.kind === "del")!;
  const add = h.lines.find((l) => l.kind === "add")!;
  assert.equal(del.line, 4);
  assert.equal(add.line, 4);
  assert.equal(del.oldLine, 4);
  assert.equal(add.newLine, 4);
  assert.equal(del.prefix, "-");
  assert.equal(add.prefix, "+");
  assert.equal(del.text, "l4");
  assert.equal(add.text, "CHANGED");
  assert.equal(h.header, "@@ -1,8 +1,8 @@");
});

test(`${CONTEXT_LINES} context lines surround a change and the rest is elided`, () => {
  const d = computeFileDiff(numbered(20), numbered(20).replace("l10", "X10"), "f.ts");
  const h = d.hunks[0]!;
  assert.equal(h.elidedBefore, true);
  assert.equal(h.elidedAfter, true);
  assert.deepEqual(h.lines.map((l) => l.line), [6, 7, 8, 9, 10, 10, 11, 12, 13, 14]);
  assert.equal(h.lines.filter((l) => l.kind === "ctx").length, CONTEXT_LINES * 2);
});

test("distant changes split into hunks with elision on both sides of the gap", () => {
  const far = numbered(40);
  const d = computeFileDiff(far, far.replace("l2", "EDIT2").replace("l38", "EDIT38"), "f.ts");
  assert.equal(d.hunks.length, 2);
  const [first, second] = d.hunks;
  assert.equal(first!.elidedBefore, false);
  assert.equal(first!.elidedAfter, true);
  assert.equal(second!.elidedBefore, true);
  assert.equal(second!.elidedAfter, false);
  assert.equal(first!.header, "@@ -1,6 +1,6 @@");
  assert.equal(second!.header, "@@ -34,7 +34,7 @@");
});

test("changes close enough for their context windows to touch stay one hunk", () => {
  const base = numbered(12);
  const d = computeFileDiff(base, base.replace("l2", "X2").replace("l11", "X11"), "f.ts");
  assert.equal(d.hunks.length, 1);
  assert.equal(d.hunks[0]!.elidedBefore, false);
  assert.equal(d.hunks[0]!.elidedAfter, false);
});

test("added lines carry new-file numbers after an earlier insertion", () => {
  const d = computeFileDiff("a\nb\nc", "a\nb\nX\nc", "f.ts");
  const h = d.hunks[0]!;
  const add = h.lines.find((l) => l.kind === "add")!;
  assert.equal(add.line, 3);
  assert.equal(add.newLine, 3);
  assert.equal(add.text, "X");
  const last = h.lines[h.lines.length - 1]!;
  assert.equal(last.text, "c");
  // Pi prints the old-file number for context; the new-file pair is recovered.
  assert.equal(last.line, 3);
  assert.equal(last.oldLine, 3);
  assert.equal(last.newLine, 4);
  assert.equal(d.additions, 1);
});

test("the unified patch is Pi's own and names the display path", () => {
  const d = computeFileDiff("a\nb", "a\nB", "src/file.ts");
  assert.match(d.patch, /^--- src\/file\.ts\n\+\+\+ src\/file\.ts\n@@ /);
});

test("empty string means an existing empty file; null means absent", () => {
  assert.equal(computeFileDiff(null, "x").status, "created");
  assert.equal(computeFileDiff("", "x").status, "modified");
  assert.equal(computeFileDiff("x", "").status, "modified");
  assert.equal(computeFileDiff("x", null).status, "deleted");
  assert.equal(computeFileDiff("", "").status, "unchanged");
});

test("reverted file (edited then changed back) is unchanged vs baseline", () => {
  const d = computeFileDiff("a\nb", "a\nb");
  assert.equal(d.status, "unchanged");
  assert.equal(d.hunks.length, 0);
});
