import assert from "node:assert/strict";
import { test } from "node:test";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hostModules } from "../../../tests/host-modules.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const host = hostModules();
const loaderPath = join(host, "@earendil-works/pi-coding-agent/dist/core/extensions/loader.js");
const tuiPath = join(host, "@earendil-works/pi-tui/dist/index.js");
const extensionPath = resolve(here, "../index.ts");

const entries = [
  { type: "message", id: "u", timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: "hello ".repeat(40) } },
  {
    type: "message",
    id: "a",
    timestamp: "2026-01-01T00:00:01Z",
    message: {
      role: "assistant",
      provider: "test",
      model: "model",
      content: [{ type: "text", text: "answer ".repeat(40) }, { type: "toolCall", name: "read", arguments: { path: "file.ts" } }],
      usage: { input: 1000, output: 200, cacheRead: 500, cacheWrite: 0, totalTokens: 1700, cost: { total: 0.1 } },
    },
  },
  { type: "message", id: "t", timestamp: "2026-01-01T00:00:02Z", message: { role: "toolResult", toolName: "read", content: [{ type: "text", text: "result ".repeat(40) }], isError: false } },
];

const overlays: any[] = [];
function commandContext(captures: Array<{ page: string; width: number; lines: string[] }>) {
  const projection = { entries: entries.map((entry) => ({ sourceEntry: entry, messages: [(entry as any).message] })), messages: entries.map((entry) => (entry as any).message) };
  const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text, style: (text: string) => text };
  return {
    mode: "tui",
    cwd: process.cwd(),
    thinkingLevel: "high",
    model: { provider: "test", id: "model", name: "Model", contextWindow: 200_000 },
    getContextUsage: () => ({ tokens: 42_000, contextWindow: 200_000, percent: 21 }),
    getSystemPrompt: () => "system ".repeat(500),
    getSystemPromptOptions: () => ({
      selectedTools: ["read"], hiddenTools: [], contextFiles: [{ path: join(process.cwd(), "AGENTS.md"), content: "rules ".repeat(80) }],
      skills: [], sections: {}, promptGuidelines: [], cwd: process.cwd(),
    }),
    sessionManager: {
      getSessionId: () => "test-session",
      getSessionName: () => "Smoke test",
      buildSessionProjection: () => projection,
      getBranch: () => entries,
      getEntries: () => entries,
    },
    ui: {
      notify: () => {},
      custom: async (factory: any, options: any) => {
        overlays.push(options);
        let finish!: (value: unknown) => void;
        const completion = new Promise((resolveDone) => { finish = resolveDone; });
        const component = factory({ terminal: { rows: 32 }, requestRender() {} }, theme, { matches() { return false; } }, finish);
        await new Promise((r) => setTimeout(r, 150));
        for (const width of [120, 70, 40]) captures.push({ page: "context", width, lines: component.render(width) });
        for (const key of ["\u001b[C", "\u001b[C", "\u001b[C"]) {
          component.handleInput(key);
          captures.push({ page: "next", width: 70, lines: component.render(70) });
        }
        component.handleInput("q");
        component.dispose?.();
        return completion;
      },
    },
  };
}

test("loads against the Pi host and renders every dashboard page at desktop and phone widths", async () => {
  const { createExtensionRuntime, loadExtensions } = await import(pathToFileURL(loaderPath).href);
  const { visibleWidth } = await import(pathToFileURL(tuiPath).href);
  const runtime = createExtensionRuntime();
  Object.assign(runtime, {
    getActiveTools: () => ["read"],
    getAllTools: () => [{
      name: "read", description: "Read a file", parameters: { type: "object" }, promptGuidelines: [],
      reachesTools: [], exposure: "selected", sourceInfo: { kind: "builtin" },
    }],
    getSettings: () => ({ compaction: { reserveTokens: 16_000, keepRecentTokens: 20_000 } }),
  });

  const result = await loadExtensions([extensionPath], process.cwd(), undefined, runtime);
  assert.deepEqual(result.errors, []);
  const command = result.extensions[0]?.commands.get("context");
  assert.ok(command);

  const captures: Array<{ page: string; width: number; lines: string[] }> = [];
  await command.handler("", commandContext(captures) as any);
  assert.equal(captures.length, 6);
  assert.equal(overlays[0]?.overlay, true);
  assert.equal(overlays[0]?.overlayOptions?.anchor, "bottom-center");
  const text = (i: number) => captures[i]!.lines.join("\n");
  assert.match(text(0), /Context/);
  assert.match(text(0), /┏/);
  assert.match(text(0), /┛/);
  assert.match(text(0), /used of 200k/);
  assert.match(text(0), /●/);
  assert.match(text(3), /Largest contributors/);
  assert.match(text(4), /Recorded session usage/);
  assert.match(text(5), /Compaction/);

  for (const capture of captures) {
    assert.ok(capture.lines.length >= 10);
    assert.ok(Math.max(...capture.lines.map((line) => visibleWidth(line))) <= capture.width);
  }
});
