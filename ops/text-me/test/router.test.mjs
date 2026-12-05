import assert from "node:assert/strict";
import { test } from "node:test";
import { CODE_ALPHABET, Router, codeFor } from "../router.mjs";

const meta = (machine, sessionId) => ({ machine, sessionId, title: `${machine} session`, cwd: "/tmp", pid: 1 });

test("session codes are deterministic, short and unambiguous", () => {
  const code = codeFor("studio:abc");
  assert.equal(code, codeFor("studio:abc"));
  assert.equal(code.length, 4);
  for (const char of code) assert.ok(CODE_ALPHABET.includes(char));
  assert.notEqual(codeFor("studio:abc"), codeFor("studio:def"));
});

test("router registers sessions and resolves a notification to its owner", () => {
  const router = new Router();
  const a = router.register(meta("studio", "a"), { id: "ws-a" });
  const b = router.register(meta("pc", "b"), { id: "ws-b" });
  assert.notEqual(a.code, b.code);
  router.recordNotification({ sessionKey: a.sessionKey, notificationId: "n1", photonMessageId: "m1", kind: "settled" });
  router.recordNotification({ sessionKey: b.sessionKey, notificationId: "n2", photonMessageId: "m2", kind: "question" });
  const latest = router.routeInbound({ text: "continue" });
  assert.equal(latest.session.sessionKey, b.sessionKey);
  assert.equal(latest.text, "continue");
  const explicit = router.routeInbound({ text: `${a.code}: look at this` });
  assert.equal(explicit.session.sessionKey, a.sessionKey);
  assert.equal(explicit.text, "look at this");
  const at = router.routeInbound({ text: `@${a.code} another` });
  assert.equal(at.session.sessionKey, a.sessionKey);
  assert.equal(at.text, "another");
});

test("a provider reply target beats the latest notification", () => {
  const router = new Router();
  const a = router.register(meta("studio", "a"), {});
  const b = router.register(meta("pc", "b"), {});
  router.recordNotification({ sessionKey: a.sessionKey, notificationId: "n1", photonMessageId: "m1" });
  router.recordNotification({ sessionKey: b.sessionKey, notificationId: "n2", photonMessageId: "m2" });
  const routed = router.routeInbound({ text: "older thread", replyToId: "m1" });
  assert.equal(routed.session.sessionKey, a.sessionKey);
});

test("offline and unknown sessions never get a message", () => {
  const router = new Router();
  const a = router.register(meta("studio", "a"), {});
  router.recordNotification({ sessionKey: a.sessionKey, notificationId: "n1", photonMessageId: "m1" });
  router.unregister(a.sessionKey, a.connection);
  const routed = router.routeInbound({ text: "hello" });
  assert.match(routed.error, /no longer running/i);
  assert.match(new Router().routeInbound({ text: "hello" }).error, /no Pi session/i);
});

test("inbound message ids are deduplicated", () => {
  const router = new Router();
  assert.equal(router.markInbound("m1"), true);
  assert.equal(router.markInbound("m1"), false);
  assert.equal(router.markInbound("m2"), true);
});

test("notification formatting is bounded and carries the code", () => {
  const router = new Router();
  const text = router.format({ machine: "vps", code: "a3f9", title: "Finished", body: "x".repeat(5000), footer: "Reply to continue.", maxChars: 400 });
  assert.ok(text.length <= 400);
  assert.match(text, /^Pi · vps · a3f9/);
  assert.match(text, /Reply to continue\./);
  assert.match(text, /…\nReply to continue\./);
});
