import assert from "node:assert/strict";
import { test } from "node:test";
import { ATTENTION, attentionSummary, isAttentionSnapshot } from "../src/attention.ts";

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
