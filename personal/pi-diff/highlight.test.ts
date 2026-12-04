import assert from "node:assert/strict";
import { test } from "node:test";
import { charDiffSpans, hunkChangeSpans, insertSpanBg } from "./highlight.ts";
import type { Hunk } from "./diff.ts";

test("charDiffSpans: identical strings have no spans", () => {
  assert.deepEqual(charDiffSpans("same", "same"), { aSpans: [], bSpans: [] });
});

test("charDiffSpans: pure insertion spans only the added text", () => {
  const { aSpans, bSpans } = charDiffSpans("line two", "line two (edited)");
  assert.deepEqual(aSpans, []);
  assert.deepEqual(bSpans, [{ start: 8, end: 17 }]);
});

test("charDiffSpans: clean replacement spans the swapped characters", () => {
  const { aSpans, bSpans } = charDiffSpans("foo bar", "foo baz");
  assert.deepEqual(aSpans, [{ start: 6, end: 7 }]);
  assert.deepEqual(bSpans, [{ start: 6, end: 7 }]);
});

test("charDiffSpans: pure deletion spans the removed character", () => {
  const { aSpans, bSpans } = charDiffSpans("abc", "ac");
  assert.deepEqual(aSpans, [{ start: 1, end: 2 }]);
  assert.deepEqual(bSpans, []);
});

test("charDiffSpans: too-long lines are skipped (no spans)", () => {
  const long = "x".repeat(401);
  assert.deepEqual(charDiffSpans(long, long + "y"), { aSpans: [], bSpans: [] });
});

function hunkOf(lines: Array<{ kind: "add" | "del" | "ctx"; text: string }>): Hunk {
  return {
    oldStart: 1,
    newStart: 1,
    lines: lines.map((l, i) => ({
      kind: l.kind,
      oldLine: l.kind === "add" ? undefined : i + 1,
      newLine: l.kind === "del" ? undefined : i + 1,
      text: l.text,
    })),
  };
}

test("hunkChangeSpans: pairs k-th del with k-th add", () => {
  const hunk = hunkOf([
    { kind: "ctx", text: "keep" },
    { kind: "del", text: "foo bar" },
    { kind: "add", text: "foo baz" },
    { kind: "ctx", text: "keep" },
  ]);
  const spans = hunkChangeSpans(hunk);
  assert.deepEqual(spans.get(1), [{ start: 6, end: 7 }]);
  assert.deepEqual(spans.get(2), [{ start: 6, end: 7 }]);
  assert.equal(spans.get(0), undefined);
  assert.equal(spans.get(3), undefined);
});

test("hunkChangeSpans: rewritten block pairs two-by-two", () => {
  const hunk = hunkOf([
    { kind: "del", text: "aaa" },
    { kind: "del", text: "bbb" },
    { kind: "add", text: "xxx" },
    { kind: "add", text: "yyy" },
  ]);
  const spans = hunkChangeSpans(hunk);
  assert.deepEqual(spans.get(0), [{ start: 0, end: 3 }]);
  assert.deepEqual(spans.get(1), [{ start: 0, end: 3 }]);
  assert.deepEqual(spans.get(2), [{ start: 0, end: 3 }]);
  assert.deepEqual(spans.get(3), [{ start: 0, end: 3 }]);
});

test("hunkChangeSpans: unpaired lines span the whole text", () => {
  const hunk = hunkOf([{ kind: "add", text: "hello" }]);
  const spans = hunkChangeSpans(hunk);
  assert.deepEqual(spans.get(0), [{ start: 0, end: 5 }]);
});

test("hunkChangeSpans: trailing run after context flushes separately", () => {
  const hunk = hunkOf([
    { kind: "del", text: "foo bar" },
    { kind: "add", text: "foo baz" },
    { kind: "ctx", text: "mid" },
    { kind: "del", text: "gone" },
  ]);
  const spans = hunkChangeSpans(hunk);
  assert.deepEqual(spans.get(0), [{ start: 6, end: 7 }]);
  assert.deepEqual(spans.get(1), [{ start: 6, end: 7 }]);
  assert.deepEqual(spans.get(3), [{ start: 0, end: 4 }]);
});

test("insertSpanBg: spans open and close around visible characters, band restored", () => {
  const line = "\x1b[38;5;4mabc\x1b[39m";
  const out = insertSpanBg(line, [{ start: 1, end: 2 }], "S", "B");
  assert.equal(out, "B\x1b[38;5;4maSbBc\x1b[39m");
});

test("insertSpanBg: multiple spans each close back to the band", () => {
  const out = insertSpanBg("abcd", [{ start: 0, end: 1 }, { start: 2, end: 3 }], "S", "B");
  assert.equal(out, "BSaBbScBd");
});

test("insertSpanBg: span reaching line end closes after the trailing escape", () => {
  const line = "\x1b[38;5;4mab\x1b[39m";
  const out = insertSpanBg(line, [{ start: 1, end: 2 }], "S", "B");
  assert.equal(out, "B\x1b[38;5;4maSb\x1b[39mB");
});

test("insertSpanBg: no spans returns the line unchanged", () => {
  const line = "\x1b[38;5;4mabc\x1b[39m";
  assert.equal(insertSpanBg(line, [], "S", "B"), line);
});
