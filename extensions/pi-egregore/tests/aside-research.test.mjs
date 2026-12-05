import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { jiti, source } from "./host.mjs";
const { asideRequest, insertText, modelChoices, modelFor, researchAside, restoreThreads, ASIDE_ENTRY } = await jiti.import(join(source, "aside.ts"));

const reply = (content, stopReason = "stop") => ({ role: "assistant", content, stopReason });
const toolCall = (id, name, args) => ({ type: "toolCall", id, name, arguments: args });
const tool = (name, result) => ({ name, description: "a test tool", parameters: { type: "object" }, run: async () => result });
const text = value => ({ content: [{ type: "text", text: value }], isError: false });
const hooks = () => {
  const activities = [];
  return { activities, onActivity: value => activities.push(value), onAnswer: () => {} };
};

test("a tool round runs the tool, feeds its result back, and keeps its provenance", async () => {
  const h = hooks(), seen = [];
  let round = 0;
  const turn = async (messages, options) => {
    round++;
    if (round === 1) return reply([toolCall("c1", "read", { path: "lib/frame.ts" })], "toolUse");
    seen.push(messages.at(-1));
    options.onDelta("The frame weight lives there.");
    return reply([]);
  };
  const result = await researchAside(turn, [], { ...h, tools: [tool("read", text("frame body"))], signal: new AbortController().signal });
  assert.equal(result.answer, "The frame weight lives there.");
  assert.deepEqual(result.sources, ["lib/frame.ts"]);
  assert.deepEqual(h.activities, ["read lib/frame.ts"]);
  assert.equal(seen[0].role, "toolResult");
  assert.equal(seen[0].toolCallId, "c1");
  assert.match(seen[0].content[0].text, /frame body/);
});

test("a length stop continues instead of ending short", async () => {
  let round = 0;
  const turn = async (_messages, options) => {
    round++;
    options.onDelta(round === 1 ? "First half. " : "Second half.");
    return reply([], round === 1 ? "length" : "stop");
  };
  const result = await researchAside(turn, [], { ...hooks(), tools: [], signal: new AbortController().signal });
  assert.equal(result.answer, "First half. Second half.");
});

test("an empty reply gets one forced prose turn with tools off", async () => {
  const calls = [];
  const turn = async (_messages, options) => {
    calls.push({ tools: options.tools, toolChoice: options.toolChoice });
    if (calls.length === 1) return reply([]);
    options.onDelta("Finally an answer.");
    return reply([]);
  };
  const result = await researchAside(turn, [], { ...hooks(), tools: [], signal: new AbortController().signal });
  assert.equal(result.answer, "Finally an answer.");
  assert.deepEqual(calls[1], { tools: false, toolChoice: "none" }, "the recovery turn cannot call tools again");
});

test("when no prose ever arrives, the evidence is shown rather than an empty panel", async () => {
  let round = 0;
  const turn = async () => {
    round++;
    if (round === 1) return reply([toolCall("c1", "read", { path: "a.ts" })], "toolUse");
    return reply([]);
  };
  const result = await researchAside(turn, [], { ...hooks(), tools: [tool("read", text("the evidence text"))], signal: new AbortController().signal });
  assert.match(result.answer, /No prose reply came back/);
  assert.match(result.answer, /the evidence text/);
  assert.deepEqual(result.sources, ["a.ts"]);
});

test("with no evidence at all the result is a plain retry note, never a blank answer", async () => {
  const result = await researchAside(async () => reply([]), [], { ...hooks(), tools: [], signal: new AbortController().signal });
  assert.equal(result.answer, "");
  assert.match(result.note, /returned no text.*Press t to try again/);
});

test("the model's error is reported, not swallowed", async () => {
  const result = await researchAside(async () => reply([], "error"), [], { ...hooks(), tools: [], signal: new AbortController().signal });
  assert.match(result.error, /returned an error/);
});

test("the tool budget is bounded and refused calls stay out of the transcript", async () => {
  let round = 0, refusals = 0;
  const turn = async messages => {
    round++;
    if (round === 1) return reply([toolCall("c1", "read", { path: "a.ts" })], "toolUse");
    if (round === 2) return reply([toolCall("c2", "read", { path: "b.ts" })], "toolUse");
    refusals = messages.filter(m => m.role === "toolResult" && /Not executed/.test(m.content[0].text)).length;
    return reply([]);
  };
  let ran = 0;
  const counted = { name: "read", description: "a test tool", parameters: { type: "object" }, run: async () => { ran++; return text("body"); } };
  const result = await researchAside(turn, [], { ...hooks(), tools: [counted], signal: new AbortController().signal, maxTurns: 1 });
  assert.equal(ran, 1, "only the first call is executed");
  assert.equal(refusals, 1, "the second call is answered with a refusal so the request stays valid");
  assert.match(result.note ?? result.answer, /tools|prose|retry/i);
});

test("aborting stops between tool rounds and keeps what arrived", async () => {
  const controller = new AbortController();
  const turn = async (_messages, options) => { options.onDelta("Partial"); controller.abort(); return reply([], "aborted"); };
  const result = await researchAside(turn, [], { ...hooks(), tools: [], signal: controller.signal });
  assert.equal(result.stopped, true);
  assert.equal(result.answer, "Partial");
});

test("the request carries earlier sources and can be bounded for an overflow retry", () => {
  const entries = Array.from({ length: 20 }, (_, i) => ({ type: "message", id: `u${i}`, parentId: i ? `u${i - 1}` : null,
    message: { role: "user", content: `message ${i}`, timestamp: i } }));
  const ctx = { sessionManager: { getBranch: () => entries, getLeafId: () => "u19", getSessionId: () => "s" }, getSystemPrompt: () => "SYSTEM" };
  const thread = [{ id: "e", question: "Earlier?", answer: "Yes.", at: 1, sources: ["lib/frame.ts"] }];
  const full = asideRequest(ctx, thread, "Now?");
  assert.match(full.messages.at(-1).content, /Sources: lib\/frame.ts/);
  const bounded = asideRequest(ctx, thread, "Now?", "", 3);
  assert.equal(bounded.messages.length, 4, "three session messages plus the side question");
  assert.match(bounded.messages.at(-1).content, /Side question: Now\?$/);
});

test("a retried exchange replaces its saved entry instead of duplicating it; the thread model persists", () => {
  const entry = data => ({ type: "custom", customType: ASIDE_ENTRY, data });
  const ctx = { sessionManager: { getBranch: () => [
    entry({ threadId: "a", exchange: { id: "e1", question: "Q?", answer: "first", at: 1 } }),
    entry({ threadId: "a", model: { provider: "p", id: "m" } }),
    entry({ threadId: "a", exchange: { id: "e1", question: "Q?", answer: "second", at: 1, sources: ["a.ts"] } }),
    entry({ threadId: "b", exchange: { id: "e2", question: "B?", answer: "b", at: 2 } }),
  ] } };
  const threads = restoreThreads(ctx);
  assert.equal(threads[0].exchanges.length, 1);
  assert.equal(threads[0].exchanges[0].answer, "second");
  assert.deepEqual(threads[0].exchanges[0].sources, ["a.ts"]);
  assert.deepEqual(threads[0].model, { provider: "p", id: "m" });
  assert.equal(threads[1].model, undefined);
});

test("model choices dedupe, honour the scoped set, and need text input", () => {
  const model = (provider, id, input = ["text"], name = id.toUpperCase()) => ({ provider, id, name, input });
  const available = [model("p", "a"), model("p", "a"), model("q", "img", ["image"])];
  assert.deepEqual(modelChoices({ scopedModels: [], modelRegistry: { getAvailable: () => available } }).map(c => c.id), ["", "a"], "the session-model entry leads, then one deduped text model");
  const scoped = [model("p", "a")];
  assert.deepEqual(modelChoices({ scopedModels: scoped.map(m => ({ model: m })), modelRegistry: { getAvailable: () => available } }).map(c => c.id), ["", "a"], "a scoped session offers only its scoped models");
  const chosen = model("p", "chosen");
  const ctx = { model: model("p", "main"), modelRegistry: { find: (provider, id) => provider === "p" && id === "chosen" ? chosen : undefined } };
  assert.equal(modelFor(ctx, { id: "t", exchanges: [], model: { provider: "p", id: "chosen" } }), chosen);
  assert.equal(modelFor(ctx, { id: "t", exchanges: [], model: { provider: "p", id: "gone" } }), ctx.model, "an unavailable saved model falls back to the session model");
  assert.equal(modelFor(ctx, { id: "t", exchanges: [] }), ctx.model);
});

test("insert text names the aside, carries the question, answer and sources, and skips failed ones", () => {
  const thread = { id: "t", exchanges: [], name: "Frame weights" };
  const answer = { id: "1", question: "Where?", answer: "In lib/frame.ts.", at: 1, sources: ["lib/frame.ts"] };
  const failed = { id: "2", question: "Broke?", answer: "", at: 2, error: "Rate limited" };
  const one = insertText(thread, [answer, failed]);
  assert.match(one, /^Aside “Frame weights” — a side question, not a task instruction\./);
  assert.match(one, /Q: Where\?\nA: In lib\/frame\.ts\.\nSources: lib\/frame\.ts/);
  assert.doesNotMatch(one, /Broke/);
  const two = insertText(thread, [answer, { id: "3", question: "And?", answer: "Also.", at: 3 }]);
  assert.match(two, /---/);
  assert.match(two, /Q: And\?\nA: Also\./);
  assert.equal(insertText(thread, [failed]), "");
});
