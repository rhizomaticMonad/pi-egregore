import { askChoice, askConfirm, askText } from "../../lib/dialogs.ts";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import { getAgentDir, type ExtensionAPI, type ExtensionContext, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { wrapTextWithAnsi, type TUI } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { DOCK, isHost, cleanText, layoutDock, type DockAck, type DockColors, type DockSnapshot } from "pi-agent-contracts/dock";
import { taskDockBudget, taskFrame, taskFrameColor } from "../../lib/task-frame.ts";
import { toolRows, placeWidth, railRows } from "../../lib/frame.ts";
import { taskCardRows, taskFailureRows, taskResultCard, taskResultRows, type TaskCardDetails } from "./transcript.ts";
import { ENTRY, STATUSES, progressText, taskOverview, openTaskList, changeFromParams, type Plan, type Change, type Mutation } from "./state.ts";
import { questionAttentionSummary } from "./typography.ts";
import { BOOK_ENTRY, COMPLETION_MS, emptyBook, migratePlan, restoreBook, mutateBook, selectedPlan, resultPlan, planInfo, bookContext, isPlanClosed,
  type PlanBook, type BookMutation } from "./book.ts";
import { TaskPanel, TASK_PANEL_MOUNT, type PanelResult, type PanelNavigation } from "./panel.ts";

import { POSTED, isQuestionSnapshot, unresolved, type QuestionSnapshot } from "pi-agent-contracts/posted";
import { attentionDockRows } from "./attention-dock.ts";

const TOOL = "tasks", WIDGET = "pi-tasks:fallback", MEMORY = "pi-tasks:context-v1";
const NewItem = Type.Object({ title: Type.String({ maxLength: 200 }), phase: Type.Optional(Type.String({ maxLength: 80, description: "Stage name; use it when the plan has more than one stage." })),
  doneWhen: Type.Optional(Type.String({ maxLength: 400 })), dependsOn: Type.Optional(Type.Array(Type.String(), { maxItems: 20 })) });
const ChangeFields = { status: Type.Optional(StringEnum(STATUSES)),
  phase: Type.Optional(Type.String({ maxLength: 80 })), doneWhen: Type.Optional(Type.String({ maxLength: 400 })),
  dependsOn: Type.Optional(Type.Array(Type.String(), { maxItems: 20 })),
  reason: Type.Optional(Type.String({ maxLength: 800, description: "Why the task is blocked. Required for blocked." })),
  note: Type.Optional(Type.String({ maxLength: 1200 })), evidence: Type.Optional(Type.String({ maxLength: 1200 })) };
const Changes = Type.Object({ title: Type.Optional(Type.String({ maxLength: 200 })), ...ChangeFields,
  blockerOwner: Type.Optional(StringEnum(["user", "agent", "external"] as const)), unblockWhen: Type.Optional(Type.String({ maxLength: 800 })) });
const Params = Type.Object({
  op: StringEnum(["plans", "create", "select", "rename", "archive", "list", "add", "update"] as const),
  planId: Type.Optional(Type.String({ description: "Plan ID (p1, p2…). list can read history without selecting it; task writes target the current plan." })),
  title: Type.Optional(Type.String({ maxLength: 120, description: "Goal-level name required for create or rename; on update it renames the task." })),
  offset: Type.Optional(Type.Integer({ minimum: 0, description: "List/history page offset; default 0." })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "List/history page size; default 20." })),
  items: Type.Optional(Type.Array(NewItem, { maxItems: 100 })),
  id: Type.Optional(Type.String({ description: "Task ID within the selected plan, for update." })),
  // An update's fields work flat, exactly where a caller naturally puts them. `changes` keeps
  // the same fields grouped, and also takes that group as JSON text or a bare status name.
  ...ChangeFields,
  changes: Type.Optional(Type.Union([Changes, Type.String({ maxLength: 4000, description: "The change object as JSON text, or a status name." })],
    { description: "The change, grouped. The same fields work flat beside id." })),
});

export default function tasks(pi: ExtensionAPI) {
  let ctx: ExtensionContext | undefined;
  let enabled = true, hidden = false, mounted = false, running = false;
  let colors: DockColors | undefined;
  let book = emptyBook(), fault: string | undefined;
  let panelTui: TUI | undefined;
  let questions: QuestionSnapshot | undefined;
  const questionRecords = () => questions?.available ? questions.questions : [];
  const catalogue = () => { if (ctx) pi.events.emit(POSTED.catalogue, { version: 1, sessionId: sessionId(), available: enabled && !fault, attentionHosted: enabled && !hidden && !fault && ctx.mode === 'tui', plans: book.plans.filter(p => p.archivedAt === null).map(p => ({ id: p.id, title: p.title, taskIds: p.state.tasks.map(t => t.id), tasks: p.state.tasks.map(t => ({ id: t.id, title: t.title })) })) }); };
  let completionTimer: ReturnType<typeof setTimeout> | undefined;
  let saves = Promise.resolve();
  const preferencesPath = join(getAgentDir(), "pi-tasks.json");
  const sessionId = () => ctx?.sessionManager.getSessionId();
  const stopCompletionTimer = () => { if (completionTimer) clearTimeout(completionTimer); completionTimer = undefined; };
  const snapshot = (): DockSnapshot => {
    const p = selectedPlan(book);
    const s: DockSnapshot = { version: 1, sessionId: sessionId() ?? "", id: "pi-tasks", title: p?.title ?? "Plans", rows: [], hint: "" };
    if (!enabled) return s;
    if (fault) { s.rows = [{ text: "Plan history couldn't be read · /tasks clear to reset", tone: "error" }]; return s; }
    if (!p) return s;
    s.overview = { ...taskOverview(p.state), planId: p.id };
    const openQuestions = questionRecords().filter(unresolved);
    const blocking = openQuestions.filter(q => q.urgency === "blocking").length;
    if (openQuestions.length) s.overview.questions = { blocking, deferred: openQuestions.length - blocking };
    if (hidden) return s; // Facts stay available to the composer hint; the dock itself stays hidden.
    const count = progressText(p.state);
    const attention = questionAttentionSummary(openQuestions);
    s.summary = attention && p.state.tasks.length ? `${attention} · ${count}` : attention || count;
    if (p.closedAt !== null) {
      if (Date.now() >= p.closedAt && Date.now() - p.closedAt < COMPLETION_MS) s.rows = [{ text: `${p.state.tasks.some((t) => t.status === "done") ? "✓" : "–"} Plan finished · ${count} · saved in /tasks`, tone: "muted" }];
      return s;
    }
    const dock = attentionDockRows(p.state, running, openQuestions, p.id);
    s.rows = dock.rows; s.more = dock.more; s.hint = dock.hint;
    return s;
  };
  function fallback() {
    if (ctx?.mode !== "tui") return;
    const s = snapshot();
    if (!enabled || mounted || !s.rows.length) { ctx.ui.setWidget(WIDGET, undefined); return; }
    ctx.ui.setWidget(WIDGET, (tui) => ({ invalidate() {}, render(width) {
      if (!ctx || !enabled || mounted || width <= 0) return [];
      // Draw inside the place: the rightmost column stays free for the host's scrollbar.
      const box = width;
      width = placeWidth(width);
      const th = ctx.ui.theme, current = snapshot();
      if (!current.rows.length) return [];
      // The checklist keeps one modest height on every pane, so the work stays visible while
      // the transcript keeps the rest. The host and this fallback share the same budget.
      const budget = taskDockBudget(current.rows.length, tui.terminal.rows);
      const content = layoutDock(current, Math.max(1, width - 4), budget).map(r => {
        const text = cleanText(r.text);
        // A finished task reads struck through, like a checklist.
        return r.kind === "task" && text.startsWith("✓ ") ? th.fg(r.tone ?? "text", "✓ " + th.style(text.slice(2), { strikethrough: true })) : th.fg(r.tone ?? "text", text);
      });
      return railRows(taskFrame(th, width, content, cleanText(current.title), current.summary ?? "", current.hint ?? "", "heavy", 1), box);
    } }), { placement: "aboveEditor" });
  }
  function publish() {
    stopCompletionTimer();
    if (!ctx) return;
    catalogue(); pi.events.emit(DOCK.update, snapshot());
    fallback(); panelTui?.requestRender();
    const p = selectedPlan(book);
    const remaining = p?.closedAt != null && Date.now() >= p.closedAt ? p.closedAt + COMPLETION_MS - Date.now() : 0;
    // One bounded UI-only expiry; never an agent continuation or a history mutation.
    if (enabled && !hidden && !fault && ctx.mode === "tui" && remaining > 0) {
      completionTimer = setTimeout(publish, remaining + 5); completionTimer.unref();
    }
  }
  /** The session is named for the work, not asked about before the work exists. Only a
   * name we still own is updated: empty, or the title of a plan in this session. A name
   * set with /name is never overwritten. */
  function syncSessionName(previous: PlanBook, next: PlanBook, force = false) {
    const before = selectedPlan(previous), after = selectedPlan(next);
    if (!after || (!force && before && before.id === after.id && before.title === after.title)) return;
    const current = pi.getSessionName()?.trim();
    const ours = !current || [previous, next].some((b) => b.plans.some((p) => p.title === current));
    if (ours && current !== after.title) pi.setSessionName(after.title);
  }
  function commit(next: PlanBook) {
    const previous = book;
    pi.appendEntry(BOOK_ENTRY, structuredClone(next)); // Persist before publishing/returning success.
    book = next; fault = undefined; syncSessionName(previous, next); publish();
  }
  function restore(context: ExtensionContext, preserveActivity = false) {
    ctx = context; questions = undefined;
    if (!preserveActivity) { running = false; }
    let value: unknown, legacy = false;
    const previous = book;
    for (const entry of context.sessionManager.getBranch()) if (entry.type === "custom" && (entry.customType === ENTRY || entry.customType === BOOK_ENTRY)) {
      value = entry.data; legacy = entry.customType === ENTRY;
    }
    try { book = value === undefined ? emptyBook() : legacy ? migratePlan(value) : restoreBook(value); fault = undefined; }
    catch (error) { book = emptyBook(); fault = String(error); context.ui.notify(`pi-tasks: ${fault}. History was not overwritten. /tasks clear can explicitly reset it.`, "warning"); }
    // A resumed session with no name but a plan still gets the plan's name.
    syncSessionName(previous, book, true);
    publish(); pi.events.emit(POSTED.probe, { version: 1, sessionId: sessionId() });
  }
  function registerTool() {
    pi.registerTool({
      name: TOOL, label: "Plan", renderShell: "self", parameters: Params, exposure: enabled ? "direct" : "hidden", executionMode: "sequential",
      description: "Keep a visible checklist for substantial work. create starts a named plan for the goal with pending items; title the plan at the goal's altitude and use phase for its stages. add appends (items, or one title); update names a task with id and passes its change flat — status, note, reason, title, phase, doneWhen, dependsOn, evidence — or grouped in changes. status is pending, active, blocked with a reason, done with a note, or cancelled. Keep one task active at a time. list and plans read. Skip trivial requests.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      async execute(_callId, params, signal, _onUpdate, context) {
        if (!enabled) throw new Error("Tasks are off. Only the user can enable them with /tasks on.");
        if (signal?.aborted) throw new Error("Task update cancelled.");
        if (!ctx || context.sessionManager.getSessionId() !== sessionId()) throw new Error("Task session changed; retry in the current session.");
        if (fault) throw new Error(`Task history is unreadable: ${fault}. Ask the user before resetting it.`);
        const read = params.op === "list" || params.op === "plans";
        const requestedPlanId = params.planId ?? book.selectedId;
        if (!read) {
          let action: BookMutation;
          if (params.op === "create") {
            if (!params.title) throw new Error("create requires a concise plan title.");
            action = { op: "create", title: params.title, items: params.items };
          } else if (params.op === "select" || params.op === "archive" || params.op === "rename") {
            const planId = params.planId ?? book.selectedId;
            if (!planId) throw new Error("Specify planId; use plans to browse history.");
            if (params.op === "rename") { if (!params.title) throw new Error("rename requires title."); action = { op: "rename", planId, title: params.title }; }
            else action = { op: params.op, planId };
          } else {
            let mutation: Mutation;
            if (params.op === "add") {
              const items = params.items?.length ? params.items : params.title ? [{ title: params.title }] : [];
              if (!items.length) throw new Error("add needs items, or a single title.");
              mutation = { op: "add", items };
            } else {
              // Refuse with the open work named, so the next call needs no extra read.
              if (!params.id) {
                const target = book.plans.find((saved) => saved.id === requestedPlanId) ?? selectedPlan(book);
                throw new Error(`update needs the task id. Open: ${openTaskList(target?.state)}.`);
              }
              mutation = { op: "update", id: params.id, changes: changeFromParams(params as unknown as Record<string, unknown>) };
            }
            action = { op: "task", planId: params.planId, mutation };
          }
          // A revision is no longer part of the schema; an older caller may still send one to assert a snapshot.
          commit(mutateBook(book, (params as { revision?: string }).revision, action, "agent"));
        }
        const offset = read ? params.offset ?? 0 : 0, limit = read ? params.limit ?? 20 : 20;
        const pageInfo = (size: number) => size > offset + limit ? { more: size - offset - limit, nextOffset: offset + limit } : {};
        if (params.op === "plans") {
          const plans = [...book.plans].reverse().slice(offset, offset + limit).map((p) => planInfo(p, book));
          const payload = { revision: book.revision, selectedId: book.selectedId, total: book.plans.length, plans, ...pageInfo(book.plans.length) };
          return { content: [{ type: "text", text: JSON.stringify(payload) }], details: { plans, plan: resultPlan(book) } };
        }
        const p = params.op === "create" ? selectedPlan(book) : requestedPlanId ? book.plans.find((p) => p.id === requestedPlanId) : selectedPlan(book);
        if (params.planId && !p) throw new Error(`Unknown plan ${params.planId}. Use plans.`);
        const plan = resultPlan(book, p);
        // The tasks this call added: `add` takes items or one title.
        const added = params.op === "add" ? params.items ?? (params.title ? [{ title: params.title }] : []) : params.op === "create" ? params.items ?? [] : [];
        const n = added.length;
        const changed = params.op === "list" ? plan.tasks : params.op === "update" ? plan.tasks.filter((t) => t.id === params.id)
          : params.op === "add" || params.op === "create" ? n ? plan.tasks.slice(-n) : [] : [];
        const page = changed.slice(offset, offset + limit).map((t) => ({ ...t,
          reason: t.reason.length > 400 ? t.reason.slice(0, 400) + "… (full text in /tasks)" : t.reason,
          note: t.note.length > 400 ? t.note.slice(0, 400) + "… (full text in /tasks)" : t.note,
          evidence: t.evidence.length > 400 ? t.evidence.slice(0, 400) + "… (full text in /tasks)" : t.evidence }));
        const payload = { revision: book.revision, selectedId: book.selectedId, planId: p?.id ?? null, title: p?.title ?? null, counts: progressText(plan), tasks: page,
          ...pageInfo(changed.length), ...((params.op === "add" || params.op === "create") ? { addedIds: changed.map((t) => t.id) } : {}) };
        return { content: [{ type: "text", text: JSON.stringify(payload) }], details: { plan, planId: p?.id, title: p?.title,
          ...((params.op === "add" || params.op === "create") ? { addedIds: changed.map((t) => t.id) } : {}) } };
      },
      renderCall(args, theme, context) {
        const labels: Record<string, string> = { plans: "Plans", list: "Read", create: "Plan", add: "Added", update: "Updating", select: "Switching", rename: "Renaming", archive: "Archiving" };
        const operation = labels[args.op ?? ""] ?? "Task operation";
        return { invalidate() {}, render(width: number) {
          // Pi retains the call component beside the result; only show it while pending.
          if (!context.isPartial) return [];
          const box = width;
          width = placeWidth(width);
          return railRows(toolRows({ theme, width, marker: "◌", markerColor: theme.colors.accent, railColor: taskFrameColor(theme),
            name: theme.fg("text", operation), detail: theme.fg("dim", "…") }), box);
        } };
      },
      renderResult(result, options, theme, context) {
        const details = result.details as TaskCardDetails | undefined;
        if (!details?.plan) {
          const message = result.content.filter(c => c.type === "text").map(c => c.text).join("\n");
          return { invalidate() {}, render(width: number) {
            const box = width;
            width = placeWidth(width);
            // The reason in the row; the host's whole report — findings and the arguments it
            // received — in the card, so expanding a refusal actually shows what went wrong.
            return railRows(taskFailureRows(message, options.expanded, theme, width), box);
          } };
        }
        return { invalidate() {}, render(width: number) {
          const box = width;
          width = placeWidth(width);
          // The card's rows are a pure function of what it is handed, so the wrapper keeps
          // the last paint and Pi's per-frame render costs nothing while nothing changed.
          return railRows(taskCardRows(details, context.args, options.expanded === true, theme, width), box);
        } };
      },
    });
  }
  registerTool(); // No timers, filesystem writes, or UI during factory loading.
  pi.events.on(POSTED.catalogueProbe, (request: any) => { if (request?.version === 1 && request.sessionId === sessionId()) catalogue(); });
  pi.events.on(POSTED.update, value => {
    if (!isQuestionSnapshot(value) || value.sessionId !== sessionId()) return;
    questions = value; publish();
  });
  pi.events.on(DOCK.host, (value) => {
    if (!isHost(value) || !ctx || value.sessionId !== sessionId()) return;
    mounted = false; colors = value.available ? value.colors : undefined;
    if (value.available) publish(); else fallback();
    panelTui?.requestRender();
  });
  pi.events.on(DOCK.ack, (value) => {
    const ack = value as DockAck | undefined;
    if (!ack || ack.version !== 1 || ack.id !== "pi-tasks" || ack.sessionId !== sessionId() || typeof ack.mounted !== "boolean") return;
    mounted = ack.mounted; fallback();
  });
  pi.on("session_start", async (_event, context) => {
    ctx = context; mounted = false; colors = undefined;
    try {
      const p = JSON.parse(await readFile(preferencesPath, "utf8"));
      if (typeof p.enabled !== "boolean") throw new Error("enabled must be boolean"); enabled = p.enabled;
      // The old fallback view preference is retired: a legacy `appearance` key is read without error and dropped on save.
      if (p.hidden !== undefined && typeof p.hidden !== "boolean") throw new Error("hidden must be boolean");
      hidden = p.hidden ?? false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") { enabled = false; context.ui.notify(`pi-tasks disabled: couldn't read ${preferencesPath}. ${String(error)}`, "warning"); }
    }
    registerTool(); restore(context); pi.events.emit(DOCK.probe, { version: 1, sessionId: sessionId() });
  });
  pi.on("session_tree", (_event, context) => restore(context));
  pi.on("session_compact", (_event, context) => restore(context, true));
  pi.on("agent_start", (_event, context) => { ctx = context; running = true; publish(); });
  pi.on("agent_settled", () => { running = false; publish(); });
  pi.on("context", (event) => {
    const messages = event.messages.filter((m) => !(m.role === "custom" && m.customType === MEMORY));
    if (!enabled || fault || !ctx) return { messages };
    return { messages: [...messages, { role: "custom" as const, customType: MEMORY, content: bookContext(book), display: false, timestamp: 0 }] };
  });
  pi.on("session_shutdown", () => {
    stopCompletionTimer();
    if (ctx) { const s = snapshot(); s.rows = []; pi.events.emit(DOCK.update, s); }
    if (ctx?.mode === "tui") ctx.ui.setWidget(WIDGET, undefined);
    if (ctx) pi.events.emit(POSTED.catalogue, { version: 1, sessionId: sessionId(), available: false, plans: [] });
    questions = undefined; ctx = undefined; mounted = false; colors = undefined; panelTui = undefined;
  });

  async function savePreferences(context: ExtensionContext) {
    const preferences = { enabled, hidden };
    saves = saves.then(async () => {
      const temp = preferencesPath + "." + randomUUID() + ".tmp";
      try {
        await mkdir(getAgentDir(), { recursive: true });
        await writeFile(temp, JSON.stringify(preferences, null, 2) + "\n", { mode: 0o600 }); await rename(temp, preferencesPath);
      } catch (error) { context.ui.notify(`Task state changed for this runtime, but couldn't save preference: ${String(error)}`, "warning"); }
      finally { await rm(temp, { force: true }).catch(() => {}); }
    });
    await saves;
  }
  async function setEnabled(value: boolean, context: ExtensionContext) {
    enabled = value; registerTool();
    if (!value) pi.setActiveTools(pi.getActiveTools().filter((name) => name !== TOOL));
    publish();
    await savePreferences(context);
    context.ui.notify(value ? "Tasks on · saved plan library restored · no automatic continuation." : "Tasks off · tool, reminders, and UI disabled. All saved plans preserved. Egregore unchanged.", "info");
  }
  async function userChange(context: ExtensionCommandContext, result: Exclude<PanelResult, undefined>, suppliedTitle?: string) {
    if (result === "off") return setEnabled(false, context);
    const revision = result.revision;
    if (revision !== book.revision) throw new Error("The plan changed while the panel was open; review it again.");
    if (result.op === "new") {
      if (fault) throw new Error("Unreadable history is preserved; /tasks clear can explicitly reset it.");
      const title = suppliedTitle ?? await askText(context, "Name the new plan", "");
      if (title?.trim()) commit(mutateBook(book, revision, { op: "create", title }, "user"));
      return;
    }
    if (result.op === "clear") {
      const confirm = fault ? "Reset the unreadable plan library?" : "Clear this plan's tasks?";
      if (await askConfirm(context, confirm, "Older session entries remain. The agent cannot recreate cleared work until you use /tasks new or /tasks add.")) {
        if (book.revision !== revision) throw new Error("The plan changed; review it again before clearing.");
        if (fault) { const next = emptyBook(); next.userCleared = true; commit(next); }
        else commit(mutateBook(book, revision, { op: "task", planId: result.planId, mutation: { op: "clear" } }, "user"));
      }
      return;
    }
    if (fault) throw new Error("Task history couldn't be restored; reset only with explicit approval.");
    const p = book.plans.find((p) => p.id === result.planId);
    if (!p) throw new Error("That plan is no longer available on this branch.");
    if (result.op === "select" || result.op === "restore") {
      commit(mutateBook(book, revision, { op: result.op, planId: p.id }, "user")); return;
    }
    if (result.op === "archive") {
      if (!isPlanClosed(p) && !(await askConfirm(context, `Archive ${p.title}?`, "Unfinished tasks will be paused in history. Nothing is deleted or executed; you can restore it later."))) return;
      commit(mutateBook(book, revision, { op: "archive", planId: p.id }, "user")); return;
    }
    if (result.op === "rename") {
      const title = suppliedTitle ?? await askText(context, "Plan name", p.title);
      if (title?.trim()) commit(mutateBook(book, revision, { op: "rename", planId: p.id, title }, "user")); return;
    }
    if (result.op === "add") {
      const title = suppliedTitle ?? await askText(context, "Add a task");
      if (title?.trim()) commit(mutateBook(book, revision, { op: "task", planId: p.id, mutation: { op: "add", items: [{ title }] } }, "user")); return;
    }
    const task = p.state.tasks.find((t) => t.id === result.id);
    if (!task) return;
    const options = ["Change status", "Rename", "Set phase", "Set done-when criterion", "Set dependencies", "Record outcome / evidence"];
    const action = await askChoice(context, `${task.id} · ${task.title}`, options);
    let changes: Change | undefined;
    if (action === options[0]) {
      const status = await askChoice(context, "Task status", [...STATUSES]); if (!status) return;
      changes = { status: status as Change["status"] };
      if (status === "blocked") {
        const reason = await askText(context, "What is it waiting for?", task.reason);
        if (!reason?.trim()) { context.ui.notify("Status unchanged — add a short reason to mark a task blocked.", "info"); return; }
        changes.reason = reason.trim();
      }
      if (status === "done") {
        const note = await askText(context, "What was completed or accepted?", task.note);
        if (!note?.trim()) { context.ui.notify("Status unchanged — add a short outcome note to mark a task done.", "info"); return; }
        changes.note = note.trim();
      }
    } else if (action === options[1]) { const title = await askText(context, "Task title", task.title); if (title !== undefined) changes = { title }; }
    else if (action === options[2]) { const phase = await askText(context, "Phase (blank removes it)", task.phase); if (phase !== undefined) changes = { phase }; }
    else if (action === options[3]) { const doneWhen = await askText(context, "Done when…", task.doneWhen); if (doneWhen !== undefined) changes = { doneWhen }; }
    else if (action === options[4]) {
      const value = await askText(context, "Dependency IDs, comma separated (blank clears)", task.dependsOn.join(", "));
      if (value !== undefined) changes = { dependsOn: value.split(/[\s,]+/).filter(Boolean) };
    } else if (action === options[5]) {
      const note = await askText(context, "Outcome note (your report, not an automatic verification)", task.note); if (note === undefined) return;
      const evidence = await askText(context, "Evidence reference: test result, artifact, or acceptance", task.evidence);
      if (evidence !== undefined) changes = { note, evidence };
    }
    if (changes) commit(mutateBook(book, revision, { op: "task", planId: p.id, mutation: { op: "update", id: task.id, changes } }, "user"));
  }
  pi.registerCommand("tasks", {
    // The panel's keys cover switching, renaming, archiving and clearing (press ? there).
    // use/archive/restore/rename/clear/hide/unhide/on/off still work when typed.
    description: "Open your plans. /tasks new <name> · add <task> · history",
    getArgumentCompletions: (prefix) => [
      { value: "new ", label: "new", description: "Start a named plan" },
      { value: "add ", label: "add", description: "Add a task to the current plan" },
      { value: "history", label: "history", description: "Browse earlier plans" },
      { value: "hide", label: "hide", description: "Hide the checklist dock" },
      { value: "unhide", label: "unhide", description: "Show the checklist dock" },
      { value: "rename ", label: "rename", description: "Rename the current plan" },
      { value: "archive", label: "archive", description: "Archive the current plan" },
      { value: "restore ", label: "restore", description: "Restore an archived plan" },
      { value: "use ", label: "use", description: "Switch to another plan" },
      { value: "clear", label: "clear", description: "Clear tasks in the current plan" },
      { value: "on", label: "on", description: "Enable Tasks" },
      { value: "off", label: "off", description: "Disable Tasks" },
    ].filter((item) => item.value.startsWith(prefix)),
    handler: async (args, context) => {
      ctx = context; const command = args.trim();
      try {
        if (command === "on" || command === "off") return await setEnabled(command === "on", context);
        if (command === "hide" || command === "unhide") {
          hidden = command === "hide";
          publish(); await savePreferences(context);
          context.ui.notify(hidden
            ? "Tasks dock hidden · tracking unchanged · /tasks opens the panel · /tasks unhide restores the dock."
            : enabled ? "Tasks dock visible when a plan is open. Tracking unchanged."
            : "Tasks dock visibility restored. Tasks remain off; /tasks on enables tracking.", "info");
          return;
        }
        if (!enabled) { context.ui.notify("Tasks are off. /tasks on restores all saved plans. Egregore is independent.", "info"); return; }
        if (command === "new" || command.startsWith("new ")) {
          if (!context.hasUI && command === "new") { context.ui.notify("Specify a name: /tasks new <name>", "info"); return; }
          await userChange(context, { op: "new", revision: book.revision }, command.slice(4).trim() || undefined); return;
        }
        if (command === "add" || command.startsWith("add ")) {
          if (fault) throw new Error("Task history couldn't be restored. /tasks clear can explicitly reset it.");
          // Bare "/tasks add" asks for the task, like "/tasks new" asks for a name.
          if (!context.hasUI && command === "add") { context.ui.notify("Specify a task: /tasks add <task>", "info"); return; }
          const title = command.slice(4).trim() || (await askText(context, "Add a task"))?.trim();
          if (!title) return;
          if (!selectedPlan(book)) {
            // Manual add explicitly unlocks a fresh plan without destroying earlier plans.
            // The task is the only title signal here; the user can rename the plan later.
            const planTitle = cleanText(title).slice(0, 120).trim() || "Session plan";
            commit(mutateBook(book, book.revision, { op: "create", title: planTitle, items: [{ title }] }, "user"));
          } else await userChange(context, { op: "add", planId: book.selectedId!, revision: book.revision }, title);
          return;
        }
        if (command.startsWith("use ") || command.startsWith("restore ") || command.startsWith("archive ") || command === "archive") {
          const [verb, id] = command.split(/\s+/);
          const planId = id || book.selectedId;
          if (!planId) throw new Error("Specify a plan ID from /tasks history.");
          const op = verb === "use" ? "select" : verb as "restore" | "archive";
          if (!context.hasUI && op === "archive" && !(book.plans.find((p) => p.id === planId)?.closedAt != null)) throw new Error("Archiving unfinished work requires confirmation in interactive or RPC mode.");
          await userChange(context, { op, planId, revision: book.revision }); return;
        }
        if (command.startsWith("rename ")) {
          if (!book.selectedId) throw new Error("Select a plan before renaming it.");
          await userChange(context, { op: "rename", planId: book.selectedId, revision: book.revision }, command.slice(7)); return;
        }
        if (command === "clear") {
          if (!context.hasUI) { context.ui.notify("/tasks clear requires confirmation in interactive or RPC mode.", "warning"); return; }
          if (!fault && !book.selectedId) { context.ui.notify("No current plan to clear. /tasks history shows saved plans.", "info"); return; }
          await userChange(context, { op: "clear", planId: book.selectedId ?? "", revision: book.revision }); return;
        }
        if (command && command !== "history") { context.ui.notify("Usage: /tasks [history|new <name>|use <id>|archive [id]|restore <id>|rename <name>|add <task>|clear|hide|unhide|on|off]", "info"); return; }
        if (fault) { context.ui.notify(`Task history unreadable: ${fault}. /tasks clear can reset it.`, "warning"); return; }
        if (context.mode !== "tui") { context.ui.notify(command === "history" ? JSON.stringify(book.plans.map((p) => planInfo(p, book))) : bookContext(book), "info"); return; }
        const nav: PanelNavigation = { history: command === "history" };
        // Ask's question takes the composer's place, which is under this panel: the browser
        // yields the screen while a question is open and returns focused when it closes.
        let panelHandle: { setHidden(hidden: boolean): void } | undefined;
        const releaseYield = pi.events.on(POSTED.interaction, (value: any) => {
          if (!value || value.version !== 1 || value.id !== "pi-ask:posted" || value.sessionId !== sessionId() || typeof value.active !== "boolean") return;
          panelHandle?.setHidden(value.active);
        });
        try {
        for (;;) {
          pi.events.emit(POSTED.interaction, { version: 1, sessionId: sessionId(), id: "pi-tasks:browser", active: true });
          let result: PanelResult;
          try { result = await context.ui.custom<PanelResult>((tui, theme, _kb, done) => {
            panelTui = tui;
            return new TaskPanel(tui, theme, () => book, () => colors, done, nav, () => running, {
              get available() { return !!questions?.available; }, get fault() { return questions?.fault; }, records: questionRecords,
              open(q) { pi.events.emit(POSTED.open, { version: 1, sessionId: sessionId(), id: q.id, revision: q.revision }); },
            });
          }, { ...TASK_PANEL_MOUNT, onHandle: (handle) => { panelHandle = handle; } });
          } finally { pi.events.emit(POSTED.interaction, { version: 1, sessionId: context.sessionManager.getSessionId(), id: "pi-tasks:browser", active: false }); }
          panelTui = undefined;
          if (!result) break;
          await userChange(context, result);
          if (result !== "off" && ["new", "select", "restore"].includes(result.op)) { nav.viewId = book.selectedId ?? undefined; nav.history = false; }
          if (!enabled) break;
        }
        } finally { releaseYield(); panelHandle = undefined; }
      } catch (error) { context.ui.notify(`Tasks: ${String(error)}`, "warning"); }
      finally { panelTui = undefined; }
    },
  });
}
