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

/** Quiet while waiting for a person: the only timer is the person's own collapse or expand,
 * which lands in one box edge movement and stops. No idle loop, no changed answer semantics. */
export interface MoreAction { label: string; key?: string; hint?: string; danger?: boolean; run?: () => void }

export interface QuestionFrameOptions {
  /** Display-only appearance override; live frames read their own settings once. */
  appearance?: AskAppearance;
  /** Overlay hosts raise the surface off the terminal background. */
  raised?: boolean;
  /** Host cap on the frame's rows, already reduced for the host's own overlay chrome. */
  maxRows?: number;
  /** Start on the collapsed summary instead of the full panel. Previews still show the panel. */
  startCollapsed?: boolean;
  /** The collapsed frame is a summary, not the editor: this opens the host's full surface. */
  onExpand?: () => void;
  /** Escape on a host-owned collapsed summary dismisses it instead of reopening the panel. */
  onDismiss?: () => void;
  /** A host that presents the collapsed summary itself closes the panel through this. */
  onCollapse?: () => void;
  /** Ease the box edge when the surface collapses or expands; "off" settles at once. The
   * person's saved motion preference is the default, so a still surface stays still. */
  motion?: "work" | "off";
  /** A host that hands the surface over folded: open on the summary and grow it back. */
  expandOnMount?: boolean;
}

/** A box edge that changes height eases over this long, so a collapse slides instead of jumping. */
export const REVEAL_MS = 140;
/** One terminal frame of the ease; fast enough to read as motion, slow enough not to flood a host. */
export const REVEAL_TICK_MS = 16;
/** The box height `elapsed` ms into a reveal, eased out: most of the travel early, then a soft landing. */
export function revealRows(from: number, to: number, elapsed: number, ms = REVEAL_MS): number {
  if (!(ms > 0) || elapsed >= ms) return to;
  if (!(elapsed > 0)) return from;
  const eased = 1 - (1 - elapsed / ms) ** 3;
  return Math.round(from + (to - from) * eased);
}

export function frameQuestion(component: any, theme: any, tui: any, options: QuestionFrameOptions = {}): any {
  // Preview injection is display-only; live interactions read their own settings once.
  const saved = savedEgregoreVisuals();
  const appearance = options.appearance ?? theme.askAppearance ?? saved.appearance;
  const density = saved.density;
  const raised = options.raised ?? false;
  const preview = options.appearance !== undefined;
  let disposed = false, framed = false, removedHeader = false;
  let copyRevision = 0;
  const motion = options.motion ?? saved.motion;
  let menu: MoreAction[] | undefined, selected = 0, focused = false;
  // A preview always shows the full panel; live frames may open on the summary.
  let expanded = preview || options.startCollapsed !== true;
  // A host that hands the surface over folded grows it open from the summary it just left. The
  // intent belongs to the mount, so the first frame spends it whatever that frame turns out to be.
  let opening = options.expandOnMount === true && !preview && motion !== "off";
  if (opening) expanded = false;
  /** The open frame's whole title row folds the panel; the collapsed frame's whole box opens it. */
  let boxHit: { x: number; width: number; height: number } | undefined;
  /** Which surface the gesture under the pointer began on. */
  let pressed: "panel" | "summary" | undefined;
  const panelShown = () => expanded && !menu;

  /** One predicate for every frame control: a pending close confirmation is modal. */
  const confirmingDismiss = () => component.isConfirmingDismiss?.() === true;

  const pageLines = () => Math.max(1, (tui.terminal?.rows ?? 24) - 2);
  const scrollTranscript = (lines: number) => {
    if (typeof tui.scrollBy !== "function") return false;
    tui.scrollBy(lines);
    return true;
  };
  const paint = () => { component.invalidate?.(); if (typeof tui.requestRender === "function") tui.requestRender(); };
  /** The summary box's resting height: a frame where it can be read, one clickable row when not. */
  const collapsedHeight = (width: number) => width >= 20 && questionHeight(tui, options.maxRows) >= 3 ? 3 : 1;
  /** Rows the open panel last drew, which is where a collapse starts from. */
  let drawnHeight = 0, lastWidth = 0;
  /** A box edge in motion: from one height to another, and what settles it when it lands. */
  let reveal: { from: number; to: number | undefined; at: number; settle: () => void } | undefined;
  let revealSettled = false, revealTimer: ReturnType<typeof setInterval> | undefined;
  const stopRevealTimer = () => { if (revealTimer !== undefined) { clearInterval(revealTimer); revealTimer = undefined; } };
  const finishReveal = () => {
    if (!reveal) return;
    const settle = reveal.settle;
    reveal = undefined; revealSettled = false; stopRevealTimer();
    settle();
  };
  const tick = () => {
    if (disposed || !reveal) { stopRevealTimer(); return; }
    // The render that reaches the target height marks itself; the next tick lands the transition.
    if (revealSettled) finishReveal(); else paint();
  };
  const startReveal = (from: number, to: number | undefined, settle: () => void) => {
    stopRevealTimer();
    reveal = { from, to, at: Date.now(), settle };
    revealSettled = false;
    revealTimer = setInterval(tick, REVEAL_TICK_MS);
    // A timer that outlives its surface must never hold the process open.
    if (typeof (revealTimer as any)?.unref === "function") (revealTimer as any).unref();
    // The box is mid-slide: no editor holds the keyboard until it lands.
    component.focused = false;
  };
  /** Settle the surface where it belongs: the panel, or the host's own collapsed summary. */
  const applyExpanded = (value: boolean) => {
    expanded = value;
    // Focus belongs to the frame's mode: the panel cannot be edited until it returns.
    component.focused = focused && !menu && expanded;
    paint();
  };
  const setExpanded = (value: boolean) => {
    if (expanded === value) return;
    // The pending confirmation is modal: its banner outranks every frame control.
    if (!value && confirmingDismiss()) return;
    const settle = () => {
      // A host that owns the collapsed presentation closes this panel and shows its own.
      if (!value && options.onCollapse) { options.onCollapse(); return; }
      applyExpanded(value);
    };
    const from = value ? collapsedHeight(lastWidth) : drawnHeight;
    // Motion off, an unreadable frame or a box already at its target settles at once; otherwise
    // the panel stays the content of the moving box and only its edge changes height.
    if (motion === "off" || !framed || lastWidth < 20 || (!value && from <= collapsedHeight(lastWidth))) { settle(); return; }
    expanded = true;
    startReveal(from, value ? undefined : collapsedHeight(lastWidth), settle);
    paint();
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
  /** Control hints for the collapsed frame, in display order; `priority` decides what a narrow frame drops.
   * Opening the surface outranks the menu that can also open it, and scrolling yields first. */
  const collapsedHints = (): { label: string; role: string; priority: number }[] => [
    { label: "Esc dismiss", role: "error", priority: 3 },
    { label: "Enter expand", role: appearance.hints, priority: 4 },
    ...(typeof tui.scrollBy === "function" ? [{ label: "PgUp/PgDn scroll", role: appearance.hints, priority: 1 }] : []),
    { label: options.onExpand ? "F2 expand" : "F2 More", role: appearance.hints, priority: 2 },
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
   * The collapsed frame is the question surface's own summary: it spans the place, so it ends
   * where every other frame ends. Its content row carries the active question; the hints move
   * to the lower rail when there is a summary to show.
   */
  const collapsedFrame = (width: number): string[] => {
    const accent = questionAccent(theme);
    const styleAccent = (text: string) => theme.style ? theme.style(text, { fg: accent, bold: true }) : theme.fg("accent", text);
    const header = (component.getHeaderLabel?.() ?? "").trim();
    const progressLabel = header ? ` ${header} ` : "";
    const summary = (component.getCollapsedSummary?.() ?? "").replace(/\s+/g, " ").trim();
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
    const inner = width - 4;
    // The question is the summary; hints take what is left after it, not the other way round.
    const reserve = summary ? Math.min(visibleWidth(summary), Math.floor(inner * 0.55)) : 0;
    const packed = packHints(hints, Math.max(0, inner - reserve - (summary ? 2 : 0)));
    const hintText = packed.text;
    const progressColor = appearance.labels === "matched" ? accent
      : theme.colors?.muted ? mixColors(accent, theme.colors.muted, .55) : accent;
    const slotFits = (label: string, other = "") => visibleWidth(label) + visibleWidth(other) + 1 <= inner;
    const corners: Record<string, string> = {};
    if (slotFits(title, expand)) corners[appearance.titlePosition] = styleAccent(title);
    if (slotFits(expand)) corners.topRight = styleAccent(expand);
    if (progressLabel && slotFits(progressLabel)) {
      corners[appearance.progressPosition] = theme.style
        ? theme.style(progressLabel, { fg: progressColor, bold: true })
        : theme.fg(appearance.labels === "matched" ? "accent" : "muted", progressLabel);
    }
    let content: string;
    if (summary) {
      // The question and its controls share the content row; whole hints yield first.
      const room = Math.max(0, inner - packed.cells - (packed.cells ? 2 : 0));
      const text = theme.fg("text", truncateToWidth(summary, room, "…"));
      const gap = " ".repeat(Math.max(0, inner - visibleWidth(text) - packed.cells));
      content = text + gap + hintText;
    } else {
      content = " ".repeat(Math.max(0, Math.floor((inner - packed.cells) / 2))) + hintText;
    }
    const rows = frameRows({ theme, width, rows: [content], inset: 1, color: accent, weight: "heavy", corners,
      surface: (text, cells) => surface(theme, text, cells, raised) });
    // The shell pads every row with the place's left rail after this function.
    boxHit = { x: RAIL, width, height: rows.length };
    return rows;
  };

  /** The summary box as it finally rests; every reveal lands on this same frame. */
  const collapsedRows = (width: number, box: number): string[] => {
    drawnHeight = collapsedHeight(width);
    const rows = new CopyLines(...collapsedFrame(width));
    rows.mark(0, rows.length, "decoration");
    const painted = railRows(rows, box);
    return rememberCopyProjection(shell, box, painted,
      projectAskCopyLines("pi-ask:question", box, painted, rows, ++copyRevision, { rail: RAIL }));
  };

  /** The open panel. `height` narrows it for a reveal: the same content with its last rows not yet in view. */
  const panelRows = (width: number, box: number, height?: number): string[] => {
    boxHit = undefined;
    framed = box >= 10 && questionHeight(tui, options.maxRows) >= 5;
    if (!framed) {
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
    // A moving box shows the rows it has room for and keeps the top, so the text does not slide
    // under the edge. Copy regions describe the whole panel, so a reveal leaves them unprojected.
    const body: string[] = height === undefined ? lines : [...lines].slice(0, Math.max(0, height - 2));
    const title = truncateToWidth(menu ? " More actions " : ` ${appearance.title} `, Math.max(0, width - 2), "");
    const header = component.getHeaderLabel?.() ?? "";
    // A count only helps when there is more than one question.
    const position = menu || !header.trim() || /^1 of 1$/.test(header.trim()) ? "" : truncateToWidth(` ${header} `, Math.max(0, width - 2), "");
    const accent = questionAccent(theme);
    const progress = appearance.labels === "matched" ? accent
      : theme.colors?.muted ? mixColors(accent, theme.colors.muted, .55) : accent;
    // The corner names what a click does: collapse the panel to its control frame.
    const collapseLabel = menu ? "" : " Collapse ";
    // A truncated label is not a target: keep the title readable, and the title row folds it anyway.
    const collapseFits = collapseLabel !== "" && visibleWidth(title) + visibleWidth(collapseLabel) <= inner - 2;
    // A question waits on you, so it draws in heavy lines like the Composer.
    const rendered = frameRows({ theme, width, rows: body, inset: 1, color: accent, weight: "heavy",
      corners: { [appearance.titlePosition]: theme.style ? theme.style(title, { fg: accent, bold: true }) : theme.fg("accent", title),
        ...(position ? { [appearance.progressPosition]: theme.style ? theme.style(position, { fg: progress, bold: true }) : theme.fg(appearance.labels === "matched" ? "accent" : "muted", position) } : {}),
        ...(collapseFits ? { topRight: theme.style ? theme.style(collapseLabel, { fg: accent, bold: true }) : theme.fg("accent", collapseLabel) } : {}) },
      surface: (text, cells) => surface(theme, text, cells, raised) });
    const painted = railRows(rendered, box);
    if (height !== undefined || !lines.copySafe) { forgetCopyProjection(shell); return painted; }
    return rememberCopyProjection(shell, box, painted,
      projectAskCopyLines("pi-ask:question", box, painted, lines, ++copyRevision, { row: 1, column: 2, rail: RAIL }));
  };

  const shell: any = {
    get focused() { return focused; },
    set focused(value: boolean) { focused = value; component.focused = value && !menu && panelShown(); },
    invalidate() { component.invalidate?.(); },
    handleInput(data: string) {
      if (disposed) return;
      // A box edge in flight lands first, so a key is never judged against a half-drawn frame.
      if (reveal) { finishReveal(); return; }
      // A pending confirmation owns the keyboard: the form decides every key, so no
      // frame control (F2, the menu, collapse) can run an action or hide the banner.
      if (confirmingDismiss()) { component.handleInput?.(data); return; }
      if (!expanded) {
        // The collapsed frame is display and navigation only; it never edits an answer.
        if (matchesKey(data, Key.f2)) {
          if (options.onExpand) options.onExpand(); else { setExpanded(true); openMenu(); }
          return;
        }
        if (matchesKey(data, Key.escape)) {
          if (options.onExpand) { options.onDismiss?.(); return; }
          setExpanded(true); component.handleInput?.("\x1b"); return;
        }
        if (matchesKey(data, Key.enter) || matchesKey(data, Key.space)) {
          if (options.onExpand) options.onExpand(); else setExpanded(true);
          return;
        }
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
      // A gesture belongs to the surface it began on: the press that lands a collapse cannot also
      // open the summary it just revealed, and a box edge in flight takes the gesture whole.
      if (event.type === "press") {
        pressed = reveal || expanded ? "panel" : "summary";
        if (reveal) return { handled: true, focus: true };
      }
      if (event.type === "click" && reveal) { finishReveal(); pressed = undefined; return { handled: true, focus: true }; }
      if (event.type === "click" && !expanded && pressed === "panel") { pressed = undefined; return { handled: true, focus: true }; }
      // A pending close confirmation must not be hidden by collapsing the panel.
      const confirming = confirmingDismiss();
      if (!expanded) {
        if (event.type === "wheel") return scrollTranscript(event.wheelDelta ?? 0) ? { handled: true } : undefined;
        if (event.type !== "click" || event.button !== "left") return undefined;
        pressed = undefined;
        // The whole frame is the target: it spans the place, so there is no inert padding.
        const hit = boxHit;
        if (!hit || event.y < 0 || event.y >= hit.height || event.x < hit.x || event.x >= hit.x + hit.width) return undefined;
        if (options.onExpand) options.onExpand(); else setExpanded(true);
        return { handled: true, focus: true };
      }
      if (menu) return undefined;
      // The title row is chrome, so it folds the panel wherever it is clicked: the corner label is
      // the affordance, not a target that has to be hit to the cell.
      if (event.type === "click" && event.button === "left" && !confirming && framed && event.y === 0) {
        pressed = undefined;
        setExpanded(false);
        return { handled: true, focus: true };
      }
      if (!component.handleMouse) return undefined;
      return component.handleMouse(framed ? { ...event, x: event.x - 3, y: event.y - 1 + Number(removedHeader), width: Math.max(1, event.width - 5), height: Math.max(1, event.height - 2) } : event);
    },
    dispose() { if (!disposed) { disposed = true; stopRevealTimer(); forgetCopyProjection(shell); component.dispose?.(); } },
    render(width: number): string[] {
      if (width <= 0) { forgetCopyProjection(shell); return []; }
      // Ask's outermost frame: draw inside the place so the host's scrollbar has its column.
      // `box` stays the shell's own width: framing thresholds and the copy projection key
      // on it, while drawing narrows by the rail.
      const box = width;
      width = placeWidth(width);
      lastWidth = width;
      // A host that hands the surface over folded grows it open from the summary it just left.
      if (opening) {
        opening = false;
        expanded = true;
        startReveal(collapsedHeight(width), undefined, () => applyExpanded(true));
      }
      // The collapsed frame is the question's summary in the same place; nothing moves sideways.
      if (!expanded) return collapsedRows(width, box);
      const full = panelRows(width, box);
      if (!reveal) { drawnHeight = full.length; return full; }
      // The reveal draws the panel at a height between the summary and the whole box: the text
      // stays put and the top edge slides, so both directions read as one surface moving.
      const target = reveal.to ?? full.length;
      reveal.to = target;
      const height = revealRows(reveal.from, target, Date.now() - reveal.at);
      revealSettled = height === target;
      if (height <= collapsedHeight(width) && height < full.length) return collapsedRows(width, box);
      if (height >= full.length) { drawnHeight = full.length; return full; }
      drawnHeight = height;
      return panelRows(width, box, height);
    },
  };
  return shell;
}
