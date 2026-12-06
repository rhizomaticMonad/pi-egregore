import assert from "node:assert/strict";
import { test } from "node:test";
import { changeSpans, wordSpans, wrapSpans } from "./emphasis.ts";
import type { DiffLine } from "./diff.ts";

test("wordSpans: identical lines have no spans", () => {
  assert.deepEqual(wordSpans("same", "same"), { aSpans: [], bSpans: [] });
});

test("wordSpans: pure insertion spans only the added words", () => {
  const { aSpans, bSpans } = wordSpans("line two", "line two (edited)");
  assert.deepEqual(aSpans, []);
  assert.deepEqual(bSpans, [{ start: 9, end: 17 }]);
});

test("wordSpans: clean replacement spans the swapped word, not the character", () => {
  const { aSpans, bSpans } = wordSpans("foo bar", "foo baz");
  assert.deepEqual(aSpans, [{ start: 4, end: 7 }]);
  assert.deepEqual(bSpans, [{ start: 4, end: 7 }]);
});

test("wordSpans: a pure deletion spans the removed word", () => {
  const { aSpans, bSpans } = wordSpans("abc def", "abc");
  assert.deepEqual(aSpans, [{ start: 4, end: 7 }]);
  assert.deepEqual(bSpans, []);
});

test("wordSpans: a shared indent is never emphasised", () => {
  const { aSpans, bSpans } = wordSpans("    keep one", "    keep two");
  assert.deepEqual(aSpans, [{ start: 9, end: 12 }]);
  assert.deepEqual(bSpans, [{ start: 9, end: 12 }]);
});

test("wordSpans: indentation-only difference has no emphasis", () => {
  assert.deepEqual(wordSpans("  keep", "    keep"), { aSpans: [], bSpans: [] });
});

test("wordSpans: overly long token runs are skipped", () => {
  const a = Array.from({ length: 401 }, (_, i) => `w${i}`).join(" ");
  const b = Array.from({ length: 401 }, (_, i) => `x${i}`).join(" ");
  assert.deepEqual(wordSpans(a, b), { aSpans: [], bSpans: [] });
});

function line(kind: DiffLine["kind"], text: string): DiffLine {
  return { kind, prefix: kind === "add" ? "+" : kind === "del" ? "-" : " ", gutter: "1", line: 1, text };
}

test("changeSpans: a one-for-one replacement pairs the removed and added line", () => {
  const lines = [line("ctx", "keep"), line("del", "foo bar"), line("add", "foo baz"), line("ctx", "keep")];
  const spans = changeSpans(lines);
  assert.deepEqual(spans.get(1), [{ start: 4, end: 7 }]);
  assert.deepEqual(spans.get(2), [{ start: 4, end: 7 }]);
  assert.equal(spans.get(0), undefined);
  assert.equal(spans.get(3), undefined);
});

test("changeSpans: an equal-size rewritten block pairs line by line", () => {
  const lines = [
    line("del", "one a"),
    line("del", "two b"),
    line("add", "one A"),
    line("add", "two B"),
  ];
  const spans = changeSpans(lines);
  assert.deepEqual(spans.get(0), [{ start: 4, end: 5 }]);
  assert.deepEqual(spans.get(1), [{ start: 4, end: 5 }]);
  assert.deepEqual(spans.get(2), [{ start: 4, end: 5 }]);
  assert.deepEqual(spans.get(3), [{ start: 4, end: 5 }]);
});

test("changeSpans: a lopsided block gets no emphasis", () => {
  const lines = [line("del", "gone one"), line("del", "gone two"), line("add", "replacement")];
  assert.equal(changeSpans(lines).size, 0);
});

test("changeSpans: separate runs after context are paired independently", () => {
  const lines = [
    line("del", "foo bar"),
    line("add", "foo baz"),
    line("ctx", "mid"),
    line("del", "gone"),
  ];
  const spans = changeSpans(lines);
  assert.deepEqual(spans.get(0), [{ start: 4, end: 7 }]);
  assert.deepEqual(spans.get(1), [{ start: 4, end: 7 }]);
  assert.equal(spans.get(3), undefined);
});

test("wrapSpans: wraps each span and leaves the rest untouched", () => {
  const out = wrapSpans("foo bar baz", [{ start: 4, end: 7 }], (s) => `[${s}]`);
  assert.equal(out, "foo [bar] baz");
});

test("wrapSpans: multiple spans wrap independently", () => {
  const out = wrapSpans("abcd", [{ start: 0, end: 1 }, { start: 2, end: 3 }], (s) => `[${s}]`);
  assert.equal(out, "[a]b[c]d");
});

test("wrapSpans: no spans returns the text unchanged", () => {
  assert.equal(wrapSpans("abc", [], (s) => `[${s}]`), "abc");
});
