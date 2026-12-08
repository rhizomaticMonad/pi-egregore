import { randomUUID } from "node:crypto";
import { buildSessionContext, convertToLlm, copyToClipboard, getMarkdownTheme, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import { Input, Key, Markdown, matchesKey, visibleWidth, wrapTextWithAnsi, type Component, type TUI, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { stripVTControlCharacters } from "node:util";
import { framePlacement, frameRows, fitLabel, placeWidth, railRows } from "../../lib/frame.ts";
import { fitMiddle, railSideRoom } from "../../lib/labels.ts";
import type { AssistantMessage, Model, ToolCall } from "@earendil-works/pi-ai";
import { asideTools, toolActivity, toolSource, type AsideTool } from "./aside-tools.ts";

/** An aside is something you type into, so it takes the composer's place like a question. */
const PLACEMENT = framePlacement("input");
import { userFrameColor } from "./composer-style.ts";
import { hue } from "./theme-hues.ts";

/** Side questions ("asides"): asked about the session without entering its transcript. */
export const ASIDE_ENTRY = "pi-egregore:aside-v1";
/** `stopped`: you stopped it; `answer` keeps what had arrived. `error`: it failed; kept so you can see why.
 * `sources`: bounded provenance of what it read. `note`: a plain explanation when no prose came back. */
export type Exchange = { id: string; question: string; answer: string; at: number; model?: string; sources?: string[]; activity?: string; note?: string; error?: string; stopped?: boolean };
export type AsideModel = { provider: string; id: string };
export type Thread = { id: string; exchanges: Exchange[]; name?: string; model?: AsideModel };
/** A model you can choose for this aside, from the session's scoped set or everything available. */
export type AsideModelChoice = AsideModel & { name: string; label: string };
/** A thread's name: the one you gave it, or its first question. The rail decides where a long
 * name is cut — in the middle, keeping both ends — so the name itself stays whole for `/btw @`
 * and for anything that has room for it. */
export function threadName(thread: Thread): string {
  const raw = thread.name?.trim() || thread.exchanges[0]?.question || "New aside";
  return raw.replace(/\s+/g, " ").trim() || "New aside";
}
type Done = { action: "close" } | { action: "fork"; exchange: Exchange };

/** The side question may read the workspace and one public page; it may not edit, run anything
 * that changes state, or take over the main task. The session prompt's own tool list describes
 * the main agent, so this names the side tool set explicitly. */
export const ASIDE_PROMPT = "\n\n# Side question\nThe user is asking a side question while the main work continues. Answer it directly and briefly, and always finish with an answer in prose, even when it is partial.\nThe only tools available for this side question are read, grep, find, ls, a read-only bash, and fetch. Ignore any other tool list in the session prompt. Use them when the answer depends on code, history or a named web page; name the files or URLs you relied on. Do not edit or write files, run commands that change anything, continue the main task or make changes. If something cannot be verified, say so plainly in the answer instead of refusing to answer. The main agent may still be working.";

/** Teal marks an aside so it never reads as the main chat. */
export function asideColor(theme: Theme) { return hue(theme, "teal"); }

type Message = ReturnType<typeof convertToLlm>[number];
/** Drop tool calls that have no result yet (the main agent may be mid-call); providers reject them. */
export function settledMessages(messages: Message[]): Message[] {
  const answered = new Set(messages.flatMap(m => m.role === "toolResult" ? [(m as { toolCallId: string }).toolCallId] : []));
  return messages.flatMap(m => {
    if (m.role !== "assistant" || !Array.isArray(m.content)) return [m];
    const content = m.content.filter(c => c.type !== "toolCall" || answered.has((c as { id: string }).id));
    return content.length ? [{ ...m, content } as Message] : [];
  });
}

/** The side request: the session's own prompt and context, then one user message carrying
 * the thread so far, the main agent's unfinished reply and the new question. `limit` keeps only
 * the newest session messages, for a retry after the provider says the context is too long. */
export function asideRequest(ctx: ExtensionContext, thread: Exchange[], question: string, streaming = "", limit?: number) {
  const entries = ctx.sessionManager.getBranch();
  const session = buildSessionContext(entries, ctx.sessionManager.getLeafId());
  const settled = settledMessages(convertToLlm(session.messages));
  const earlier = thread.filter(e => e.answer && !e.error).map(e => `Q: ${e.question}\nA: ${e.answer}${e.stopped ? " (stopped early)" : ""}${e.sources?.length ? `\nSources: ${e.sources.join("; ")}` : ""}`).join("\n\n");
  const text = [
    earlier ? `Earlier side questions in this thread:\n${earlier}` : "",
    streaming.trim() ? `The main agent is still replying. Its text so far:\n${streaming.trim()}` : "",
    `Side question: ${question}`,
  ].filter(Boolean).join("\n\n");
  return {
    systemPrompt: ctx.getSystemPrompt() + ASIDE_PROMPT,
    messages: [...(limit && settled.length > limit ? settled.slice(-limit) : settled), { role: "user" as const, content: text, timestamp: Date.now() }],
  };
}

export function restoreThreads(ctx: ExtensionContext): Thread[] {
  const threads = new Map<string, Thread>();
  for (const entry of ctx.sessionManager.getBranch()) {
    if (entry.type !== "custom" || entry.customType !== ASIDE_ENTRY) continue;
    const data = (entry as { data?: unknown }).data as { threadId?: unknown; exchange?: Partial<Exchange>; name?: unknown; model?: unknown } | undefined;
    if (typeof data?.threadId !== "string") continue;
    const thread = threads.get(data.threadId) ?? { id: data.threadId, exchanges: [] };
    // A name or model entry changes the thread; the latest one wins.
    if (typeof data.name === "string") thread.name = data.name.slice(0, 60) || undefined;
    if (data.model === null) thread.model = undefined;
    else if (data.model && typeof data.model === "object") {
      const saved = data.model as Partial<AsideModel>;
      if (typeof saved.provider === "string" && typeof saved.id === "string") thread.model = { provider: saved.provider, id: saved.id };
    }
    threads.set(data.threadId, thread);
    const e = data.exchange;
    if (!e || typeof e.question !== "string" || typeof e.answer !== "string") continue;
    const exchange: Exchange = { id: typeof e.id === "string" ? e.id : `legacy-${typeof e.at === "number" ? e.at : 0}-${e.question.slice(0, 24)}`, question: e.question, answer: e.answer, at: typeof e.at === "number" ? e.at : 0,
      model: typeof e.model === "string" ? e.model : undefined, ...(Array.isArray(e.sources) ? { sources: e.sources.filter(s => typeof s === "string").slice(0, 12) } : {}),
      ...(typeof e.note === "string" ? { note: e.note } : {}), ...(typeof e.error === "string" ? { error: e.error } : {}), ...(e.stopped === true ? { stopped: true } : {}) };
    // A retry reuses its exchange id, so the saved thread replaces it instead of duplicating it.
    const at = thread.exchanges.findIndex(x => x.id === exchange.id);
    if (at >= 0) thread.exchanges[at] = exchange; else thread.exchanges.push(exchange);
  }
  // A thread whose name was cleared before anything was asked is gone.
  return [...threads.values()].filter(t => t.exchanges.length || t.name);
}

/** The models this aside may use: the session's own model, then the session's scoped set when one
 * is configured, otherwise everything available. Every choice must accept text input. */
export function modelChoices(ctx: ExtensionContext): AsideModelChoice[] {
  const scoped = ctx.scopedModels?.map(s => s.model) ?? [];
  const choices: AsideModelChoice[] = [{ provider: "", id: "", name: "Session model", label: "Session model · follow this session" }];
  const seen = new Set<string>();
  for (const model of scoped.length ? scoped : ctx.modelRegistry.getAvailable()) {
    if (model.type && model.type !== "chat") continue;
    if (!model.input?.includes("text")) continue;
    const key = `${model.provider}/${model.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    choices.push({ provider: model.provider, id: model.id, name: model.name ?? model.id, label: `${model.name ?? model.id} · ${model.provider}` });
  }
  return choices;
}

/** The thread's chosen model, or the session's own model when it is unset or unavailable. */
export function modelFor(ctx: ExtensionContext, thread: Thread): Model<any> | undefined {
  return (thread.model ? ctx.modelRegistry.find(thread.model.provider, thread.model.id) : undefined) ?? ctx.model;
}

/** One model turn over a growing transcript. The test fakes this; the real one streams through
 * the current model registry and returns the completed assistant message. */
export type AsideTurn = (messages: Message[], options: { tools: boolean; toolChoice?: "none"; onDelta: (delta: string) => void }) => Promise<AssistantMessage>;
export type AsideResult = { answer: string; sources: string[]; error?: string; stopped?: boolean; stopReason?: string; note?: string };

/** Research until there is prose to show. Tool rounds are bounded, truncation is continued,
 * a model that answers with nothing gets one forced prose turn, and if there is still no prose
 * the evidence it gathered is shown instead of an empty panel. */
export async function researchAside(turn: AsideTurn, initial: Message[], options: {
  tools: AsideTool[]; signal: AbortSignal;
  onAnswer: (text: string) => void; onActivity: (text: string) => void;
  maxTurns?: number;
}): Promise<AsideResult> {
  const { tools, signal, onAnswer, onActivity } = options, maxTurns = options.maxTurns ?? 6;
  const messages = [...initial], sources: string[] = [], evidence: string[] = [];
  let committed = "", visible = "", rounds = 0, continuations = 0, refusals = 0, recovered = false, forceAnswer = false;
  const digest = () => evidence.slice(-3).join("\n\n").slice(0, 4000);
  const giveUp = (note: string, stopReason?: string): AsideResult => {
    const found = digest();
    return found ? { answer: `*No prose reply came back. What the aside found:*\n\n${found}`, sources, stopReason }
      : { answer: committed, sources, note, stopReason };
  };
  for (let step = 0; step < maxTurns + 4; step++) {
    if (signal.aborted) return { answer: visible || committed, sources, stopped: true };
    const useTools = !forceAnswer && rounds < maxTurns;
    let message: AssistantMessage;
    try {
      message = await turn(messages, { tools: useTools, ...(forceAnswer ? { toolChoice: "none" as const } : {}),
        onDelta: delta => { visible += delta; onAnswer(visible); } });
    } catch (error) {
      if (signal.aborted) return { answer: visible || committed, sources, stopped: true };
      return { answer: committed, sources, error: error instanceof Error ? error.message : String(error) };
    }
    if (signal.aborted || message.stopReason === "aborted") return { answer: visible || committed, sources, stopped: true };
    if (message.stopReason === "error") return { answer: committed, sources, error: message.errorMessage ?? "The model returned an error.", stopReason: "error" };
    messages.push(message);
    const calls = message.content.filter((c): c is ToolCall => c.type === "toolCall");
    if (calls.length && useTools) {
      // Text before a tool call is preamble, not the answer: hold it out of the panel.
      visible = committed; onAnswer(committed);
      for (const call of calls) {
        if (signal.aborted) return { answer: visible || committed, sources, stopped: true };
        const tool = tools.find(t => t.name === call.name), args = (call.arguments ?? {}) as Record<string, unknown>;
        onActivity(toolActivity(call.name, args));
        const result = tool ? await tool.run(args, signal)
          : { content: [{ type: "text" as const, text: `No such tool in this aside: ${call.name}.` }], isError: true };
        const shown = result.content.filter(c => c.type === "text").map(c => c.text).join("\n").trim();
        if (shown) evidence.push(shown.slice(0, 1200));
        const source = toolSource(call.name, args);
        if (source && !sources.includes(source) && sources.length < 12) sources.push(source);
        messages.push({ role: "toolResult", toolCallId: call.id, toolName: call.name, content: result.content as never, isError: result.isError, timestamp: Date.now() });
      }
      rounds++;
      continue;
    }
    if (calls.length) {
      // The tool budget is spent. Refuse the calls so the next request stays valid.
      for (const call of calls) messages.push({ role: "toolResult", toolCallId: call.id, toolName: call.name,
        content: [{ type: "text", text: "Not executed: the aside has finished its tool turns. Answer in prose now." }], isError: true, timestamp: Date.now() });
      if (refusals++ >= 1) return giveUp("The model kept calling tools instead of answering. Press t to try again.", message.stopReason);
      forceAnswer = true;
      continue;
    }
    committed = visible;
    if (message.stopReason === "length" && continuations++ < 2) {
      messages.push({ role: "user", content: "Continue exactly where you stopped. Do not repeat what you already wrote.", timestamp: Date.now() });
      continue;
    }
    if (committed.trim()) return { answer: committed, sources, stopReason: message.stopReason };
    if (!recovered) {
      recovered = true; forceAnswer = true;
      messages.push({ role: "user", content: "Answer the question now in one short reply, in prose. Do not call tools.", timestamp: Date.now() });
      continue;
    }
    return giveUp(`The model returned no text (stop: ${message.stopReason}). Press t to try again.`, message.stopReason);
  }
  return giveUp("The aside used its turns without a prose answer. Press t to try again.");
}

/** What `i` and `I` put in the chat: a recognizable aside with its answer and what it read. */
export function insertText(thread: Thread, exchanges: Exchange[]): string {
  const usable = exchanges.filter(e => e.answer.trim() && !e.error);
  if (!usable.length) return "";
  const body = usable.map(e => [`Q: ${e.question}`, `A: ${e.answer.trim()}`, e.sources?.length ? `Sources: ${e.sources.join("; ")}` : ""]
    .filter(Boolean).join("\n")).join("\n\n---\n\n");
  return `Aside${thread.name ? ` “${thread.name}”` : ""} — a side question, not a task instruction.\n\n${body}`;
}

/** Where keys go. `ask`: typing always reaches the question line. `read`: arrows scroll
 * and single letters are actions. `name`: the rename field. Every state has a visible
 * keyboard way back (Tab, Esc), and focus changes never drop what you typed. */
export type AsideFocus = "ask" | "read" | "name" | "model";
/** Actions act on `exchange`: the answer you are looking at, not always the newest. `send` takes
 * the exchanges to insert, so `i` sends one and `I` sends the whole thread. */
type Actions = { copy: (exchange: Exchange) => Promise<string>; send: (thread: Thread, exchanges: Exchange[]) => string; fork: (exchange: Exchange) => void;
  close: () => void; rename: (name: string) => void; create: () => void; stop: (thread: Thread) => boolean;
  retry: (exchange: Exchange) => void; chooseModel: (choice: AsideModelChoice | undefined) => void };
const FLASH_MS = 1800;

/** One aside panel: a thread's exchanges, a question line, and actions in read mode. */
export class AsidePanel implements Component {
  private input = new Input({ prompt: "", placeholder: "Ask a follow-up…" });
  private nameInput = new Input({ prompt: "", placeholder: "Name this aside" });
  /** Lines scrolled back from the newest text; 0 follows the answer as it streams. */
  private scroll = 0;
  private maxScroll = 0;
  private lastLength = 0;
  /** The exchange at the bottom of the view, set by render. */
  private viewed: Exchange | undefined;
  private flashText = "";
  private flashTimer: ReturnType<typeof setTimeout> | undefined;
  focus: AsideFocus = "ask";
  private before: Exclude<AsideFocus, "name" | "model"> = "ask";
  /** The highlighted model in the model list. */
  private modelAt = 0;
  private modelTop = 0;
  focused = false;
  constructor(private tui: TUI, private theme: Theme, private threads: () => Thread[], private index: { value: number },
    private pending: (thread: Thread) => boolean, private ask: (question: string) => void,
    private choices: () => AsideModelChoice[], private actions: Actions) {
    this.input.onSubmit = value => { if (value.trim()) { this.input.setValue(""); this.scroll = 0; this.ask(value.trim()); } };
    this.nameInput.onSubmit = () => this.saveName();
  }
  private thread(): Thread | undefined { return this.threads()[this.index.value]; }
  /** A short acknowledgement in the footer that clears itself, so the key hints come back. */
  private flash(text: string): void {
    this.flashText = text;
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => { this.flashText = ""; this.flashTimer = undefined; this.tui.requestRender(); }, FLASH_MS);
    this.flashTimer.unref?.();
  }
  dispose(): void { if (this.flashTimer) clearTimeout(this.flashTimer); this.flashTimer = undefined; }
  private saveName(): void {
    const name = this.nameInput.getValue().trim();
    this.actions.rename(name); this.focus = this.before;
    this.flash(name ? `Named “${fitLabel(name, 24)}”` : "Name cleared");
  }
  /** Open the model list on the thread's own choice when it has one. */
  private openModel(): void {
    const choices = this.choices(), current = this.thread()?.model;
    if (!choices.length) return this.flash("No model choices");
    const at = current ? choices.findIndex(c => c.provider === current.provider && c.id === current.id) : -1;
    this.modelAt = at >= 0 ? at : 0; this.modelTop = Math.max(0, this.modelAt - 2);
    this.before = "read"; this.focus = "model";
  }
  private chooseModel(): void {
    const choice = this.choices()[this.modelAt];
    // The first entry is the session's own model: choosing it clears the thread override.
    this.actions.chooseModel(choice?.provider ? choice : undefined);
    if (choice) this.flash(`Model: ${fitLabel(choice.label, 26)}`);
    this.focus = this.before;
  }
  /** The answer in view, or the nearest answered one above it. */
  private answered(): Exchange | undefined {
    const list = this.thread()?.exchanges ?? [];
    const at = this.viewed ? list.indexOf(this.viewed) : list.length - 1;
    return list.slice(0, at + 1).reverse().find(e => e.answer && !e.error);
  }
  private stop(): void {
    const thread = this.thread();
    if (thread && this.actions.stop(thread)) this.flash("Stopped");
  }
  private scrollBy(lines: number): void { this.scroll = Math.max(0, Math.min(this.maxScroll, this.scroll + lines)); }
  private switchThread(step: number): void {
    const count = this.threads().length;
    if (count > 1) { this.index.value = (this.index.value + step + count) % count; this.scroll = 0; }
  }
  invalidate(): void {}
  handleMouse(event: TuiMouseEvent) {
    if (event.type !== "wheel" || !event.wheelDelta) return undefined;
    this.scrollBy(-event.wheelDelta * 3); this.tui.requestRender();
    return { handled: true };
  }
  handleInput(data: string): void {
    this.handleKey(data);
    this.tui.requestRender();
  }
  private handleKey(data: string): void {
    // Paging works the same everywhere.
    if (matchesKey(data, Key.pageUp)) return this.scrollBy(5);
    if (matchesKey(data, Key.pageDown)) return this.scrollBy(-5);
    if (this.focus === "name") {
      if (matchesKey(data, Key.escape)) { this.focus = this.before; return; }
      // Leaving the field by Tab or an arrow keeps the name, like Enter.
      if (matchesKey(data, Key.tab) || matchesKey(data, Key.up) || matchesKey(data, Key.down)) return this.saveName();
      return this.nameInput.handleInput(data);
    }
    if (this.focus === "model") {
      if (matchesKey(data, Key.escape)) { this.focus = this.before; return; }
      const count = this.choices().length;
      if (matchesKey(data, Key.up)) { this.modelAt = Math.max(0, this.modelAt - 1); this.modelTop = Math.min(this.modelTop, this.modelAt); return; }
      if (matchesKey(data, Key.down)) { this.modelAt = Math.min(Math.max(0, count - 1), this.modelAt + 1); this.modelTop = Math.max(this.modelTop, this.modelAt - 2); return; }
      if (matchesKey(data, Key.enter) || matchesKey(data, Key.tab)) return this.chooseModel();
      return;
    }
    if (this.focus === "read") {
      if (matchesKey(data, Key.escape) || matchesKey(data, Key.tab) || matchesKey(data, Key.enter)) { this.focus = "ask"; return; }
      if (matchesKey(data, Key.up)) return this.scrollBy(1);
      if (matchesKey(data, Key.down)) { if (this.scroll === 0) this.focus = "ask"; else this.scrollBy(-1); return; }
      if (matchesKey(data, Key.home) || data === "g") { this.scroll = this.maxScroll; return; }
      if (matchesKey(data, Key.end) || data === "G") { this.scroll = 0; return; }
      if (matchesKey(data, Key.left) || matchesKey(data, Key.right)) return this.switchThread(matchesKey(data, Key.left) ? -1 : 1);
      if (data === "n") { this.actions.create(); this.scroll = 0; this.focus = "ask"; return; }
      if (data === "r" && this.thread()) {
        this.before = "read"; this.focus = "name"; this.nameInput.setValue(this.thread()!.name ?? ""); return;
      }
      if (data === "m") return this.openModel();
      if (data === "s") return this.stop();
      if (data === "t") {
        const exchange = this.answered() ?? this.viewed;
        if (!exchange) return this.flash("Nothing to retry");
        this.actions.retry(exchange); return;
      }
      if (data === "c" || data === "i" || data === "I" || data === "f") {
        const thread = this.thread();
        if (!thread) return;
        if (data === "I") return this.flash(this.actions.send(thread, thread.exchanges));
        const exchange = this.answered();
        if (!exchange) return this.flash("No answer yet");
        if (data === "c") { void this.actions.copy(exchange).then(message => { this.flash(message); this.tui.requestRender(); }); return; }
        if (data === "i") return this.flash(this.actions.send(thread, [exchange]));
        return this.actions.fork(exchange);
      }
      // Any other typing starts a question.
      if (data.length === 1 && data >= " " && data !== "\x7f") { this.focus = "ask"; return this.input.handleInput(data); }
      return;
    }
    const empty = !this.input.getValue();
    // Esc goes back one step: clear the line, then stop this aside's answer, then close.
    if (matchesKey(data, Key.escape)) {
      const thread = this.thread();
      if (!empty) this.input.setValue("");
      else if (thread && this.pending(thread)) this.stop();
      else this.actions.close();
      return;
    }
    if (matchesKey(data, Key.tab) || matchesKey(data, Key.up)) { this.focus = "read"; return; }
    if (empty && (matchesKey(data, Key.left) || matchesKey(data, Key.right))) return this.switchThread(matchesKey(data, Key.left) ? -1 : 1);
    this.input.handleInput(data);
  }
  private hint(count: number): string {
    if (this.focus === "name") return "↵ save · Esc cancel";
    if (this.focus === "model") return "↑↓ choose · ↵ use · Esc cancel";
    const answering = !!this.thread() && this.pending(this.thread()!);
    if (this.focus === "read") return `↑↓ scroll${answering ? " · s stop" : ""} · i insert · I thread · t retry · m model · c copy · f fork · r rename · n new${count > 1 ? " · ←→ asides" : ""} · Tab ask`;
    return `↵ ask · Tab actions${count > 1 ? " · ←→ asides" : ""} · Esc ${this.input.getValue() ? "clear" : answering ? "stop" : "close"}`;
  }
  render(width: number): string[] {
    // Draw inside the place: the rightmost column stays free for the host's scrollbar.
    const box = width;
    width = placeWidth(width);
    const theme = this.theme, color = asideColor(theme), inner = Math.max(10, width - 4);
    const thread = this.thread(), count = this.threads().length, waiting = !!thread && this.pending(thread);
    const body: string[] = [], starts: number[] = [];
    for (const [i, e] of (thread?.exchanges ?? []).entries()) {
      if (i) body.push("");
      starts.push(body.length);
      for (const line of wrapTextWithAnsi(e.question, inner - 2)) body.push(theme.style("❯ ", { fg: userFrameColor(theme), bold: true }) + theme.fg("text", line));
      body.push("");
      const live = waiting && i === (thread?.exchanges.length ?? 0) - 1;
      if (e.activity && live) body.push(theme.fg("dim", fitLabel(`⟡ ${e.activity}`, inner)));
      if (e.answer) body.push(...new Markdown(e.answer, 0, 0, getMarkdownTheme()).render(inner));
      else if (!e.error && !e.stopped) body.push(theme.fg("dim", live ? "Reading…" : "Thinking…"));
      if (e.error) {
        body.push(...wrapTextWithAnsi(theme.fg("error", e.error), inner));
        body.push(theme.fg("dim", "t retry"));
      }
      if (e.note) body.push("", ...wrapTextWithAnsi(theme.fg("dim", e.note), inner));
      if (e.stopped) body.push(theme.fg("dim", "Stopped."));
    }
    if (!body.length) body.push(theme.fg("dim", thread?.name ? "No side questions here yet. Type one below." : "Type a side question below."));
    // Follow the newest text, or hold your place while an answer grows below it.
    const room = Math.max(4, PLACEMENT.rows(this.tui.terminal.rows) - 2); // minus the question line and its gap
    if (this.scroll > 0 && body.length > this.lastLength) this.scroll += body.length - this.lastLength;
    this.lastLength = body.length;
    this.maxScroll = Math.max(0, body.length - room);
    this.scroll = Math.min(this.scroll, this.maxScroll);
    const end = body.length - this.scroll, start = Math.max(0, end - room);
    const list = thread?.exchanges ?? [];
    this.viewed = list[starts.filter(at => at < end).length - 1];
    const modeling = this.focus === "model";
    let shown = body.slice(start, end);
    if (modeling) {
      const choices = this.choices(), fit = Math.max(3, room - 1), current = thread?.model;
      this.modelAt = Math.min(this.modelAt, Math.max(0, choices.length - 1));
      this.modelTop = Math.max(0, Math.min(this.modelTop, Math.max(0, choices.length - fit)));
      if (this.modelAt < this.modelTop) this.modelTop = this.modelAt;
      if (this.modelAt >= this.modelTop + fit) this.modelTop = this.modelAt - fit + 1;
      shown = choices.slice(this.modelTop, this.modelTop + fit).map((choice, i) => {
        const at = this.modelTop + i;
        const active = (current && choice.provider === current.provider && choice.id === current.id) || (!current && !choice.provider) ? " ✓" : "";
        return theme.style(`${at === this.modelAt ? "❯ " : "  "}${choice.label}${active}`, at === this.modelAt ? { fg: color, bold: true } : { fg: "text" });
      });
      if (!shown.length) shown = [theme.fg("dim", "No models available.")];
    }
    this.input.focused = this.focused && this.focus === "ask";
    this.nameInput.focused = this.focused && this.focus === "name";
    const naming = this.focus === "name";
    const prompt = modeling ? theme.style("model ", { fg: color, bold: true })
      : naming ? theme.style("name ", { fg: color, bold: true })
      : theme.style("❯ ", { fg: userFrameColor(theme), bold: this.focus === "ask" });
    const line = modeling ? theme.fg("text", fitLabel(this.choices()[this.modelAt]?.label ?? "no models", inner - 8))
      : naming ? this.nameInput.render(inner - 5)[0] : this.input.render(inner - 2)[0];
    const rows = [...shown, "", prompt + (this.focus === "read" ? theme.fg("dim", stripVTControlCharacters(line ?? "")) : line ?? "")];
    const position = modeling ? "" : [start > 0 ? `↑ ${start}` : "", this.scroll > 0 ? `↓ ${this.scroll}` : ""].filter(Boolean).join(" · ");
    const hint = this.flashText ? theme.fg("accent", ` ${this.flashText} `) : theme.fg("dim", ` ${this.hint(count)} `);
    // The top rail reads left to right: what this is, then where you are in the set and what it is
    // doing. The counter trails instead of sitting in the rail's center, because a center label stays
    // centered — at half the rail — and that is what was shortening the name. The model is not this
    // aside's identity either: the model list marks the one in use and every saved exchange keeps it.
    const railInner = Math.max(0, width - 2);
    const named = !!thread && !!(thread.name || thread.exchanges.length);
    const identity = named ? " aside · " : " aside ";
    const state = thread && this.pending(thread) ? "answering" : this.threads().some(t => this.pending(t)) ? "answering elsewhere" : "";
    const counter = count > 1 ? `‹ ${this.index.value + 1} of ${count} › ` : "";
    // What yields to the name, first to last: the state, then the counter. The state also lives in
    // the body ("Thinking…", the activity line) and in the hint ("s stop", "Esc stop"), while the counter is
    // one ←/→ away; a name has no other home.
    const roomFor = (trail: string) => railSideRoom(railInner, { right: trail ? ` ${trail} ` : "" }) - visibleWidth(identity) - 1;
    const trail = [[counter, state].filter(Boolean).join("· "), state].map(candidate => candidate.trim())
      .find(candidate => candidate && roomFor(candidate) >= 16) ?? "";
    const nameRoom = roomFor(trail);
    // A cut keeps both ends: the start names the aside, and the end of a question is what
    // distinguishes it. The blank after the name comes out of the same budget, because a label one
    // cell too wide is cut again by the rail — at its tail, which is the cut this elision avoids.
    const title = named && nameRoom >= 6 ? identity + fitMiddle(threadName(thread), nameRoom) + " " : " aside ";
    return railRows(frameRows({ theme, width, rows, inset: 1, color, weight: PLACEMENT.weight,
      corners: { topLeft: theme.style(title, { fg: color, bold: true }),
        ...(trail ? { topRight: theme.fg("muted", ` ${trail} `) } : {}), bottomLeft: hint,
        ...(position ? { bottomRight: theme.fg("muted", ` ${position} `) } : {}) } }), box);
  }
}

export function registerAside(pi: ExtensionAPI) {
  let threads: Thread[] = [];
  let streaming = "", refresh: (() => void) | undefined;
  /** Answers still arriving, each stoppable on its own. Closing the panel does not stop them. */
  const running = new Map<Exchange, AbortController>();
  const pending = (thread: Thread) => thread.exchanges.some(e => running.has(e));
  const stop = (thread: Thread) => {
    const active = thread.exchanges.filter(e => running.has(e));
    for (const e of active) running.get(e)!.abort();
    return active.length > 0;
  };
  const index = { value: 0 };
  /** Bumped when the session or branch changes: an answer from before is stopped and not saved here. */
  let generation = 0;
  const reset = (ctx?: ExtensionContext) => {
    generation++;
    for (const controller of running.values()) controller.abort();
    threads = ctx ? restoreThreads(ctx) : []; index.value = Math.max(0, threads.length - 1);
  };
  pi.on("session_start", (_e, ctx) => reset(ctx));
  pi.on("session_tree", (_e, ctx) => reset(ctx));
  pi.on("session_shutdown", () => reset());
  // The main agent's unfinished reply, so a side question can see what it is saying now.
  pi.on("message_update", event => {
    const partial = (event as { assistantMessageEvent?: { partial?: { content?: Array<{ type: string; text?: string }> } } }).assistantMessageEvent?.partial;
    if (partial?.content) streaming = partial.content.filter(c => c.type === "text").map(c => c.text ?? "").join("");
  });
  pi.on("message_end", () => { streaming = ""; });

  async function answer(ctx: ExtensionContext, thread: Thread, question: string, existing?: Exchange) {
    const model = modelFor(ctx, thread);
    const exchange: Exchange = existing ?? { id: randomUUID(), question, answer: "", at: Date.now() };
    exchange.answer = ""; exchange.error = undefined; exchange.stopped = undefined; exchange.note = undefined;
    exchange.sources = undefined; exchange.activity = undefined; exchange.model = model?.name ?? model?.id;
    const earlier = thread.exchanges.filter(e => e !== exchange);
    const controller = new AbortController(), born = generation, sessionId = ctx.sessionManager.getSessionId();
    if (!existing) thread.exchanges.push(exchange);
    running.set(exchange, controller); refresh?.();
    const tools = asideTools(ctx.cwd, model);
    const declarations = tools.map(t => ({ name: t.name, description: t.description, parameters: t.parameters as never }));
    const systemPrompt = ctx.getSystemPrompt() + ASIDE_PROMPT;
    const turn: AsideTurn = async (messages, options) => {
      const request = { systemPrompt, messages, ...(options.tools ? { tools: declarations } : {}) };
      const stream = ctx.modelRegistry.streamSimple(model!, request, {
        maxTokens: Math.min(8000, model?.maxTokens || 8000), signal: controller.signal, sessionId, ...(options.toolChoice ? { toolChoice: options.toolChoice } : {}),
        ...(ctx.thinkingLevel && ctx.thinkingLevel !== "off" ? { reasoning: ctx.thinkingLevel } : {}),
      });
      for await (const event of stream) if (event.type === "text_delta") options.onDelta(event.delta);
      return await stream.result();
    };
    const research = (messages: Message[]): Promise<AsideResult> => researchAside(turn, messages, {
      tools, signal: controller.signal,
      onAnswer: text => { exchange.answer = text; refresh?.(); },
      onActivity: text => { exchange.activity = text; refresh?.(); },
    });
    try {
      if (!model) throw new Error("No model is selected.");
      let request = asideRequest(ctx, earlier, question, streaming), result: AsideResult;
      result = await research(request.messages);
      // One recovery attempt: a smaller transcript when the provider says the context is too full,
      // otherwise the same request after a pause. Never leave the panel with only a failure.
      if (result.error && !controller.signal.aborted) {
        const overflow = /context|too long|maximum.*(token|length)|prompt.*(length|long)|input.*(length|long)/i.test(result.error);
        if (!overflow) await new Promise(resolve => setTimeout(resolve, 700));
        if (!controller.signal.aborted) {
          if (overflow) request = asideRequest(ctx, earlier, question, streaming, 12);
          result = await research(request.messages);
        }
      }
      exchange.activity = undefined;
      if (result.answer.trim()) exchange.answer = result.answer.trim();
      exchange.sources = result.sources.length ? result.sources : undefined;
      if (result.stopped) exchange.stopped = true;
      if (result.note) exchange.note = result.note;
      if (result.error) exchange.error = result.error;
    } catch (error) {
      if (controller.signal.aborted) exchange.stopped = true;
      else exchange.error = error instanceof Error ? error.message : String(error);
    } finally {
      exchange.activity = undefined;
      running.delete(exchange);
      // Every outcome is kept, so a reload shows the same thread you saw — on the branch it was asked on.
      if (born === generation) pi.appendEntry(ASIDE_ENTRY, { threadId: thread.id, exchange: {
        id: exchange.id, question, answer: exchange.answer, at: exchange.at, model: exchange.model,
        ...(exchange.sources?.length ? { sources: exchange.sources } : {}),
        ...(exchange.note ? { note: exchange.note } : {}),
        ...(exchange.error ? { error: exchange.error } : {}), ...(exchange.stopped ? { stopped: true } : {}) } });
      refresh?.();
    }
  }

  /** A fresh thread, reusing the current one if it is still empty and unnamed. */
  function create(): Thread {
    const current = threads[index.value];
    if (current && !current.exchanges.length && !current.name) return current;
    const thread: Thread = { id: randomUUID(), exchanges: [] };
    threads.push(thread); index.value = threads.length - 1;
    return thread;
  }
  /** Empty, unnamed threads exist only while the panel is open. */
  function prune() {
    const current = threads[index.value];
    threads = threads.filter(t => t.exchanges.length || t.name);
    const kept = current ? threads.indexOf(current) : -1;
    index.value = kept >= 0 ? kept : Math.max(0, threads.length - 1);
  }
  async function open(ctx: ExtensionCommandContext, question: string) {
    // "/btw @name" reopens a thread by name (or the start of one).
    if (question.startsWith("@")) {
      const wanted = question.slice(1).trim().toLowerCase();
      const found = [...threads.keys()].reverse().find(i => threadName(threads[i]).toLowerCase().startsWith(wanted));
      if (found === undefined) { ctx.ui.notify(`No aside named “${question.slice(1).trim()}”.`, "info"); return; }
      index.value = found; question = "";
    }
    let thread = threads[index.value];
    if (question || !thread) thread = create();
    if (question) void answer(ctx, thread, question);
    const done = await ctx.ui.custom<Done>((tui, theme, _kb, finish) => {
      const panel = new AsidePanel(tui, theme, () => threads, index, pending,
        follow => { const current = threads[index.value]; if (current) void answer(ctx, current, follow); },
        () => modelChoices(ctx),
        {
          copy: async exchange => {
            try { await copyToClipboard(exchange.answer); return "Copied"; } catch { return "Copy unavailable here"; }
          },
          send: (thread, exchanges) => {
            const text = insertText(thread, exchanges);
            if (!text) return "No answer to insert yet";
            if (ctx.isIdle()) pi.sendUserMessage(text); else pi.sendUserMessage(text, { deliverAs: "followUp" });
            const what = exchanges.length > 1 ? `${exchanges.length} exchanges` : "to the chat";
            return ctx.isIdle() ? `Sent ${what}` : `Queued ${what}`;
          },
          fork: exchange => { panel.dispose(); finish({ action: "fork", exchange }); },
          stop,
          retry: exchange => {
            const current = threads[index.value];
            if (!current || running.has(exchange)) return;
            void answer(ctx, current, exchange.question, exchange);
          },
          chooseModel: choice => {
            const current = threads[index.value]; if (!current) return;
            current.model = choice ? { provider: choice.provider, id: choice.id } : undefined;
            pi.appendEntry(ASIDE_ENTRY, { threadId: current.id, model: current.model ?? null });
            refresh?.();
          },
          rename: name => {
            const current = threads[index.value]; if (!current) return;
            current.name = name || undefined;
            pi.appendEntry(ASIDE_ENTRY, { threadId: current.id, name });
          },
          create: () => { create(); },
          close: () => { panel.dispose(); finish({ action: "close" }); },
        });
      refresh = () => tui.requestRender();
      return panel;
    }, PLACEMENT.custom);
    prune();
    // Like a question, the aside takes the composer's place, so nothing is half covered;
    // the composer and its draft come back when it closes.
    refresh = undefined;
    if (done?.action !== "fork") return;
    // Fork: a new session from here, continuing with tools from the side answer.
    const last = done.exchange;
    const leaf = ctx.sessionManager.getLeafId();
    if (!last || !leaf) return;
    try {
      if (!ctx.isIdle()) { ctx.ui.notify("Fork waits for the current run to finish.", "info"); await ctx.waitForIdle(); }
      await ctx.fork(leaf, { position: "at", withSession: async next => {
        await next.sendUserMessage(`Earlier, on the side, I asked: ${last.question}\n\nThe answer was:\n${last.answer}\n\nLet's continue from there.`);
      } });
    } catch (error) { ctx.ui.notify(`Fork failed: ${error instanceof Error ? error.message : String(error)}`, "warning"); }
  }

  for (const name of ["btw", "aside"]) pi.registerCommand(name, {
    description: name === "btw" ? "Ask a side question without adding to the chat. /btw reopens the last one, /btw @name a named one" : "Same as /btw",
    getArgumentCompletions: (prefix: string) => prefix.startsWith("@")
      // The value stays whole so reopening matches the whole name; only the row is fitted.
      ? [...threads].reverse().map(t => `@${threadName(t)}`).filter(v => v.toLowerCase().startsWith(prefix.toLowerCase()))
        .map(v => ({ value: v, label: fitLabel(v, 60) }))
      : null,
    handler: async (args, ctx) => {
      if (ctx.mode !== "tui") { ctx.ui.notify("/btw needs the interactive terminal.", "info"); return; }
      await open(ctx, args.trim());
    },
  });
}
