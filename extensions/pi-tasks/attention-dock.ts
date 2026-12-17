import { cleanText, type DockRow } from "pi-agent-contracts/dock";
import type { QuestionProjection } from "pi-agent-contracts/posted";
import type { Plan } from "./state.ts";
import { dockRows } from "./typography.ts";

/** Questions waiting on you lead, then the whole checklist in plan order. Answers already sent
 * are not shown. The host bounds the rows it has room for, so Tasks never pre-truncates the plan.
 */
export function attentionDockRows(plan: Plan, running: boolean, questions: QuestionProjection[], planId: string): { rows: DockRow[]; more: number; hint: string } {
  const waiting = questions.filter(q => q.state === "awaiting")
    .sort((a, b) => Number(b.urgency === "blocking") - Number(a.urgency === "blocking") || Number(b.planId === planId) - Number(a.planId === planId));
  // Rows carry the question id so the host can open the sheet on click; Alt+A opens it from the keyboard.
  // The dock's wrapDockRows rule owns the lines: a long question wraps whole or yields, never a silent mid-word cut.
  const asked: DockRow[] = waiting.slice(0, 2).map(q => ({ text: `? ${cleanText(q.question)}`, tone: q.urgency === "blocking" ? "warning" : "muted", kind: "question", ref: q.id }));
  const list = dockRows(plan, running);
  return { rows: [...asked, ...list.rows], more: Math.max(0, waiting.length - asked.length),
    hint: waiting.length ? `Alt+A answer${waiting.length > 1 ? ` ${waiting.length}` : ""}` : "" };
}
