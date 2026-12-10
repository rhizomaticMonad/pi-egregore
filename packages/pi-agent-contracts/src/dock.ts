import { wrapTextWithAnsi, truncateToWidth } from "@earendil-works/pi-tui";

/** Egregore-owned, data-only UI bridge. Neither extension imports the other's implementation.
 * The established pi-home:dock:v1 wire IDs remain stable for independently loaded providers;
 * Home is no longer an extension owner or entry point.
 */
export const DOCK = {
  probe: "pi-home:dock:v1:probe", host: "pi-home:dock:v1:host",
  update: "pi-home:dock:v1:update", ack: "pi-home:dock:v1:ack",
} as const;
export type Tone = "text" | "muted" | "accent" | "success" | "warning" | "error";
/** `kind` lets a host keep what matters when space is short: a question or the active
 * task survives; a phase header or finished work goes first. Optional and additive. */
/** `ref` names the provider's own item (a question id) so a host can open it on click. */
export interface DockRow { text: string; tone?: Tone; kind?: "question" | "task" | "header"; ref?: string }
export type DockColors = Record<Tone | "base" | "panel", string>;
export interface DockHost { version: 1; sessionId: string; available: boolean; colors?: DockColors }
export interface DockSnapshot {
  version: 1; sessionId: string; id: string; title: string; rows: DockRow[]; hint?: string;
  summary?: string; more?: number; overview?: TaskOverview;
  /** Optional presentation family: `"checklist"` opts into the shared checklist dock frame. */
  kind?: "checklist" | "panel";
}
export interface TaskOverview {
  revision: string; planId?: string; total: number; done: number; blocked: number; cancelled: number;
  activeId?: string; /** A provider's own active item id, for non-Tasks checklists (e.g. a plan step). */
  activeRef?: string; activeTitle?: string; questions?: { blocking: number; deferred: number };
}
export interface DockAck { version: 1; sessionId: string; id: string; mounted: boolean }
/** A snapshot carries a provider's whole open list, not one screenful: the host decides what
 * fits. This bound only stops an unbounded payload, so it must clear the largest list a
 * provider can legitimately produce. For Tasks that is its 100-task plan limit, one phase
 * header per task (a phase may hold a single task), and the two question rows that lead the
 * list. Raise the producer's own limit before this one, or a real plan is silently refused. */
export const MAX_DOCK_ROWS = 202;
export function validOverview(v: TaskOverview): boolean {
  return !!v && typeof v === "object" && typeof v.revision === "string" && v.revision.length <= 200 &&
    (v.planId === undefined || typeof v.planId === "string" && /^p[1-9]\d*$/.test(v.planId)) &&
    [v.total, v.done, v.blocked, v.cancelled].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 10000) &&
    v.done + v.blocked + v.cancelled <= v.total && (v.activeId === undefined || typeof v.activeId === "string" && /^t[1-9]\d*$/.test(v.activeId)) &&
    (v.activeRef === undefined || typeof v.activeRef === "string" && /^[\w:-]{1,80}$/.test(v.activeRef)) &&
    (v.activeTitle === undefined || typeof v.activeTitle === "string" && v.activeTitle.length >= 1 && v.activeTitle.length <= 200) &&
    (v.questions === undefined || !!v.questions && [v.questions.blocking, v.questions.deferred].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 100));
}
export function cleanText(text: string): string {
  return text.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))/g, "")
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ");
}
export function isSnapshot(value: unknown): value is DockSnapshot {
  if (!value || typeof value !== "object") return false;
  const v = value as DockSnapshot;
  return v.version === 1 && typeof v.sessionId === "string" && typeof v.id === "string" && /^[\w:-]{1,80}$/.test(v.id) &&
    typeof v.title === "string" && v.title.length <= 400 && (v.hint === undefined || typeof v.hint === "string" && v.hint.length <= 200) &&
    (v.summary === undefined || typeof v.summary === "string" && v.summary.length <= 100) &&
    (v.overview === undefined || validOverview(v.overview)) &&
    (v.kind === undefined || v.kind === "checklist" || v.kind === "panel") &&
    (v.more === undefined || Number.isSafeInteger(v.more) && v.more >= 0 && v.more <= 10000) &&
    Array.isArray(v.rows) && v.rows.length <= MAX_DOCK_ROWS && v.rows.every((r) => r && typeof r.text === "string" && r.text.length <= 600 &&
      (r.tone === undefined || ["text", "muted", "accent", "success", "warning", "error"].includes(r.tone)) &&
      (r.kind === undefined || ["question", "task", "header"].includes(r.kind)) &&
      (r.ref === undefined || typeof r.ref === "string" && /^[\w:-]{1,80}$/.test(r.ref)));
}
const RANK: Record<string, number> = { accent: 1, warning: 2, error: 2, text: 3, success: 4, muted: 4 };
/** What a host spends scarce room on: questions, then the active task, blocked work, open work,
 * finished work, and last the phase headers, which say nothing on their own. One order, so two
 * hosts never disagree about what a short dock is for. */
const attentionRank = (row: DockRow) => row.kind === "question" ? 0 : row.kind === "header" ? 5 : RANK[row.tone ?? "text"] ?? 3;
/** Keep the `count` most important rows in their original order: questions, then the active
 * task, blocked, open, and finished work; headers stay only beside a kept task. Returns the
 * kept rows and how many dropped rows were work (headers are not counted). */
export function prioritizeDock(rows: DockRow[], count: number): { rows: DockRow[]; hidden: number } {
  if (rows.length <= count) return { rows, hidden: 0 };
  const rank = attentionRank;
  const keep = new Set(rows.map((row, i) => ({ row, i })).sort((a, b) => rank(a.row) - rank(b.row) || a.i - b.i).slice(0, Math.max(0, count)).map(x => x.i));
  // A header with none of its tasks kept is noise; give its place back.
  for (const i of [...keep]) if (rows[i].kind === "header") {
    let j = i + 1, kept = false;
    for (; j < rows.length && rows[j].kind !== "header"; j++) if (keep.has(j)) kept = true;
    if (!kept) keep.delete(i);
  }
  const kept = rows.filter((_, i) => keep.has(i));
  return { rows: kept, hidden: rows.filter((row, i) => !keep.has(i) && row.kind !== "header").length };
}
/** Reserve an explicit overflow row only when the list does not fit. */
export function fitDock(snapshot: DockSnapshot, maxRows: number): DockRow[] {
  const total = snapshot.rows.length + (snapshot.more ?? 0);
  const count = total <= maxRows ? snapshot.rows.length : Math.max(0, maxRows - 1);
  const picked = prioritizeDock(snapshot.rows, count);
  const rows = [...picked.rows];
  const hidden = picked.hidden + (snapshot.more ?? 0);
  if (hidden && maxRows > 0) rows.push({ text: `+ ${hidden} more${snapshot.hint ? " · " + cleanText(snapshot.hint) : ""}`, tone: "muted" });
  return rows;
}
/** A row takes the lines its own words need, or no row at all: the list yields to the budget, so a
 * narrow pane shows fewer tasks instead of shorter ones. The answer to "this list is taller than
 * the room" is a count of what is missing, not half a task. Questions and the active row claim
 * their lines first (`attentionRank`), so the work in progress survives the shortest pane; the one
 * row bigger than the whole dock still reports itself, marked, rather than vanishing. Survivors
 * keep their source order and hang continuations under the first line. `hidden` counts dropped
 * rows that were work, the same way `prioritizeDock` does. */
export function wrapDockRows(rows: DockRow[], width: number, maxRows: number): { rows: DockRow[]; hidden: number } {
  // A pane too narrow for a hanging indent drops it rather than pushing a line past the edge.
  const indent = width > 3 ? "  " : "";
  const wrapped = rows.map(row => wrapTextWithAnsi(cleanText(row.text), Math.max(1, width - indent.length)));
  const order = rows.map((row, i) => ({ i, rank: attentionRank(row) })).sort((a, b) => a.rank - b.rank || a.i - b.i);
  const kept = new Map<number, number>(); // row index → lines kept
  let used = 0;
  for (const { i, rank } of order) {
    const lines = wrapped[i].length;
    if (used + lines <= maxRows) { kept.set(i, lines); used += lines; continue; }
    // The anchor — a question or the active task — is never dropped for room it can partly use:
    // a dock with no active row is worse than one whose one row is long enough to need the cut.
    if (rank <= 1 && maxRows > used) { kept.set(i, maxRows - used); used = maxRows; }
  }
  // Drop orphan phase headers whose work rows did not fit into the budget.
  for (const i of [...kept.keys()]) {
    if (rows[i].kind !== "header") continue;
    let hasTask = false;
    for (let j = i + 1; j < rows.length && rows[j].kind !== "header"; j++) {
      if (kept.has(j)) { hasTask = true; break; }
    }
    if (!hasTask) kept.delete(i);
  }
  const cut = (line: number, count: number, lines: number) => line === count - 1 && count < lines && indent ? " …" : "";
  return {
    rows: rows.flatMap((row, i) => {
      const lines = wrapped[i], count = kept.get(i) ?? 0;
      return lines.slice(0, count).map((text, line) => {
        const lead = line ? indent : "", shown = lead + text;
        // A cut is worth saying out loud, but the marker costs cells the row must give back.
        return { ...row, text: cut(line, count, lines.length) ? truncateToWidth(shown, Math.max(0, width - 2), "") + " …" : shown };
      });
    }),
    hidden: rows.filter((row, i) => !kept.has(i) && row.kind !== "header").length,
  };
}
/** Physical-line budget shared by native and Egregore hosts: whole rows in order, the active text
 * first in line, and one `+ N more` row — taking the last line only when something is missing. */
export function layoutDock(snapshot: DockSnapshot, width: number, maxRows: number): DockRow[] {
  if (width <= 0 || maxRows <= 0) return [];
  // Rows past the budget, and the snapshot's own count of unlisted work, become one "+ N more" row.
  let laid = wrapDockRows(snapshot.rows, width, maxRows);
  const missing = () => laid.hidden + (snapshot.more ?? 0);
  if (missing() && maxRows > 1) laid = wrapDockRows(snapshot.rows, width, maxRows - 1);
  const rows = [...laid.rows];
  if (missing() && (maxRows > 1 || rows.length === 0)) {
    rows.push({ text: truncateToWidth(`+ ${missing()} more${snapshot.hint ? " · " + cleanText(snapshot.hint) : ""}`, width, "…"), tone: "muted" });
  }
  return rows;
}
export function isHost(value: unknown): value is DockHost {
  if (!value || typeof value !== "object") return false;
  const v = value as DockHost;
  return v.version === 1 && typeof v.sessionId === "string" && typeof v.available === "boolean" &&
    (v.colors === undefined || !!v.colors && ["text", "muted", "accent", "success", "warning", "error", "base", "panel"].every(
      (k) => /^#[0-9a-f]{6}$/i.test(v.colors![k as keyof DockColors] ?? "")));
}
