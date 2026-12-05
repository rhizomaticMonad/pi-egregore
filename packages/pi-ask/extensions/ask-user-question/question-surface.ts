import { stripVTControlCharacters } from "node:util";
import { savedEgregoreVisuals, type AskAppearance } from "./appearance.ts";
import { frameRows, placeWidth, railRows, RAIL } from "./frame.ts";
import { backgroundAnsi, foregroundAnsi, Key, matchesKey, mixColors, parseColor, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { CopyLines, cloneAskCopyLines, forgetCopyProjection, projectAskCopyLines, rememberCopyProjection } from "./copy.ts";

export const questionAccent = (theme: any) => theme.colors?.accent ?? parseColor(theme.appearance === "light" ? "#6546aa" : "#bbadff");

/** Share Pi's active accent with Composer, assistant chat and Tasks; keep warning/error roles semantic. */
export function questionTheme(theme: any, appearance?: AskAppearance): any {
  return new Proxy(theme, {
    get(target, property) {
      if (property === "askAppearance") return appearance;
      if (property === "fg") return (role: string, text: string) => (role === "accent" || role === "borderAccent") && target.style ? target.style(text, { fg: questionAccent(target) }) : target.fg(role, text);
      if (property === "bg") return (role: string, text: string) => {
        if (role !== "selectedBg" || !target.colors || !target.getColorMode) return target.bg(role, text);
        const bg = backgroundAnsi(mixColors(target.colors.customMessageBg, questionAccent(target), .14, "srgb"), target.getColorMode());
        // Cursor and foreground styling can reset the background mid-row.
        return bg + text.replace(/\x1b\[(?:0|49)?m/g, (reset: string) => reset + bg) + "\x1b[49m";
      };
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** The same semantic roles as the live composer; no dependency on the Egregore implementation. */
function surface(theme: any, text: string, width: number, raised = false): string {
  const safe = visibleWidth(text) <= width ? text : truncateToWidth(text, Math.max(0, width), "");
  const padded = safe + " ".repeat(Math.max(0, width - visibleWidth(safe)));
  if (!theme.colors || !theme.getColorMode) return "\x1b[49m" + padded;
  const fg = foregroundAnsi(theme.colors.text, theme.getColorMode());
  const bg = raised ? backgroundAnsi(mixColors(theme.colors.customMessageBg, theme.colors.text, .08, "srgb"), theme.getColorMode()) : "\x1b[49m";
  // Reapply only inherited colors after SGR resets. Preserve styled choices and the native IME marker.
  const inherited = padded.replace(/\x1b\[([0-9;:]*)m/g, (escape, params: string) => {
    const parts = params === "" ? ["0"] : params.split(";");
    let resetFg = false, resetBg = false;
    for (let i = 0; i < parts.length; i++) {
      const code = Number(parts[i].split(":")[0] || 0);
      if (code === 0) { resetFg = true; resetBg = true; }
      else if (code === 39) resetFg = true;
      else if (code === 49) resetBg = true;
      else if (code === 38 || code === 48 || code === 58) {
        if (code === 38) resetFg = false;
        if (code === 48) resetBg = false;
        if (!parts[i].includes(":")) i += parts[i + 1] === "2" ? 4 : parts[i + 1] === "5" ? 2 : 0;
      } else if (code >= 30 && code <= 37 || code >= 90 && code <= 97) resetFg = false;
      else if (code >= 40 && code <= 47 || code >= 100 && code <= 107) resetBg = false;
    }
    return escape + (resetFg ? fg : "") + (resetBg ? bg : "");
  });
  return fg + bg + inherited + "\x1b[49m\x1b[39m";
}

/**
 * The panel may use the whole screen except the two rows the host keeps for its own
 * chrome; `maxRows` narrows it further when an overlay applies its own cap.
 */
export function questionHeight(tui: any, maxRows?: number): number {
  return Math.max(1, Math.min((tui.terminal?.rows ?? 30) - 2, maxRows ?? Number.POSITIVE_INFINITY));
}

/** Keep the existing question state machine and editors; supply only a bounded viewport. */
export function questionViewport(tui: any, maxRows?: number): any {
  const terminal = new Proxy(tui.terminal ?? {}, {
    get(target, property) {
      if (property === "rows") return Math.max(1, questionHeight(tui, maxRows) - 2);
      return Reflect.get(target, property);
    },
  });
  return new Proxy(tui, {
    get(target, property) {
      if (property === "terminal") return terminal;
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Quiet while waiting for a person. One short, action-driven collapse transition; no idle loop. */
export interface MoreAction { label: string; key?: string; hint?: string; danger?: boolean; run?: () => void }

/** The host clock for the one-shot collapse motion. Tests inject a controllable one. */
export interface FrameClock {
  now(): number;
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}
const wallClock: FrameClock = {
  now: () => Date.now(),
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
/** Long enough to read as motion, short enough that a second press never waits on it. */
const COLLAPSE_MS = 170;
const COLLAPSE_TICK_MS = 16;

export interface QuestionFrameOptions {
  /** Display-only appearance override; live frames read their own settings once. */
  appearance?: AskAppearance;
  /** Overlay hosts raise the surface off the terminal background. */
  raised?: boolean;
  /** Host cap on the frame's rows, already reduced for the host's own overlay chrome. */
  maxRows?: number;
  /** Host clock for the collapse motion; defaults to the wall clock. */
  clock?: FrameClock;
  /** Override the saved motion preference. Previews are always still. */
  motion?: "on" | "off";
}

export function frameQuestion(component: any, theme: any, tui: any, options: QuestionFrameOptions = {}): any {
  // Preview injection is display-only; live interactions read their own settings once.
  const saved = savedEgregoreVisuals();
  const appearance = options.appearance ?? theme.askAppearance ?? saved.appearance;
  const density = saved.density;
  const raised = options.raised ?? false;
  const preview = options.appearance !== undefined;
  const clock = options.clock ?? wallClock;
  // A preview never animates, and a person's saved motion-off wins for live frames.
  const motion = !preview && (options.motion ? options.motion === "on" : saved.motion !== "off");
  let disposed = false, framed = false, removedHeader = false;
  let copyRevision = 0;
  let menu: MoreAction[] | undefined, selected = 0, focused = false;
  // A preview always shows the full panel and never reads or writes the live choice.
  let expanded = true;
  let transition: { direction: "collapse" | "expand"; startedAt: number } | undefined;
  let ticker: unknown;
  /** The open frame's Collapse label; the collapsed frame's whole box is the Expand target. */
  let collapseHit: { x: number; width: number } | undefined;
  let boxHit: { x: number; width: number; height: number } | undefined;
  const now = () => clock.now();
  const panelShown = () => expanded && !transition;
  const easeOut = (value: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, value)), 3);

  /** One predicate for every frame control: a pending close confirmation is modal. */
  const confirmingDismiss = () => component.isConfirmingDismiss?.() === true;

  const pageLines = () => Math.max(1, (tui.terminal?.rows ?? 24) - 2);
  const scrollTranscript = (lines: number) => {
    if (typeof tui.scrollBy !== "function") return false;
    tui.scrollBy(lines);
    return true;
  };
  const paint = () => { component.invalidate?.(); if (typeof tui.requestRender === "function") tui.requestRender(); };
  const stopMotion = () => { if (ticker !== undefined) { clock.clear(ticker); ticker = undefined; } transition = undefined; };
  const settle = () => { stopMotion(); component.focused = focused && !menu && expanded; paint(); };
  const step = () => {
    ticker = undefined;
    if (!transition) return;
    if (now() - transition.startedAt >= COLLAPSE_MS) { settle(); return; }
    paint();
    ticker = clock.set(step, COLLAPSE_TICK_MS);
  };
  const setExpanded = (value: boolean, animate = true) => {
    if (expanded === value) return;
    // The pending confirmation is modal: its banner outranks every frame control.
    if (!value && confirmingDismiss()) return;
    expanded = value;
    stopMotion();
    // Focus belongs to the frame's mode: the panel cannot be edited until it returns.
    component.focused = false;
    if (animate && motion) transition = { direction: value ? "expand" : "collapse", startedAt: now() };
    if (transition) step();
    else settle();
  };
  const closeMenu = () => { menu = undefined; component.focused = focused && panelShown(); component.invalidate?.(); tui.requestRender(); };
  const openMenu = () => {
    if (confirmingDismiss()) return;
    const actions: MoreAction[] = component.getMoreActions?.() ?? [
      { label: "Add or edit note", key: "\t", hint: "Tab" },
      { label: "Ask for clarification", key: "\x1b[47;5u", hint: "Ctrl+?" },
      { label: "Clear this field", key: "\x03", hint: "Ctrl+C" },
      { label: "Insert a new line", key: "\x1b[13;2u", hint: "Shift+Enter" },
    ];
    if (!actions.length) return;
    menu = [...actions, { label: "Collapse to compact box", run: () => setExpanded(false) }];
    selected = 0; component.focused = false; tui.requestRender();
  };
  const menuLines = (width: number) => {
    const rows: string[] = [];
    const budget = Math.max(1, questionHeight(tui, options.maxRows) - 5);
    // A destructive row keeps its own tone; the cursor is the only selection cue.
    const entries = menu!.map((action, index) => wrapTextWithAnsi(
      action.danger ? theme.fg("error", `${index === selected ? "›" : " "} ${action.label}${action.hint ? ` · ${action.hint}` : ""}`)
        : theme.fg(index === selected ? "accent" : "muted", `${index === selected ? "›" : " "} ${action.label}${action.hint ? ` · ${action.hint}` : ""}`),
      width));
    const before = entries.slice(0, selected).flat().length;
    const all = entries.flat();
    const start = Math.max(0, Math.min(before, all.length - budget));
    rows.push(...all.slice(start, start + budget));
    rows.push(...wrapTextWithAnsi(theme.fg("accent", "↑↓ choose · Enter select · Esc back"), width));
    return rows;
  };
  /** Control hints for the collapsed frame, in display order; `priority` decides what a narrow frame drops. */
  const collapsedHints = (): { label: string; role: string; priority: number }[] => [
    { label: "Esc dismiss", role: "error", priority: 3 },
    { label: "Enter expand", role: appearance.hints, priority: 2 },
    ...(typeof tui.scrollBy === "function" ? [{ label: "PgUp/PgDn scroll", role: appearance.hints, priority: 1 }] : []),
    { label: "F2 More", role: appearance.hints, priority: 4 },
  ];
  /** Whole labels only: a truncated hint is not a control. */
  const packHints = (hints: ReturnType<typeof collapsedHints>, inner: number) => {
    const order = hints.map((hint, index) => ({ hint, index }));
    const chosen: typeof order = [];
    let cells = 0;
    for (const entry of [...order].sort((a, b) => b.hint.priority - a.hint.priority)) {
      const width = visibleWidth(entry.hint.label) + (chosen.length ? 3 : 0);
      if (cells + width > inner) continue;
      chosen.push(entry);
      cells += width;
    }
    chosen.sort((a, b) => a.index - b.index);
    return { text: chosen.map(({ hint }) => theme.fg(hint.role, hint.label)).join(theme.fg("dim", " · ")), cells };
  };
  /**
   * The panel's own frame shrunk onto the controls that remain, centered in the width the
   * host gives. `progress` 0..1 drives the one-shot motion from the panel's width (0) to the
   * frame's own width (1); without motion it is always 1.
   */
  const collapsedFrame = (width: number, progress: number, growing = false): string[] => {
    const accent = questionAccent(theme);
    const progressLabel = ` ${component.getHeaderLabel?.() ?? ""} `;
    const styleAccent = (text: string) => theme.style ? theme.style(text, { fg: accent, bold: true }) : theme.fg("accent", text);
    const hints = collapsedHints();
    if (width < 20 || questionHeight(tui, options.maxRows) < 3) {
      // A tiny terminal keeps one clickable row instead of a frame whose labels cannot fit.
      const label = " Expand ";
      const content = packHints(hints, Math.max(0, width - visibleWidth(label) - 2));
      const row = content.cells ? styleAccent(label) + theme.fg("dim", " · ") + content.text : styleAccent(label);
      // The shell pads this row with the place's left rail after drawing it.
      boxHit = { x: RAIL, width, height: 1 };
      return [truncateToWidth(row + " ".repeat(Math.max(0, width - visibleWidth(row))), width)];
    }
    const title = ` ${appearance.title} `, expand = " Expand ";
    const content = packHints(hints, Math.max(8, width - 4));
    // Corners share the rail: each needs its label plus a rule, and the title must not crowd Expand.
    const target = Math.min(width, Math.max(20, content.cells + 4,
      Math.min(width, visibleWidth(title) + visibleWidth(expand) + 5), Math.min(width, visibleWidth(progressLabel) + 4)));
    const boxWidth = Math.max(4, Math.round(growing
      ? target + (width - target) * easeOut(progress)
      : width - (width - target) * easeOut(progress)));
    const inner = boxWidth - 4;
    const progressColor = appearance.labels === "matched" ? accent
      : theme.colors?.muted ? mixColors(accent, theme.colors.muted, .55) : accent;
    const slotFits = (label: string, other = "") => visibleWidth(label) + visibleWidth(other) + 1 <= inner;
    const corners: Record<string, string> = {};
    if (slotFits(title, expand)) corners[appearance.titlePosition] = styleAccent(title);
    if (slotFits(expand)) corners.topRight = styleAccent(expand);
    if (progressLabel.trim() && slotFits(progressLabel)) {
      corners[appearance.progressPosition] = theme.style
        ? theme.style(progressLabel, { fg: progressColor, bold: true })
        : theme.fg(appearance.labels === "matched" ? "accent" : "muted", progressLabel);
    }
    const centered = " ".repeat(Math.max(0, Math.floor((inner - content.cells) / 2))) + content.text;
    const rows = frameRows({ theme, width: boxWidth, rows: [centered], inset: 1, color: accent, weight: "heavy", corners,
      surface: (text, cells) => surface(theme, text, cells, raised) });
    // Center the frame itself; the padding around it is inert, so the box is the hit target.
    const pad = Math.floor((width - boxWidth) / 2);
    // The shell pads every row with the place's left rail after this function.
    boxHit = { x: RAIL + pad, width: boxWidth, height: rows.length };
    return rows.map((row) => " ".repeat(pad) + row + " ".repeat(Math.max(0, width - pad - boxWidth)));
  };

  const shell: any = {
    get focused() { return focused; },
    set focused(value: boolean) { focused = value; component.focused = value && !menu && panelShown(); },
    invalidate() { component.invalidate?.(); },
    handleInput(data: string) {
      if (disposed) return;
      // A key aimed at the panel finishes an expand at once instead of being swallowed by motion.
      if (transition?.direction === "expand") settle();
      // A pending confirmation owns the keyboard: the form decides every key, so no
      // frame control (F2, the menu, collapse) can run an action or hide the banner.
      if (confirmingDismiss()) { component.handleInput?.(data); return; }
      if (!expanded) {
        // The collapsed frame is display and navigation only; it never edits an answer.
        if (matchesKey(data, Key.f2)) { setExpanded(true, false); openMenu(); return; }
        if (matchesKey(data, Key.escape)) { setExpanded(true, false); component.handleInput?.("\x1b"); return; }
        if (matchesKey(data, Key.enter) || matchesKey(data, Key.space)) { setExpanded(true); return; }
        if (matchesKey(data, Key.pageUp)) scrollTranscript(-pageLines());
        else if (matchesKey(data, Key.pageDown)) scrollTranscript(pageLines());
        return;
      }
      if (matchesKey(data, Key.f2)) { if (menu) closeMenu(); else openMenu(); return; }
      if (menu) {
        if (matchesKey(data, Key.escape)) { closeMenu(); return; }
        if (matchesKey(data, Key.up)) selected = (selected - 1 + menu.length) % menu.length;
        else if (matchesKey(data, Key.down)) selected = (selected + 1) % menu.length;
        else if (matchesKey(data, Key.enter)) {
          const action = menu[selected]; closeMenu();
          if (action.run) action.run(); else if (action.key) component.handleInput?.(action.key);
          return;
        }
        tui.requestRender(); return;
      }
      component.handleInput?.(data);
    },
    handleMouse(event: any) {
      if (disposed) return;
      // A pointer aimed at the panel finishes an expand at once instead of hitting the box.
      if (transition?.direction === "expand") settle();
      // A pending close confirmation must not be hidden by collapsing the panel.
      const confirming = confirmingDismiss();
      if (!expanded) {
        if (event.type === "wheel") return scrollTranscript(event.wheelDelta ?? 0) ? { handled: true } : undefined;
        if (event.type !== "click" || event.button !== "left") return undefined;
        // Only the frame itself is a target; the padding that centers it stays inert.
        const hit = boxHit;
        if (!hit || event.y < 0 || event.y >= hit.height || event.x < hit.x || event.x >= hit.x + hit.width) return undefined;
        setExpanded(true);
        return { handled: true, focus: true };
      }
      if (menu) return undefined;
      if (event.type === "click" && event.button === "left" && collapseHit && !confirming
        && event.y === 0 && event.x >= collapseHit.x && event.x < collapseHit.x + collapseHit.width) {
        setExpanded(false);
        return { handled: true, focus: true };
      }
      if (!component.handleMouse) return undefined;
      return component.handleMouse(framed ? { ...event, x: event.x - 3, y: event.y - 1 + Number(removedHeader), width: Math.max(1, event.width - 5), height: Math.max(1, event.height - 2) } : event);
    },
    dispose() { if (!disposed) { disposed = true; stopMotion(); forgetCopyProjection(shell); component.dispose?.(); } },
    render(width: number): string[] {
      if (width <= 0) { forgetCopyProjection(shell); return []; }
      // Ask's outermost frame: draw inside the place so the host's scrollbar has its column.
      // `box` stays the shell's own width: framing thresholds and the copy projection key
      // on it, while drawing narrows by the rail.
      const box = width;
      width = placeWidth(width);
      // Motion, or a preference not to animate it, never changes what these rows mean.
      if (!expanded || transition?.direction === "expand") {
        collapseHit = undefined;
        const progress = transition ? Math.min(1, Math.max(0, (now() - transition.startedAt) / COLLAPSE_MS)) : 1;
        const rows = new CopyLines(...collapsedFrame(width, progress, transition?.direction === "expand"));
        rows.mark(0, rows.length, "decoration");
        const painted = railRows(rows, box);
        return rememberCopyProjection(shell, box, painted,
          projectAskCopyLines("pi-ask:question", box, painted, rows, ++copyRevision, { rail: RAIL }));
      }
      boxHit = undefined;
      framed = box >= 10 && questionHeight(tui, options.maxRows) >= 5;
      if (!framed) {
        collapseHit = undefined;
        forgetCopyProjection(shell);
        return railRows(menu ? menuLines(width).slice(0, questionHeight(tui, options.maxRows)) : component.render(width), box);
      }
      const inner = width - 4;
      const lines = menu ? new CopyLines(...menuLines(inner)) : cloneAskCopyLines(component.render(inner));
      if (menu) lines.mark(0, lines.length, "decoration");
      const rule = (line: string | undefined) => !!line && /^\s*[─━]+\s*$/.test(stripVTControlCharacters(line));
      removedHeader = rule(lines[0]);
      if (removedHeader) lines.shift();
      if (rule(lines.at(-1))) lines.pop();
      const limit = Math.max(0, questionHeight(tui, options.maxRows) - 2);
      // A small stable body avoids jumps between short tabs. Pad after content, never move the cursor.
      if (density === "spaced") while (lines.length < Math.min(12, limit)) {
        lines.push("");
        lines.mark(lines.length - 1, lines.length, "padding");
      }
      const title = truncateToWidth(menu ? " More actions " : ` ${appearance.title} `, Math.max(0, width - 2), "");
      const header = component.getHeaderLabel?.() ?? "";
      // A count only helps when there is more than one question.
      const position = menu || !header.trim() || /^1 of 1$/.test(header.trim()) ? "" : truncateToWidth(` ${header} `, Math.max(0, width - 2), "");
      const accent = questionAccent(theme);
      const progress = appearance.labels === "matched" ? accent
        : theme.colors?.muted ? mixColors(accent, theme.colors.muted, .55) : accent;
      // The corner names what a click does: collapse the panel to its control frame.
      const collapseLabel = menu ? "" : " Collapse ";
      // A truncated label is not a target: keep the title readable and let F2 More stand in.
      const collapseFits = collapseLabel !== "" && visibleWidth(title) + visibleWidth(collapseLabel) <= inner - 2;
      // A question waits on you, so it draws in heavy lines like the Composer.
      const rendered = frameRows({ theme, width, rows: lines, inset: 1, color: accent, weight: "heavy",
        corners: { [appearance.titlePosition]: theme.style ? theme.style(title, { fg: accent, bold: true }) : theme.fg("accent", title),
          ...(position ? { [appearance.progressPosition]: theme.style ? theme.style(position, { fg: progress, bold: true }) : theme.fg(appearance.labels === "matched" ? "accent" : "muted", position) } : {}),
          ...(collapseFits ? { topRight: theme.style ? theme.style(collapseLabel, { fg: accent, bold: true }) : theme.fg("accent", collapseLabel) } : {}) },
        surface: (text, cells) => surface(theme, text, cells, raised) });
      // The corner label is the only collapse target; truncation leaves F2 More as the path.
      collapseHit = undefined;
      if (collapseFits) {
        const top = stripVTControlCharacters(rendered[0] ?? "");
        const at = top.lastIndexOf(collapseLabel.trim());
        // The label is painted inside the frame; the shell's left rail moves it right.
        if (at >= 0) collapseHit = { x: RAIL + visibleWidth(top.slice(0, at)), width: visibleWidth(collapseLabel.trim()) };
      }
      const painted = railRows(rendered, box);
      if (!lines.copySafe) { forgetCopyProjection(shell); return painted; }
      return rememberCopyProjection(shell, box, painted,
        projectAskCopyLines("pi-ask:question", box, painted, lines, ++copyRevision, { row: 1, column: 2, rail: RAIL }));
    },
  };
  return shell;
}
