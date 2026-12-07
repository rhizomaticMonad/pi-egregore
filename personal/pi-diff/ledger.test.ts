import assert from "node:assert/strict";
import { test } from "node:test";
import { Ledger, ledgerLine, ledgerTime } from "./ledger.ts";

test("the ledger keeps order, exposes the last action and reads newest first", () => {
  const ledger = new Ledger();
  ledger.add({ at: 0, actor: "agent", verb: "edit", target: "src/a.ts" });
  ledger.add({ at: 1, actor: "you", verb: "note", target: "src/a.ts:2" });
  assert.equal(ledger.last()?.verb, "note");
  assert.deepEqual(
    ledger.newestFirst().map((event) => event.verb),
    ["note", "edit"],
  );
});

test("only the last two actions stay legible in a line", () => {
  const line = ledgerLine({ at: 0, actor: "git", verb: "commit", target: "4f2a1c", detail: "3 files" });
  assert.match(line, /git commit 4f2a1c · 3 files/);
  assert.equal(ledgerTime(Date.UTC(2026, 0, 1, 14, 2), new Date(2026, 0, 1, 14, 2)).length, 5);
});

test("the book is bounded instead of growing with the session", () => {
  const ledger = new Ledger();
  for (let i = 0; i < 450; i++) ledger.add({ at: i, actor: "you", verb: "mark", target: String(i) });
  assert.equal(ledger.all().length, 400);
  assert.equal(ledger.last()?.target, "449");
});
