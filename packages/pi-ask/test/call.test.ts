import assert from "node:assert/strict";
import { test } from "node:test";
import { getKeybindings, visibleWidth } from "@earendil-works/pi-tui";
import {
  buildRegenerateResult, normalizeCall, normalizeOptions, type AskOption, type QuestionCall,
} from "../extensions/ask-user-question/domain.ts";
import { normalizePosted } from "../extensions/ask-user-question/posted-state.ts";
import { questionHistory } from "../extensions/ask-user-question/question-history.ts";
import { addCallBlock, sanitizeDisplayText, WrappedChoiceList } from "../extensions/ask-user-question/tui-primitives.ts";

const theme = { fg(_role: string, value: string) { return value; }, bg(_role: string, value: string) { return value; }, bold(value: string) { return value; } };
const text = (lines: string[]) => lines.map(sanitizeDisplayText).join("\n");
const options = (): AskOption[] => normalizeOptions([
  { label: "SQLite" },
  { label: "Postgres", tradeoff: "Parity now, plus a server to run now." },
]);
const call = (overrides: Partial<QuestionCall> = {}): QuestionCall => ({
  option: "SQLite",
  why: "This month's bottleneck is iteration, not concurrency.",
  buys: "A demo that runs anywhere; Postgres stays a one-line swap.",
  reversible: true,
  confidence: "high",
  revisit: "above ~10 concurrent writers",
  ...overrides,
});

test("a single-select decision question must carry one call, and the call must name an option", () => {
  const opts = options();
  assert.throws(() => normalizeCall(undefined, opts, "single-select", true), /needs a call/);
  assert.throws(() => normalizeCall(call({ option: "MySQL" }), opts, "single-select", true), /not an option/);
  assert.throws(() => normalizeCall(call({ why: "  " }), opts, "single-select", true), /needs a why/);
  assert.throws(() => normalizeCall(call({ buys: undefined }), opts, "single-select", true), /needs buys/);
  assert.throws(() => normalizeCall(call({ revisit: undefined }), opts, "single-select", true), /needs revisit/);
  assert.throws(() => normalizeCall(call(), opts, "text", false), /cannot carry a call/);
});

test("a call of none is honest, but must bring the cheap test that could settle it", () => {
  const opts = options();
  assert.throws(() => normalizeCall(call({ option: null }), opts, "single-select", true), /cheap test/);
  const none = normalizeCall(call({ option: null, test: "Build Friday on SQLite and see whether writes collide." }), opts, "single-select", true);
  assert.equal(none?.option, null);
  assert.match(none?.test ?? "", /writes collide/);
});

test("a call uses exact option labels and folds unambiguous case differences", () => {
  const opts = options();
  assert.equal(normalizeCall(call({ option: "sqlite" }), opts, "single-select", true)?.option, "SQLite");
  const multi = normalizeCall(call({ option: ["SQLite", "Postgres"] }), opts, "multi-select", false);
  assert.deepEqual(multi?.option, ["SQLite", "Postgres"]);
  assert.throws(() => normalizeCall(call({ option: ["SQLite"] }), opts, "single-select", true), /one option/);
});

test("a rejected label comes back with the legal labels and the nearest one", () => {
  const opts = normalizeOptions([{ label: "Config, docs, VPS rex" }, { label: "Docs only" }, { label: "Config only" }]);
  // A phrase that merges two options: the message must name the list it belongs to, and point at the closest fit.
  assert.throws(
    () => normalizeCall(call({ option: "Config and docs" }), opts, "single-select", true),
    /Options: "Config, docs, VPS rex", "Docs only", "Config only"\. Nearest: "Config, docs, VPS rex"\./,
  );
});

test("a pick folded out of the option list is listed, not guessed", () => {
  // The observed failure: the option the call named was deleted while the question was rewritten.
  const opts = normalizeOptions([{ label: "Fleet fix + upgrade the VPS's rex" }, { label: "AGENTS.md only" }]);
  assert.throws(
    () => normalizeCall(call({ option: "Fleet only (config)" }), opts, "single-select", true),
    /Options: "Fleet fix \+ upgrade the VPS's rex", "AGENTS\.md only"\. The pick stays on the list/,
  );
});

test("the call renders above the choices, names its option once, and keeps a tradeoff subordinate", () => {
  const opts = options();
  const lines: string[] = [];
  addCallBlock(lines, 76, theme, call());
  const block = text(lines);
  assert.match(block, /My call +SQLite/);
  assert.match(block, /Why it wins +This month's bottleneck/);
  assert.match(block, /What it buys +A demo that runs anywhere/);
  assert.match(block, /The bet +Reversible · high confidence · revisit above ~10 concurrent/);

  const list = new WrappedChoiceList(opts, "Something else…", 5, getKeybindings(), theme, call());
  assert.equal(list.selectedItem.label, "SQLite", "the cursor starts on the call");
  assert.equal(list.selectedCall, true);
  const view = text(list.render(76));
  assert.match(view, /SQLite +· my call/);
  assert.match(view, /Tradeoff: Parity now, plus a server to run now\./);
  assert.doesNotMatch(view, /Assistant's take/);
});

test("the call's own option shows its tradeoff too", () => {
  const opts = normalizeOptions([{ label: "SQLite", tradeoff: "No concurrency story for later." }]);
  const list = new WrappedChoiceList(opts, "Something else…", 5, getKeybindings(), theme, call());
  const view = text(list.render(76));
  assert.match(view, /SQLite +· my call/);
  assert.match(view, /Tradeoff: No concurrency story for later\./);
});

test("a null call renders no winner and its test", () => {
  const lines: string[] = [];
  addCallBlock(lines, 76, theme, call({ option: null, why: "Costs are similar and both are reversible.", buys: undefined, revisit: undefined, test: "Build Friday on SQLite; keep the Postgres schema in migrations." }));
  const block = text(lines);
  assert.match(block, /My call +none/);
  assert.match(block, /Why no call +Costs are similar/);
  assert.match(block, /Cheap test +Build Friday on SQLite/);
  assert.doesNotMatch(block, /What it buys/);
});

test("the full call and tradeoffs survive narrow widths without overflow", () => {
  for (const width of [20, 34, 48, 76, 120]) {
    const lines: string[] = [];
    addCallBlock(lines, width, theme, call());
    assert.ok(lines.every(line => visibleWidth(line) <= width), `call fits ${width}`);
    const list = new WrappedChoiceList(options(), "Something else…", 5, getKeybindings(), theme, call());
    assert.ok(list.render(width).every(line => visibleWidth(line) <= width), `choices fit ${width}`);
  }
});

test("the transcript card keeps the call and the alternative's tradeoff", () => {
  const question = { question: "Which database?", mode: "single-select" as const, options: options(), call: call() };
  const view = text(questionHistory({ questions: [question] }, undefined, theme, true).render(76));
  assert.match(view, /My call {2}SQLite/);
  assert.match(view, /Why it wins/);
  assert.match(view, /Tradeoff: Parity now/);
  assert.doesNotMatch(view, /Assistant's take/);
});

test("reworking a question gives the model the call and tradeoffs, not badges", () => {
  const question = { question: "Which database?", mode: "single-select" as const, options: options(), call: call() };
  const result = buildRegenerateResult([question], []);
  const content = result.content[0].text;
  assert.match(content, /Call: SQLite — why: This month's bottleneck/);
  assert.match(content, /tradeoff: Parity now/);
  assert.doesNotMatch(content, /Assistant's take|possible fit|less friction/);
});

test("posted questions require a call for new posts but keep old records readable", () => {
  const base = { question: "Keep it local?", urgency: "blocking" as const, why: "Scope belongs to you.", boundary: "Publishing waits." };
  assert.throws(() => normalizePosted({ ...base, options: [{ label: "Local" }, { label: "Hosted" }] }), /needs a call/);
  const fresh = normalizePosted({ ...base, options: [{ label: "Local" }, { label: "Hosted" }], call: call({ option: "Hosted" }) });
  assert.equal(fresh.definition.call?.option, "Hosted");
  const legacy = normalizePosted({ ...base, options: [{ label: "Local" }, { label: "Hosted" }] }, false);
  assert.equal(legacy.definition.call, undefined);
});
