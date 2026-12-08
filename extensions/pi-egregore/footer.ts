import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { wrapTextWithAnsi, type TUI } from "@earendil-works/pi-tui";
import { DOCK } from "pi-agent-contracts/dock";
import { ATTENTION, isAttentionSnapshot } from "pi-agent-contracts/attention";
import { shouldAnimate, type EgregoreState } from "./state.ts";
import { composerStatus } from "./composer-live.ts";
import { composerInset, composerPadding, composerSurface } from "./composer-style.ts";
import { ActivityClock, FOOTER_DEFAULTS, FOOTER_ENTRY, activityParts, clean, parseGit, staleMarker, type FooterPrefs, type GitBase, type GitState, recordedTime } from "./footer-state.ts";
import { readEgregoreSettings, egregoreSnapshot, EGREGORE_SETTINGS, EGREGORE_VERSION } from "./settings-files.ts";
import { footerRows, timingRows } from "./footer-view.ts";
import { appearanceRow } from "./appearance-render.ts";
import { clonePrefs } from "./appearance.ts";
import { decorateActivity, moving } from "./footer-effects.ts";
import { placeWidth, railRows } from "../../lib/frame.ts";

const WIDGET = "pi-egregore:activity";
export async function saveFooter(path: string, prefs: FooterPrefs, expectedSnapshot?: string): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(temp, JSON.stringify({ version: EGREGORE_VERSION, ...prefs }, null, 2) + "\n", { mode: 0o600 });
    if (expectedSnapshot !== undefined && egregoreSnapshot(join(path, "..")) !== expectedSnapshot)
      throw new Error("Egregore settings changed in another session. Nothing was saved; reload and try again.");
    await rename(temp, path);
  } finally { await rm(temp, { force: true }).catch(() => {}); }
}

/** Egregore owns the appearance transaction and footer, not native input, Tasks state or theme. */
export function registerEgregoreAppearance(pi: ExtensionAPI, egregore: EgregoreState): void {
  egregore.footerManaged = true;
  let prefs = { ...FOOTER_DEFAULTS }, ctx: ExtensionContext | undefined, tui: TUI | undefined;
  let clock = new ActivityClock();
  const promptPauses: boolean[] = [];
  let timer: ReturnType<typeof setInterval> | undefined;
  let git: GitState | undefined, gitUnavailable = false, lastGitAt = 0;
  let gitJob: AbortController | undefined, generation = 0, pickerOpen = false;
  const gitProcesses = new Set<Promise<void>>();
  /** Repository paths and the base ref change rarely; resolve them once per checkout, not per poll. */
  let gitRoots: { cwd: string; dirs?: { git: string; common: string }; base?: string } = { cwd: "" };
  let pickerAbort: AbortController | undefined, pickerBaseline: FooterPrefs | undefined;
  const cancelPicker = () => {
    if (pickerBaseline) { prefs = pickerBaseline; egregore.layout = prefs; }
    pickerBaseline = undefined; egregore.footerPickerOpen = false;
    pickerAbort?.abort(); pickerAbort = undefined;
  };
  let mountedWidget = false, unsubscribe: (() => void) | undefined;
  let createdAt: number | undefined, lastUserSentAt: number | undefined, outcome = "done";
  const path = join(getAgentDir(), EGREGORE_SETTINGS);
  let unreadableSettings = false, loadedSnapshot: string | undefined;
  const refresh = () => tui?.requestRender();
  let attentionSession = "";
  // The attention contract is keyed by the Rex session, not Pi's own session id.
  // The portal and this process share REX_SESSION, so the first publish is usable
  // even before the footer context exists; do not wait for mount to accept it.
  const rexSession = () => process.env.REX_SESSION?.trim() || undefined;
  const requestAttention = () => {
    const id = rexSession();
    if (!id || attentionSession === id) return;
    attentionSession = id;
    pi.events?.emit?.(ATTENTION.request, { version: 1, sessionId: id });
  };
  const rememberAttention = (value: unknown) => {
    if (!isAttentionSnapshot(value)) return;
    const id = rexSession();
    if (!id || value.sessionId !== id) return;
    egregore.attention = value;
    refresh();
  };
  pi.events?.on?.(ATTENTION.update, rememberAttention);
  const persist = () => { if (ctx?.mode === "tui") pi.appendEntry(FOOTER_ENTRY, clock.snapshot(Date.now())); };
  const composer = () => egregore.footerPickerOpen || egregore.prefs.enabled;
  let renderFooter: ((width: number) => string[]) | undefined;
  egregore.appearanceData = () => ({ cwd: ctx?.cwd ?? "", model: ctx?.model?.name || ctx?.model?.id || "no model", thinking: pi.getThinkingLevel(),
    session: ctx?.sessionManager.getSessionName() ?? "", usage: ctx?.getContextUsage(), git, gitUnavailable, frame: frame() });
  const frame = () => {
    const now = Date.now();
    return { now, running: clock.running && !egregore.promptDepth && egregore.prefs.motion !== "off"
      && (!composer() || shouldAnimate(egregore, now, egregore.editorFocused?.() ?? true)) };
  };
  /** Timing parts for the strip above the editor, or for the footer row when aboveEditor is false. */
  const activity = (width: number, aboveEditor = true) => {
    if (!ctx) return [];
    let parts = aboveEditor && prefs.timing !== "strip" ? [] : activityParts(prefs, clock, Date.now(), createdAt);
    // In the approved composer, run state/time belongs ONLY to the status row.
    if (composer()) parts = prefs.composerActivity === "minimal" ? []
      : parts.filter(part => !/^(working |waiting for you$|last run |failed |stopped |previous run incomplete$|ready$)/.test(part));
    const inset = composer() ? composerInset(width) : 0;
    return [...timingRows(decorateActivity(parts, ctx.ui.theme, prefs, frame()), ctx.ui.theme, Math.max(0, width - inset * 2))
      .map(line => " ".repeat(inset) + line)];
  };
  function tick() {
    timer = undefined;
    if (!ctx) return;
    refresh(); pollGit();
    const visible = prefs.context !== "off" || (prefs.timing !== "hidden" && prefs.run === "on");
    timer = setTimeout(tick, !composer() && visible && moving(prefs, frame()) ? 100 : 1000); timer.unref();
  }
  function wake() { if (timer) clearTimeout(timer); timer = undefined; if (ctx) tick(); }
  function mountActivity() {
    if (!ctx || ctx.mode !== "tui") return;
    requestAttention();
    egregore.layout = prefs;
    egregore.railStatus = composer() ? () => composerStatus(egregore, clock) : undefined;
    egregore.railRunElapsed = composer() ? now => clock.runElapsed(now) : undefined;
    egregore.lastUserSentAt = composer() ? () => lastUserSentAt : undefined;
    egregore.statusRows = undefined;
    egregore.activityRows = prefs.timing === "strip" && egregore.prefs.enabled ? activity : undefined;
    const wanted = prefs.timing === "strip" && !egregore.prefs.enabled;
    if (wanted && !mountedWidget) {
      ctx.ui.setWidget(WIDGET, () => ({ invalidate() {}, render: (width: number) => railRows(activity(placeWidth(width)), width) }), { placement: "aboveEditor" });
    } else if (!wanted && mountedWidget) ctx.ui.setWidget(WIDGET, undefined);
    mountedWidget = wanted; refresh();
  }
  function afterDock(value: unknown) {
    const v = value as { sessionId?: string };
    if (!ctx || v?.sessionId !== ctx.sessionManager.getSessionId()) return;
    const gen = generation;
    // Tasks may remount their fallback during this event. Mount after all listeners,
    // so activity stays below Tasks even when the Egregore appearance is disabled.
    queueMicrotask(() => {
      if (gen !== generation || !ctx) return;
      if (mountedWidget && !egregore.prefs.enabled) { ctx.ui.setWidget(WIDGET, undefined); mountedWidget = false; }
      mountActivity();
    });
  }
  pi.events.on(DOCK.host, afterDock);
  pi.events.on(DOCK.update, afterDock);
  /** One read-only Git read, tracked like the status check so shutdown waits for real closure. */
  function readGit(cwd: string, args: string[], job: AbortController): Promise<string | undefined> {
    return new Promise(resolve => {
      const child = execFile("git", ["--no-optional-locks", "-C", cwd, ...args],
        { timeout: 3000, maxBuffer: 1024 * 1024, encoding: "utf8", signal: job.signal, env: { ...process.env, LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0" } },
        (error, stdout) => resolve(error ? undefined : String(stdout ?? "")));
      const closed = new Promise<void>(done => child.once("close", () => done()));
      gitProcesses.add(closed);
      void closed.then(() => gitProcesses.delete(closed));
    });
  }
  /** A remote's default branch, else main or master. Local refs only: never a fetch. */
  async function resolveBase(cwd: string, job: AbortController): Promise<void> {
    if (gitRoots.cwd !== cwd) gitRoots = { cwd };
    if (!gitRoots.dirs) {
      const out = (await readGit(cwd, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"], job) ?? "").split("\n");
      if (out[0] && out[1]) gitRoots.dirs = { git: out[0], common: out[1] };
    }
    if (gitRoots.base) return;
    const head = await readGit(cwd, ["rev-parse", "--abbrev-ref", "refs/remotes/origin/HEAD"], job);
    if (head?.trim()) { gitRoots.base = head.trim(); return; }
    for (const name of ["origin/main", "origin/master"])
      if ((await readGit(cwd, ["rev-parse", "--abbrev-ref", `refs/remotes/${name}`], job))?.trim()) { gitRoots.base = name; return; }
  }
  /** When this ref was last confirmed: the newest of the last fetch and the ref's own write. */
  async function fetchedAt(dirs: { git: string; common: string }, base: string): Promise<number | undefined> {
    let newest: number | undefined;
    for (const path of [join(dirs.git, "FETCH_HEAD"), join(dirs.common, "refs", "remotes", base)]) {
      try { const at = (await stat(path)).mtimeMs; newest = newest === undefined ? at : Math.max(newest, at); } catch { /* try the next source */ }
    }
    // A ref that exists only in the pack file falls back to the pack's own last write.
    if (newest === undefined) try { newest = (await stat(join(dirs.common, "packed-refs"))).mtimeMs; } catch { /* unknown */ }
    return newest;
  }
  /** Commits the base branch has that this branch lacks, plus how old that answer is. */
  async function describeBase(cwd: string, job: AbortController): Promise<GitBase | undefined> {
    await resolveBase(cwd, job);
    const base = gitRoots.base, dirs = gitRoots.dirs;
    if (!base || !dirs) return undefined;
    const counts = await readGit(cwd, ["rev-list", "--left-right", "--count", `HEAD...${base}`], job);
    const behind = Number(counts?.trim().split(/\s+/)[1]);
    if (!Number.isFinite(behind) || behind <= 0) return undefined;
    return { name: base, behind, stale: staleMarker(await fetchedAt(dirs, base), Date.now()) };
  }
  function pollGit(force = false) {
    if (!ctx || (prefs.git === "off" && !(composer() && prefs.appearance?.elements.branch.visible)) || gitJob || (!force && Date.now() - lastGitAt < 10000)) return;
    lastGitAt = Date.now();
    // Both count-bearing modes need the base read; counts/simple do not.
    const withBase = prefs.git === "detailed" || prefs.git === "commits";
    const gen = generation, cwd = ctx.cwd, job = new AbortController(); gitJob = job;
    const child = execFile("git", ["--no-optional-locks", "-C", cwd, "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"],
      { timeout: 3000, maxBuffer: 2 * 1024 * 1024, encoding: "utf8", signal: job.signal, env: { ...process.env, LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0" } },
      (error, stdout, stderr) => {
        if (gitJob === job) gitJob = undefined;
        if (gen !== generation) return;
        if (error) { git = undefined; gitUnavailable = !stderr.includes("not a git repository"); refresh(); return; }
        const parsed = parseGit(stdout);
        // Base counts are optional detail: a failure leaves the ordinary Git field intact.
        void (withBase ? describeBase(cwd, job).catch(() => undefined) : Promise.resolve(undefined)).then(base => {
          if (gen !== generation) return;
          git = base ? { ...parsed, base } : parsed;
          gitUnavailable = false;
          refresh();
        });
      });
    // Abort reports an error before Windows necessarily releases the cwd handle.
    // Wait for actual process/stdio closure at shutdown, not just the callback.
    const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
    gitProcesses.add(closed);
    void closed.then(() => gitProcesses.delete(closed));
  }
  function restore(context: ExtensionContext) {
    let value: unknown;
    const branch = context.sessionManager.getBranch();
    for (const entry of branch) if (entry.type === "custom" && entry.customType === FOOTER_ENTRY) value = entry.data;
    clock = new ActivityClock(); clock.restore(value, Date.now());
    // Only recorded user messages drive the composer rail. The activity-clock
    // entry may include an input event without an associated transcript message.
    lastUserSentAt = undefined;
    for (const entry of branch) if (entry.type === "message" && entry.message.role === "user") {
      const at = recordedTime(entry.message.timestamp);
      if (at === undefined) continue;
      lastUserSentAt = Math.max(lastUserSentAt ?? 0, at);
      clock.data.sentAt = Math.max(clock.data.sentAt ?? 0, at);
    }
    const timestamp = context.sessionManager.getHeader()?.timestamp;
    const parsed = timestamp ? Date.parse(timestamp) : NaN;
    createdAt = Number.isFinite(parsed) ? parsed : undefined;
    outcome = "done";
  }
  function install(context: ExtensionContext) {
    ctx = context;
    context.ui.setFooter((ui, _theme, data) => {
      tui = ui;
      const disposeBranch = data.onBranchChange(() => { lastGitAt = 0; pollGit(true); refresh(); });
      let disposed = false;
      const dispose = () => { if (disposed) return; disposed = true; disposeBranch(); };
      unsubscribe = dispose;
      return {
        dispose, invalidate() {},
        render: renderFooter = (width) => {
          if (disposed || !ctx || width <= 0) return [];
          const inset = composer() ? composerInset(width) : 0;
          const display = composer() ? { ...prefs,
            session: prefs.railTitle === "on" ? "off" as const : prefs.session,
            directory: prefs.railDetails === "on" ? "off" as const : prefs.directory,
            model: prefs.railDetails === "on" ? "off" as const : prefs.model,
            thinking: "off" as const,
            context: prefs.composerContext === "off" ? "off" as const : prefs.context } : prefs;
          const rows = composer() && prefs.appearance
            ? [appearanceRow(ctx.ui.theme, width, egregore, "footer1", Date.now()), appearanceRow(ctx.ui.theme, width, egregore, "footer2", Date.now())]
            : footerRows(display, egregore.appearanceData!(), ctx.ui.theme, Math.max(1, width - 2 * inset));
          if (composer()) for (let i = rows.length - 1; i >= 0; i--) if (!clean(rows[i]).trim()) rows.splice(i, 1);
          if (inset && !prefs.appearance) for (let i = 0; i < rows.length; i++) rows[i] = " ".repeat(inset) + rows[i];
          if (prefs.timing === "footer") rows.push(...activity(width, false));
          const statuses = [...data.getExtensionStatuses().values()].map(clean).filter(Boolean);
          if (statuses.length) rows.push(...wrapTextWithAnsi(ctx.ui.theme.fg("dim", statuses.join("  ")), width));
          if (composer() && !egregore.footerPickerOpen && composerPadding(width, ui.terminal.rows, prefs.density)) rows.unshift("");
          return composer() ? rows.map(row => composerSurface(ctx!.ui.theme, row, width)) : rows;
        },
      };
    });
    mountActivity();
  }
  function stop() {
    promptPauses.length = 0;
    generation++; cancelPicker();
    if (timer) clearTimeout(timer); timer = undefined;
    gitJob?.abort(); gitJob = undefined;
    unsubscribe?.(); unsubscribe = undefined;
    egregore.activityRows = undefined;
    egregore.statusRows = undefined;
    egregore.railStatus = undefined;
    egregore.railRunElapsed = undefined;
    egregore.lastUserSentAt = undefined;
    egregore.attention = undefined;
    attentionSession = "";
    egregore.layout = undefined;
    egregore.appearancePreview = undefined;
    egregore.appearanceHits = undefined;
    egregore.footerPickerOpen = false;
    renderFooter = undefined;
    if (mountedWidget && ctx?.mode === "tui") ctx.ui.setWidget(WIDGET, undefined);
    mountedWidget = false; tui = undefined; ctx = undefined;
  }
  pi.on("session_start", async (_event, context) => {
    stop();
    if (context.mode !== "tui") return;
    ctx = context;
    try { const loaded = readEgregoreSettings(); prefs = loaded.prefs; loadedSnapshot = loaded.snapshot; unreadableSettings = false; }
    catch (error) {
      prefs = { ...FOOTER_DEFAULTS }; loadedSnapshot = undefined; unreadableSettings = true;
      context.ui.notify(`Egregore settings could not be read: ${String(error)}. Using defaults; saved files are unchanged.`, "warning");
    }
    promptPauses.length = 0;
    restore(context); git = undefined; gitUnavailable = false; lastGitAt = 0; gitRoots = { cwd: "" };
    install(context); pollGit(true);
    requestAttention();
    wake();
  });
  pi.on("session_shutdown", async () => {
    if (clock.running) persist();
    stop(); // Detach UI synchronously before waiting for child handles.
    await Promise.all([...gitProcesses]);
  });
  pi.on("session_tree", (_event, context) => {
    if (context.mode !== "tui") return;
    generation++; cancelPicker(); gitJob?.abort(); gitJob = undefined;
    promptPauses.length = 0;
    ctx = context; restore(context); mountActivity(); pollGit(true); refresh();
  });
  pi.on("input", (event, context) => {
    if (context.mode === "tui" && event.source === "interactive") { clock.data.sentAt = Date.now(); persist(); refresh(); }
  });
  pi.on("message_start", (event, context) => {
    if (context.mode !== "tui") return;
    ctx = context;
    if (event.message.role === "user") {
      const timestamp = recordedTime(event.message.timestamp);
      if (timestamp !== undefined) lastUserSentAt = Math.max(lastUserSentAt ?? 0, timestamp);
      clock.data.sentAt = Math.max(clock.data.sentAt ?? 0, timestamp ?? Date.now()); refresh();
    }
  });
  pi.on("agent_start", (_event, context) => {
    if (context.mode !== "tui") return;
    ctx = context;
    if (clock.begin(Date.now())) { outcome = "done"; persist(); }
    wake();
  });
  pi.on("message_end", (event, context) => {
    if (context.mode !== "tui" || event.message.role !== "assistant") return;
    ctx = context;
    outcome = event.message.stopReason === "error" ? "error" : event.message.stopReason === "aborted" ? "stopped" : "done";
    if (event.message.stopReason === "stop" && event.message.content.some(c => c.type === "text" && c.text.trim()) && !event.message.content.some(c => c.type === "toolCall")) clock.data.receivedAt = Date.now();
    refresh();
  });
  pi.on("agent_settled", (_event, context) => {
    if (context.mode !== "tui") return;
    ctx = context;
    if (clock.settle(Date.now(), outcome)) persist();
    pollGit(true); wake();
  });
  pi.on("ui_prompt_start", (event, context) => {
    if (context.mode !== "tui") return;
    const pauses = egregore.promptBlocksWork?.(event.kind) ?? true;
    promptPauses.push(pauses);
    if (pauses) { clock.pause(Date.now()); if (clock.running) persist(); }
  });
  pi.on("ui_prompt_end", (_event, context) => {
    if (context.mode !== "tui") return;
    if (promptPauses.pop() === true) { clock.resume(Date.now()); if (clock.running) persist(); }
  });
  pi.on("tool_execution_end", (_event, context) => { if (context.mode === "tui" && Date.now() - lastGitAt > 2000) pollGit(true); });
  const contextChanged = (_event: unknown, context: ExtensionContext) => { if (context.mode === "tui") { ctx = context; refresh(); } };
  pi.on("model_select", contextChanged);
  pi.on("thinking_level_select", contextChanged);
  pi.on("session_info_changed", contextChanged);
  pi.on("session_compact", contextChanged);
  pi.on("session_compact_failed", contextChanged);
  pi.registerCommand("egregore", {
    description: "Customize input, footer, Tasks, Ask and Transcript visuals. Save / Discard.",
    handler: async (_args, context) => {
      if (context.mode !== "tui") { context.ui.notify("/egregore requires terminal UI mode.", "info"); return; }
      if (unreadableSettings) { context.ui.notify("Egregore settings could not be read; fix the saved file before editing so it is not overwritten.", "error"); return; }
      if (pickerOpen) return;
      let openedSnapshot: string;
      try {
        openedSnapshot = egregoreSnapshot();
        if (openedSnapshot !== loadedSnapshot) {
          context.ui.notify("Egregore settings changed since this session loaded. Run /reload before editing.", "warning"); return;
        }
      } catch (error) { context.ui.notify(`Egregore settings could not be checked: ${String(error)}`, "error"); return; }
      pickerOpen = true; egregore.footerPickerOpen = true; ctx = context; wake();
      // The appearance editor is fifteen modules and every settings room, needed only when
      // someone opens it. Loading it here keeps it out of every launch's import path.
      const { chooseFooter } = await import("./footer-settings.ts");
      const original = clonePrefs(prefs), gen = generation;
      const abort = new AbortController(); pickerAbort = abort; pickerBaseline = original;
      const native = tui ? egregore.openAppearancePreview?.(tui) : undefined;
      let committed = false;
      mountActivity();
      try {
        const selected = await chooseFooter(context, prefs, next => { if (gen === generation) { prefs = next; mountActivity(); pollGit(); wake(); } }, {
          render: (width, shimmer) => {
            if (egregore.appearancePreview) egregore.appearancePreview.shimmer = shimmer;
            egregore.appearanceHits = [];
            const editor = native?.render(width) ?? [];
            const footer = renderFooter?.(width) ?? [];
            return { editor, footer, above: prefs.timing === "strip" ? activity(width) : [], hits: egregore.appearanceHits ?? [] };
          },
          select: (selected, state) => { if (gen === generation) { egregore.appearancePreview = { selected, state }; refresh(); } },
          temporary: !egregore.prefs.enabled,
          reducedMotion: egregore.prefs.motion === "off",
        }, abort.signal, egregore.nativeCapabilities);
        if (gen !== generation || !selected) return;
        // Persist first. A failed write cancels the preview rather than pretending it was saved.
        await saveFooter(path, selected, openedSnapshot);
        if (gen !== generation) return;
        prefs = selected; committed = true;
        loadedSnapshot = egregoreSnapshot();
        context.ui.notify("Egregore saved for all Pi sessions. Other open sessions adopt it after /reload.", "info");
      } catch (error) { context.ui.notify(`Egregore settings were not saved: ${String(error)}`, "error"); }
      finally {
        if (pickerAbort === abort) { pickerAbort = undefined; pickerBaseline = undefined; }
        native?.dispose();
        pickerOpen = false; egregore.footerPickerOpen = false; egregore.appearancePreview = undefined; egregore.appearanceHits = undefined;
        if (gen === generation) { if (!committed) prefs = original; mountActivity(); pollGit(); wake(); }
      }
    },
  });
}
