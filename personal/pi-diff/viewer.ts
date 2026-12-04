// Full-viewport diff review overlay for pi-diff: file sidebar, framed
// syntax-highlighted diff pane, inline notes, and a compose pane for
// plannotator-style review feedback.

import type { ExtensionUIContext, KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import {
  Editor,
  backgroundAnsi,
  getTerminalColorMode,
  matchesKey,
  mixColors,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type EditorTheme,
  type TUI,
} from "@earendil-works/pi-tui";
import { hunkHeader, type FileDiffStatus, type Hunk } from "./diff.ts";
import { composeFeedback, type DiffComment } from "./feedback.ts";
import { hunkChangeSpans, insertSpanBg, type Span } from "./highlight.ts";
import { fallbackFrame, loadFrameRows, type FrameRowsFn } from "./frame.ts";

export interface ViewerFile {
  path: string;
  displayPath: string;
  baseline: string | null;
  current: string | null;
  diff: import("./diff.ts").FileDiff;
  oldHl: string[];
  newHl: string[];
}

export type SendFeedback = (text: string) => void;

type Compose = { kind: "comment"; hunkIndex: number } | { kind: "feedback" };

interface ViewerDeps {
  tui: TUI;
  theme: Theme;
  keybindings: KeybindingsManager;
  frameRows: FrameRowsFn | undefined;
  files: ViewerFile[];
  send: SendFeedback;
  done: (result: "sent" | undefined) => void;
}

function padList(list: string[], n: number): string[] {
  const out = list.slice(0, n);
  while (out.length < n) out.push("");
  return out;
}

function padRow(row: string, width: number): string {
  const pad = width - visibleWidth(row);
  return pad > 0 ? row + " ".repeat(pad) : row;
}

/** Mirror of the app's editor theme, built from the active theme. */
function diffEditorTheme(theme: Theme): EditorTheme {
  return {
    borderColor: (text) => theme.fg("borderMuted", text),
    selectList: {
      selectedPrefix: (text) => theme.fg("accent", text),
      selectedText: (text) => theme.fg("accent", text),
      description: (text) => theme.fg("muted", text),
      scrollInfo: (text) => theme.fg("muted", text),
      noMatch: (text) => theme.fg("muted", text),
    },
  };
}

/** Pre-rendered background SGR sequences for diff line tints and span emphasis. */
interface BandPalette {
  bandAdd: string;
  bandDel: string;
  spanAdd: string;
  spanDel: string;
}

function highlightPalette(theme: Theme): BandPalette {
  const c = theme.colors;
  const mode = getTerminalColorMode();
  // Span emphasis blends the band toward the vivid fg color, NOT toward the
  // text color: mixing toward `text` produced near-white spans in dark themes
  // (white text on white bg). Building on the band keeps the emphasis
  // appearance-correct — more saturated than the band, still dark enough
  // (light enough on light themes) for the line's text to stay readable.
  return {
    bandAdd: backgroundAnsi(c.toolSuccessBg, mode),
    bandDel: backgroundAnsi(c.toolErrorBg, mode),
    spanAdd: backgroundAnsi(mixColors(c.toolSuccessBg, c.success, 0.55), mode),
    spanDel: backgroundAnsi(mixColors(c.toolErrorBg, c.error, 0.55), mode),
  };
}

export class DiffViewer {
  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly kb: KeybindingsManager;
  private readonly frame: FrameRowsFn;
  private readonly files: ViewerFile[];
  private readonly send: SendFeedback;
  private readonly done: (result: "sent" | undefined) => void;
  private readonly editor: Editor;
  private readonly scrollTop = new Map<string, number>();
  private readonly comments: DiffComment[] = [];

  private selFile = 0;
  private focus: "sidebar" | "diff" = "sidebar";
  private sidebarTop = 0;
  private compose: Compose | null = null;
  private flash: string | undefined;
  private version = 0;
  private cacheKey = "";
  private cached: string[] = [];
  // Viewport facts from the last build, for input-time scroll math.
  private lastContentLen = 0;
  private lastInterior = 1;
  private lastTop = 0;
  private lastHunkStarts: number[] = [];
  private readonly spansCache = new Map<string, Map<number, Map<number, Span[]>>>();
  /** Active file filter; null = off. While editing, keystrokes append to it. */
  private filterText: string | null = null;
  private filterEditing = false;

  constructor(deps: ViewerDeps) {
    this.tui = deps.tui;
    this.theme = deps.theme;
    this.kb = deps.keybindings;
    this.frame = deps.frameRows ?? fallbackFrame;
    this.files = deps.files;
    this.send = deps.send;
    this.done = deps.done;
    this.editor = new Editor(deps.tui, diffEditorTheme(deps.theme));
    this.editor.focused = false;
    this.editor.onSubmit = (text) => this.commitCompose(text);
  }

  // ----- component API -------------------------------------------------

  render(width: number): string[] {
    const rows = this.tui.terminal.rows;
    const key = `${width}:${rows}:${this.version}`;
    if (this.cacheKey === key) return this.cached;
    this.cached = this.build(width, rows);
    this.cacheKey = key;
    return this.cached;
  }

  invalidate(): void {
    this.version++;
    this.editor.invalidate();
  }

  handleInput(data: string): void {
    this.flash = undefined;

    if (this.compose) {
      if (this.kb.matches(data, "tui.select.cancel")) {
        this.closeCompose("cancelled");
      } else {
        this.editor.handleInput(data);
      }
      this.version++;
      this.tui.requestRender();
      return;
    }

    if (this.filterEditing) {
      if (data === "\r" || data === "\n" || this.kb.matches(data, "tui.select.confirm")) {
        this.filterEditing = false;
      } else if (matchesKey(data, "escape")) {
        this.filterText = null;
        this.filterEditing = false;
      } else if (matchesKey(data, "backspace") || data === "\x7f" || data === "\b") {
        this.filterText = (this.filterText ?? "").slice(0, -1);
      } else if (data >= " " && !data.startsWith("\x1b")) {
        this.filterText = (this.filterText ?? "") + data;
      } else {
        return;
      }
      this.version++;
      this.tui.requestRender();
      return;
    }

    if (matchesKey(data, "escape")) {
      if (this.filterText !== null) {
        this.filterText = null;
        this.sidebarTop = 0;
      } else {
        this.done(undefined);
        return;
      }
    } else if (data === "q") {
      this.done(undefined);
      return;
    } else if (data === "/") {
      this.filterText = "";
      this.filterEditing = true;
    } else if (data.startsWith("/") && data.length > 1) {
      this.flash = "overlay is open — press Esc first, then run commands";
      this.version++;
      this.tui.requestRender();
      return;
    } else if (data === "\t" || data === "\x1b[Z") {
      this.focus = this.focus === "sidebar" ? "diff" : "sidebar";
    } else if (this.kb.matches(data, "tui.select.confirm") || data === "\r") {
      if (this.focus === "sidebar") this.focus = "diff";
    } else if (this.kb.matches(data, "tui.select.up") || data === "k") {
      if (this.focus === "sidebar") this.moveSel(-1);
      else this.scrollBy(-1);
    } else if (this.kb.matches(data, "tui.select.down") || data === "j") {
      if (this.focus === "sidebar") this.moveSel(1);
      else this.scrollBy(1);
    } else if (matchesKey(data, "pageUp")) {
      this.scrollBy(-this.pageStep());
    } else if (matchesKey(data, "pageDown")) {
      this.scrollBy(this.pageStep());
    } else if (data === "[") {
      this.jumpHunk(-1);
    } else if (data === "]") {
      this.jumpHunk(1);
    } else if (data === "c") {
      this.openComment();
    } else if (data === "d") {
      this.deleteNote();
    } else if (data === "s") {
      this.openFeedback();
    } else {
      return; // unhandled key: no rerender needed
    }

    this.version++;
    this.tui.requestRender();
  }

  // ----- layout ---------------------------------------------------------

  private build(width: number, rows: number): string[] {
    const theme = this.theme;
    const totalAdd = this.files.reduce((s, f) => s + f.diff.additions, 0);
    const totalDel = this.files.reduce((s, f) => s + f.diff.deletions, 0);
    const header = this.spread(
      theme.fg("accent", "◆ pi-diff"),
      theme.fg("muted", `${this.files.length} file${this.files.length === 1 ? "" : "s"} · +${totalAdd} −${totalDel}`),
      width,
    );

    let extras: string[] = [];
    if (this.compose) {
      extras = [this.composeLabel(), ...this.editor.render(width)];
    }

    const framesH = Math.max(1, rows - 2 - extras.length);
    const interior = Math.max(1, framesH - 2);
    const sw = Math.min(34, Math.max(18, Math.floor(width / 4)));
    const dw = Math.max(16, width - sw);

    const file = this.files[this.selFile] ?? this.files[0]!;
    const pal = highlightPalette(theme);
    const contentW = Math.max(8, dw - 6); // reserve a scrollbar column
    const content = this.buildContent(file, contentW, pal);
    this.lastContentLen = content.lines.length;
    this.lastInterior = interior;
    this.lastHunkStarts = content.hunkStarts;

    const view = this.viewport(file, content.lines, interior);
    this.lastTop = view.top;
    const rail = this.scrollRail(content.lines.length, interior, view.top);
    const railRows = view.lines.map((row, i) => padRow(row, contentW) + " " + rail[i]);

    const focusedColor = theme.colors.borderAccent;
    const idleColor = theme.colors.borderMuted;
    const visCount = this.visible().length;
    const sidebarFrame = this.frame({
      width: sw,
      rows: this.buildSidebar(interior, sw - 4),
      corners: {
        topLeft: theme.fg(this.focus === "sidebar" ? "accent" : "muted", " Changes "),
        topRight: theme.fg("dim", `${visCount}/${this.files.length} `),
      },
      inset: 1,
      color: this.focus === "sidebar" ? focusedColor : idleColor,
      textColor: theme.colors.muted,
      minWidth: 14,
    });
    const hunkIdx = this.currentHunkIndex(content.hunkStarts, view.top);
    const diffFrame = this.frame({
      width: dw,
      rows: railRows,
      corners: {
        topLeft: theme.fg(this.focus === "diff" ? "accent" : "muted", ` ${file.displayPath} `),
        topRight: theme.fg("dim", `+${file.diff.additions} −${file.diff.deletions} `),
        bottomRight:
          content.hunkStarts.length > 0
            ? theme.fg("dim", `hunk ${hunkIdx + 1}/${content.hunkStarts.length} · line ${view.top + 1} `)
            : undefined,
      },
      inset: 1,
      color: this.focus === "diff" ? focusedColor : idleColor,
      textColor: theme.colors.muted,
      minWidth: 20,
    });

    const left = padList(sidebarFrame, framesH);
    const right = padList(diffFrame, framesH);
    const out: string[] = [header];
    for (let i = 0; i < framesH; i++) {
      out.push(truncateToWidth(padRow(left[i] ?? "", sw), sw) + truncateToWidth(padRow(right[i] ?? "", dw), dw));
    }
    out.push(...extras);
    out.push(this.footer(width));
    return out.slice(0, rows);
  }

  private buildSidebar(interior: number, w: number): string[] {
    const vis = this.visible();
    const selPos = vis.indexOf(this.selFile);
    if (selPos !== -1) {
      let top = this.sidebarTop;
      if (selPos < top) top = selPos;
      if (selPos >= top + interior) top = selPos - interior + 1;
      this.sidebarTop = Math.max(0, top);
    }

    const rows: string[] = [];
    if (vis.length === 0) {
      rows.push(this.theme.fg("dim", "no matching files"));
    }
    const end = Math.min(vis.length, this.sidebarTop + interior);
    for (let i = this.sidebarTop; i < end; i++) rows.push(this.fileRow(vis[i]!, w));
    while (rows.length < interior) rows.push("");
    return rows;
  }

  /** File indices passing the active filter (all files when no filter). */
  private visible(): number[] {
    if (this.filterText === null) return this.files.map((_, i) => i);
    const q = this.filterText.toLowerCase();
    const vis: number[] = [];
    this.files.forEach((f, i) => {
      if (f.displayPath.toLowerCase().includes(q)) vis.push(i);
    });
    return vis;
  }

  private fileRow(i: number, w: number): string {
    const theme = this.theme;
    const f = this.files[i]!;
    const selected = i === this.selFile;
    const letter =
      f.diff.status === "created" ? "A" : f.diff.status === "deleted" ? "D" : f.diff.status === "unchanged" ? "·" : "M";
    const notes = this.comments.reduce((n, c) => (c.file === f.path ? n + 1 : n), 0);
    const noteRaw = notes > 0 ? ` ✎${notes}` : "";
    const countsRaw = `+${f.diff.additions} −${f.diff.deletions}`;
    const name = truncateToWidth(f.displayPath, Math.max(1, w - countsRaw.length - noteRaw.length - 4));
    const marker = selected ? theme.fg("accent", "▸ ") : "  ";
    const letterStyled =
      f.diff.status === "created"
        ? theme.fg("success", letter)
        : f.diff.status === "deleted"
          ? theme.fg("error", letter)
          : theme.fg(selected ? "accent" : "muted", letter);
    const nameStyled = selected ? theme.fg("accent", name) : name;
    const counts =
      (f.diff.additions > 0 ? theme.fg("success", `+${f.diff.additions}`) : theme.fg("dim", "+0")) +
      (f.diff.deletions > 0 ? theme.fg("error", ` −${f.diff.deletions}`) : theme.fg("dim", " −0"));
    const noteMark = notes > 0 ? theme.fg("accent", noteRaw) : "";
    return padRow(`${marker}${letterStyled} ${nameStyled}`, w - countsRaw.length - noteRaw.length) + counts + noteMark;
  }

  private buildContent(file: ViewerFile, w: number, pal: BandPalette): { lines: string[]; hunkStarts: number[] } {
    const theme = this.theme;
    const lines: string[] = [];
    const hunkStarts: number[] = [];

    for (const c of this.comments) {
      if (c.file === file.path && c.hunkIndex === -1) lines.push(...this.noteLines(c, w));
    }

    if (file.diff.hunks.length === 0) {
      lines.push(
        theme.fg(
          "dim",
          file.diff.status === "unchanged" ? "No differences vs session baseline (reverted?)" : "No changes.",
        ),
      );
    }

    const oldW = Math.max(1, String(Math.max(1, file.oldHl.length)).length);
    const newW = Math.max(1, String(Math.max(1, file.newHl.length)).length);

    file.diff.hunks.forEach((hunk, hi) => {
      hunkStarts.push(lines.length);
      for (const c of this.comments) {
        if (c.file === file.path && c.hunkIndex === hi) lines.push(...this.noteLines(c, w));
      }
      lines.push(theme.fg("muted", hunkHeader(hunk)));
      const changeSpans = this.spansFor(file, hi, hunk);
      for (const [li, l] of hunk.lines.entries()) {
        const bodyW = Math.max(1, w - oldW - newW - 4);
        const src =
          l.kind === "del"
            ? (file.oldHl[(l.oldLine ?? 1) - 1] ?? l.text)
            : (file.newHl[(l.newLine ?? 1) - 1] ?? l.text);
        const changed = l.kind !== "ctx";
        const gutter =
          String(l.oldLine ?? "").padStart(oldW) + " " + String(l.newLine ?? "").padStart(newW);
        const gutterStyled = changed
          ? theme.bold(theme.fg(l.kind === "add" ? "success" : "error", `${gutter} `))
          : theme.fg("dim", `${gutter} `);
        const sign = l.kind === "add" ? "+" : l.kind === "del" ? "-" : " ";
        const signStyled =
          l.kind === "add"
            ? theme.fg("success", sign)
            : l.kind === "del"
              ? theme.fg("error", sign)
              : theme.fg("dim", sign);
        const body = truncateToWidth(src, bodyW);
        let rendered: string;
        if (changed) {
          const bandSgr = l.kind === "add" ? pal.bandAdd : pal.bandDel;
          const spanSgr = l.kind === "add" ? pal.spanAdd : pal.spanDel;
          const spans = changeSpans.get(li);
          const banded =
            spans && spans.length > 0 ? insertSpanBg(body, spans, spanSgr, bandSgr) : bandSgr + body;
          rendered = padRow(banded, bodyW) + "\x1b[49m";
        } else {
          rendered = body;
        }
        lines.push(gutterStyled + signStyled + " " + rendered);
      }
    });

    return { lines, hunkStarts };
  }

  private spansFor(file: ViewerFile, hunkIndex: number, hunk: Hunk): Map<number, Span[]> {
    let perFile = this.spansCache.get(file.path);
    if (!perFile) {
      perFile = new Map();
      this.spansCache.set(file.path, perFile);
    }
    let spans = perFile.get(hunkIndex);
    if (!spans) {
      spans = hunkChangeSpans(hunk);
      perFile.set(hunkIndex, spans);
    }
    return spans;
  }

  private noteLines(c: DiffComment, w: number): string[] {
    const out: string[] = [];
    const bodyW = Math.max(1, w - 2);
    let first = true;
    for (const raw of c.text.split("\n")) {
      for (const seg of wrapTextWithAnsi(raw, bodyW)) {
        out.push((first ? this.theme.fg("accent", "▌ ") : "  ") + seg);
        first = false;
      }
    }
    return out;
  }

  private viewport(file: ViewerFile, lines: string[], interior: number): { top: number; lines: string[] } {
    const maxTop = Math.max(0, lines.length - interior);
    const top = Math.min(this.scrollTop.get(file.path) ?? 0, maxTop);
    this.scrollTop.set(file.path, top);
    const sliced = lines.slice(top, top + interior);
    while (sliced.length < interior) sliced.push("");
    return { top, lines: sliced };
  }

  // ----- input actions ----------------------------------------------------

  private moveSel(dir: number): void {
    const vis = this.visible();
    if (vis.length === 0) return;
    const pos = vis.indexOf(this.selFile);
    const next = pos === -1 ? 0 : Math.min(vis.length - 1, Math.max(0, pos + dir));
    this.selFile = vis[next]!;
  }

  private pageStep(): number {
    return Math.max(1, Math.floor(this.lastInterior / 2));
  }

  private scrollRail(contentLen: number, interior: number, top: number): string[] {
    if (contentLen <= interior) return Array.from({ length: interior }, () => "");
    const thumbSize = Math.max(1, Math.round((interior / contentLen) * interior));
    const maxPos = Math.max(0, interior - thumbSize);
    const pos = Math.round((top / Math.max(1, contentLen - interior)) * maxPos);
    return Array.from({ length: interior }, (_, i) =>
      i >= pos && i < pos + thumbSize
        ? this.theme.fg("scrollbarThumb", "▐")
        : this.theme.fg("scrollbarTrack", "│"),
    );
  }

  private scrollBy(delta: number): void {
    const file = this.files[this.selFile];
    if (!file) return;
    const maxTop = Math.max(0, this.lastContentLen - this.lastInterior);
    const top = Math.min(Math.max(0, (this.scrollTop.get(file.path) ?? 0) + delta), maxTop);
    this.scrollTop.set(file.path, top);
  }

  private jumpHunk(dir: number): void {
    const file = this.files[this.selFile];
    if (!file || this.lastHunkStarts.length === 0) {
      this.flash = "no hunks in this file";
      return;
    }
    const cur = this.currentHunkIndex(this.lastHunkStarts, this.lastTop);
    const target = Math.min(this.lastHunkStarts.length - 1, Math.max(0, cur + dir));
    this.scrollTop.set(file.path, Math.max(0, this.lastHunkStarts[target]! - 1));
  }

  private currentHunkIndex(hunkStarts: number[], top: number): number {
    let idx = 0;
    for (let i = 0; i < hunkStarts.length; i++) {
      if (hunkStarts[i]! <= top) idx = i;
    }
    return idx;
  }

  /** Hunk the user is "on": nearest to the viewport top when in the diff pane, file-level otherwise. */
  private anchorHunkIndex(): number {
    if (this.focus !== "diff" || this.lastHunkStarts.length === 0) return -1;
    for (let i = 0; i < this.lastHunkStarts.length; i++) {
      if (this.lastHunkStarts[i]! >= this.lastTop) return i;
    }
    return this.lastHunkStarts.length - 1;
  }

  private openComment(): void {
    if (!this.files[this.selFile]) return;
    this.compose = { kind: "comment", hunkIndex: this.anchorHunkIndex() };
    this.editor.setText("");
    this.editor.focused = true;
  }

  private openFeedback(): void {
    if (this.comments.length === 0) {
      this.flash = "add a note first — press c";
      return;
    }
    this.compose = { kind: "feedback" };
    this.editor.setText(composeFeedback(this.files, this.comments));
    this.editor.focused = true;
  }

  private deleteNote(): void {
    const file = this.files[this.selFile];
    if (!file) return;
    const hunkIndex = this.anchorHunkIndex();
    for (let i = this.comments.length - 1; i >= 0; i--) {
      const c = this.comments[i]!;
      if (c.file === file.path && c.hunkIndex === hunkIndex) {
        this.comments.splice(i, 1);
        this.flash = "note removed";
        return;
      }
    }
    this.flash = "no note at this anchor";
  }

  private closeCompose(message: string): void {
    this.compose = null;
    this.editor.focused = false;
    this.editor.setText("");
    this.flash = message;
  }

  private commitCompose(text: string): void {
    const compose = this.compose;
    const trimmed = text.trim();
    this.compose = null;
    this.editor.focused = false;
    this.editor.setText("");
    if (!compose || !trimmed) {
      this.flash = "discarded empty note";
      return;
    }
    if (compose.kind === "comment") {
      const file = this.files[this.selFile]!;
      const existing = this.comments.findIndex(
        (c) => c.file === file.path && c.hunkIndex === compose.hunkIndex,
      );
      if (existing >= 0) this.comments[existing]!.text = trimmed;
      else this.comments.push({ file: file.path, hunkIndex: compose.hunkIndex, text: trimmed });
      this.flash = "note saved";
    } else {
      this.send(trimmed);
      this.done("sent");
      return;
    }
    this.version++;
    this.tui.requestRender();
  }

  // ----- chrome -------------------------------------------------------------

  private composeLabel(): string {
    if (this.compose?.kind === "feedback") {
      return (
        this.theme.fg("accent", " Review feedback ") +
        this.theme.fg("dim", "— Enter send to agent · Esc cancel ")
      );
    }
    const file = this.files[this.selFile];
    const hunkIndex = this.compose?.kind === "comment" ? this.compose.hunkIndex : -1;
    const anchor = hunkIndex === -1 ? "general note" : `hunk ${hunkIndex + 1}`;
    return (
      this.theme.fg("accent", ` Note on ${file?.displayPath ?? ""} · ${anchor} `) +
      this.theme.fg("dim", "— Enter save · Esc cancel ")
    );
  }

  private hints(): string {
    if (this.filterEditing) return "type to filter files · Enter apply · Esc clear";
    return "↑↓ move · Tab pane · [/] hunk · / filter · c note · d del · s send · Esc close";
  }

  private footer(width: number): string {
    const left = this.filterEditing
      ? this.theme.fg("accent", ` /${this.filterText ?? ""}▌ `)
      : this.flash
        ? this.theme.fg("warning", ` ${this.flash} `)
        : "";
    return this.spread(left, this.theme.fg("dim", this.hints()), width);
  }

  private spread(left: string, right: string, width: number): string {
    const lw = visibleWidth(left);
    const rightFitted = truncateToWidth(right, Math.max(0, width - lw));
    const mid = " ".repeat(Math.max(0, width - lw - visibleWidth(rightFitted)));
    return left + mid + rightFitted;
  }
}

export async function runDiffViewer(
  ui: ExtensionUIContext,
  files: ViewerFile[],
  send: SendFeedback,
): Promise<"sent" | undefined> {
  const frameRows = await loadFrameRows();
  return await ui.custom<"sent" | undefined>(
    (tui, theme, keybindings, done) =>
      new DiffViewer({ tui, theme, keybindings, frameRows, files, send, done }),
    {
      overlay: true,
      overlayOptions: {
        width: "100%",
        maxHeight: "100%",
        anchor: "top-left",
        row: 0,
        col: 0,
        margin: 0,
      },
    },
  );
}

export type { FileDiffStatus };
