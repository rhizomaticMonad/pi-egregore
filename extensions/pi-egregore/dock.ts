import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, type Component, type TUI } from "@earendil-works/pi-tui";
import { cleanText, layoutDock, type DockSnapshot } from "pi-agent-contracts/dock";
import { composerQuestion, QUESTION_TOOLS, type EgregoreState } from "./state.ts";
import { composerPadding, composerSurface } from "./composer-style.ts";
import { TaskPanel } from "./task-presentation.ts";
import { forgetCopyProjection, projectCopyRows, rememberCopyProjection, type CopyRegion } from "../../lib/copy.ts";
import { placeWidth, railRows, RAIL } from "../../lib/frame.ts";
import { taskDockBudget } from "../../lib/task-frame.ts";

/** Docks that draw the shared checklist frame. Tasks is the live checklist; Plan
 * Ledger is the spec checklist before approval. Both use the same presentation
 * and the same Tasks appearance settings. */
const CHECKLIST_DOCKS = new Set(["pi-tasks", "plan-ledger"]);

/** Composer's optional dock sits above the native editor; no art or idle animation. */
export function createDock(tui: TUI, ctx: () => ExtensionContext, state: EgregoreState,
  docks: Map<string, DockSnapshot>, focused: () => boolean, now: () => number = Date.now,
  openQuestion?: (id: string) => void): Component {
  state.taskPanel ??= new TaskPanel();
  let planPanel: TaskPanel | undefined;
  const panelFor = (id: string): TaskPanel => id === "pi-tasks" ? state.taskPanel! : (planPanel ??= new TaskPanel());
  let copyRevision = 0;
  /** Question id by rendered row; a click on that row opens the answer sheet. */
  let targets = new Map<number, string>();
  let pressed: string | undefined;
  const component: Component = {
    handleMouse(event) {
      const ref = targets.get(event.y);
      if (!openQuestion || event.button !== "left") return undefined;
      // Pi delivers release before the synthesized click, so the pressed row lives until the click or next press.
      if (event.type === "press") { pressed = ref; return ref ? { handled: true } : undefined; }
      if (event.type === "click") {
        const target = pressed; pressed = undefined;
        if (ref && ref === target) { openQuestion(ref); return { handled: true }; }
      }
      return undefined;
    },
    invalidate() {},
    render(width) {
      if (width <= 0) { forgetCopyProjection(component); return []; }
      // Draw inside the place: the rightmost column stays free for the host's scrollbar.
      // The projection stays keyed on the dock's own width so native selection finds it.
      const box = width;
      width = placeWidth(width);
      const theme = ctx().ui.theme, terminalRows = tui.terminal.rows;
      // Ask already assumes it owns rows-2 while a question waits, so any dock row here
      // is taken from the question. The dock yields whole rows until the question closes.
      const asking = composerQuestion(state);
      if (asking) {
        targets = new Map();
        forgetCopyProjection(component);
        return [];
      }
      // The checklist is never folded away by terminal size: it keeps one modest height on
      // every pane, so tasks stay visible while the transcript keeps the rest of the screen.
      const nowMs = now();
      const rows: string[] = [], regions: CopyRegion[] = [];
      // The projection is in the box's columns: railRows adds the left rail before
      // every placed row, so each region moves right by exactly that rail.
      const content = (start = 1, kind: "content" | "metadata" = "content") => {
        if (start < width) regions.push({ row: rows.length - 1, start: start + RAIL, end: width + RAIL, kind });
      };
      const providers = [...docks.values()].filter((dock) => dock.rows.length).slice(0, 6);
      targets = new Map();
      const isChecklist = (dock: DockSnapshot) => dock.kind === "checklist" || CHECKLIST_DOCKS.has(dock.id);
      for (const id of new Set([...CHECKLIST_DOCKS, ...providers.filter(isChecklist).map((dock) => dock.id)])) {
        panelFor(id).setVisible(providers.some((dock) => dock.id === id));
      }
      let remaining = Math.max(4, Math.min(9, Math.floor(terminalRows / 4)));
      for (let index = 0; index < providers.length; index++) {
        const dock = providers[index];
        if (isChecklist(dock)) {
          // Tasks bounds its own rows; the shared budget keeps one fixed, chat-favouring height
          // instead of letting the plan or the pane decide how much transcript survives.
          const budget = taskDockBudget(dock.rows.length, terminalRows);
          const offset = rows.length;
          const panel = panelFor(dock.id);
          const frame = panel.render(theme, width, dock, state, nowMs, focused(), budget);
          panel.refs.forEach((ref, y) => { if (ref) targets.set(offset + y, ref); });
          rows.push(...frame);
          // The shared task frame is unframed below its native width threshold.
          // Project those rows as content rather than dropping their first/last rows.
          if (width >= 16) {
            for (let row = 1; row < frame.length - 1; row++) regions.push({ row: row + offset, start: 2 + RAIL, end: width - 2 + RAIL });
          } else {
            for (let row = 0; row < frame.length; row++) regions.push({ row: row + offset, start: RAIL, end: width + RAIL });
          }
          remaining -= frame.length;
          continue;
        }
        if (remaining < 2) {
          rows.push(truncateToWidth(theme.fg("muted", `+ ${providers.length - index} more panels`), width));
          content(0, "metadata");
          break;
        }
        const items = layoutDock(dock, Math.max(1, width - 2), Math.min(7, remaining - 1));
        rows.push(truncateToWidth(theme.fg("muted", ` ${cleanText(dock.title)}${dock.summary ? " · " + cleanText(dock.summary) : ""}`), width));
        content(1, "metadata");
        for (const row of items) {
          if (row.kind === "question" && row.ref) targets.set(rows.length, row.ref);
          rows.push(truncateToWidth(theme.fg(row.tone ?? "text", " " + cleanText(row.text)), width));
          content();
        }
        remaining -= items.length + 1;
      }
      for (const line of state.activityRows?.(width) ?? []) { rows.push(line); content(0, "metadata"); }
      if (rows.length && composerPadding(width, terminalRows, state.layout?.density)) rows.push("");
      if (state.statusRows) for (const line of state.statusRows(width)) { rows.push(line); content(0, "metadata"); }
      const surfaced = railRows(rows.map((line) => composerSurface(theme, line, width)), box);
      return rememberCopyProjection(component, box, surfaced,
        projectCopyRows("pi-egregore:dock", box, surfaced, ++copyRevision, regions));
    },
  };
  return component;
}
