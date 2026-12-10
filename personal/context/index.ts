import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { ContextDashboard } from "./dashboard.ts";
import { buildContextSnapshot, type ContextSnapshot } from "./model.ts";

const frameDir = dirname(createRequire(import.meta.url).resolve("pi-embeddable-frame"));
const { framePlacement } = await import(pathToFileURL(join(frameDir, "primitives.js")).href) as typeof import("pi-embeddable-frame/primitives");
const PANEL = framePlacement("panel");

export function collectContextSnapshot(pi: ExtensionAPI, ctx: ExtensionCommandContext): ContextSnapshot {
  const model = ctx.model;
  return buildContextSnapshot({
    sessionId: ctx.sessionManager.getSessionId(),
    sessionName: ctx.sessionManager.getSessionName(),
    cwd: ctx.cwd,
    model: model ? {
      provider: model.provider,
      id: model.id,
      name: model.name,
      contextWindow: model.contextWindow,
    } : undefined,
    thinkingLevel: ctx.thinkingLevel,
    contextUsage: ctx.getContextUsage(),
    systemPrompt: ctx.getSystemPrompt(),
    systemPromptOptions: ctx.getSystemPromptOptions(),
    projection: ctx.sessionManager.buildSessionProjection(),
    branchEntries: ctx.sessionManager.getBranch(),
    allEntries: ctx.sessionManager.getEntries(),
    activeToolNames: pi.getActiveTools(),
    allTools: pi.getAllTools(),
    settings: pi.getSettings(),
  });
}

export function createContextExtension(pi: ExtensionAPI): void {
  pi.registerCommand("context", {
    description: "Inspect current context sources, session usage, and compaction headroom",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        const snapshot = collectContextSnapshot(pi, ctx);
        ctx.ui.notify(
          `${snapshot.usedTokens.toLocaleString()} / ${snapshot.model.contextWindow.toLocaleString()} context tokens (${snapshot.percent.toFixed(1)}%)`,
          "info",
        );
        return;
      }
      await ctx.ui.custom<void>((tui, theme, keys, done) =>
        new ContextDashboard(() => collectContextSnapshot(pi, ctx), tui, theme, keys, () => done()),
      PANEL.custom);
    },
  });
}

export default createContextExtension;
