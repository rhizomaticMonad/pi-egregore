import assert from "node:assert/strict";
import { test } from "node:test";
import { loadSource } from "../../../tests/load-source.mjs";
const {
  ATTENTION, QUESTION_ATTENTION, attentionReplyHint, attentionSummary, isAttentionAck, isAttentionQuestion, isAttentionReply, isAttentionSnapshot, isAttentionUpdate,
} = await loadSource(import.meta.url, "../src/attention.ts");

const counts = { waiting: 0, unread: 0, read: 0, working: 0, failed: 0, idle: 0 };

function snapshot(overrides = {}) {
  return {
    version: 1,
    sessionId: "session:s",
    available: true,
    at: 1_796_400_000_000,
    agents: [
      {
        blockId: "block:b1",
        name: "release-notes",
        state: "done",
        attention: "unread",
        tabLabel: "tab 1",
        current: false,
        updatedAt: 1_796_399_000_000,
      },
    ],
    counts: { ...counts, unread: 1 },
    ...overrides,
  };
}

test("attention snapshots validate the version, ids, enums and bounded counts", () => {
  const valid = snapshot();
  assert.equal(isAttentionSnapshot(valid), true);
  assert.deepEqual(Object.values(ATTENTION), ["pi-portal:attention:v1:request", "pi-portal:attention:v1:update"]);

  assert.equal(isAttentionSnapshot({ ...valid, version: 2 }), false);
  assert.equal(isAttentionSnapshot({ ...valid, sessionId: "" }), false);
  assert.equal(isAttentionSnapshot({ ...valid, available: "yes" }), false);
  assert.equal(isAttentionSnapshot({ ...valid, counts: { ...counts, unread: -1 } }), false);
  assert.equal(isAttentionSnapshot({ ...valid, counts: { ...counts, unread: 1.5 } }), false);
  assert.equal(isAttentionSnapshot({ ...valid, agents: [{ ...valid.agents[0], blockId: "session:s" }] }), false);
  assert.equal(isAttentionSnapshot({ ...valid, agents: [{ ...valid.agents[0], state: "paused" }] }), false);
  assert.equal(isAttentionSnapshot({ ...valid, agents: [{ ...valid.agents[0], attention: "needs" }] }), false);
  assert.equal(isAttentionSnapshot({ ...valid, agents: [{ ...valid.agents[0], kind: "approval" }] }), false);
  assert.equal(isAttentionSnapshot({ ...valid, agents: [{ ...valid.agents[0], message: "\x1b[31mno\x1b[0m" }] }), true,
    "text is data; the consumer sanitizes it, the wire shape stays bounded");
  assert.equal(isAttentionSnapshot({ ...valid, agents: [{ ...valid.agents[0], updatedAt: -1 }] }), false);
  assert.equal(isAttentionSnapshot(null), false);
  assert.equal(isAttentionSnapshot([]), false);
});

test("the summary prioritizes what waits on the person, then failure, unread and read", () => {
  assert.deepEqual(attentionSummary(snapshot({ counts: { ...counts, waiting: 1, unread: 2 } })), { text: "1 waiting", tone: "warning" });
  assert.deepEqual(attentionSummary(snapshot({ counts: { ...counts, failed: 1, unread: 2 } })), { text: "1 failed", tone: "error" });
  assert.deepEqual(attentionSummary(snapshot({ counts: { ...counts, unread: 2 } })), { text: "2 unread", tone: "success" });
  assert.deepEqual(attentionSummary(snapshot({ counts: { ...counts, read: 2 } })), { text: "2 read", tone: "muted" });
  assert.equal(attentionSummary(snapshot({ counts })), undefined);
  assert.equal(attentionSummary(snapshot({ available: false, counts: { ...counts, waiting: 1 } })), undefined,
    "an unavailable Rex read never leaves stale attention on screen");
});

const question = {
  id: "call-1", source: "consult", mode: "single-select", question: "Which storage?",
  options: [{ label: "SQLite", value: "sqlite" }, { label: "JSON file", value: "json" }],
  urgency: "blocking",
};

test("attention question accepts the three modes with consistent options", () => {
  assert.equal(isAttentionQuestion(question), true);
  assert.equal(isAttentionQuestion({ ...question, mode: "multi-select", multiSelect: true }), true);
  assert.equal(isAttentionQuestion({ ...question, mode: "text", options: [] }), true);
  assert.equal(isAttentionQuestion({ ...question, options: [] }), false, "single-select needs choices");
  assert.equal(isAttentionQuestion({ ...question, multiSelect: true }), false, "single-select is not multi");
  assert.equal(isAttentionQuestion({ ...question, mode: "text", options: [] , multiSelect: true }), false);
  assert.equal(isAttentionQuestion({ ...question, options: Array.from({ length: 21 }, (_, i) => ({ label: `o${i}`, value: `o${i}` })) }), false);
});

test("attention update carries one consult question, a batch, or a posted question", () => {
  const base = { version: 1, sessionId: "s1", status: "open", id: "call-1", source: "consult" };
  assert.equal(isAttentionUpdate({ ...base, question }), true);
  assert.equal(isAttentionUpdate({ ...base, questions: [question, { ...question, id: "call-2" }] }), true);
  assert.equal(isAttentionUpdate({ ...base, question, questions: [question] }), false);
  assert.equal(isAttentionUpdate({ ...base, source: "posted", question: { ...question, source: "posted", id: "q1", revision: 1 } }), true);
  assert.equal(isAttentionUpdate({ ...base, status: "closed", reason: "answered" }), true);
  assert.equal(isAttentionUpdate({ ...base, status: "closed", reason: "other" }), false);
});

test("attention reply distinguishes answer, chat and cancel", () => {
  const base = { version: 1, sessionId: "s1", replyId: "r1", id: "call-1", source: "consult" };
  assert.equal(isAttentionReply({ ...base, action: "answer", text: "1" }), true);
  assert.equal(isAttentionReply({ ...base, action: "answer", lines: [{ index: 0, text: "1" }] }), true);
  assert.equal(isAttentionReply({ ...base, action: "chat", text: "why?" }), true);
  assert.equal(isAttentionReply({ ...base, action: "chat" }), false);
  assert.equal(isAttentionReply({ ...base, action: "cancel" }), true);
  assert.equal(isAttentionReply({ ...base, action: "answer" }), false);
  assert.equal(isAttentionReply({ ...base, action: "answer", text: "x".repeat(4001) }), false);
});

test("ack and hint are bounded and stable", () => {
  assert.equal(isAttentionAck({ version: 1, sessionId: "s1", replyId: "r1", status: "delivered" }), true);
  assert.equal(isAttentionAck({ version: 1, sessionId: "s1", replyId: "r1", status: "rejected", message: "Choose one." }), true);
  assert.equal(isAttentionAck({ version: 1, sessionId: "s1", replyId: "r1", status: "maybe" }), false);
  assert.match(attentionReplyHint("text"), /answer/i);
  assert.match(attentionReplyHint("multi-select"), /comma/i);
  assert.match(attentionReplyHint("single-select"), /number/i);
  assert.equal(QUESTION_ATTENTION.update, "pi-agent-contracts:attention:v1:update");
});
