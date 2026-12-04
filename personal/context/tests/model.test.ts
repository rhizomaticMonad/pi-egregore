import { expect, test } from "bun:test";
import { buildContextSnapshot, estimateTextTokens, type ContextSnapshotInput } from "../model.ts";

const baseInput = (overrides: Partial<ContextSnapshotInput> = {}): ContextSnapshotInput => ({
  createdAt: 1,
  sessionId: "session-123",
  sessionName: "Context work",
  cwd: "/tmp/project",
  model: { provider: "test", id: "model", name: "Test Model", contextWindow: 200 },
  thinkingLevel: "high",
  contextUsage: { tokens: 100, contextWindow: 200, percent: 50 },
  systemPrompt: "s".repeat(40),
  systemPromptOptions: {
    selectedTools: ["read"],
    hiddenTools: [],
    contextFiles: [{ path: "/tmp/project/AGENTS.md", content: "a".repeat(20) }],
    skills: [{ name: "testing", description: "Test guidance", filePath: "/skills/testing/SKILL.md" }],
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
  expect(snapshot.usedTokens).toBe(100);
  expect(snapshot.categories.reduce((sum, category) => sum + category.tokens, 0)).toBe(100);
  expect(snapshot.usableFreeTokens).toBe(80);
  expect(snapshot.reserveRemainingTokens).toBe(20);
  expect(snapshot.hardFreeTokens).toBe(100);
  expect(snapshot.percent).toBe(50);
  expect(snapshot.usageBasis).toBe("pi estimate");
  expect(snapshot.session.totals.costKnown).toBe(false);

  const system = snapshot.categories.find((category) => category.id === "system")!;
  const calls = snapshot.categories.find((category) => category.id === "tool-calls")!;
  expect(system.contributors.some((item) => item.label.includes("AGENTS.md"))).toBe(true);
  expect(calls.contributors.some((item) => item.label === "read")).toBe(true);
  expect(system.contributors.reduce((sum, item) => sum + item.tokens, 0)).toBe(system.tokens);

  const user = snapshot.categories.find((category) => category.id === "user")!;
  const results = snapshot.categories.find((category) => category.id === "tool-results")!;
  expect(user.contributors[0]?.label).toBe("User message");
  expect(user.contributors[0]?.detail).not.toContain("uuuu");
  expect(results.contributors[0]?.detail).not.toContain("resultresult");
});

test("uses the local estimate when Pi has no post-compaction usage yet", () => {
  const snapshot = buildContextSnapshot(baseInput({ contextUsage: { tokens: null, contextWindow: 200, percent: null } }));
  expect(snapshot.usageBasis).toBe("local estimate");
  expect(snapshot.usedTokens).toBe(snapshot.estimatedTokens);
  expect(snapshot.categories.reduce((sum, category) => sum + category.tokens, 0)).toBe(snapshot.usedTokens);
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
  expect(snapshot.compaction.reserveTokens).toBe(50);
  expect(snapshot.compaction.keepRecentTokens).toBe(60);
  expect(snapshot.compaction.thresholdTokens).toBe(150);
  expect(snapshot.compaction.overThreshold).toBe(20);
  expect(snapshot.usableFreeTokens).toBe(0);
  expect(snapshot.reserveRemainingTokens).toBe(30);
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

  expect(snapshot.session.userMessages).toBe(1);
  expect(snapshot.session.assistantMessages).toBe(1);
  expect(snapshot.session.toolCalls).toBe(1);
  expect(snapshot.session.toolResults).toBe(1);
  expect(snapshot.session.toolErrors).toBe(1);
  expect(snapshot.session.contextEdits).toBe(2);
  expect(snapshot.session.omittedEntries).toBe(1);
  expect(snapshot.session.replacedEntries).toBe(1);
  expect(snapshot.session.hiddenCustomMessages).toBe(1);
  expect(snapshot.session.totals.input).toBe(180);
  expect(snapshot.session.totals.output).toBe(35);
  expect(snapshot.session.totals.cacheRead).toBe(75);
  expect(snapshot.session.tools[0]).toMatchObject({ name: "bash", calls: 1, results: 1, errors: 1 });
  expect(snapshot.compaction.activeCompactions).toBe(1);
  expect(snapshot.compaction.totalBranchSummaries).toBe(1);
  expect(snapshot.compaction.latest).toMatchObject({ tokensBefore: 180, fromExtension: true });
});

test("text estimation remains conservative and deterministic", () => {
  expect(estimateTextTokens("")).toBe(0);
  expect(estimateTextTokens("1234")).toBe(1);
  expect(estimateTextTokens("12345")).toBe(2);
});
