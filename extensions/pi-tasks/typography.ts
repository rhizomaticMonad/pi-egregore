/** Tasks-owned visual vocabulary shared by every surface. Nothing else defines glyphs or status words. */
import { cleanText, type DockRow, type Tone } from "pi-agent-contracts/dock";
import type { Plan, Status, Task } from "./state.ts";
import { unresolved, type QuestionProjection } from "pi-agent-contracts/posted";

export type StatusMark = { glyph: string; tone: Tone; label: string };
export const WORK_STATUS: Readonly<Record<Status, StatusMark>> = {
  active: { glyph: "◉", tone: "accent", label: "In progress" },
  blocked: { glyph: "!", tone: "warning", label: "Blocked" },
  pending: { glyph: "○", tone: "muted", label: "Not started" },
  done: { glyph: "✓", tone: "success", label: "Done" },
  cancelled: { glyph: "–", tone: "muted", label: "Dropped" },
};
/** A running agent distinguishes active work from a paused plan without inventing a new status. */
export function workWord(status: Status, running: boolean): string {
  return status === "active" ? running ? "Working" : "Paused" : WORK_STATUS[status].label;
}
export function planWord(state: string, current: boolean): string {
  return state === "archived" ? "Archived" : state === "completed" || state === "closed" ? "Finished" : current ? "Current" : "Open";
}
/** What a question means for you. Delivered answers are the agent's business, not yours. */
export function questionAttention(q: QuestionProjection): string {
  if (q.state === "submitted") return "Sending your answer";
  if (q.state !== "awaiting") return "Answered";
  return q.urgency === "blocking" ? "Waiting on you" : "When you're ready";
}
/** Why a task is not moving: a blocker reason or an unfinished prerequisite. */
export function waitingText(task: Task, plan: Plan): string {
  if (["done", "cancelled"].includes(task.status)) return "";
  const dependencies = task.dependsOn.map(id=>plan.tasks.find(t=>t.id===id)).filter(t=>t && t.status !== "done");
  const dependency = dependencies.length ? `after ${dependencies.map(t=>t!.title).join(", ")}` : "";
  if (task.status !== "blocked") return dependency;
  return [task.reason, task.unblockWhen ? `continues when ${task.unblockWhen}` : "", dependency].filter(Boolean).join(" · ");
}
/** "1 waiting on you" for the dock summary; answers already sent need no mention. */
export function questionAttentionSummary(records: QuestionProjection[]): string {
  const waiting = records.filter(q=>q.state === "awaiting").length;
  return waiting ? `${waiting} waiting on you` : "";
}
const CLOSED = new Set<Status>(["done", "cancelled"]);
/** One checklist row per task, in plan order. */
export function taskRow(t: Task, plan: Plan, running: boolean): DockRow {
  const mark = WORK_STATUS[t.status], title = cleanText(t.title), why = cleanText(waitingText(t, plan)).slice(0, 200);
  if (t.status === "active") return { text: `${mark.glyph} ${title}${running ? "" : " · paused"}`, tone: "accent", kind: "task" };
  if (t.status === "blocked") return { text: `${mark.glyph} ${title}${why ? ` · ${why}` : ""}`, tone: "warning", kind: "task" };
  if (t.status === "pending") return { text: `${mark.glyph} ${title}${why ? ` · ${why}` : ""}`, tone: why ? "muted" : "text", kind: "task" };
  return { text: `${mark.glyph} ${title}`, tone: "muted", kind: "task" };
}
/** Walking viewport around the work in progress: the task just finished, the active one,
 * what follows it, then any earlier unstarted tasks, up to `cap` after the lead. A short
 * dock therefore always shows the active task. Earlier finished work stays a count. */
/** Open work in plan order, one checklist row each, with a header where each phase begins.
 * Finished and dropped tasks are history: the summary already counts them, and the dock points at
 * what still moves. Tasks publishes the whole open list; the dock host decides what fits.
 */
export function dockRows(plan: Plan, running: boolean): { rows: DockRow[]; more: number } {
  const tasks = plan.tasks.filter(t => !CLOSED.has(t.status));
  // The plan's shape comes from all its tasks, not from the open ones. As work closes,
  // a phase header stays put instead of vanishing with the last task that moved it.
  const phases = [...new Set(plan.tasks.map(t => t.phase))];
  if (phases.length < 2) return { rows: tasks.map(t => taskRow(t, plan, running)), more: 0 };
  const rows: DockRow[] = [];
  for (const phase of phases) {
    const inPhase = plan.tasks.filter(t => t.phase === phase);
    const open = inPhase.filter(t => !CLOSED.has(t.status));
    const label = cleanText(phase || "Other");
    if (!open.length) {
      // A finished stage collapses to one line; its individual tasks stay history.
      rows.push({ text: `${inPhase.every(t => t.status === "done") ? "✓" : "–"} ${label}`, tone: "muted", kind: "header" });
      continue;
    }
    // A one-task stage needs no count; its task row already carries the state.
    const closed = inPhase.filter(t => CLOSED.has(t.status)).length;
    rows.push({ text: `${label}${inPhase.length > 1 ? ` · ${closed}/${inPhase.length}` : ""}`, tone: "muted", kind: "header" });
    for (const t of open) rows.push(taskRow(t, plan, running));
  }
  return { rows, more: 0 };
}
