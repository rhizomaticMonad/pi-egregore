import { ToolExecutionComponent, createEditToolDefinition, createReadToolDefinition, createWriteToolDefinition, createGrepToolDefinition, createFindToolDefinition, createLsToolDefinition, getLanguageFromPath, renderDiff, type Theme } from "@earendil-works/pi-coding-agent";
import { Text, parseColor, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { statusPreset, toolRows, type FrameStatus, fitLabel, placeWidth, railRows, RAIL } from "../../lib/frame.ts";
import { forgetCopyProjection, projectFrameCopy, projectRailCopy, rememberCopyProjection } from "./native/copy-projection.ts";
import { homedir } from "node:os";
import { composerRail, composerSurface, quietFrameLabel } from "./composer-style.ts";
import { clean } from "./footer-state.ts";
import { codeRows, compactLines, lineCount, parseStructured, renderStructured, safeText, structuredSummary } from "./output-preview.ts";
import { isWebTool, renderWebToolFrame } from "./web-tool-frames.ts";
import { compactToolStatus } from "./tool-status.ts";
import { matchedToolStatus, toolIdentity, type TranscriptAppearance } from "./transcript-presentation.ts";
import { nativeMessageFacts } from "./native-message-adapter.ts";
// Compare renderer identities, not just the tool name: custom self-rendering
// overrides named "edit" must still keep their own UI. Factory does not execute.
const nativeEdit = createEditToolDefinition("");
const nativeRenderers: Record<string, { renderCall?: unknown; renderResult?: unknown }> = {
  read: createReadToolDefinition(""), write: createWriteToolDefinition(""), edit: nativeEdit,
  // Shell renderer factories create closures per definition, so their function
  // identity is not stable. Self-rendering shell overrides always stay native.
  grep: createGrepToolDefinition(""), find: createFindToolDefinition(""), ls: createLsToolDefinition(""),
};
type VisualState = FrameStatus;
export function toolStateStyle(theme: Theme, state: VisualState, attention = false) {
  const { color, marker } = statusPreset({ state, appearance: theme.appearance, attention });
  // The preset's default palette is hex; Pi's theme.style expects a parsed Color.
  return { color: parseColor(color as string), marker };
}
/** Suite tools that draw their own collapsed rows with Frame's toolRows. Pi puts a
 * spacer above every self-drawn tool; dropping it lets these rows share the rail. */
const SUITE_ROWS = new Set(["tasks", "consult", "ask_questions", "ask_user_question", "question_queue"]);
const BUILTINS = new Set(["read", "edit", "write", "bash", "powershell", "grep", "find", "ls", "codemode"]);
/** Calls whose content is the reason to look: they draw open, always. Editing and
 * writing is the work itself, so a card that hid the diff behind a click made the
 * person click every turn to see what happened. */
const ALWAYS_OPEN = new Set(["edit", "write"]);
/** The counts grammar /diff draws on its change rows: added green, removed red,
 * and a side with nothing on it stays dim. */
function diffCounts(theme: Theme, additions: number, deletions: number): string {
  return (additions > 0 ? theme.fg("success", `+${additions}`) : theme.fg("dim", "+0"))
    + " " + (deletions > 0 ? theme.fg("error", `−${deletions}`) : theme.fg("dim", "−0"));
}
const countDiffLines = (diff: string) => ({
  additions: diff.split("\n").filter(line => /^\+(?!\+\+)/.test(line)).length,
  deletions: diff.split("\n").filter(line => /^-(?!--)/.test(line)).length,
});
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};
const str = (value: unknown): string => typeof value === "string" ? value : "";
const shortName = (name: string) => name.split(/[.:/]/).at(-1) ?? name;
const titleName = (name: string) => ({ read: "Read", edit: "Edit", write: "Write", bash: "Bash", powershell: "PowerShell", codemode: "Codemode", grep: "Grep", find: "Find", ls: "List",
  web_search: "Search", fetch_content: "Fetch", get_search_content: "Stored" } as Record<string, string>)[name] ?? clean(name);
/** Quiet rail for settled calls; status color only when something needs a look. */
export function toolRailColor(theme: Theme, state: VisualState, attention = false): ReturnType<typeof parseColor> {
  if (state === "failed" || state === "cancelled" || attention || state === "running") return toolStateStyle(theme, state, attention).color;
  return parseColor(theme.appearance === "light" ? "#b9bec8" : "#3c4450");
}
/** A short structured-output summary ("JSON · 4 fields") for a row's detail, plus
 * the first diagnostic field (a warning or error the data reports) as a note. */
function structuredDetail(output: string, partial?: boolean): { detail: string; note?: string } | undefined {
  if (partial || !output) return undefined;
  const parsed = parseStructured(output);
  if (!parsed) return undefined;
  const [first, note] = structuredSummary(parsed);
  const detail = note ? first.split(" · ").slice(1).join(" · ") : first;
  return detail.length <= 32 ? { detail, note } : undefined;
}
/** Split "Name  target" from toolLocation into its two parts. */
export function splitLocation(location: string): { name: string; target: string } {
  const at = location.indexOf("  ");
  return at < 0 ? { name: location, target: "" } : { name: location.slice(0, at), target: location.slice(at + 2) };
}
function shortPath(path: string, cwd: string): string {
  if (cwd && path.startsWith(cwd.replace(/\/$/, "") + "/")) return clean(path.slice(cwd.replace(/\/$/, "").length + 1));
  return clean(path === homedir() ? "~" : path.startsWith(homedir() + "/") ? "~" + path.slice(homedir().length) : path);
}
export function toolLocation(name: string, args: unknown, cwd = "", limit = 90): string {
  const a = record(args), path = str(a.path) || str(a.file_path);
  let target = path ? shortPath(path, cwd) : clean(str(a.command) || str(a.query) || str(a.url) || str(a.pattern));
  if (shortName(name) === "read" && (typeof a.offset === "number" || typeof a.limit === "number")) {
    const start = typeof a.offset === "number" ? a.offset : 1;
    target += `:${start}${typeof a.limit === "number" ? "–" + (start + a.limit - 1) : ""}`;
  }
  return fitLabel(titleName(name) + (target ? "  " + target : ""), limit);
}

type Result = { content?: { type: string; text?: string }[]; details?: unknown; isError?: boolean };
type Meta = {
  toolName: string; toolCallId: string; args?: unknown; expanded?: boolean; executionStarted?: boolean;
  isPartial?: boolean; result?: Result; cwd?: string; hideComponent?: boolean;
  toolDefinition?: { renderShell?: string; renderCall?: unknown; renderResult?: unknown };
  callRendererComponent?: Component; resultRendererComponent?: Component;
};
// Pi 1.0 exports the component, but not metadata accessors. Keep all private reads
// here; unknown shapes and self-rendering tools retain their native UI.
//
// Why not `registerToolRenderer`? Expansion is not the obstacle: Pi wraps renderer
// components in a MouseRegion that calls `setExpanded` (`tool-execution.js`,
// `createResultRegion`). Composition is. `render()` prepends an empty row to any
// self-shell content and wraps default-shell renderers in a padded, tinted Box, so a
// resolver-drawn card measures 4 rows where this card measures 3 at width 64, and
// every card gains a blank row regardless of the user's density preference. Pi also
// adds `renderCall` and `renderResult` as sibling components, so one card would need
// a shared-state suppression flag. `tests/host-shapes.test.mjs` canaries the private
// reads instead; revisit if the card design ever becomes two components.
function info(node: ToolExecutionComponent): Meta | undefined {
  const value = node as unknown as Meta;
  return typeof value.toolName === "string" && typeof value.toolCallId === "string" ? value : undefined;
}
type Child = { id?: string; label: string; error?: string; durationMs?: number; cost?: number; state: "running" | "returned" | "failed" | "cancelled" | "observed" };
type Children = { calls: Child[]; omitted: number; version: number };
type Entry = { dispose: () => void; setRaw: (raw: boolean) => void };
const hasGraphics = (rows: string[]) => rows.some(row => /\x1b(?:_G|\]1337;File=|P)/.test(row));
const sourceText = safeText;
const SCRIPT_HEADER = /^Script (?:completed|failed)\nWall time ([\d.]+) seconds\nOutput:\n$/;
function outputText(result?: Result): string {
  return (result?.content ?? []).filter(c => c.type === "text").map(c => str(c.text)).join("\n");
}
function json(value: unknown): string { try { return JSON.stringify(value, null, 2) ?? ""; } catch { return "[Arguments unavailable]"; } }
function phase(meta: Meta): VisualState {
  if (!meta.result || meta.isPartial) return meta.executionStarted ? "running" : "preparing";
  const details = record(meta.result.details);
  if (details.cancelled === true || details.aborted === true) return "cancelled";
  return meta.result.isError ? "failed" : "returned";
}

/** One card per native tool identity. Rendering never executes or re-registers a
 * tool, changes its arguments/results, or moves transcript children. */
export class ActivityBlocks {
  private entries = new Map<ToolExecutionComponent, Entry>();
  /** Tool components that open or close a run of adjacent tool calls. */
  private runEdges = new WeakMap<ToolExecutionComponent, { first: boolean; last: boolean }>();
  /** When each call was first seen running, for a live elapsed time on its row. */
  private started = new Map<string, number>();
  private running(id: string, state: VisualState): string {
    if (state !== "running") { this.started.delete(id); return "running"; }
    const now = Date.now(), since = this.started.get(id) ?? (this.started.set(id, now), now), seconds = Math.floor((now - since) / 1000);
    if (this.started.size > 512) this.started.delete(this.started.keys().next().value!);
    return seconds < 2 ? "running" : seconds < 60 ? `running ${seconds}s` : `running ${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  }
  private nested = new Map<string, Children>();
  private rawMode = false;
  setOutputMode(raw: boolean): void {
    this.rawMode = raw;
    for (const entry of this.entries.values()) entry.setRaw(raw);
    this.repaint();
  }
  constructor(private theme: () => Theme, private repaint: () => void,
    private labels: () => "semantic" | "matched" = () => "semantic",
    private presentation: () => TranscriptAppearance | undefined = () => undefined,
    private density: () => "spaced" | "compact" = () => "spaced") {}
  record(name: string, args: unknown, parent?: string, id?: string): void {
    if (!parent) return;
    let children = this.nested.get(parent);
    if (!children) {
      if (this.nested.size >= 1024) this.nested.delete(this.nested.keys().next().value!);
      this.nested.set(parent, children = { calls: [], omitted: 0, version: 0 });
    }
    if (children.calls.length < 64) children.calls.push({ id, label: toolLocation(name, args, "", 240), state: "running" });
    else children.omitted++;
    children.version++;
  }
  finish(id: string, parent: string | undefined, error: boolean): void {
    const children = parent ? this.nested.get(parent) : undefined;
    const child = children?.calls.find(call => call.id === id);
    if (children && child) { child.state = error ? "failed" : "returned"; children.version++; }
  }
  clearHistory(): void { this.nested.clear(); }
  /** A blank row before and after a run of tool rows keeps them off message frames. */
  private spaced(node: ToolExecutionComponent, rows: string[], width: number): string[] {
    const edges = this.runEdges.get(node), blank = " ".repeat(Math.max(0, width));
    return [...(edges?.first ? [blank] : []), ...rows, ...(edges?.last ? [blank] : [])];
  }
  sync(root: Component): boolean {
    const found = new Set<ToolExecutionComponent>(), visited = new Set<Component>();
    const visit = (node: Component, depth: number) => {
      if (depth > 16 || visited.has(node)) return;
      visited.add(node);
      if (node instanceof ToolExecutionComponent) { if (info(node)) found.add(node); return; }
      const children = (node as Component & { children?: Component[] }).children;
      if (!Array.isArray(children)) return;
      const tool = (child?: Component) => child instanceof ToolExecutionComponent && !!info(child);
      // Only an assistant turn that draws no rows (tool calls only, or an empty
      // hidden-thinking turn) may sit inside a run. A visible thinking frame is a
      // message like any other: inferring silence from `firstVisible` pulled tool
      // rows against that frame and made spacing depend on whether the turn began
      // with text or thinking.
      const silent = (child?: Component) => { const facts = child && nativeMessageFacts(child); return facts?.kind === "assistant" && facts.drawsRows === false; };
      const neighbour = (i: number, step: number) => { let j = i + step; while (silent(children[j])) j += step; return children[j]; };
      children.forEach((child, i) => {
        if (tool(child)) this.runEdges.set(child as ToolExecutionComponent, { first: !tool(neighbour(i, -1)), last: !tool(neighbour(i, 1)) });
        visit(child, depth + 1);
      });
    };
    visit(root, 0);
    let changed = false;
    for (const [node, entry] of this.entries) if (!found.has(node)) { entry.dispose(); this.entries.delete(node); changed = true; }
    for (const node of found) if (!this.entries.has(node)) { this.adopt(node); changed = true; }
    return changed;
  }
  private adopt(node: ToolExecutionComponent): void {
    const original = { render: node.render, handleMouse: node.handleMouse, invalidate: node.invalidate };
    const own = { render: Object.hasOwn(node, "render"), handleMouse: Object.hasOwn(node, "handleMouse"), invalidate: Object.hasOwn(node, "invalidate") };
    let active = true, framedWidth = -1, expandable = false, raw = this.rawMode, rawRow = -1, rawLabelWidth = 0, webRows = 0, copyRevision = 0, openCard = false;
    let cache: { args: unknown; result: unknown; expanded: boolean; width: number; theme: Theme; version: number; state: string; labels: string; rows: string[]; painted: string[]; expandable: boolean; rawRow: number } | undefined;
    const render = (width: number): string[] => {
      // Draw inside the place: the rightmost column stays free for the host's scrollbar.
      // `box` stays the node's own width: framing thresholds and the copy projection key
      // on it, while drawing narrows by the rail.
      const box = width;
      width = placeWidth(width);
      framedWidth = -1; rawRow = -1; webRows = 0;
      const meta = info(node), definition = meta?.toolDefinition;
      /** Place a card's rows and publish their copyable cells. Building a projection
       * reads and measures every row's cells, so it belongs to a repaint: a card whose
       * rows did not change returns the rows it already published, projection intact.
       * Pi asks every child to render on every animated frame, so re-projecting here
       * made a still screen cost grow with the transcript (measured: one core). */
      const paint = (rows: string[], framed: boolean) => {
        const place = railRows(rows, box);
        return rememberCopyProjection(node, box, place, framed
          ? projectFrameCopy("pi-egregore:tool", box, place, ++copyRevision, { inset: 1, rail: RAIL })
          : projectRailCopy("pi-egregore:tool", box, place, ++copyRevision, RAIL));
      };
      const fallback = () => {
        // Native rows describe themselves: the card's projection no longer matches them.
        forgetCopyProjection(node);
        const rows = original.render.call(node, width);
        // Image protocols carry placement payloads; never append cells to those rows.
        return hasGraphics(rows) ? rows : railRows(rows, box);
      };
      const expected = meta ? nativeRenderers[meta.toolName] : undefined;
      const customBuiltIn = expected && ((definition?.renderCall && definition.renderCall !== expected.renderCall) || (definition?.renderResult && definition.renderResult !== expected.renderResult));
      const builtInRenderer = !!expected && definition?.renderCall === expected.renderCall && definition?.renderResult === expected.renderResult;
      if (active && meta && !customBuiltIn && isWebTool(meta.toolName) && !meta.expanded && box >= 24 && !meta.hideComponent
        && !meta.result?.content?.some(c => c.type !== "text")) {
        const theme = this.theme(), state = phase(meta), { name, target } = splitLocation(toolLocation(meta.toolName, meta.args, meta.cwd, 10000));
        const { color, marker } = toolStateStyle(theme, state);
        const results = record(meta.result?.details).results;
        const detail = state === "running" ? this.running(meta.toolCallId, state) : state === "failed" || state === "cancelled" ? state
          : Array.isArray(results) ? `${results.length} result${results.length === 1 ? "" : "s"}` : "";
        const error = state === "failed" ? compactLines(outputText(meta.result) || "No error text returned")[0] : "";
        const rows = toolRows({ theme, width, marker, markerColor: color, railColor: toolRailColor(theme, state), name: theme.fg("text", name),
          target: theme.fg("muted", target), detail: theme.style(detail, { fg: state === "returned" ? theme.colors.dim : color }),
          notes: error ? [theme.fg("error", sourceText(error))] : [] });
        const spaced = this.spaced(node, rows, width);
        framedWidth = width; expandable = !!meta.result; webRows = spaced.length;
        return paint(spaced, false);
      }
      if (active && meta && !customBuiltIn && isWebTool(meta.toolName)) {
        const native = fallback();
        const web = renderWebToolFrame(meta, this.theme(), width, native, this.labels(), this.presentation());
        if (web) { framedWidth = width; expandable = !!meta.result; webRows = web.length; return paint(web, true); }
        return native;
      }
      // A suite tool that declares renderShell "self" (tasks, consult, questions) already draws
      // its own place rail for the native host, so it is given the whole box and its rows are
      // returned untouched — collapsed and expanded alike. Narrowing and railing them here a
      // second time put the rail one column right of every other tool row in the run and cost
      // the card two columns of text; doing it only once the row was expanded made the card
      // jump a column and add a blank row under the click. Pi's one blank row above a
      // self-drawn tool goes with it: the run's own edge spacing is the rhythm every row follows.
      if (active && meta && SUITE_ROWS.has(meta.toolName) && definition?.renderShell === "self") {
        forgetCopyProjection(node);
        const drawn = original.render.call(node, box);
        return this.spaced(node, drawn[0] === "" ? drawn.slice(1) : drawn, box);
      }
      if (!active || !meta || customBuiltIn || box < 24 || meta.hideComponent || (definition?.renderShell === "self" && !builtInRenderer) ||
        SUITE_ROWS.has(meta.toolName) ||
        (!BUILTINS.has(meta.toolName) && (definition?.renderCall || definition?.renderResult)) ||
        meta.result?.content?.some(c => c.type !== "text")) return fallback();
      // Preserve non-text graphics supplied by another decorator too.
      const theme = this.theme(), children = this.nested.get(meta.toolCallId), state = phase(meta), pinned = ALWAYS_OPEN.has(meta.toolName);
      const expanded = pinned || meta.expanded === true;
      const version = children?.version ?? -1;
      const appearance = this.presentation(), labels = appearance?.tools.status ?? this.labels();
      const edges = this.runEdges.get(node);
      // A running row's key includes its elapsed second, so the clock advances on re-render.
      const clock = state === "running" ? this.running(meta.toolCallId, state) : (this.started.delete(meta.toolCallId), "");
      const styleKey = `${appearance?.tools.identity ?? "quiet"}:${labels}:${this.density()}:${edges?.first}:${edges?.last}:${clock}`;
      if (cache && cache.args === meta.args && cache.result === meta.result && cache.expanded === expanded && cache.width === width && cache.theme === theme && cache.version === version && cache.state === state && cache.labels === styleKey) {
        framedWidth = width; expandable = cache.expandable; rawRow = cache.rawRow;
        // These are the very rows this card published, with their projection, so nothing
        // between the two paints can have changed them: return them untouched.
        return cache.painted;
      }
      /** Store exactly what this paint returns, so the next unchanged frame costs nothing.
       * `body` is the card's own rows, which the click bounds measure. */
      const store = (painted: string[], body: string[], canExpand: boolean, hitRow: number) => {
        cache = { args: meta.args, result: meta.result, expanded, width, theme, version, state, labels: styleKey, rows: body, painted, expandable: canExpand, rawRow: hitRow };
        return painted;
      };
      // What the native card draws is a property of the card and its args, not of the frame:
      // asking it here keeps that question inside the paint instead of on every frame.
      const native = original.render.call(node, width);
      // A card the host draws nothing for, or one carrying image placement payloads, keeps
      // its native rows exactly; appending frame cells to a graphics payload would corrupt it.
      if (!native.length || hasGraphics(native)) { forgetCopyProjection(node); return store(native, native, !!meta.result, -1); }
      const a = record(meta.args), details = record(meta.result?.details), inner = width - 4;
      const error = state === "failed" || state === "cancelled";
      // Persisted Codemode summaries survive reload. Event-only summaries are a
      // bounded fallback and never pretend to contain child result bodies.
      const storedCalls: Child[] | undefined = meta.toolName === "codemode" && Array.isArray(details.calls) ? details.calls.map(value => {
        const call = record(value);
        let args: unknown;
        try { args = JSON.parse(str(call.args)); } catch { /* truncated metadata */ }
        const label = args ? toolLocation(str(call.name), args, meta.cwd, 10000) : clean(str(call.name) + " " + str(call.args));
        const statuses: Record<string, Child["state"]> = { ok: "returned", error: "failed", cancelled: "cancelled", running: "running" };
        return { label, state: statuses[str(call.status)] ?? "observed", error: str(call.error), durationMs: typeof call.durationMs === "number" ? call.durationMs : undefined, cost: typeof call.cost === "number" ? call.cost : undefined };
      }) : undefined;
      const childCalls = storedCalls ?? children?.calls;
      const failures = childCalls?.filter(call => call.state === "failed").length ?? 0;
      const stopped = childCalls?.filter(call => call.state === "cancelled").length ?? 0;
      const unfinished = state === "returned" ? childCalls?.filter(call => call.state === "running").length ?? 0 : 0;
      const attention = failures > 0 || stopped > 0 || unfinished > 0;
      // A finished card says nothing in its corner unless something inside it did not finish: the
      // marker already carries success, and "returned" on a successful call is the word the
      // vocabulary says not to print. A duration or the child trouble still has the corner.
      const statusLabel = expanded
        ? state === "returned"
          ? attention ? `${failures ? `${failures} child errors` : stopped ? `${stopped} child stopped` : `${unfinished} child pending`}` : ""
          : state
        : compactToolStatus(state, attention ? failures ? `${failures} child errors`
          : stopped ? `${stopped} child stopped` : `${unfinished} child pending` : "");
      const { color, marker: statusMarker } = toolStateStyle(theme, state, attention);
      const body: string[] = [];
      const textRows = (s: string, tone: "muted" | "toolOutput" | "warning" | "error" = "toolOutput") => new Text(theme.fg(tone, sourceText(s)), 0, 0).render(inner);
      const section = (label: string, rows: string[], extra = "") => {
        if (!rows.length) return;
        if (this.density() === "spaced" && body.length && body.at(-1) !== "") body.push("");
        if (label) body.push(theme.fg("dim", label) + (extra ? theme.fg("dim", " · ") + extra : ""));
        body.push(...rows);
      };
      const compact = (lines: string[], tone: "muted" | "toolOutput" | "warning" | "error" = "toolOutput") => {
        for (const line of lines.slice(0, Math.max(0, 2 - body.length))) body.push(theme.fg(tone, fitLabel(sourceText(line).replace(/\n/g, " ↵ "), inner)));
      };
      // Only the exact separate native Codemode wrapper is presentation metadata.
      // Never delete a matching-looking line embedded in user/script output.
      let parts = (meta.result?.content ?? []).filter(c => c.type === "text").map(c => str(c.text));
      const wrapper = meta.toolName === "codemode" && parts.length ? SCRIPT_HEADER.exec(parts[0]) : null;
      if (wrapper) parts = parts.slice(1);
      const output = parts.join("\n"), path = str(a.path) || str(a.file_path);
      const language = getLanguageFromPath(path);
      const duration = wrapper && Number.isFinite(Number(wrapper[1])) ? `${Number(wrapper[1]).toFixed(1)}s` : "";
      const headerStatus = width >= 68 && duration ? statusLabel ? `${statusLabel} · ${duration}` : duration : statusLabel;
      const location = toolLocation(meta.toolName, meta.args, meta.cwd, 10000);
      const title = fitLabel(location, Math.max(8, width - headerStatus.length - 12));
      const childSummary = childCalls?.length ? [
        `${childCalls.length + (!storedCalls ? children?.omitted ?? 0 : 0)} call${childCalls.length + (!storedCalls ? children?.omitted ?? 0 : 0) === 1 ? "" : "s"}`,
        failures ? `${failures} failed` : "", stopped ? `${stopped} cancelled` : "", unfinished ? `${unfinished} pending` : "",
      ].filter(Boolean).join(" · ") : "";
      const notices: string[] = [];
      if (record(details.truncation).truncated === true) notices.push("Output truncated");
      if (details.linesTruncated === true) notices.push("Long result lines truncated");
      for (const [key, label] of [["matchLimitReached", "Match"], ["resultLimitReached", "Result"], ["entryLimitReached", "Entry"]] as const) {
        if (typeof details[key] === "number") notices.push(`${label} limit reached: ${details[key]}`);
      }
      if (typeof details.fullOutputPath === "string") notices.push("Full output: " + details.fullOutputPath);
      if (typeof details.resolvedPath === "string" && details.resolvedPath !== path) notices.push("Resolved path: " + details.resolvedPath);
      const exitCode = details.exitCode ?? details.exit_code;
      if (typeof exitCode === "number" && (expanded || exitCode !== 0)) notices.push("Exit " + exitCode);
      if (!storedCalls && children?.omitted) notices.push(`${children.omitted} child summaries not retained`);
      if (!expanded) {
        const { name } = splitLocation(location), target = splitLocation(location).target;
        const exit = details.exitCode ?? details.exit_code;
        const structured = error ? undefined : structuredDetail(output, meta.isPartial);
        const lines = (n: number, unit = "line") => `${n} ${unit}${n === 1 ? "" : "s"}`;
        const detail = state === "preparing" ? "…" : state === "running" ? clock
          : state === "failed" && typeof exit === "number" && exit !== 0 ? `exit ${exit}` : state === "failed" || state === "cancelled" ? state
          : attention ? failures ? `${failures} failed` : stopped ? `${stopped} cancelled` : `${unfinished} pending`
          : typeof exit === "number" && exit !== 0 ? `exit ${exit}`
          : meta.toolName === "codemode" ? [childCalls?.length ? lines(childCalls.length, "call") : "", duration].filter(Boolean).join(" · ")
          : structured?.detail ?? (output ? lines(lineCount(output)) : "");
        const notes: string[] = [];
        if (error) {
          const structured = parseStructured(output);
          const first = (structured ? renderStructured(structured, theme, inner).map(clean).filter(line => line.trim()) : compactLines(output || "No error text returned"))[0];
          if (first && !/^\(no output\)$/i.test(first.trim())) notes.push(theme.fg(state === "cancelled" ? "warning" : "error", sourceText(first).replace(/\n/g, " ↵ ")));
        }
        if (structured?.note) notes.push(theme.fg("warning", sourceText(structured.note)));
        // Live output: the latest line while a call streams, so long runs show progress.
        if ((state === "running" || state === "preparing") && output.trim()) {
          const latest = compactLines(output, 1, true).at(-1);
          if (latest) notes.push(theme.fg("dim", sourceText(latest).replace(/\n/g, " ↵ ")));
        }
        for (const notice of notices) if (!/^Exit /.test(notice)) notes.push(theme.fg("warning", sourceText(notice)));
        // "Matched" tool identity colors the name like its status; "quiet" keeps it plain text.
        const identity = appearance?.tools.identity === "matched" ? theme.style(name, { fg: color, bold: true }) : theme.fg("text", name);
        const rows = toolRows({ theme, width, marker: statusMarker, markerColor: color, railColor: toolRailColor(theme, state, attention),
          name: identity, target: theme.fg("muted", sourceText(target).replace(/\r?\n/g, " ↵ ")),
          detail: theme.style(detail, { fg: state === "returned" && !attention && !(typeof exit === "number" && exit !== 0) ? theme.colors.dim : color }), notes });
        if (meta.toolName === "codemode" && childCalls?.length) {
          // Up to three child rows, problems and live work first, in execution order.
          const priority = childCalls.filter(call => ["failed", "cancelled", "running"].includes(call.state));
          const chosen = new Set([...new Set([...priority, ...childCalls])].slice(0, 3));
          for (const call of childCalls.filter(item => chosen.has(item))) {
            const style = toolStateStyle(theme, call.state), child = splitLocation(call.label);
            rows.push(...toolRows({ theme, width, indent: 2, marker: style.marker, markerColor: style.color, railColor: toolRailColor(theme, state, attention),
              name: theme.fg("text", child.name), nameWidth: 6, target: theme.fg("muted", sourceText(child.target).replace(/\r?\n/g, " ↵ ")),
              detail: call.state === "returned" ? "" : theme.style(call.state, { fg: style.color }), bold: false }));
          }
          const remaining = childCalls.length - chosen.size + (!storedCalls ? children?.omitted ?? 0 : 0);
          if (remaining) rows.push(...toolRows({ theme, width, indent: 4, railColor: toolRailColor(theme, state, attention), name: theme.fg("dim", `+${remaining} more`), bold: false }));
        }
        expandable = !!meta.result || Object.keys(a).length > 0 || !!childCalls?.length;
        framedWidth = width;
        const spaced = this.spaced(node, rows, width);
        return store(paint(spaced, false), spaced, expandable, -1);
      }
      if (expanded && raw) {
        section("Raw output", textRows(outputText(meta.result) || "(no text output)"));
        section("Raw arguments", textRows(json(a), "muted"));
        if (meta.result?.details !== undefined) section("Result details", textRows(json(meta.result.details), "muted"));
      } else {
        // Submitted source is inspectable before output, but is not an execution log.
        if (expanded && meta.toolName === "codemode" && typeof a.code === "string") {
          section("Script · submitted", codeRows(a.code, "javascript", theme, inner));
        }
        if (expanded && location !== title && !["bash", "powershell"].includes(meta.toolName)) section("", textRows(location, "muted"));
        if (childSummary) {
          if (!expanded) compact([childSummary], attention ? "warning" : "muted");
          else {
            const calls: string[] = [];
            for (const call of childCalls!) {
              const style = toolStateStyle(theme, call.state);
              const split = call.label.indexOf("  ");
              const name = split < 0 ? call.label : call.label.slice(0, split), target = split < 0 ? "" : call.label.slice(split + 2);
              const extra = [call.state === "returned" ? "" : call.state, call.durationMs === undefined ? "" : call.durationMs < 1000 ? `${Math.round(call.durationMs)}ms` : `${(call.durationMs / 1000).toFixed(1)}s`, call.cost === undefined ? "" : `$${call.cost.toPrecision(3)}`].filter(Boolean).join(" · ");
              const line = theme.style(style.marker, { fg: style.color }) + " " + theme.fg("toolTitle", name) + (target ? "  " + theme.fg("muted", target) : "") + (extra ? theme.fg("dim", " · " + extra) : "");
              calls.push(...new Text(line, 0, 0).render(inner));
              if (call.error) calls.push(...textRows("  " + call.error, "error"));
            }
            section("Recorded calls · " + childSummary, calls);
          }
        }
        if (!expanded) {
          const activeChild = childCalls?.find(call => call.state === "running");
          if (activeChild && (!output || meta.isPartial)) compact([activeChild.label + " · running"], "muted");
          const structured = !meta.isPartial ? parseStructured(output) : undefined;
          if (error) compact(structured ? renderStructured(structured, theme, inner).map(clean).filter(line => line.trim()).slice(0, 2) : compactLines(output || "No error text returned"), state === "cancelled" ? "warning" : "error");
          else if (meta.toolName === "read" && meta.result) compact([`${lineCount(output)} returned lines`], "muted");
          else if (structured) {
            const summary = structuredSummary(structured);
            compact(summary, summary.length > 1 ? "warning" : "muted");
          }
          else if (meta.toolName === "codemode" && parts.length > 1) compact([`${parts.length} output blocks`], "muted");
          else compact(compactLines(output, 2, ["bash", "powershell", "codemode"].includes(meta.toolName)));
          if (!body.length && !meta.result) compact(["Waiting for output…"], "muted");
          else if (!body.length && meta.result) compact(["No text output"], "muted");
          if (meta.toolName === "codemode" && childCalls?.length) {
            // Reserve up to three action rows, prioritizing problems and live work.
            // Keep execution order within the chosen subset; never infer from source.
            const priority = childCalls.filter(call => ["failed", "cancelled", "running"].includes(call.state));
            const chosen = new Set([...new Set([...priority, ...childCalls])].slice(0, 3));
            for (const call of childCalls.filter(call => chosen.has(call))) {
              const style = toolStateStyle(theme, call.state);
              const label = sourceText(call.label).replace(/\r?\n/g, " ↵ ");
              const suffix = ` · ${call.state}`;
              const targetWidth = Math.max(1, inner - visibleWidth(suffix) - 2);
              body.push(theme.style(style.marker, { fg: style.color }) + " "
                + theme.fg("muted", fitLabel(label, targetWidth)) + theme.fg("dim", suffix));
            }
            const remaining = childCalls.length - chosen.size;
            if (remaining) body.push(theme.fg("muted", fitLabel(`+${remaining} more recorded calls · expand to inspect`, inner)));
          }
        } else {
          if (meta.toolName === "edit" && !error && typeof details.diff === "string") {
            const counts = countDiffLines(details.diff);
            section("Diff", new Text(renderDiff(sourceText(details.diff), { filePath: path }), 0, 0).render(inner),
              diffCounts(theme, counts.additions, counts.deletions));
          }
          for (let i = 0; i < parts.length; i++) {
            if (!parts[i]) continue;
            const parsed = !meta.isPartial && (meta.toolName !== "read" || !language || language === "json") ? parseStructured(parts[i]) : undefined;
            const label = error ? state === "cancelled" ? "Stopped" : "Error" : parts.length > 1 ? `Result ${i + 1}` : "";
            section(label, parsed ? renderStructured(parsed, theme, inner) : meta.toolName === "read" && !error ? codeRows(parts[i], language, theme, inner) : textRows(parts[i], error ? "error" : "toolOutput"));
          }
          if (meta.result && !output && !childSummary) section("", textRows("No text output", "muted"));
          // Inputs are rendered by content kind, never as an escaped code string.
          const remaining = { ...a };
          if (["read", "write", "edit", "grep", "find", "ls"].includes(meta.toolName)) {
            delete remaining.path; delete remaining.file_path;
          }
          if (meta.toolName === "edit" && !error && typeof details.diff === "string") {
            delete remaining.edits; delete remaining.oldText; delete remaining.newText;
          }
          if (meta.toolName === "codemode" && typeof a.code === "string") {
            delete remaining.code;
          }
          if (["bash", "powershell"].includes(meta.toolName) && typeof a.command === "string") {
            section("Command", codeRows(a.command, meta.toolName === "bash" ? "bash" : "powershell", theme, inner)); delete remaining.command;
          }
          if (meta.toolName === "write" && typeof a.content === "string") {
            section("Input content", codeRows(a.content, language, theme, inner)); delete remaining.content;
          }
          if (Object.keys(remaining).length) {
            const parsed = parseStructured(json(remaining));
            section("Arguments", parsed ? renderStructured(parsed, theme, inner) : textRows(json(remaining), "muted"));
          }
        }
      }
      for (const notice of notices) body.push(...textRows(notice, "warning"));
      // A pinned card cannot be collapsed, so it offers no disclosure and its click
      // toggles nothing; the raw-payload row stays live either way.
      expandable = !pinned && (!!meta.result || Object.keys(a).length > 0 || !!childCalls?.length || expanded);
      openCard = expanded;
      if (expanded) {
        if (this.density() === "spaced" && body.length) body.push("");
        rawRow = body.length + 1;
        const label = raw ? "‹ Readable view" : "› Raw payload";
        rawLabelWidth = visibleWidth(label);
        body.push(theme.fg("accent", label));
      }
      const disclosure = expandable ? expanded ? "▾ " : "▸ " : "";
      // Status color belongs on the symbol/header, not every successful row/edge.
      const rail = error || attention ? color : parseColor(theme.appearance === "light" ? "#a6acb8" : "#46505a");
      const rows = [composerRail(theme, width, theme.style(` ${statusMarker} `, { fg: color, bold: true })
        + (appearance ? toolIdentity(theme, `${title} `, rail, appearance) : quietFrameLabel(theme, `${title} `, rail)),
        (appearance ? matchedToolStatus(appearance, error || attention) : labels === "matched" && !error && !attention)
          ? quietFrameLabel(theme, ` ${disclosure}${headerStatus} `, rail)
          : theme.style(` ${disclosure}${headerStatus} `, { fg: color, bold: true }), true, rail)];
      for (const line of body) rows.push(composerSurface(theme, theme.style("┃", { fg: rail }) + composerSurface(theme, " " + fitLabel(line, inner) + " ", width - 2) + theme.style("┃", { fg: rail }), width));
      rows.push(composerRail(theme, width, "", "", false, rail));
      framedWidth = width;
      // A card keeps the run's blank edges exactly like a one-row tool: an open Edit
      // beside a Bash row must not touch it. The leading blank is part of the drawn
      // rows, so the raw-payload hit row moves with it.
      const spaced = this.spaced(node, rows, width);
      if (rawRow >= 0 && this.runEdges.get(node)?.first) rawRow++;
      return store(paint(spaced, true), spaced, expandable, rawRow);
    };
    const handleMouse: ToolExecutionComponent["handleMouse"] = event => {
      // Both the row bounds and the click target come from the width actually painted.
      const painted = placeWidth(event.width);
      if (!active || framedWidth !== painted) return original.handleMouse.call(node, event);
      if (event.type === "click" && event.button === "left" && !event.shift && !event.alt && !event.ctrl &&
        openCard && event.y === rawRow && event.x >= 3 && event.x < 3 + rawLabelWidth) {
        raw = !raw; cache = undefined; this.repaint();
        return { handled: true, target: { component: node, originX: event.screenX - event.x, originY: event.screenY - event.y, width: event.width, height: event.height } };
      }
      if (expandable && event.type === "click" && event.button === "left" && !event.shift && !event.alt && !event.ctrl &&
        event.y >= 0 && event.y < (cache?.rows.length ?? webRows) && (event.y === 0 || !info(node)?.expanded)) {
        node.setExpanded(!info(node)?.expanded); cache = undefined; this.repaint();
        return { handled: true, target: { component: node, originX: event.screenX - event.x, originY: event.screenY - event.y, width: event.width, height: event.height } };
      }
      // Expanded text, modified clicks, drags and wheel events stay passive for selection/scrolling.
      return undefined;
    };
    const invalidate = () => { cache = undefined; original.invalidate.call(node); };
    node.render = render; node.handleMouse = handleMouse; node.invalidate = invalidate;
    this.entries.set(node, { setRaw: value => { raw = value; cache = undefined; node.invalidate(); }, dispose: () => {
      active = false; cache = undefined; forgetCopyProjection(node);
      const installed = { render, handleMouse, invalidate };
      const target = node as unknown as Record<string, unknown>;
      for (const key of ["render", "handleMouse", "invalidate"] as const) if (target[key] === installed[key]) {
        if (own[key]) target[key] = original[key]; else delete target[key];
      }
      node.invalidate();
    } });
  }
  dispose(): void { for (const entry of this.entries.values()) entry.dispose(); this.entries.clear(); this.nested.clear(); }
}
