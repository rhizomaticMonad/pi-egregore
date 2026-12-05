import { recordedTime } from "./footer-state.ts";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { EditorComponent, TUI } from "@earendil-works/pi-tui";
import { NativeHost } from "./native/host.ts";
import { ActivityBlocks } from "./activity-blocks.ts";
import { registerWebMessageFrames } from "./web-message-frames.ts";
import { SentMessageFrames } from "./sent-messages.ts";
import { calendarDay } from "./sent-metadata.ts";
import { readTranscript, transcriptDefaults } from "./transcript-presentation.ts";
import { dressComposerEditor, isEditorComponent } from "./composer-editor.ts";
import { createFooter, createHeader, ComposerEditor } from "./ui.ts";
import { createDock } from "./dock.ts";
import { DOCK, isSnapshot, type DockSnapshot } from "pi-agent-contracts/dock";
import { POSTED } from "pi-agent-contracts/posted";
import { ThemeLease } from "./composer-theme.ts";
import { registerRecaps } from "./recaps.ts";
import { registerEgregoreAppearance } from "./footer.ts";
import { registerAside } from "./aside.ts";
import { registerPaths } from "./paths.ts";
import { registerWelcome } from "./welcome.ts";
import { registerComposerControls } from "./composer-controls.ts";
import { loadComposerPreferences, saveComposerPreferences, COMPOSER_SETTINGS } from "./composer-preferences.ts";
import { SurfaceScope } from "./surface-lifecycle.ts";
import { EgregoreSounds } from "./sounds.ts";
import {
  DEFAULTS, TIMING_ENTRY, RunClock, shouldAnimate,
  type EgregoreState, type Outcome, type Preferences, QUESTION_TOOLS, settling } from "./state.ts";
import { composerEnergyMoving } from "./composer-style.ts";

type EditorFactory = Parameters<ExtensionContext["ui"]["setEditorComponent"]>[0];
const IDENTITY_WIDGET = "pi-egregore:dock";

export default function egregore(pi: ExtensionAPI) {
  const nativeHost = new NativeHost();
  const state: EgregoreState = {
    prefs: { ...DEFAULTS }, clock: new RunClock(), phase: "working", tools: new Map(),
    promptDepth: 0, blockingPromptDepth: 0, compacting: false, lastInputAt: 0, thinkingLevel: () => pi.getThinkingLevel(),
    nativeCapabilities: () => nativeHost.report(),
  };
  let context: ExtensionContext | undefined;
  const sounds = new EgregoreSounds();
  let soundEnabled = ["darwin", "win32", "linux"].includes(process.platform);
  let soundRun = false;
  const questionSounds = new Set<string>();
  function playSound(kind: "done" | "question", ctx: ExtensionContext) {
    if (!soundEnabled || ctx.mode !== "tui") return;
    void sounds.play(kind).catch(error => {
      soundEnabled = false;
      ctx.ui.notify(`Egregore sounds disabled: ${String(error)}`, "warning");
    });
  }
  const passiveDialogs = new Set<string>(), promptPauses: boolean[] = [];
  pi.events.on(POSTED.interaction, (event: any) => {
    if (event?.version !== 1 || event.sessionId !== context?.sessionManager.getSessionId() || !["pi-tasks:browser", "pi-ask:posted"].includes(event.id) || typeof event.active !== "boolean") return;
    if (event.active) passiveDialogs.add(event.id); else passiveDialogs.delete(event.id);
  });
  state.promptBlocksWork = kind => kind !== "custom" || !passiveDialogs.size ||
    [...state.tools.values()].some(name => QUESTION_TOOLS.has(name));
  let tui: TUI | undefined;
  let editor: ComposerEditor | undefined;
  let dressedEditor: (EditorComponent & { focused?: boolean }) | undefined;
  const activeEditor = () => dressedEditor ?? editor;
  const previews = new Set<() => void>();
  state.editorRows = width => activeEditor()?.render(width).length ?? 4;
  state.openAppearancePreview = ui => {
    const focused = (ui as TUI & { getFocusedComponent?: () => unknown }).getFocusedComponent?.();
    const native = isEditorComponent(focused) ? focused : installed ? activeEditor() : undefined;
    if (!native) return { render: () => [], dispose() {} };
    const previewHost = new NativeHost();
    const undress = native instanceof ComposerEditor || native === dressedEditor ? undefined
      : dressComposerEditor(native, current, state, Date.now, () => ui.terminal.rows);
    if (undress) previewHost.own("editor-decoration", undress);
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true; previewHost.dispose(); previews.delete(dispose);
    };
    previews.add(dispose);
    return { render: width => {
      if (disposed) return [];
      const wasFocused = native.focused;
      try { native.focused = false; return native.render(width); }
      finally { native.focused = wasFocused; }
    }, dispose };
  };
  function syncEditor() {
    if (!installed || !context || state.promptDepth > 0) return;
    if (context.ui.getEditorComponent() === ourFactory) {
      nativeHost.release("editor-decoration", "Composer is the editor; no native editor adapter is needed"); dressedEditor = undefined;
      return;
    }
    const focused = (tui as (TUI & { getFocusedComponent?: () => unknown }) | undefined)?.getFocusedComponent?.();
    if (!isEditorComponent(focused) || focused === editor || focused === dressedEditor) return;
    nativeHost.release("editor-decoration");
    dressedEditor = focused;
    nativeHost.own("editor-decoration", dressComposerEditor(focused, current, state, Date.now, () => tui?.terminal.rows ?? 24));
    refresh();
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timerDue = Infinity;
  let installed = false;
  let surfaces: SurfaceScope | undefined;
  let previousEditor: EditorFactory;
  let ourFactory: EditorFactory;
  let footerCleanup: (() => void) | undefined;
  let outcome: Outcome = "done";
  let lastSecond = -1;
  const docks = new Map<string, DockSnapshot>();
  state.nextHint = () => {
    const dock = docks.get("pi-tasks");
    if (!dock || dock.rows.length) return "";
    return dock.overview?.activeTitle ?? "";
  };
  const themeLease = new ThemeLease();
  const sentFrames = new SentMessageFrames();
  const activityBlocks = new ActivityBlocks(() => current().ui.theme, () => tui?.requestRender(),
    () => state.layout?.toolLabels ?? "semantic",
    () => readTranscript(state.layout?.transcript, state.layout) ?? transcriptDefaults(),
    () => state.layout?.density ?? "spaced");
  registerWebMessageFrames(pi, () => state.prefs.enabled,
    () => readTranscript(state.layout?.transcript, state.layout) ?? transcriptDefaults());
  /** The streaming reply's frame sweep; it shares the Tasks frame's pace and redraw cadence. */
  const replySweeping = (now: number, focused: boolean) => state.phase === "thinking" && state.clock.active && shouldAnimate(state, now, focused);
  let lastMessageScan = 0;
  function syncSentFrames(now = Date.now(), beforePaint = false) {
    if (!installed) return;
    if (!tui || !context || (!beforePaint && now - lastMessageScan < 250)) return;
    lastMessageScan = now;
    const blocksChanged = activityBlocks.sync(tui);
    const messagesChanged = sentFrames.sync(tui, () => current().ui.theme, () => current().model?.name || current().model?.id || "Assistant", () => {
      const now = Date.now();
      return { active: replySweeping(now, state.editorFocused?.() ?? true), now, startAt: state.clock.transitionAt };
    }, () => {
      const branch = current().sessionManager.getBranch();
      // Pi saves a message on message_end, so an assistant entry's own timestamp is when that reply
      // finished; the nested message timestamp is when it started. Keyed by the start, which the
      // rendered component carries.
      const replies = new Map<number, number>();
      for (const entry of branch) {
        if (entry.type !== "message" || entry.message.role !== "assistant") continue;
        const started = recordedTime(entry.message.timestamp), finished = recordedTime(Date.parse(entry.timestamp));
        if (started !== undefined && finished !== undefined) replies.set(started, finished);
      }
      return { prefs: state.layout, chronomancerDay: state.chronomancerDay, replies, users: branch.flatMap(entry => {
        if (entry.type !== "message" || entry.message.role !== "user") return [];
        const message = entry.message;
        const text = typeof message.content === "string" ? message.content
          : message.content.filter(part => part.type === "text").map(part => part.text).join("");
        const timestamp = recordedTime(message.timestamp);
        return timestamp !== undefined && text ? [{ text, timestamp }] : [];
      }) };
    });
    if (!beforePaint && (blocksChanged || messagesChanged)) tui.requestRender();
  }
  function syncTheme(ctx: ExtensionContext) {
    if (ctx.mode !== "tui") return;
    if (state.prefs.enabled && state.prefs.theme) themeLease.apply(ctx);
    else themeLease.restore(ctx);
  }
  function announce() {
    if (!context) return;
    pi.events.emit(DOCK.host, { version: 1, sessionId: context.sessionManager.getSessionId(), available: installed });
  }
  pi.events.on(DOCK.probe, () => announce());
  pi.events.on("pi-chronomancer:mode", (value) => {
    const v = value as { version?: number; active?: boolean; day?: string; sessionId?: string } | undefined;
    if (!context || v?.version !== 1 || v.sessionId !== context.sessionManager.getSessionId()) return;
    state.chronomancerDay = v.active && /^\d{4}-\d{2}-\d{2}$/.test(v.day ?? "") ? v.day : undefined;
    wake();
  });
  pi.events.on(DOCK.update, (value) => {
    if (!isSnapshot(value) || !context || value.sessionId !== context.sessionManager.getSessionId()) return;
    const accepted = installed && (docks.has(value.id) || docks.size < 6);
    // Tasks keeps its last snapshot while hidden so the composer can show the active-task hint;
    // other providers release their slot as soon as they have nothing to render.
    if (accepted && (value.rows.length || value.id === "pi-tasks")) docks.set(value.id, structuredClone(value));
    else docks.delete(value.id);
    pi.events.emit(DOCK.ack, { version: 1, sessionId: value.sessionId, id: value.id, mounted: accepted && !!value.rows.length });
    refresh();
  });

  const refresh = () => { syncSentFrames(); tui?.requestRender(); };
  const current = () => {
    if (!context) throw new Error("pi-egregore: session is not active");
    return context;
  };
  const stopTimer = () => {
    if (timer) clearTimeout(timer);
    timer = undefined; timerDue = Infinity;
  };
  const tick = () => {
    timer = undefined; timerDue = Infinity;
    if (!installed || !context) return;
    themeLease.settleReload(context);
    syncSentFrames();
    syncEditor(); // Adopt a later-installed Vim editor in place; never replace its state.
    const now = Date.now();
    const focused = activeEditor()?.focused ?? false;
    const taskAnimated = state.taskPanel?.tick(state, now, focused) ?? false;
    // The Composer's energy turns on the shared gyre while it stands (energy.ts).
    const energized = composerEnergyMoving(state, now);
    const animated = shouldAnimate(state, now, focused) || taskAnimated || settling(state, now) || energized;
    const second = Math.floor(now / 1000);
    if (state.promptDepth === 0 && (animated || (state.clock.timing && second !== lastSecond))) refresh();
    lastSecond = second;
    const transition = state.clock.transitionAt > 0 && now - state.clock.transitionAt < 800;
    // Moving frames redraw at one cadence so a reply and Tasks travel equally smoothly.
    const sweeping = taskAnimated || replySweeping(now, state.editorFocused?.() ?? true);
    const delay = sweeping || animated && transition ? 40 : energized ? 66 : animated || themeLease.awaitingReload ? 100 : 1000;
    timerDue = now + delay;
    timer = setTimeout(tick, delay);
    timer.unref();
  };
  const wake = () => { lastMessageScan = 0; stopTimer(); refresh(); if (installed) tick(); };

  function restoreTiming(ctx: ExtensionContext) {
    state.taskPanel?.reset();
    activityBlocks.clearHistory();
    let value: unknown;
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type === "custom" && entry.customType === TIMING_ENTRY) value = entry.data;
    }
    state.clock.restore(value);
    state.tools.clear();
    state.phase = "working";
    state.compacting = false;
    outcome = "done";
  }

  function mountEgregore(ctx: ExtensionContext) {
    // Native custom questions replace the editor. Move Egregore as one unit below
    // that surface, so the question does not split the egregore and footer.
    const question = state.promptDepth > 0 && [...state.tools.values()].some(name => QUESTION_TOOLS.has(name));
    const scope = surfaces;
    if (!scope) return;
    // A click on a dock question opens Ask's sheet through the shared posted contract; Egregore never imports Ask.
    const openQuestion = (id: string) => pi.events.emit(POSTED.open, { version: 1, sessionId: current().sessionManager.getSessionId(), id });
    ctx.ui.setWidget(IDENTITY_WIDGET, (ui) => scope.guard(createDock(ui, current, state, docks, () => activeEditor()?.focused ?? false, Date.now, openQuestion)), { placement: question ? "belowEditor" : "aboveEditor" });
  }

  function install(ctx: ExtensionContext) {
    context = ctx;
    if (installed || ctx.mode !== "tui") return;
    syncTheme(ctx);
    const scope = surfaces = new SurfaceScope();
    previousEditor = ctx.ui.getEditorComponent();
    nativeHost.own("message-decoration", () => sentFrames.dispose());
    nativeHost.own("tool-decoration", () => activityBlocks.dispose());
    ctx.ui.setHeader((ui) => {
      tui = ui;
      nativeHost.mount(ui, {
        beforePaint: () => { syncEditor(); syncSentFrames(Date.now(), true); },
        enabled: () => installed,
        theme: () => current().ui.theme,
        mcpServers: () => {
          const servers = new Map<string, string | undefined>();
          try {
            if (typeof pi.getMcpServers === "function") {
              for (const server of pi.getMcpServers()) servers.set(server.name, server.config?.description);
            }
          } catch { /* older host shape: fall back to tool namespaces */ }
          try {
            for (const tool of pi.getAllTools()) {
              const namespace = tool.namespace;
              if (namespace?.name?.startsWith("mcp__")) servers.set(namespace.name.slice(5), namespace.description);
            }
          } catch { /* no namespace metadata: leave the native listing */ }
          return [...servers].map(([name, description]) => ({ name, ...(description ? { description } : {}) }));
        },
      });
      return scope.guard(createHeader(current, state));
    });
    state.editorFocused = () => activeEditor()?.focused ?? false;
    const draft = ctx.ui.getEditorText();
    ourFactory = (ui, theme, kb) => {
      tui = ui;
      editor = scope.guard(new ComposerEditor(ui, theme, kb, current, state, () => pi.getThinkingLevel()));
      return editor;
    };
    // Composer decorates an existing editor (including pi-vim) instead of owning
    // a competing factory. A later-installed editor is adopted by syncEditor.
    if (!previousEditor) ctx.ui.setEditorComponent(ourFactory);
    // Pi copies the collapsed draft when replacing editors. Expand paste markers before they lose their owner.
    if (draft !== ctx.ui.getEditorText()) ctx.ui.setEditorText(draft);
    ctx.ui.setWorkingVisible(false);
    mountEgregore(ctx);
    if (!state.footerManaged) ctx.ui.setFooter((ui, _theme, data) => {
      const footer = scope.guard(createFooter(ui, current, state, data));
      let disposed = false;
      footerCleanup = () => { if (!disposed) { disposed = true; footer.dispose(); } };
      return { ...footer, dispose: footerCleanup };
    });
    installed = true;
    announce();
    pi.events.emit("pi-chronomancer:probe", { sessionId: ctx.sessionManager.getSessionId() });
    wake();
  }

  function uninstall(ctx: ExtensionContext, shutdown = false) {
    // Inert first: detachment and theme restoration can themselves queue a paint.
    surfaces?.dispose(); surfaces = undefined;
    state.taskPanel?.reset();
    stopTimer();
    nativeHost.dispose();
    lastMessageScan = 0; dressedEditor = undefined;
    if (!installed) { themeLease.restore(ctx); return; }
    installed = false;
    themeLease.restore(ctx);
    docks.clear();
    announce();
    const draft = ctx.ui.getEditorText();
    if (ctx.ui.getEditorComponent() === ourFactory) {
      ctx.ui.setEditorComponent(previousEditor);
      if (draft !== ctx.ui.getEditorText()) ctx.ui.setEditorText(draft);
    }
    ctx.ui.setHeader(undefined);
    ctx.ui.setWidget(IDENTITY_WIDGET, undefined);
    if (!state.footerManaged) ctx.ui.setFooter(undefined);
    // Restore native working UI only for an explicit toggle, not during runtime teardown.
    if (!shutdown) ctx.ui.setWorkingVisible(true);
    footerCleanup?.();
    footerCleanup = undefined;
    editor = undefined;
    tui = undefined;
  }

  async function savePreferences(ctx: ExtensionContext) {
    try { await saveComposerPreferences(state.prefs); }
    catch (error) { ctx.ui.notify(`Appearance applied, but could not save ${COMPOSER_SETTINGS}: ${String(error)}`, "warning"); }
  }

  async function apply(next: Preferences, ctx: ExtensionContext) {
    state.prefs = next;
    syncTheme(ctx);
    if (next.enabled) install(ctx); else uninstall(ctx);
    // Appearance changes reuse the SAME editor: undo, cursor, paste storage, and completions survive.
    activeEditor()?.invalidate();
    announce();
    wake();
    await savePreferences(ctx);
  }

  pi.on("session_start", async (event, ctx) => {
    passiveDialogs.clear(); promptPauses.length = 0; state.promptDepth = 0; state.blockingPromptDepth = 0;
    soundRun = false; questionSounds.clear(); sounds.dispose();
    if (ctx.mode !== "tui") return;
    context = ctx;
    state.chronomancerDay = undefined;
    try {
      state.prefs = await loadComposerPreferences();
    } catch (error) {
      state.prefs = { ...DEFAULTS };
      ctx.ui.notify(`Composer settings could not be read; using defaults without changing saved files. ${String(error)}`, "warning");
    }
    restoreTiming(ctx);
    if (state.prefs.enabled) install(ctx);
    if (event.reason === "reload") { themeLease.expectReloadReset(); wake(); }
  });

  pi.on("session_shutdown", () => {
    passiveDialogs.clear(); promptPauses.length = 0; state.promptDepth = 0; state.blockingPromptDepth = 0;
    soundRun = false; questionSounds.clear(); sounds.dispose();
    // A settings preview can decorate native input even while Composer is off.
    // Dispose it synchronously; don't wait for an aborted dialog's async finally.
    for (const dispose of [...previews]) dispose();
    if (context) uninstall(context, true);
    else { surfaces?.dispose(); surfaces = undefined; nativeHost.dispose(); stopTimer(); }
    // Context is invalidated only after owned mounts and native adapters are detached.
    context = undefined;
    state.chronomancerDay = undefined;
    tui = undefined;
    editor = undefined;
  });

  pi.on("session_tree", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    context = ctx;
    restoreTiming(ctx);
    wake();
  });

  pi.on("agent_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    context = ctx;
    soundRun = true;
    if (state.clock.begin(Date.now())) pi.appendEntry(TIMING_ENTRY, { ...state.clock.timing });
    state.phase = "working";
    if (installed) ctx.ui.setWorkingVisible(false);
    state.lastInputAt = 0;
    state.activityEventAt = undefined;
    outcome = "done";
    wake();
  });
  pi.on("agent_settled", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    context = ctx;
    const timing = state.clock.settle(Date.now(), outcome);
    if (timing) pi.appendEntry(TIMING_ENTRY, timing);
    if (soundRun && !event.aborted && outcome === "done") playSound("done", ctx);
    soundRun = false;
    questionSounds.clear();
    state.tools.clear();
    state.compacting = false;
    wake();
  });
  pi.on("message_update", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    const type = event.assistantMessageEvent.type;
    const phase = type.startsWith("thinking_") ? "thinking" : type.startsWith("text_") ? "responding" : undefined;
    // Streaming text brightens the marker like a tool event, at most every 450 ms.
    if (type === "text_delta") { const now = Date.now(); if (state.activityEventAt === undefined || now - state.activityEventAt >= 450) state.activityEventAt = now; }
    if (phase && phase !== state.phase) { state.phase = phase; refresh(); }
  });
  pi.on("message_end", (event, ctx) => {
    if (ctx.mode !== "tui" || event.message.role !== "assistant") return;
    outcome = event.message.stopReason === "aborted" ? "stopped" : event.message.stopReason === "error" ? "error" : "done";
  });
  pi.on("tool_execution_start", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    activityBlocks.record(event.toolName, event.args, event.parentToolCallId, event.toolCallId);
    state.tools.set(event.toolCallId, event.toolName);
    const now = Date.now();
    if (state.activityEventAt === undefined || now - state.activityEventAt >= 700) state.activityEventAt = now;
    wake();
  });
  pi.on("tool_execution_end", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    activityBlocks.finish(event.toolCallId, event.parentToolCallId, event.isError);
    state.tools.delete(event.toolCallId);
    questionSounds.delete(event.toolCallId);
    state.phase = "working";
    wake();
  });
  pi.on("ui_prompt_start", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    const pauses = state.promptBlocksWork!(event.kind);
    promptPauses.push(pauses);
    if (pauses) {
      const pending = [...state.tools].filter(([id, name]) =>
        QUESTION_TOOLS.has(name) && !questionSounds.has(id));
      if (pending.length) {
        for (const [id] of pending) questionSounds.add(id);
        playSound("question", ctx);
      }
    }
    if (pauses) { state.clock.pause(Date.now()); state.blockingPromptDepth = (state.blockingPromptDepth ?? 0) + 1; }
    state.promptDepth++;
    if (installed) mountEgregore(ctx);
    wake();
  });
  pi.on("ui_prompt_end", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    if (promptPauses.pop() === true) { state.clock.resume(Date.now()); state.blockingPromptDepth = Math.max(0, (state.blockingPromptDepth ?? 0) - 1); }
    state.promptDepth = Math.max(0, state.promptDepth - 1);
    if (installed) mountEgregore(ctx);
    wake();
  });
  pi.on("session_before_compact", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    state.compacting = true;
    wake();
  });
  pi.on("session_compact", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    state.compacting = false;
    wake();
  });
  pi.on("session_compact_failed", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    state.compacting = false;
    wake();
  });
  pi.on("model_select", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    context = ctx;
    refresh();
  });
  pi.on("thinking_level_select", (_event, ctx) => { if (ctx.mode === "tui") refresh(); });
  pi.on("session_info_changed", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    context = ctx;
    refresh();
  });

  const recaps = registerRecaps(pi, () => state.prefs.enabled);
  registerAside(pi);
  registerPaths(pi, state);
  registerWelcome(pi);

  pi.registerCommand("sounds", {
    description: "Egregore audio: on, off, test, or question (session-only; macOS, Windows, Linux).",
    handler: async (args, ctx) => {
      if (ctx.mode !== "tui") return;
      switch (args.trim()) {
        case "on": soundEnabled = true; break;
        case "off": soundEnabled = false; sounds.dispose(); break;
        case "test":
        case "question":
          try { await sounds.play(args.trim() === "question" ? "question" : "done"); }
          catch (error) { ctx.ui.notify(`Egregore sound failed: ${String(error)}`, "warning"); }
          return;
        case "": break;
        default: ctx.ui.notify("Usage: /sounds [on|off|test|question]", "info"); return;
      }
      ctx.ui.notify(`Egregore sounds ${soundEnabled ? "on" : "off"} for this session.`, "info");
    },
  });

  registerComposerControls(pi, {
    state, setContext: ctx => { context = ctx; }, isCurrent: ctx => context === ctx,
    restoreTheme: ctx => themeLease.restore(ctx), setOutputMode: raw => activityBlocks.setOutputMode(raw),
    openRecaps: ctx => recaps.open(ctx), apply,
  });

  // Registered last: the egregore is ready before the independent footer mounts.
  registerEgregoreAppearance(pi, state);
}
