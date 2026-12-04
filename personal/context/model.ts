export type ContextCategoryId =
  | "system"
  | "tools"
  | "user"
  | "assistant"
  | "tool-calls"
  | "tool-results"
  | "summaries"
  | "extensions"
  | "other";

export interface Contributor {
  id: string;
  label: string;
  detail: string;
  tokens: number;
  rawTokens: number;
  kind: string;
}

export interface ContextCategory {
  id: ContextCategoryId;
  label: string;
  description: string;
  tokens: number;
  rawTokens: number;
  contributors: Contributor[];
}

export interface UsageTotals {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cost: number;
  costKnown: boolean;
}

export interface ModelUsage extends UsageTotals {
  key: string;
  provider: string;
  model: string;
  requests: number;
}

export interface ToolUsage {
  name: string;
  calls: number;
  results: number;
  errors: number;
  resultTokens: number;
}

export interface SessionStats {
  entries: number;
  branchEntries: number;
  projectedMessages: number;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolResults: number;
  toolErrors: number;
  hiddenCustomMessages: number;
  contextEdits: number;
  omittedEntries: number;
  replacedEntries: number;
  totals: UsageTotals;
  models: ModelUsage[];
  tools: ToolUsage[];
}

export interface CompactionStats {
  enabled: boolean;
  reserveTokens: number;
  keepRecentTokens: number;
  thresholdTokens: number;
  beforeThreshold: number;
  overThreshold: number;
  activeCompactions: number;
  totalCompactions: number;
  activeBranchSummaries: number;
  totalBranchSummaries: number;
  latest?: {
    timestamp: string;
    tokensBefore: number;
    summaryTokens: number;
    fromExtension: boolean;
  };
}

export interface ContextSnapshot {
  createdAt: number;
  sessionId: string;
  sessionName?: string;
  cwd: string;
  model: {
    provider: string;
    id: string;
    name: string;
    thinkingLevel?: string;
    contextWindow: number;
  };
  usedTokens: number;
  estimatedTokens: number;
  usageBasis: "pi estimate" | "local estimate";
  percent: number;
  usableFreeTokens: number;
  reserveRemainingTokens: number;
  hardFreeTokens: number;
  categories: ContextCategory[];
  session: SessionStats;
  compaction: CompactionStats;
}

export interface ContextSnapshotInput {
  createdAt?: number;
  sessionId: string;
  sessionName?: string;
  cwd: string;
  model?: {
    provider?: string;
    id?: string;
    name?: string;
    contextWindow?: number;
  };
  thinkingLevel?: string;
  contextUsage?: {
    tokens: number | null;
    contextWindow: number;
    percent: number | null;
  };
  systemPrompt: string;
  systemPromptOptions: any;
  projection: {
    entries: Array<{ sourceEntry: any; messages: any[] }>;
    messages: any[];
  };
  branchEntries: any[];
  allEntries: any[];
  activeToolNames: string[];
  allTools: any[];
  settings: any;
}

const CATEGORY_META: Record<ContextCategoryId, Pick<ContextCategory, "label" | "description">> = {
  system: { label: "System prompt", description: "Core instructions, context files, skills and prompt sections" },
  tools: { label: "Tool definitions", description: "Active provider-visible tool schemas and instructions" },
  user: { label: "User messages", description: "Current projected user input" },
  assistant: { label: "Assistant output", description: "Projected assistant text and reasoning payloads" },
  "tool-calls": { label: "Tool calls", description: "Tool names and serialized arguments in assistant messages" },
  "tool-results": { label: "Tool results", description: "Outputs returned by tools in the current projection" },
  summaries: { label: "Summaries", description: "Compaction and branch summaries replacing older context" },
  extensions: { label: "Extension context", description: "Custom messages and direct shell context" },
  other: { label: "Other / overhead", description: "Unattributed provider framing and context overhead" },
};

const CATEGORY_ORDER = Object.keys(CATEGORY_META) as ContextCategoryId[];

export function estimateTextTokens(text: unknown): number {
  if (typeof text !== "string" || text.length === 0) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value ?? "");
  }
}

function contentTokens(content: unknown): number {
  if (typeof content === "string") return estimateTextTokens(content);
  if (!Array.isArray(content)) return estimateTextTokens(safeJson(content));
  let total = 0;
  for (const block of content) {
    if (!block || typeof block !== "object") {
      total += estimateTextTokens(String(block ?? ""));
      continue;
    }
    const value = block as Record<string, unknown>;
    if (value.type === "text") total += estimateTextTokens(value.text);
    else if (value.type === "thinking") total += estimateTextTokens(value.thinking) + estimateTextTokens(value.thinkingSignature);
    else if (value.type === "image") total += 1200;
    else if (value.type === "toolCall") total += estimateTextTokens(String(value.name ?? "tool")) + estimateTextTokens(safeJson(value.arguments));
    else total += estimateTextTokens(safeJson(value));
  }
  return total;
}

function messageTokens(message: any): number {
  if (!message || typeof message !== "object") return 0;
  switch (message.role) {
    case "system":
      return contentTokens(message.content) + estimateTextTokens(safeJson(message.sections)) + estimateTextTokens(safeJson(message.toolsAdded));
    case "user":
    case "custom":
    case "toolResult":
      return contentTokens(message.content);
    case "assistant":
      return contentTokens(message.content);
    case "bashExecution":
      return estimateTextTokens(message.command) + estimateTextTokens(message.output);
    case "compactionSummary":
    case "branchSummary":
      return estimateTextTokens(message.summary);
    default:
      return estimateTextTokens(safeJson(message));
  }
}

function oneLine(value: unknown): string {
  return String(value ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
}

function clip(value: unknown, max = 90): string {
  const text = oneLine(value);
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

function safeToolArgumentDetail(args: unknown): string {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "arguments hidden";
  const record = args as Record<string, unknown>;
  const keys = Object.keys(record);
  const paths = keys
    .filter((key) => /(?:^|_)(?:path|file|directory|dir)$/i.test(key))
    .map((key) => typeof record[key] === "string" ? `${key}: ${clip(record[key], 60)}` : key);
  if (paths.length > 0) return paths.join(" · ");
  return keys.length > 0 ? `${keys.join(", ")} fields` : "no arguments";
}

function entryStamp(entry: any): string {
  if (!entry?.timestamp) return "";
  const date = new Date(entry.timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toISOString().slice(11, 16);
}

function makeContributor(id: string, label: string, detail: string, rawTokens: number, kind: string): Contributor {
  return { id, label, detail, tokens: rawTokens, rawTokens, kind };
}

function blankCategories(): Map<ContextCategoryId, ContextCategory> {
  return new Map(CATEGORY_ORDER.map((id) => [id, { id, ...CATEGORY_META[id], tokens: 0, rawTokens: 0, contributors: [] }]));
}

function addContributor(categories: Map<ContextCategoryId, ContextCategory>, categoryId: ContextCategoryId, contributor: Contributor): void {
  if (contributor.rawTokens <= 0) return;
  const category = categories.get(categoryId)!;
  category.rawTokens += contributor.rawTokens;
  category.contributors.push(contributor);
}

function systemContributors(input: ContextSnapshotInput, categories: Map<ContextCategoryId, ContextCategory>): void {
  const options = input.systemPromptOptions ?? {};
  const total = estimateTextTokens(input.systemPrompt);
  const parts: Contributor[] = [];

  for (const file of options.contextFiles ?? []) {
    parts.push(makeContributor(`context-file:${file.path}`, clip(file.path, 110), "Loaded instruction/context file", estimateTextTokens(file.content), "context file"));
  }
  for (const skill of options.skills ?? []) {
    const raw = estimateTextTokens(`${skill.name}\n${skill.description}\n${skill.filePath}`);
    parts.push(makeContributor(`skill:${skill.filePath ?? skill.name}`, skill.name || "Unnamed skill", clip(skill.filePath || skill.description), raw, "skill metadata"));
  }
  if (options.customPrompt) parts.push(makeContributor("custom-prompt", "Custom system prompt", "Configured prompt prefix", estimateTextTokens(options.customPrompt), "prompt"));
  if (options.forceSystemPrompt) parts.push(makeContributor("forced-prompt", "Forced system prompt", "Exact prompt replacement", estimateTextTokens(options.forceSystemPrompt), "prompt"));
  if (options.appendSystemPrompt) parts.push(makeContributor("append-prompt", "Appended instructions", "Configured append-system-prompt text", estimateTextTokens(options.appendSystemPrompt), "prompt"));
  for (const [name, value] of Object.entries(options.sections ?? {})) {
    parts.push(makeContributor(`section:${name}`, `<${name}>`, "Extension-provided system section", estimateTextTokens(value), "system section"));
  }
  if ((options.promptGuidelines ?? []).length > 0) {
    parts.push(makeContributor("prompt-guidelines", "Prompt guidelines", `${options.promptGuidelines.length} additional rules`, estimateTextTokens((options.promptGuidelines as string[]).join("\n")), "guidelines"));
  }

  const partsTotal = parts.reduce((sum, part) => sum + part.rawTokens, 0);
  if (total > partsTotal) parts.push(makeContributor("system-core", "Core prompt & wrapping", "Pi preamble, shared rules, cwd and section framing", total - partsTotal, "core prompt"));
  if (parts.length === 0 && total > 0) parts.push(makeContributor("system-core", "System prompt", "Current effective Pi system prompt", total, "core prompt"));

  const fitted = fitContributors(parts, total);
  for (const contributor of fitted) addContributor(categories, "system", contributor);
}

function toolContributors(input: ContextSnapshotInput, categories: Map<ContextCategoryId, ContextCategory>): void {
  const hidden = new Set<string>(input.systemPromptOptions?.hiddenTools ?? []);
  const selected = new Set<string>((input.systemPromptOptions?.selectedTools?.length ? input.systemPromptOptions.selectedTools : input.activeToolNames) ?? []);
  const tools = input.allTools.filter((tool) => selected.has(tool.name) && !hidden.has(tool.name));
  for (const tool of tools) {
    const serialized = safeJson({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      promptGuidelines: tool.promptGuidelines,
      namespace: tool.namespace,
    });
    addContributor(
      categories,
      "tools",
      makeContributor(`tool:${tool.name}`, tool.name, clip(tool.description), estimateTextTokens(serialized), tool.namespace?.name ? `tool · ${tool.namespace.name}` : "tool"),
    );
  }
}

function projectedMessageContributors(input: ContextSnapshotInput, categories: Map<ContextCategoryId, ContextCategory>): void {
  for (const projected of input.projection.entries ?? []) {
    const entry = projected.sourceEntry ?? {};
    const stamp = entryStamp(entry);
    for (const [messageIndex, message] of (projected.messages ?? []).entries()) {
      if (!message || message.role === "system") continue;
      const baseId = `${entry.id ?? "projected"}:${messageIndex}`;
      const suffix = [stamp, entry.id].filter(Boolean).join(" · ");
      if (message.role === "assistant") {
        const textBlocks = (message.content ?? []).filter((block: any) => block?.type !== "toolCall");
        const calls = (message.content ?? []).filter((block: any) => block?.type === "toolCall");
        const assistantTokens = contentTokens(textBlocks);
        const callTokens = calls.reduce((sum: number, call: any) => sum + estimateTextTokens(String(call.name ?? "tool")) + estimateTextTokens(safeJson(call.arguments)), 0);
        addContributor(categories, "assistant", makeContributor(`${baseId}:assistant`, "Assistant response", suffix, assistantTokens, "assistant message"));
        for (const [callIndex, call] of calls.entries()) {
          const raw = estimateTextTokens(String(call.name ?? "tool")) + estimateTextTokens(safeJson(call.arguments));
          addContributor(categories, "tool-calls", makeContributor(`${baseId}:call:${callIndex}`, call.name ?? "tool call", safeToolArgumentDetail(call.arguments), raw, "tool call"));
        }
        if (assistantTokens + callTokens === 0) addContributor(categories, "assistant", makeContributor(baseId, "Assistant response", suffix, messageTokens(message), "assistant message"));
      } else if (message.role === "user") {
        addContributor(categories, "user", makeContributor(baseId, "User message", suffix, messageTokens(message), "user message"));
      } else if (message.role === "toolResult") {
        const label = message.toolName || "Tool result";
        const status = message.isError ? "error" : "result";
        addContributor(categories, "tool-results", makeContributor(baseId, label, [status, suffix].filter(Boolean).join(" · "), messageTokens(message), message.isError ? "tool error" : "tool result"));
      } else if (message.role === "compactionSummary" || message.role === "branchSummary") {
        addContributor(categories, "summaries", makeContributor(baseId, message.role === "compactionSummary" ? "Compaction summary" : "Branch summary", suffix, messageTokens(message), message.role));
      } else if (message.role === "custom") {
        const visibility = message.display === false ? "hidden custom context" : "visible custom context";
        addContributor(categories, "extensions", makeContributor(baseId, message.customType || "Extension message", [visibility, suffix].filter(Boolean).join(" · "), messageTokens(message), "extension message"));
      } else if (message.role === "bashExecution") {
        const state = message.excludeFromContext ? "excluded from context" : "included shell context";
        addContributor(categories, "extensions", makeContributor(baseId, "Shell execution", [state, suffix].filter(Boolean).join(" · "), messageTokens(message), "shell context"));
      } else {
        addContributor(categories, "other", makeContributor(baseId, String(message.role ?? "Unknown message"), suffix, messageTokens(message), "other message"));
      }
    }
  }
}

function allocateIntegers(values: number[], total: number): number[] {
  if (values.length === 0) return [];
  if (total <= 0) return values.map(() => 0);
  const sum = values.reduce((acc, value) => acc + Math.max(0, value), 0);
  if (sum <= 0) return values.map((_, index) => index === 0 ? total : 0);
  const exact = values.map((value) => Math.max(0, value) / sum * total);
  const floors = exact.map(Math.floor);
  let left = total - floors.reduce((acc, value) => acc + value, 0);
  const order = exact.map((value, index) => ({ index, fraction: value - floors[index]! })).sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (let i = 0; i < left; i++) floors[order[i % order.length]!.index]!++;
  return floors;
}

function fitContributors(contributors: Contributor[], total: number): Contributor[] {
  if (contributors.length === 0 || total <= 0) return [];
  const allocated = allocateIntegers(contributors.map((item) => item.rawTokens), total);
  return contributors
    .map((item, index) => ({ ...item, tokens: allocated[index] ?? 0 }))
    .filter((item) => item.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label));
}

function fitCategories(categories: Map<ContextCategoryId, ContextCategory>, usedTokens: number): ContextCategory[] {
  const values = CATEGORY_ORDER.map((id) => categories.get(id)!.rawTokens);
  const rawTotal = values.reduce((sum, value) => sum + value, 0);
  if (rawTotal === 0 && usedTokens > 0) {
    addContributor(categories, "other", makeContributor("unattributed", "Unattributed current context", "Pi usage exists before a detailed projection is available", usedTokens, "overhead"));
  }
  const refreshed = CATEGORY_ORDER.map((id) => categories.get(id)!);
  const allocated = allocateIntegers(refreshed.map((category) => category.rawTokens), usedTokens);
  return refreshed.map((category, index) => {
    const tokens = allocated[index] ?? 0;
    return { ...category, tokens, contributors: fitContributors(category.contributors, tokens) };
  });
}

function emptyUsage(): UsageTotals {
  return { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: 0, costKnown: false };
}

function addUsage(target: UsageTotals, usage: any): void {
  if (!usage) return;
  target.input += Number(usage.input) || 0;
  target.output += Number(usage.output) || 0;
  target.reasoning += Number(usage.reasoning) || 0;
  target.cacheRead += Number(usage.cacheRead) || 0;
  target.cacheWrite += Number(usage.cacheWrite) || 0;
  target.totalTokens += Number(usage.totalTokens) || (Number(usage.input) || 0) + (Number(usage.output) || 0) + (Number(usage.cacheRead) || 0) + (Number(usage.cacheWrite) || 0);
  if (Number.isFinite(usage.cost?.total)) {
    target.cost += Number(usage.cost.total);
    target.costKnown = true;
  }
}

function modelUsage(map: Map<string, ModelUsage>, provider: string, model: string, usage: any): void {
  const key = `${provider || "unknown"}/${model || "unknown"}`;
  const current = map.get(key) ?? { key, provider: provider || "unknown", model: model || "unknown", requests: 0, ...emptyUsage() };
  current.requests++;
  addUsage(current, usage);
  map.set(key, current);
}

function collectSessionStats(input: ContextSnapshotInput): SessionStats {
  const totals = emptyUsage();
  const models = new Map<string, ModelUsage>();
  const tools = new Map<string, ToolUsage>();
  let userMessages = 0;
  let assistantMessages = 0;
  let toolCalls = 0;
  let toolResults = 0;
  let toolErrors = 0;
  let hiddenCustomMessages = 0;
  let contextEdits = 0;
  let omittedEntries = 0;
  let replacedEntries = 0;

  for (const entry of input.allEntries) {
    if (entry.type === "usage") {
      addUsage(totals, entry.usage);
      modelUsage(models, entry.provider, entry.model, entry.usage);
      continue;
    }
    if ((entry.type === "compaction" || entry.type === "branch_summary") && entry.usage) addUsage(totals, entry.usage);
    if (entry.type === "custom_message" && entry.display === false) hiddenCustomMessages++;
    if (entry.type === "context_edit") {
      contextEdits++;
      if (entry.replacement === null) omittedEntries++;
      else replacedEntries++;
    }
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message?.role === "user") userMessages++;
    if (message?.role === "assistant") {
      assistantMessages++;
      addUsage(totals, message.usage);
      modelUsage(models, message.provider, message.model, message.usage);
      for (const block of message.content ?? []) {
        if (block?.type !== "toolCall") continue;
        toolCalls++;
        const stat = tools.get(block.name) ?? { name: block.name, calls: 0, results: 0, errors: 0, resultTokens: 0 };
        stat.calls++;
        tools.set(stat.name, stat);
      }
    }
    if (message?.role === "toolResult") {
      toolResults++;
      if (message.isError) toolErrors++;
      if (message.usage) addUsage(totals, message.usage);
      const stat = tools.get(message.toolName) ?? { name: message.toolName, calls: 0, results: 0, errors: 0, resultTokens: 0 };
      stat.results++;
      stat.errors += message.isError ? 1 : 0;
      stat.resultTokens += messageTokens(message);
      tools.set(stat.name, stat);
    }
  }

  return {
    entries: input.allEntries.length,
    branchEntries: input.branchEntries.length,
    projectedMessages: input.projection.messages.length,
    userMessages,
    assistantMessages,
    toolCalls,
    toolResults,
    toolErrors,
    hiddenCustomMessages,
    contextEdits,
    omittedEntries,
    replacedEntries,
    totals,
    models: [...models.values()].sort((a, b) => b.totalTokens - a.totalTokens || a.key.localeCompare(b.key)),
    tools: [...tools.values()].sort((a, b) => b.resultTokens - a.resultTokens || b.calls - a.calls || a.name.localeCompare(b.name)),
  };
}

function effectiveCompaction(input: ContextSnapshotInput, usedTokens: number, contextWindow: number): CompactionStats {
  const config = input.settings?.compaction ?? {};
  const modelKey = `${input.model?.provider ?? ""}/${input.model?.id ?? ""}`;
  const override = config.modelOverrides?.[modelKey] ?? {};
  const reserveTokens = Number.isFinite(override.reserveTokens) ? override.reserveTokens : Number.isFinite(config.reserveTokens) ? config.reserveTokens : 16384;
  const keepRecentTokens = Number.isFinite(override.keepRecentTokens) ? override.keepRecentTokens : Number.isFinite(config.keepRecentTokens) ? config.keepRecentTokens : 20000;
  const enabled = config.enabled !== false;
  const thresholdTokens = Math.max(0, contextWindow - reserveTokens);
  const activeCompactions = input.branchEntries.filter((entry) => entry.type === "compaction");
  const allCompactions = input.allEntries.filter((entry) => entry.type === "compaction");
  const activeBranchSummaries = input.branchEntries.filter((entry) => entry.type === "branch_summary");
  const allBranchSummaries = input.allEntries.filter((entry) => entry.type === "branch_summary");
  const latestEntry = allCompactions.at(-1);
  return {
    enabled,
    reserveTokens,
    keepRecentTokens,
    thresholdTokens,
    beforeThreshold: Math.max(0, thresholdTokens - usedTokens),
    overThreshold: Math.max(0, usedTokens - thresholdTokens),
    activeCompactions: activeCompactions.length,
    totalCompactions: allCompactions.length,
    activeBranchSummaries: activeBranchSummaries.length,
    totalBranchSummaries: allBranchSummaries.length,
    latest: latestEntry ? {
      timestamp: latestEntry.timestamp,
      tokensBefore: latestEntry.tokensBefore,
      summaryTokens: estimateTextTokens(latestEntry.summary),
      fromExtension: latestEntry.fromHook === true,
    } : undefined,
  };
}

export function buildContextSnapshot(input: ContextSnapshotInput): ContextSnapshot {
  const categories = blankCategories();
  systemContributors(input, categories);
  toolContributors(input, categories);
  projectedMessageContributors(input, categories);

  const estimatedTokens = [...categories.values()].reduce((sum, category) => sum + category.rawTokens, 0);
  const contextWindow = input.contextUsage?.contextWindow || input.model?.contextWindow || 0;
  const canonical = input.contextUsage?.tokens;
  const usedTokens = Math.max(0, Math.round(canonical == null ? estimatedTokens : canonical));
  const fittedCategories = fitCategories(categories, usedTokens);
  const compaction = effectiveCompaction(input, usedTokens, contextWindow);
  const hardFreeTokens = Math.max(0, contextWindow - usedTokens);
  const usableFreeTokens = compaction.enabled ? Math.max(0, compaction.thresholdTokens - usedTokens) : hardFreeTokens;
  const reserveRemainingTokens = Math.max(0, hardFreeTokens - usableFreeTokens);

  return {
    createdAt: input.createdAt ?? Date.now(),
    sessionId: input.sessionId,
    sessionName: input.sessionName,
    cwd: input.cwd,
    model: {
      provider: input.model?.provider ?? "unknown",
      id: input.model?.id ?? "no model",
      name: input.model?.name ?? input.model?.id ?? "No model",
      thinkingLevel: input.thinkingLevel,
      contextWindow,
    },
    usedTokens,
    estimatedTokens,
    usageBasis: canonical == null ? "local estimate" : "pi estimate",
    percent: contextWindow > 0 ? usedTokens / contextWindow * 100 : 0,
    usableFreeTokens,
    reserveRemainingTokens,
    hardFreeTokens,
    categories: fittedCategories,
    session: collectSessionStats(input),
    compaction,
  };
}
