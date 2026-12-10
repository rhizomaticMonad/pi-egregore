import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { Input, Key, matchesKey, wrapTextWithAnsi, type Color, type Component, type TUI, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { framePlacement, frameRows, fitLabel, hintBar, placeWidth, railRows, scrollWindow } from "./frame.ts";
import { forgetCopyProjection, rememberFrameCopy } from "./copy.ts";

/**
 * Egregore's own prompts: a line of text, a choice and a yes/no question.
 *
 * They replace Pi's built-in dialogs (`ctx.ui.input`, `select`, `confirm`), which draw
 * without Frame. By default each one takes the composer's place (the `input`
 * placement), like a question in consult or a note on it. A text prompt may opt into
 * the `panel` placement for a standalone startup decision. Outside the terminal UI
 * they fall back to Pi's dialogs, which know how to ask in RPC and print modes.
 *
 * Use these instead of `ctx.ui.input/select/confirm/editor`; a test enforces it.
 */
type Ui = Pick<ExtensionContext, "mode" | "ui">;
export type DialogOptions = { color?: Color; detail?: string };
export type TextDialogOptions = DialogOptions & { placeholder?: string; placement?: "input" | "panel" };
const INPUT_PLACEMENT = framePlacement("input");

/** The frame every prompt shares: detail lines, then the body, keys in the footer. */
function dialogFrame(theme: Theme, width: number, title: string, body: string[], hint: string, options: DialogOptions,
  placement = INPUT_PLACEMENT): { rows: string[]; inset: number; detailCount: number } {
  const inset = width >= 28 ? 1 : 0;
  const color = options.color ?? theme.colors.accent;
  const inner = Math.max(1, width - 2 - 2 * inset);
  const detail = options.detail ? wrapTextWithAnsi(theme.fg("muted", options.detail), inner) : [];
  const allRows = [...detail, ...(detail.length ? [""] : []), ...body];
  const rows = frameRows({ theme, width, rows: allRows, inset, color, weight: placement.weight,
    corners: {
      topLeft: theme.style(` ${fitLabel(title, Math.max(4, inner - 2))} `, { fg: color, bold: true }),
      bottomLeft: hint ? theme.fg("muted", ` ${fitLabel(hint, Math.max(4, inner))} `) : "",
    } });
  return { rows, inset, detailCount: detail.length ? detail.length + 1 : 0 };
}

/** One line of text. Enter saves (an empty line is a valid answer); Esc cancels. */
export class TextDialog implements Component {
  private input: Input;
  private copyRevision = 0;
  focused = false;
  constructor(private tui: TUI, private theme: Theme, private title: string, value: string, placeholder: string,
    private options: TextDialogOptions, private done: (value: string | undefined) => void) {
    this.input = new Input({ prompt: "", placeholder });
    this.input.setValue(value);
    this.input.handleInput("\x1b[F"); // End: you add to the current value, not in front of it
    this.input.onSubmit = text => this.done(text);
  }
  invalidate(): void {}
  handleInput(data: string): void {
    if (matchesKey(data, Key.escape)) return this.done(undefined);
    this.input.handleInput(data); this.tui.requestRender();
  }
  render(width: number): string[] {
    this.input.focused = this.focused;
    const box = width;
    if (box <= 0) { forgetCopyProjection(this); return []; }
    width = placeWidth(width);
    const inset = width >= 28 ? 1 : 0;
    const inner = Math.max(4, width - 2 - 2 * inset);
    const color = this.options.color ?? this.theme.colors.accent;
    const line = this.theme.style("❯ ", { fg: color, bold: true }) + (this.input.render(Math.max(2, inner - 2))[0] ?? "");
    const hint = hintBar([
      { key: "↵", label: "save", pin: true },
      { key: "Esc", label: "cancel", pin: true },
    ], inner);
    const framed = dialogFrame(this.theme, width, this.title, [line], hint, this.options, framePlacement(this.options.placement ?? "input"));
    const rows = railRows(framed.rows, box);
    return rememberFrameCopy(this, "pi-egregore:dialog-text", box, rows, ++this.copyRevision, { inset: framed.inset, rail: 1 });
  }
}

/** A short list. ↑↓, tap/click, wheel or a number picks; Enter chooses; Esc cancels. */
export class ChoiceDialog implements Component {
  private selected = 0;
  private scrollOffset = 0;
  private rowTargets = new Map<number, number>();
  private copyRevision = 0;
  focused = false;
  constructor(private tui: TUI, private theme: Theme, private title: string, private choices: string[],
    private options: DialogOptions, private done: (value: string | undefined) => void) {}
  invalidate(): void {}
  handleInput(data: string): void {
    const count = this.choices.length;
    if (matchesKey(data, Key.escape)) return this.done(undefined);
    if (!count) return;
    if (matchesKey(data, Key.enter)) return this.done(this.choices[this.selected]);
    if (matchesKey(data, Key.up) || data === "k") this.selected = (this.selected - 1 + count) % count;
    else if (matchesKey(data, Key.down) || data === "j") this.selected = (this.selected + 1) % count;
    else if (matchesKey(data, Key.pageUp)) this.selected = Math.max(0, this.selected - 5);
    else if (matchesKey(data, Key.pageDown)) this.selected = Math.min(count - 1, this.selected + 5);
    else if (/^[1-9]$/.test(data) && Number(data) <= count) return this.done(this.choices[Number(data) - 1]);
    this.tui.requestRender();
  }
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const count = this.choices.length;
    if (!count) return undefined;
    if (event.type === "wheel" && event.wheelDelta) {
      const delta = event.wheelDelta < 0 ? -1 : 1;
      this.selected = Math.max(0, Math.min(count - 1, this.selected + delta));
      this.tui.requestRender();
      return { handled: true };
    }
    if (event.button === "left" && (event.type === "press" || event.type === "click")) {
      const target = this.rowTargets.get(event.y);
      if (target !== undefined) {
        this.selected = target;
        if (event.type === "click") this.done(this.choices[target]);
        else this.tui.requestRender();
        return { handled: true };
      }
    }
    return undefined;
  }
  render(width: number): string[] {
    const box = width;
    if (box <= 0) { forgetCopyProjection(this); return []; }
    width = placeWidth(width);
    const inset = width >= 28 ? 1 : 0;
    const color = this.options.color ?? this.theme.colors.accent;
    const inner = Math.max(1, width - 2 - 2 * inset);
    const detailLines = this.options.detail ? wrapTextWithAnsi(this.theme.fg("muted", this.options.detail), inner).length + 1 : 0;
    const room = Math.max(2, INPUT_PLACEMENT.rows(this.tui.terminal.rows) - 2 - detailLines);
    const win = scrollWindow(this.choices.length, this.selected, room, this.scrollOffset);
    this.scrollOffset = win.offset;
    const numbered = this.choices.length <= 9;
    const rows = this.choices.slice(win.start, win.end).map((choice, k) => {
      const i = win.start + k, on = i === this.selected;
      const number = numbered ? this.theme.fg("muted", `${i + 1} `) : "";
      const prefixWidth = 2 + (numbered ? 2 : 0);
      const text = fitLabel(choice, Math.max(1, inner - prefixWidth));
      return (on ? this.theme.style("› ", { fg: color, bold: true }) : "  ") + number + (on ? this.theme.style(text, { fg: "text", bold: true }) : this.theme.fg("text", text));
    });
    const more = win.position ? `${this.selected + 1} of ${this.choices.length}` : "";
    const hint = hintBar([
      { key: "↑↓", label: "move", priority: 2 },
      { key: "↵", label: "choose", pin: true },
      ...(numbered ? [{ key: "1–9", label: "pick", priority: 3 }] : []),
      { key: "Esc", label: "cancel", pin: true },
      ...(more ? [{ label: more, priority: 1 }] : []),
    ], inner);
    const framed = dialogFrame(this.theme, width, this.title, rows, hint, this.options);
    this.rowTargets = new Map();
    const firstChoiceY = 1 + framed.detailCount;
    for (let k = 0; k < rows.length; k++) this.rowTargets.set(firstChoiceY + k, win.start + k);
    const rendered = railRows(framed.rows, box);
    return rememberFrameCopy(this, "pi-egregore:dialog-choice", box, rendered, ++this.copyRevision, { inset: framed.inset, rail: 1 });
  }
}

/** A yes/no question. Enter or y says yes; Esc or n says no. */
export class ConfirmDialog implements Component {
  private copyRevision = 0;
  focused = false;
  constructor(private theme: Theme, private title: string, private message: string,
    private options: DialogOptions, private done: (value: boolean) => void) {}
  invalidate(): void {}
  handleInput(data: string): void {
    if (matchesKey(data, Key.enter) || data === "y" || data === "Y") return this.done(true);
    if (matchesKey(data, Key.escape) || data === "n" || data === "N") return this.done(false);
  }
  render(width: number): string[] {
    const box = width;
    if (box <= 0) { forgetCopyProjection(this); return []; }
    width = placeWidth(width);
    const inset = width >= 28 ? 1 : 0;
    const inner = Math.max(1, width - 2 - 2 * inset);
    const rows = this.message ? wrapTextWithAnsi(this.theme.fg("text", this.message), inner) : [];
    const hint = hintBar([
      { key: "↵ or y", label: "yes", pin: true },
      { key: "Esc or n", label: "no", pin: true },
    ], inner);
    const framed = dialogFrame(this.theme, width, this.title, rows, hint, this.options);
    const rendered = railRows(framed.rows, box);
    return rememberFrameCopy(this, "pi-egregore:dialog-confirm", box, rendered, ++this.copyRevision, { inset: framed.inset, rail: 1 });
  }
}

/** Ask for one line of text. Resolves undefined when cancelled. */
export async function askText(ctx: Ui, title: string, value = "", options: TextDialogOptions = {}): Promise<string | undefined> {
  if (ctx.mode !== "tui") return ctx.ui.input(title, value);
  const placement = framePlacement(options.placement ?? "input");
  return ctx.ui.custom<string | undefined>((tui, theme, _kb, done) =>
    new TextDialog(tui, theme, title, value, options.placeholder ?? "", options, done), placement.custom);
}

/** Ask for one of `choices`. Resolves undefined when cancelled. */
export async function askChoice(ctx: Ui, title: string, choices: string[], options: DialogOptions = {}): Promise<string | undefined> {
  if (!choices.length) return undefined;
  if (ctx.mode !== "tui") return ctx.ui.select(title, choices);
  return ctx.ui.custom<string | undefined>((tui, theme, _kb, done) =>
    new ChoiceDialog(tui, theme, title, choices, options, done), INPUT_PLACEMENT.custom);
}

/** Ask yes or no. Cancelling is no. */
export async function askConfirm(ctx: Ui, title: string, message = "", options: DialogOptions = {}): Promise<boolean> {
  if (ctx.mode !== "tui") return ctx.ui.confirm(title, message);
  return (await ctx.ui.custom<boolean>((_tui, theme, _kb, done) =>
    new ConfirmDialog(theme, title, message, options, done), INPUT_PLACEMENT.custom)) === true;
}
