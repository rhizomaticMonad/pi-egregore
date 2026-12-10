import assert from "node:assert/strict";
import { test } from "node:test";
import { getKeybindings } from "@earendil-works/pi-tui";
import { TabbedQuestions } from "../extensions/ask-user-question/batch-ui.ts";
import { frameQuestion, questionViewport } from "../extensions/ask-user-question/question-surface.ts";
import { sanitizeDisplayText } from "../extensions/ask-user-question/tui-primitives.ts";

// The sheet's keyboard has exactly one owner, and the hint row is where a person reads
// which one. These pin the visible contract of the transitions the modes share: the four
// modes used to be four booleans, so the hint row, the Escape branch and the focused
// editor could disagree about which one owned the keyboard.

const theme = { fg: (_role: string, text: string) => text, bg: (_role: string, text: string) => text, bold: (text: string) => text };
const keys = { tab: "\t", escape: "\x1b", clarify: "\x1b[47;5u" };

function sheet(mode: "text" | "single-select") {
  const tui = { terminal: { rows: 40 }, requestRender() {} };
  const questions = mode === "text"
    ? [{ question: "Why?", mode: "text" as const, options: [] }]
    : [{ question: "Which?", mode: "single-select" as const, options: [{ label: "One", value: "one" }] }];
  const component = new TabbedQuestions(questions, questionViewport(tui), theme, getKeybindings(), () => {});
  const shell = frameQuestion(component, theme, tui);
  shell.focused = true;
  /** The footer hint row inside the frame (last non-blank body row; spaced density pads below it). */
  const hint = () => {
    const body = sanitizeDisplayText(shell.render(100).join("\n")).split("\n").slice(1, -1);
    return body.filter((line) => line.replace(/[┃\s]/g, "").length > 0).at(-1) ?? "";
  };
  return { component, type: (data: string) => shell.handleInput(data), hint };
}

test("the note owns the keyboard while open, and gives it back when it closes", () => {
  const h = sheet("single-select");
  assert.match(h.hint(), /↵ Select/, "the answer mode advertises its own control");

  h.type("+");
  assert.match(h.hint(), /Save note/, "the note names its own save");
  assert.doesNotMatch(h.hint(), /↵ Select/, "and the answer control is gone: one mode, one vocabulary");

  h.type(keys.tab); // save the note and return to the answer
  assert.match(h.hint(), /↵ Select/, "closing the note returns the answer mode's control");
  assert.doesNotMatch(h.hint(), /Save note/, "with nothing of the note's vocabulary left behind");
});

test("discarding a note also returns the keyboard, and says so", () => {
  const h = sheet("single-select");
  h.type("+");
  h.type("a note worth keeping");
  h.type(keys.escape);
  assert.match(h.hint(), /↵ Select/, "Escape leaves the note mode entirely");
});

test("clarification overlays the answer mode and hands it back on Escape", () => {
  const h = sheet("text");
  h.type("draft answer");
  h.type(keys.clarify);
  assert.match(h.hint(), /Ask/, "the question about the question owns the keyboard");

  h.type(keys.escape);
  assert.doesNotMatch(h.hint(), /Ask/, "Escape leaves the clarification mode");
});
