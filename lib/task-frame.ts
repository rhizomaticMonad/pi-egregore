import type { Theme } from "@earendil-works/pi-coding-agent";
import { frameRows, type FrameWeight, fitLabel } from "./frame.ts";
import { type Color } from "@earendil-works/pi-tui";

/** Keep Tasks and assistant transcript frames on the active Pi accent. */
export function taskFrameColor(theme: Theme): Color { return theme.colors.accent; }

/** One checklist height for every terminal and every plan: a title rail, up to eight task rows
 * and a hint rail. It never grows with the transcript or the pane, so the work stays visible and
 * the conversation keeps the rest; a longer plan counts its remainder in `+ N more`, and `/tasks`
 * still lists every task. Both hosts share this so the dock cannot differ by who drew it. */
export const TASK_DOCK_ROWS = 10;
/** Rows the checklist may not take: the editor's three, the footer and a little breathing room. */
const CHAT_RESERVE_ROWS = 8;
/** Physical rows available to the checklist. It never depends on the plan's length or on how
 * much transcript is on screen beyond keeping a usable chat above it. */
export function taskDockBudget(rowCount: number, terminalRows: number): number {
  return Math.max(3, Math.min(rowCount + 3, TASK_DOCK_ROWS, terminalRows - CHAT_RESERVE_ROWS));
}

/** Light for transcript history; the live dock passes heavy because it is current work. */
export function taskFrame(theme: Theme, width: number, rows: string[], title = "Tasks", detail = "", hint = "", weight: FrameWeight = "light", inset = 0): string[] {
  const color = taskFrameColor(theme);
  if (width < 12) return rows.map(row => fitLabel(row, Math.max(0, width)));
  return frameRows({ theme, width, rows, color, weight, inset,
    corners: { topLeft: theme.style(` ${title} `, { fg: color }),
      topRight: detail ? theme.fg("muted", ` ${detail} `) : "",
      bottomRight: hint ? theme.fg("muted", ` ${hint} `) : "" } });
}
