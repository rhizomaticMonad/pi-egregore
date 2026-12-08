import assert from "node:assert/strict";
import { test } from "node:test";
import { loadSource } from "../../../tests/load-source.mjs";
const {
  formatDuration, formatInboundQuestion, parseBatchLines, parseChatPrefix, summarize,
} = await loadSource(import.meta.url, "../protocol.ts");

const single = {
  version: 1, sessionId: "s1", status: "open", id: "call-1", source: "consult",
  question: {
    id: "call-1", source: "consult", mode: "single-select", question: "Which storage?",
    options: [{ label: "SQLite", value: "sqlite", description: "One file" }, { label: "JSON", value: "json" }],
    urgency: "blocking",
  },
};

const batch = {
  version: 1, sessionId: "s1", status: "open", id: "call-2", source: "consult",
  questions: [
    { id: "call-2:1", source: "consult", mode: "text", question: "Service name?", options: [], urgency: "blocking", batch: { index: 1, count: 2 } },
    { id: "call-2:2", source: "consult", mode: "single-select", question: "Region?", options: [{ label: "EU", value: "eu" }], urgency: "blocking", batch: { index: 2, count: 2 } },
  ],
};

test("summarize removes terminal noise and bounds the body", () => {
  assert.equal(summarize("  hello\n\nworld  "), "hello world");
  assert.equal(summarize("\u001b[31mred\u001b[0m"), "red");
  assert.equal(summarize("x".repeat(20), 10).length, 10);
  assert.match(summarize("x".repeat(20), 10), /…$/);
});

test("formatDuration is compact", () => {
  assert.equal(formatDuration(4_000), "4s");
  assert.equal(formatDuration(65_000), "1m 5s");
  assert.equal(formatDuration(3_700_000), "1h 1m");
});

test("formatInboundQuestion describes a single choice and a batch", () => {
  const one = formatInboundQuestion(single);
  assert.equal(one.title, "Waiting on you");
  assert.match(one.body, /Which storage\?/);
  assert.match(one.body, /1\. SQLite — One file/);
  assert.match(one.footer, /number/);
  assert.match(one.footer, /chat:/);

  const many = formatInboundQuestion(batch);
  assert.equal(many.title, "Waiting on 2 questions");
  assert.match(many.body, /1\) Service name\?/);
  assert.match(many.body, /2\) Region\?/);
  assert.match(many.footer, /submit/);
});

test("chat prefix is explicit and returns the message", () => {
  assert.equal(parseChatPrefix("chat: why?"), "why?");
  assert.equal(parseChatPrefix("CHAT:  why? "), "why?");
  assert.equal(parseChatPrefix("hello"), undefined);
  assert.equal(parseChatPrefix("chat:"), "");
});

test("batch lines require numbered lines and an explicit submit", () => {
  const parsed = parseBatchLines("1: gateway\n2: EU\nsubmit");
  assert.equal(parsed.submit, true);
  assert.deepEqual(parsed.lines, [{ index: 0, text: "gateway" }, { index: 1, text: "EU" }]);
  const cumulative = parseBatchLines("1: gateway");
  assert.equal(cumulative.submit, false);
  assert.deepEqual(cumulative.lines, [{ index: 0, text: "gateway" }]);
  assert.equal(parseBatchLines("gateway").invalid !== undefined, true);
  assert.equal(parseBatchLines("5: nope").invalid !== undefined, true);
  assert.equal(parseBatchLines("cancel").cancel, true);
  assert.equal(parseBatchLines("submit").submit, true);
});
