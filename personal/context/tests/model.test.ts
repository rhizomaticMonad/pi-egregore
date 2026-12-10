import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { buildContextSnapshot, estimateTextTokens, type ContextSnapshotInput } from "../model.ts";

const projectRoot = join(process.cwd(), "project");

const baseInput = (overrides: Partial<ContextSnapshotInput> = {}): ContextSnapshotInput => ({
  createdAt: 1,
  sessionId: "session-123",
  sessionName: "Context work",
  cwd: projectRoot,
  model: { provider: "test", id: "model", name: "Test Model", contextWindow: 200 },
  thinkingLevel: "high",
  contextUsage: { tokens: 100, contextWindow: 200, percent: 50 },
  systemPrompt: "s".repeat(40),
  systemPromptOptions: {
    selectedTools: ["read"],
    hiddenTools: [],
    contextFiles: [{ path: join(projectRoot, "AGENTS.md"), content: "a".repeat(20) }],
    skills: [{ name: "testing", description: "Test guidance", filePath: join(projectRoot, "skills", "testing", "SKILL.md") }],
    sections: {},
    promptGuidelines: [],
  },
  projection: {
    entries: [
      { sourceEntry: { id: "u1", timestamp: "2026-01-01T10:00:00Z" }, messages: [{ role: "user", content: "u".repeat(40) }] },
      {
        sourceEntry: { id: "a1", timestamp: "2026-01-01T10:00:01Z" },
        messages: [{
          role: "assistant",
          content: [
            { type: "text", text: "answer text" },
            { type: "toolCall", name: "read", arguments: { path: "src/index.ts" } },
          ],
          usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { total: 0.01 } },
          provider: "test",
          model: "model",
        }],
      },
      {
        sourceEntry: { id: "t1", timestamp: "2026-01-01T10:00:02Z" },
        messages: [{ role: "toolResult", toolName: "read", content: [{ type: "text", text: "result".repeat(10) }], isError: false }],
      },
    ],
    messages: [{ role: "user" }, { role: "assistant" }, { role: "toolResult" }],
  },
  branchEntries: [],
  allEntries: [],
  activeToolNames: ["read"],
  allTools: [{ name: "read", description: "Read files", parameters: { type: "object", properties: { path: { type: "string" } } }, promptGuidelines: [] }],
  settings: { compaction: { enabled: true, reserveTokens: 20, keepRecentTokens: 30 } },
  ...overrides,
});

test("fits estimated source attribution to Pi's canonical current usage", () => {
  const snapshot = buildContextSnapshot(baseInput());
  assert.equal(snapshot.usedTokens, 100);
  assert.equal(snapshot.categories.reduce((sum, category) => sum + category.tokens, 0), 100);
  assert.equal(snapshot.usableFreeTokens, 80);
  assert.equal(snapshot.reserveRemainingTokens, 20);
  assert.equal(snapshot.hardFreeTokens, 100);
  assert.equal(snapshot.percent, 50);
  assert.equal(snapshot.usageBasis, "pi estimate");
  assert.equal(snapshot.session.totals.costKnown, false);

  const system = snapshot.categories.find((category) => category.id === "system")!;
  const calls = snapshot.categories.find((category) => category.id === "tool-calls")!;
  assert.equal(system.contributors.some((item) => item.label.includes("AGENTS.md")), true);
  assert.equal(calls.contributors.some((item) => item.label === "read"), true);
  assert.equal(system.contributors.reduce((sum, item) => sum + item.tokens, 0), system.tokens);

  const user = snapshot.categories.find((category) => category.id === "user")!;
  const results = snapshot.categories.find((category) => category.id === "tool-results")!;
  assert.equal(user.contributors[0]?.label, "User message");
  assert.ok(!user.contributors[0]?.detail?.includes("uuuu"));
  assert.ok(!results.contributors[0]?.detail?.includes("resultresult"));
});

test("uses the local estimate when Pi has no post-compaction usage yet", () => {
  const snapshot = buildContextSnapshot(baseInput({ contextUsage: { tokens: null, contextWindow: 200, percent: null } }));
  assert.equal(snapshot.usageBasis, "local estimate");
  assert.equal(snapshot.usedTokens, snapshot.estimatedTokens);
  assert.equal(snapshot.categories.reduce((sum, category) => sum + category.tokens, 0), snapshot.usedTokens);
});

test("resolves model-specific compaction settings and reports threshold pressure", () => {
  const snapshot = buildContextSnapshot(baseInput({
    contextUsage: { tokens: 170, contextWindow: 200, percent: 85 },
    settings: {
      compaction: {
        enabled: true,
        reserveTokens: 20,
        keepRecentTokens: 30,
        modelOverrides: { "test/model": { reserveTokens: 50, keepRecentTokens: 60 } },
      },
    },
  }));
  assert.equal(snapshot.compaction.reserveTokens, 50);
  assert.equal(snapshot.compaction.keepRecentTokens, 60);
  assert.equal(snapshot.compaction.thresholdTokens, 150);
  assert.equal(snapshot.compaction.overThreshold, 20);
  assert.equal(snapshot.usableFreeTokens, 0);
  assert.equal(snapshot.reserveRemainingTokens, 30);
});

test("aggregates append-only session usage, tools, edits, and compaction history", () => {
  const usage = (input: number, output: number, cacheRead = 0, cacheWrite = 0, cost = 0) => ({
    input,
    output,
    cacheRead,
    cacheWrite,
    reasoning: output > 10 ? 3 : undefined,
    totalTokens: input + output + cacheRead + cacheWrite,
    cost: { total: cost },
  });
  const entries = [
    { type: "message", id: "u", message: { role: "user", content: "hello" } },
    {
      type: "message",
      id: "a",
      message: {
        role: "assistant",
        provider: "test",
        model: "model",
        usage: usage(100, 20, 50, 5, 0.25),
        content: [{ type: "toolCall", name: "bash", arguments: { command: "false" } }],
      },
    },
    { type: "message", id: "tr", message: { role: "toolResult", toolName: "bash", isError: true, content: [{ type: "text", text: "failed" }], usage: usage(10, 2) } },
    { type: "usage", id: "warm", provider: "test", model: "model", usage: usage(0, 0, 25, 0, 0.01) },
    { type: "context_edit", id: "omit", replacement: null },
    { type: "context_edit", id: "replace", replacement: { content: "replacement" } },
    { type: "custom_message", id: "hidden", display: false, content: "hidden" },
    { type: "branch_summary", id: "branch", summary: "branch summary", usage: usage(30, 5) },
    { type: "compaction", id: "compact", timestamp: "2026-01-02T00:00:00Z", tokensBefore: 180, summary: "summary text", usage: usage(40, 8), fromHook: true },
  ];
  const snapshot = buildContextSnapshot(baseInput({ allEntries: entries, branchEntries: entries }));

  assert.equal(snapshot.session.userMessages, 1);
  assert.equal(snapshot.session.assistantMessages, 1);
  assert.equal(snapshot.session.toolCalls, 1);
  assert.equal(snapshot.session.toolResults, 1);
  assert.equal(snapshot.session.toolErrors, 1);
  assert.equal(snapshot.session.contextEdits, 2);
  assert.equal(snapshot.session.omittedEntries, 1);
  assert.equal(snapshot.session.replacedEntries, 1);
  assert.equal(snapshot.session.hiddenCustomMessages, 1);
  assert.equal(snapshot.session.totals.input, 180);
  assert.equal(snapshot.session.totals.output, 35);
  assert.equal(snapshot.session.totals.cacheRead, 75);
  assert.equal(snapshot.session.tools[0]?.name, "bash");
  assert.equal(snapshot.session.tools[0]?.calls, 1);
  assert.equal(snapshot.session.tools[0]?.results, 1);
  assert.equal(snapshot.session.tools[0]?.errors, 1);
  assert.equal(snapshot.compaction.activeCompactions, 1);
  assert.equal(snapshot.compaction.totalBranchSummaries, 1);
  assert.equal(snapshot.compaction.latest?.tokensBefore, 180);
  assert.equal(snapshot.compaction.latest?.fromExtension, true);
});

test("text estimation remains conservative and deterministic", () => {
  assert.equal(estimateTextTokens(""), 0);
  assert.equal(estimateTextTokens("1234"), 1);
  assert.equal(estimateTextTokens("12345"), 2);
});
