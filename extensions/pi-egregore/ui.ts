import { fitLabel, placeWidth, railRows, RAIL } from "../../lib/frame.ts";
import {
  CustomEditor, type ExtensionContext, type KeybindingsManager, type ReadonlyFooterDataProvider,
} from "@earendil-works/pi-coding-agent";
import {
  Key, matchesKey, sliceByColumn, truncateToWidth, visibleWidth, wrapTextWithAnsi,
  type Component, type EditorTheme, type TUI, type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { homedir } from "node:os";
import type { EgregoreState } from "./state.ts";
import { dictationSpan } from "./dictation.ts";
import { forgetCopyProjection, projectFrameCopy, rememberCopyProjection } from "./native/copy-projection.ts";
import { composerBottomRail, composerEdge, composerFrame, composerMessageRail, composerPadding, composerSurface } from "./composer-style.ts";
import { appearanceBorder } from "./appearance-render.ts";

const BOTTOM = "\0pi-egregore:bottom\0"; // Internal layout sentinel; replaced before render returns.
const NERD = { home: "\uf015", folder: "\uf07b", branch: "\ue725", clock: "\uf017" };
const PLAIN = { home: "⌂", folder: "dir", branch: "git", clock: "◷" };

export function cleanLabel(text: string): string {
  return text.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))/g, "")
    .replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
}

export function shortPath(cwd: string): string {
  const home = homedir();
  return cleanLabel(cwd === home ? "~" : cwd.startsWith(home + "/") ? "~" + cwd.slice(home.length) : cwd);
}

/** ANSI-aware row layout. Right-hand metadata wins when space is tight. */
export function splitRow(left: string, right: string, width: number, fill = " "): string {
  if (width <= 0) return "";
  right = truncateToWidth(right, width, "");
  const available = Math.max(0, width - visibleWidth(right) - (right ? 2 : 0));
  left = fitLabel(left, available);
  return left + fill.repeat(Math.max(0, width - visibleWidth(left) - visibleWidth(right))) + right;
}

/** Fallback only when Pi has no native editor component to decorate. */
export class ComposerEditor extends CustomEditor {
  private framed = false;
  private verticalPad = 0;
  private baseBottom = 0;
  private hiddenAbove = 0;
  private hiddenBelow = 0;
  private lastRenderWidth = 0;
  private bottomRail = "";
  private railWidth = -1;
  private copyRevision = 0;

  constructor(tui: TUI, theme: EditorTheme, kb: KeybindingsManager,
    private ctx: () => ExtensionContext,
    private homeState: EgregoreState,
    private thinking: () => string,
    private now: () => number = Date.now,
  ) {
    super(tui, theme, kb, { paddingX: 1, embedWorkingStatus: false });
  }

  override setText(text: string): void {
    if (this.homeState?.promptDepth > 0 && text === this.getText()) return;
    super.setText(text);
  }
  private lastEscape = 0;
  override handleInput(data: string): void {
    this.homeState.lastInputAt = this.now();
    // A quick second Escape on an empty draft, with nothing running, opens /paths.
    // The first one still reaches Pi, so Escape keeps its meaning everywhere else.
    if (matchesKey(data, Key.escape) && !this.getText().trim() && !this.homeState.clock.active && this.homeState.openPaths) {
      const now = this.now();
      if (now - this.lastEscape < 500) { this.lastEscape = 0; this.homeState.openPaths(); return; }
      this.lastEscape = now;
    } else this.lastEscape = 0;
    super.handleInput(data);
  }
  protected override renderTopBorder(width: number, hidden: number): string {
    if (!this.framed) return super.renderTopBorder(width, hidden);
    this.hiddenAbove = hidden;
    return "";
  }
  protected override renderBottomBorder(width: number, hidden: number): string {
    if (!this.framed) return super.renderBottomBorder(width, hidden);
    this.hiddenBelow = hidden;
    return BOTTOM;
  }
  private rail(width: number, top: boolean, hint: string): string {
    const theme = this.ctx().ui.theme;
    return top ? composerMessageRail(theme, width, this.homeState, this.now(),
      this.ctx().sessionManager.getSessionName?.() ?? "Untitled session", hint)
      : composerBottomRail(theme, width, this.homeState, this.ctx(), "", this.hiddenBelow ? hint : "");
  }
  override render(width: number): string[] {
    forgetCopyProjection(this);
    if (width <= 0) return [];
    // Draw inside the place: the rightmost column stays free for the host's scrollbar.
    // `box` stays the component's own width, which framing thresholds and the copy
    // projection key on; only drawing narrows.
    const box = width;
    width = placeWidth(width);
    this.lastRenderWidth = box;
    this.framed = box >= 8;
    if (!this.framed) {
      this.verticalPad = 0;
      super.setPaddingX(0);
      return railRows(super.render(Math.max(3, width)).map((line) => truncateToWidth(line, width, "")), box);
    }
    const theme = this.ctx().ui.theme, now = this.now();
    const inner = width - 2;
    this.verticalPad = composerPadding(width, this.tui.terminal.rows, this.homeState.layout?.density);
    // Preserve native wrapping, navigation, completion, cursor and IME marker.
    // The frame edge is the rail, so one inner cell matches framed message text.
    super.setPaddingX(Math.min(1, Math.max(0, Math.floor((inner - 4) / 2))));
    const lines = super.render(inner);
    this.baseBottom = lines.indexOf(BOTTOM);
    if (this.baseBottom < 0) throw new Error("pi-egregore: editor border contract changed");
    const topRight = this.hiddenAbove ? theme.fg("muted", ` ↑ ${this.hiddenAbove} more `) : "";
    const bottomRight = this.hiddenBelow ? theme.fg("muted", ` ↓ ${this.hiddenBelow} more `) : "";
    const edge = theme.style(composerEdge(), { fg: appearanceBorder(theme, this.homeState) });
    const blank = composerSurface(theme, edge + composerSurface(theme, "", inner, true) + edge, width);
    const result = [this.rail(width, true, topRight)];
    if (this.verticalPad) result.push(blank);
    for (let i = 1; i < this.baseBottom; i++) {
      const line = lines[i];
      const safe = visibleWidth(line) > inner ? sliceByColumn(line, 0, inner, true) : line;
      result.push(composerSurface(theme, edge + composerSurface(theme, safe, inner, true) + edge, width));
    }
    if (this.verticalPad) result.push(blank);
    // Clicks are resolved against the row that was actually painted.
    const bottomRail = this.rail(width, false, bottomRight);
    this.bottomRail = bottomRail;
    this.railWidth = width;
    result.push(bottomRail);
    for (const line of lines.slice(this.baseBottom + 1)) result.push(composerSurface(theme, " " + line + " ", width, true));
    const rows = railRows(composerFrame(theme, result, width, this.homeState, now, this.baseBottom + 2 * this.verticalPad), box);
    return rememberCopyProjection(this, box, rows,
      projectFrameCopy("pi-egregore:composer", box, rows, ++this.copyRevision, {
        inset: this.getPaddingX(), padding: this.verticalPad, bottom: this.baseBottom + 2 * this.verticalPad,
        height: this.baseBottom + 2 * this.verticalPad + 1, rail: RAIL,
      }));
  }
  override handleMouse(event: TuiMouseEvent) {
    if (!this.framed || this.lastRenderWidth < 8) return super.handleMouse(event);
    const bottom = this.baseBottom + 2 * this.verticalPad;
    if (event.type === "click" && event.y === bottom) {
      const dictation = this.homeState.dictation;
      if (dictation && this.railWidth === placeWidth(event.width) && this.homeState.mouseReporting?.() !== false && !this.homeState.layout?.appearance) {
        const icons = this.homeState.layout?.icons === "plain" ? "plain" : "nerd";
        const span = dictationSpan(this.bottomRail, dictation.label(icons), icons);
        if (span && event.x >= span.start && event.x < span.end) {
          // The rail control is operational: it never takes keyboard focus from the draft.
          void dictation.toggle();
          return { handled: true };
        }
      }
    }
    const paddingRow = this.verticalPad && (event.y === 1 || event.y === bottom - 1);
    if (paddingRow && event.type === "click") return { handled: true, focus: true };
    return super.handleMouse({
      ...event,
      x: Math.max(0, event.x - 1),
      y: event.y > bottom ? event.y - 2 * this.verticalPad : event.y - this.verticalPad,
      width: Math.max(1, event.width - 2),
      height: Math.max(1, event.height - 2 * this.verticalPad),
    });
  }
}

export function createFooter(tui: TUI, ctx: () => ExtensionContext, state: EgregoreState,
  data: ReadonlyFooterDataProvider, now: () => number = Date.now): Component & { dispose(): void } {
  const unsubscribe = data.onBranchChange(() => tui.requestRender());
  return {
    dispose: unsubscribe,
    invalidate() {},
    render(width) {
      if (width <= 0) return [];
      width = placeWidth(width);
      const theme = ctx().ui.theme;
      const icons = state.prefs.icons === "nerd" ? NERD : PLAIN;
      const branch = data.getGitBranch();
      const path = `${icons.folder} ${shortPath(ctx().cwd)}${branch ? `  ${icons.branch} ${cleanLabel(branch)}` : ""}`;
      const timing = `${icons.clock} ${state.clock.label(now())}`;
      const right = theme.fg("muted", timing);
      const lines = width < visibleWidth(timing) + 18
        ? wrapTextWithAnsi(right, width)
        : [splitRow(theme.fg("dim", path), right, width)];
      const statuses = [...data.getExtensionStatuses().values()];
      if (statuses.length) lines.push(...wrapTextWithAnsi(statuses.join("  ").replace(/[\r\n]/g, " "), width));
      return lines;
    },
  };
}

export function createIdentity(ctx: () => ExtensionContext, state: EgregoreState): Component {
  return {
    invalidate() {},
    render(width) {
      if (width <= 0) return [];
      width = placeWidth(width);
      const context = ctx(), theme = context.ui.theme;
      const name = cleanLabel(context.sessionManager.getSessionName()?.trim() || "Untitled session");
      const icon = state.prefs.icons === "nerd" ? "\uf075" : "◆";
      return [fitLabel(` ${theme.style(icon, { fg: theme.colors.accent })} ${theme.bold(name)}`, width)];
    },
  };
}

export function createHeader(ctx: () => ExtensionContext, state: EgregoreState): Component {
  return {
    invalidate() {},
    render(width) {
      if (width <= 0) return [];
      width = placeWidth(width);
      const theme = ctx().ui.theme;
      const icon = (state.prefs.icons === "nerd" ? NERD : PLAIN).home;
      return [truncateToWidth(` ${theme.style(icon + " pi / egregore", { fg: theme.colors.accent })}`, width), ""];
    },
  };
}
