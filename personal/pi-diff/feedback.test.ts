import assert from "node:assert/strict";
import { test } from "node:test";
import { computeFileDiff } from "./diff.ts";
import { composeFeedback, type DiffComment, type FeedbackFile } from "./feedback.ts";

function file(displayPath: string, baseline: string, current: string): FeedbackFile {
  return {
    path: `/repo/${displayPath}`,
    displayPath,
    diff: computeFileDiff(baseline, current, displayPath),
  };
}

test("a line note keeps its exact anchor, quote and words", () => {
  const changed = file("src/a.ts", "one\ntwo\n", "one\nTWO\n");
  const comments: DiffComment[] = [
    { file: changed.path, hunkIndex: 0, line: 2, side: "new", text: "Why is this shouted?" },
  ];
  const message = composeFeedback([changed], comments);
  assert.match(message, /\*\*`src\/a\.ts:2`\*\*/);
  assert.match(message, /\+TWO/);
  assert.match(message, /Why is this shouted\?/);
  assert.doesNotMatch(message, /Hunk @ new line/);
});

test("a hunk note still carries the real unified header and changed lines", () => {
  const changed = file("src/a.ts", "one\ntwo\n", "one\nTWO\n");
  const comments: DiffComment[] = [{ file: changed.path, hunkIndex: 0, text: "This whole branch is odd." }];
  const message = composeFeedback([changed], comments);
  assert.match(message, /Hunk @ new line 2/);
  assert.match(message, /@@ -\d+,\d+ \+\d+,\d+ @@/);
  assert.match(message, /-two/);
  assert.match(message, /\+TWO/);
});

test("a lead and a cursor anchor compose a standalone question without duplicating a note", () => {
  const changed = file("src/a.ts", "one\ntwo\n", "one\nTWO\n");
  const anchor = {
    file: changed.path,
    displayPath: "src/a.ts",
    line: 2,
    side: "new" as const,
    text: "+TWO",
  };
  const message = composeFeedback([changed], [], { lead: "Is this intentional?", anchor });
  assert.match(message, /A question from `\/diff`/);
  assert.match(message, /Is this intentional\?/);
  assert.match(message, /\*\*`src\/a\.ts:2`\*\*/);
  assert.match(message, /\+TWO/);

  const comments: DiffComment[] = [
    { file: changed.path, hunkIndex: 0, line: 2, side: "new", text: "Asked already." },
  ];
  const withNote = composeFeedback([changed], comments, { lead: "Same line", anchor });
  assert.equal((withNote.match(/\*\*`src\/a\.ts:2`\*\*/g) ?? []).length, 1);
  assert.match(withNote, /Asked already\./);
});

test("file notes and hunk notes can share one message", () => {
  const changed = file("src/a.ts", "one\ntwo\n", "one\nTWO\n");
  const comments: DiffComment[] = [
    { file: changed.path, hunkIndex: -1, text: "The file-level idea." },
    { file: changed.path, hunkIndex: 0, text: "The hunk-level idea." },
  ];
  const message = composeFeedback([changed], comments);
  assert.match(message, /General notes:/);
  assert.match(message, /The file-level idea\./);
  assert.match(message, /The hunk-level idea\./);
});
