// The /diff workbench: a repo read model on the left, a proof sheet on the
// right. Changes, Branches, Commits and Stash come from one git snapshot; the
// review stream carries a line cursor, exact-line marginalia, review marks and
// a send sheet that hands the person's question to the live agent.
//
// The surface owns presentation, focus and pointer routing only. Git reads and
// writes belong to repo.ts / index.ts; notes and review marks belong to this
// open session and are never persisted.

import type { ExtensionUIContext, KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import {
  Editor,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type EditorTheme,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { type DiffLine, type FileDiffStatus, type Hunk } from "./diff.ts";
import { composeFeedback, type DiffComment, type ReviewAnchor } from "./feedback.ts";
import { changeSpans, wrapSpans, type Span } from "./emphasis.ts";
import { fallbackFrame, loadFrameRows, type FrameRowsFn } from "./frame.ts";
import { hunkKey, ReviewBook, reviewRail, reviewHunks, type FileReviewState } from "./review.ts";
import { Ledger, ledgerLine, ledgerTime, type LedgerActor, type LedgerEvent } from "./ledger.ts";
import type { OpResult } from "./ops.ts";

export interface ViewerFile {
  path: string;
  displayPath: string;
  baseline: string | null;
  current: string | null;
  diff: import("./diff.ts").FileDiff;
  /** One side had a NUL byte; the stream says so instead of drawing bytes. */
  binary?: boolean;
}

export type SendFeedback = (text: string) => void;

export interface WorkbenchChange {
  path: string;
  displayPath: string;
  oldPath?: string;
  /** Index and worktree status letters, e.g. "M ", " M", "MM", "??". */
  letters: string;
  untracked: boolean;
  unmerged: boolean;
}

export interface WorkbenchBranch {
  name: string;
  current: boolean;
  upstream: string;
  subject: string;
}

export interface WorkbenchCommit {
  hash: string;
  short: string;
  author: string;
  relative: string;
  subject: string;
}

export interface WorkbenchStash {
  ref: string;
  subject: string;
}

export interface RepoView {
  branch: string | null;
  head: string | null;
  upstream: string;
  ahead: number;
  behind: number;
  changes: WorkbenchChange[];
  branches: WorkbenchBranch[];
  commits: WorkbenchCommit[];
  stashes: WorkbenchStash[];
  /** Shown when the repo read succeeded but something is worth saying. */
  notice?: string;
}

export interface BranchView {
  commits: WorkbenchCommit[];
  files: ViewerFile[];
}

/** The owner's git operations. The surface never builds a command itself. */
export interface WorkbenchOps {
  stageFile(change: WorkbenchChange, signal?: AbortSignal): Promise<OpResult>;
  unstageFile(change: WorkbenchChange, signal?: AbortSignal): Promise<OpResult>;
  stageHunk(path: string, line: number, side: "new" | "old", signal?: AbortSignal): Promise<OpResult>;
  unstageHunk(path: string, line: number, side: "new" | "old", signal?: AbortSignal): Promise<OpResult>;
  commit(message: string, amend: boolean, signal?: AbortSignal): Promise<OpResult>;
  stashCreate(message: string, signal?: AbortSignal): Promise<OpResult>;
  stashApply(stash: WorkbenchStash, pop: boolean, signal?: AbortSignal): Promise<OpResult>;
  stashDrop(stash: WorkbenchStash, signal?: AbortSignal): Promise<OpResult>;
  discard(change: WorkbenchChange, signal?: AbortSignal): Promise<OpResult>;
  checkout(branch: WorkbenchBranch, signal?: AbortSignal): Promise<OpResult>;
  createBranch(name: string, signal?: AbortSignal): Promise<OpResult>;
  deleteBranch(branch: WorkbenchBranch, signal?: AbortSignal): Promise<OpResult>;
  undoCommit(signal?: AbortSignal): Promise<OpResult>;
}

/**
 * Everything the surface asks the owner for. `repo === null` means the session
 * fallback: the working directory is not a git work tree, so only this
 * session's edit baselines are reviewable.
 */
export interface WorkbenchData {
  repo: RepoView | null;
  sessionFiles: ViewerFile[];
  /** Agent/tool events already known when the workbench opens. */
  activity?: LedgerEvent[];
  loadChange(change: WorkbenchChange, signal: AbortSignal): Promise<ViewerFile>;
  loadCommit(commit: WorkbenchCommit, signal: AbortSignal): Promise<ViewerFile[]>;
  loadStash(stash: WorkbenchStash, signal: AbortSignal): Promise<ViewerFile[]>;
  loadBranch(branch: WorkbenchBranch, signal: AbortSignal): Promise<BranchView>;
  refresh(signal: AbortSignal): Promise<RepoView | null>;
  /** Present only inside a git work tree. */
  ops?: WorkbenchOps;
  /** A destructive action must come back through the person. */
  confirm?(title: string, message: string): Promise<boolean>;
}

type Pane = "changes" | "branches" | "commits" | "stash" | "diff";
type ListPane = Exclude<Pane, "diff">;
type Compose =
  | { kind: "note"; fileIndex: number; hunkIndex: number; lineIndex?: number; line?: DiffLine }
  | { kind: "send" }
  | { kind: "commit"; amend: boolean }
  | { kind: "stash" }
  | { kind: "branch" };

type RowAnchor =
  | { kind: "file"; fileIndex: number }
  | { kind: "hunk"; fileIndex: number; hunkIndex: number }
  | {
      kind: "line";
      fileIndex: number;
      hunkIndex: number;
      lineIndex: number;
      line: DiffLine;
    };

interface PaneRect {
  pane: Pane | "ledger";
  x: number;
  y: number;
  width: number;
  height: number;
  /** First content row (frame top + 1). */
  rowsTop: number;
  rows: number;
}

interface HunkAnchor {
  fileIndex: number;
  hunkIndex: number;
  /** Content line where the hunk header starts. */
  line: number;
}

interface DiffView {
  key: string;
  label: string;
  files: ViewerFile[];
  notice?: string;
}

interface ViewerDeps {
  tui: TUI;
  theme: Theme;
  keybindings: KeybindingsManager;
  frameRows: FrameRowsFn | undefined;
  data: WorkbenchData;
  send: SendFeedback;
  done: (result: "sent" | undefined) => void;
}

const INDEX_WORKERS = 3;
const MAX_SEND_NOTES = 5;

function padList(list: string[], n: number): string[] {
  const out = list.slice(0, n);
  while (out.length < n) out.push("");
  return out;
}

function padRow(row: string, width: number): string {
  const pad = width - visibleWidth(row);
  return pad > 0 ? row + " ".repeat(pad) : row;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

function lineNumber(line: DiffLine): { value: number; side: "new" | "old" } | undefined {
  if (line.newLine !== undefined) return { value: line.newLine, side: "new" };
  if (line.oldLine !== undefined) return { value: line.oldLine, side: "old" };
  return undefined;
}

export class DiffViewer {
  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly kb: KeybindingsManager;
  private readonly frame: FrameRowsFn;
  private readonly data: WorkbenchData;
  private readonly send: SendFeedback;
  private readonly done: (result: "sent" | undefined) => void;
  private readonly editor: Editor;
  private readonly review = new ReviewBook();
  private readonly ledger = new Ledger();
  private readonly comments: DiffComment[] = [];
  private readonly scrollTop = new Map<string, number>();
  private readonly cursorByView = new Map<string, number>();
  private readonly spansCache = new Map<string, Map<number, Map<number, Span[]>>>();
  private readonly cache = new Map<string, ViewerFile>();

  private repo: RepoView | null;
  private commits: WorkbenchCommit[];
  private commitsFrom: string | null = null;
  private pane: Pane = "changes";
  private sel: Record<ListPane, number> = { changes: 0, branches: 0, commits: 0, stash: 0 };
  private listTop: Record<ListPane, number> = { changes: 0, branches: 0, commits: 0, stash: 0 };
  private view: DiffView;
  private loading = false;
  private loadError: string | undefined;
  private loadSeq = 0;
  private controller: AbortController | undefined;
  private indexController: AbortController | undefined;
  private indexProgress = { done: 0, total: 0 };
  private compose: Compose | null = null;
  private sendAnchor: ReviewAnchor | undefined;
  private ledgerOpen = false;
  private ledgerFocus = false;
  private ledgerSel = 0;
  private ledgerTop = 0;
  private busy = false;
  private opController: AbortController | undefined;
  private flash: string | undefined;
  private version = 0;
  private cacheKey = "";
  private cached: string[] = [];
  // Viewport facts from the last build, for input-time scroll and pointer math.
  private lastContentLen = 0;
  private lastInterior = 1;
  private lastTop = 0;
  private lastHunks: HunkAnchor[] = [];
  private lastRows: (RowAnchor | null)[] = [];
  private cursor = 0;
  private rects: PaneRect[] = [];
  /** Active changes filter; null = off. While editing, keystrokes append to it. */
  private filterText: string | null = null;
  private filterEditing = false;

  constructor(deps: ViewerDeps) {
    this.tui = deps.tui;
    this.theme = deps.theme;
    this.kb = deps.keybindings;
    this.frame = deps.frameRows ?? fallbackFrame;
    this.data = deps.data;
    this.send = deps.send;
    this.done = deps.done;
    this.repo = deps.data.repo;
    for (const event of deps.data.activity ?? []) this.ledger.add(event);
    this.commits = deps.data.repo?.commits ?? [];
    this.editor = new Editor(deps.tui, diffEditorTheme(deps.theme));
    this.editor.focused = false;
    this.editor.onSubmit = (text) => this.commitCompose(text);
    this.view = this.initialView();
    if (this.repo) {
      void this.loadView().then(() => this.startIndex());
    } else {
      for (const file of this.data.sessionFiles) this.cache.set(file.path, file);
      this.review.observe(this.data.sessionFiles);
    }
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

  dispose(): void {
    this.controller?.abort();
    this.controller = undefined;
    this.indexController?.abort();
    this.indexController = undefined;
    this.opController?.abort();
    this.opController = undefined;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.compose || this.filterEditing) return undefined;
    const target = this.paneAt(event.x, event.y);
    if (!target) return undefined;

    if (target.pane === "ledger") {
      this.ledgerFocus = true;
      if (event.type === "wheel") this.moveLedger(Math.sign(event.wheelDelta ?? 0));
      if (event.type === "click") {
        const row = event.y - target.rowsTop;
        const count = this.ledger.newestFirst().length;
        if (row >= 0 && row < target.rows) {
          this.ledgerSel = clamp(this.ledgerTop + row, 0, Math.max(0, count - 1));
        }
      }
      this.version++;
      this.tui.requestRender();
      return { handled: true, focus: true };
    }

    if (event.type === "wheel") {
      const delta = event.wheelDelta ?? 0;
      if (delta === 0) return { handled: true };
      if (target.pane === "diff") this.moveCursor(delta);
      else {
        this.pane = target.pane;
        this.moveSel(Math.sign(delta));
      }
      this.version++;
      this.tui.requestRender();
      return { handled: true };
    }

    if (event.type === "click") {
      this.ledgerFocus = false;
      const row = event.y - target.rowsTop;
      if (target.pane !== "diff") {
        this.pane = target.pane;
        const count = this.listLength(target.pane);
        if (row >= 0 && row < Math.min(target.rows, count)) {
          const index = this.listTop[target.pane] + row;
          if (index < count) this.setSelection(target.pane, index);
        }
        void this.loadView();
      } else {
        this.pane = "diff";
        this.setCursor(this.lastTop + Math.max(0, row));
      }
      this.version++;
      this.tui.requestRender();
      return { handled: true, focus: true };
    }

    return undefined;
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
      this.sel.changes = 0;
      this.listTop.changes = 0;
      this.version++;
      this.tui.requestRender();
      return;
    }

    if (this.ledgerFocus) {
      if (data === "@" || matchesKey(data, "escape")) {
        this.ledgerFocus = false;
        this.ledgerOpen = false;
      } else if (this.kb.matches(data, "tui.select.up") || data === "k") {
        this.moveLedger(-1);
      } else if (this.kb.matches(data, "tui.select.down") || data === "j") {
        this.moveLedger(1);
      } else if (matchesKey(data, "pageUp")) {
        this.moveLedger(-5);
      } else if (matchesKey(data, "pageDown")) {
        this.moveLedger(5);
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
      } else if (this.pane === "diff" && this.availablePanes().length > 1) {
        this.pane = "changes";
        this.version++;
        this.tui.requestRender();
        return;
      } else {
        this.done(undefined);
        return;
      }
    } else if (data === "q") {
      this.done(undefined);
      return;
    } else if (data === "r") {
      void this.refresh();
      return;
    } else if (data === "@") {
      this.ledgerOpen = !this.ledgerOpen;
      this.ledgerFocus = this.ledgerOpen;
      this.ledgerSel = 0;
    } else if (data === "/") {
      if (this.repo) {
        this.filterText = "";
        this.filterEditing = true;
        this.pane = "changes";
      }
    } else if (data.startsWith("/") && data.length > 1) {
      this.flash = "overlay is open — press Esc first, then run commands";
      this.version++;
      this.tui.requestRender();
      return;
    } else if (data === "\t" || data === "\x1b[Z") {
      this.cyclePane(data === "\x1b[Z" ? -1 : 1);
    } else if (data === "1" || data === "2" || data === "3" || data === "4" || data === "0") {
      const wanted: Pane | undefined =
        data === "1"
          ? "changes"
          : data === "2"
            ? "branches"
            : data === "3"
              ? "commits"
              : data === "4"
                ? "stash"
                : "diff";
      const panes = this.availablePanes();
      if (panes.includes(wanted)) {
        this.pane = wanted;
        this.ledgerFocus = false;
        void this.loadView();
      }
    } else if (this.kb.matches(data, "tui.select.confirm") || data === "\r") {
      if (this.pane === "stash") {
        void this.applyStash(false);
      } else if (this.pane !== "diff") {
        this.pane = "diff";
        this.ledgerFocus = false;
        void this.loadView();
      }
    } else if (data === " ") {
      if (this.pane === "diff") void this.toggleHunkStage();
      else if (this.pane === "changes") void this.toggleFileStage();
      else if (this.pane === "branches") void this.checkoutBranch();
    } else if (data === "C") {
      this.openCommit(false);
    } else if (data === "A") {
      this.openCommit(true);
    } else if (data === "S") {
      this.openStash();
    } else if (data === "x") {
      if (this.pane === "changes") void this.discardSelected();
    } else if (data === "n") {
      if (this.pane === "branches") this.openBranchCreate();
    } else if (data === "p") {
      if (this.pane === "stash") void this.applyStash(true);
    } else if (data === "z") {
      if (this.pane === "commits") void this.undoCommit();
    } else if (this.kb.matches(data, "tui.select.up") || data === "k") {
      if (this.pane === "diff") this.moveCursor(-1);
      else this.moveSel(-1);
    } else if (this.kb.matches(data, "tui.select.down") || data === "j") {
      if (this.pane === "diff") this.moveCursor(1);
      else this.moveSel(1);
    } else if (matchesKey(data, "pageUp")) {
      if (this.pane === "diff") this.moveCursor(-this.pageStep());
      else this.moveSel(-this.pageStep());
    } else if (matchesKey(data, "pageDown")) {
      if (this.pane === "diff") this.moveCursor(this.pageStep());
      else this.moveSel(this.pageStep());
    } else if (data === "[") {
      this.jumpHunk(-1);
    } else if (data === "]") {
      this.jumpHunk(1);
    } else if (data === "m") {
      this.toggleReview();
    } else if (data === "M") {
      this.markView(true);
    } else if (data === "U") {
      this.markView(false);
    } else if (data === "c") {
      this.openComment();
    } else if (data === "d") {
      if (this.pane === "branches") void this.deleteBranch();
      else if (this.pane === "stash") void this.dropStash();
      else this.deleteNote();
    } else if (data === "s") {
      this.openSend();
    } else {
      return; // unhandled key: no rerender needed
    }

    this.version++;
    this.tui.requestRender();
  }

  // ----- data -------------------------------------------------------------

  private initialView(): DiffView {
    if (!this.repo) {
      return {
        key: "session",
        label: `${this.data.sessionFiles.length} session file${this.data.sessionFiles.length === 1 ? "" : "s"}`,
        files: this.data.sessionFiles,
      };
    }
    return { key: "changes:0", label: "working tree", files: [] };
  }

  private selectedChange(): WorkbenchChange | undefined {
    const visible = this.visibleChanges();
    return this.changeAt(visible[this.sel.changes] ?? -1);
  }

  /** The column's row, in a repo or in the session fallback. */
  private changeAt(index: number): WorkbenchChange | undefined {
    if (index < 0) return undefined;
    if (this.repo) return this.repo.changes[index];
    const file = this.data.sessionFiles[index];
    if (!file) return undefined;
    const status = file.diff.status;
    return {
      path: file.path,
      displayPath: file.displayPath,
      letters: status === "created" ? "??" : status === "deleted" ? " D" : " M",
      untracked: status === "created",
      unmerged: false,
    };
  }

  private selectedBranch(): WorkbenchBranch | undefined {
    return this.repo?.branches[this.sel.branches];
  }

  private selectedCommit(): WorkbenchCommit | undefined {
    return this.commits[this.sel.commits];
  }

  private selectedStash(): WorkbenchStash | undefined {
    return this.repo?.stashes[this.sel.stash];
  }

  /** Load the review for the focused pane, discarding any stale result. */
  private async loadView(): Promise<void> {
    const seq = ++this.loadSeq;
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    this.loadError = undefined;
    this.loading = true;
    this.version++;
    this.tui.requestRender();

    try {
      const view = await this.loadFor(this.pane, controller.signal);
      if (seq !== this.loadSeq) return;
      if (view) {
        this.view = view;
        this.review.observe(view.files);
        this.sendAnchor = undefined;
        this.cursor = this.cursorByView.get(view.key) ?? 0;
      }
      this.loading = false;
    } catch (error) {
      if (seq !== this.loadSeq || controller.signal.aborted) return;
      this.loadError = errorText(error);
      this.loading = false;
    }
    this.version++;
    this.tui.requestRender();
  }

  private async loadFor(pane: Pane, signal: AbortSignal): Promise<DiffView | undefined> {
    if (!this.repo) {
      if (this.pane !== "changes") return undefined;
      const file = this.data.sessionFiles[this.sel.changes];
      return file ? { key: `session:${file.path}`, label: file.displayPath, files: [file] } : undefined;
    }
    if (pane === "changes") {
      const change = this.selectedChange();
      if (!change) return { key: "changes:none", label: "changes", files: [], notice: "No changes in this work tree." };
      const cached = this.cache.get(change.path);
      const file = cached ?? (await this.data.loadChange(change, signal));
      if (signal.aborted) return undefined;
      this.cache.set(change.path, file);
      this.review.observe([...this.cache.values()]);
      return { key: `change:${change.path}`, label: change.displayPath, files: [file] };
    }
    if (pane === "branches") {
      const branch = this.selectedBranch();
      if (!branch) return undefined;
      const loaded = await this.data.loadBranch(branch, signal);
      if (signal.aborted) return undefined;
      this.commits = loaded.commits;
      this.commitsFrom = branch.name;
      this.sel.commits = 0;
      return {
        key: `branch:${branch.name}`,
        label: `${branch.name} · ${loaded.files.length} file${loaded.files.length === 1 ? "" : "s"}`,
        files: loaded.files,
      };
    }
    if (pane === "commits") {
      const commit = this.selectedCommit();
      if (!commit) return undefined;
      const files = await this.data.loadCommit(commit, signal);
      return { key: `commit:${commit.hash}`, label: `${commit.short} ${commit.subject}`, files };
    }
    if (pane === "stash") {
      const stash = this.selectedStash();
      if (!stash) return undefined;
      const files = await this.data.loadStash(stash, signal);
      return { key: `stash:${stash.ref}`, label: `${stash.ref} ${stash.subject}`, files };
    }
    return undefined; // diff pane keeps the current view
  }

  private async refresh(): Promise<void> {
    const seq = ++this.loadSeq;
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    this.indexController?.abort();
    this.cache.clear();
    this.loading = true;
    this.loadError = undefined;
    this.version++;
    this.tui.requestRender();
    try {
      const repo = await this.data.refresh(controller.signal);
      if (seq !== this.loadSeq) return;
      this.repo = repo;
      this.commits = repo?.commits ?? [];
      this.commitsFrom = null;
      this.sel = { changes: 0, branches: 0, commits: 0, stash: 0 };
      this.listTop = { changes: 0, branches: 0, commits: 0, stash: 0 };
      if (!repo && this.pane !== "changes") this.pane = "changes";
      this.loading = false;
      this.flash = repo ? "repository refreshed" : "session changes only";
      this.version++;
      await this.loadView();
      this.startIndex();
      return;
    } catch (error) {
      if (seq !== this.loadSeq || controller.signal.aborted) return;
      this.loadError = errorText(error);
      this.loading = false;
    }
    this.version++;
    this.tui.requestRender();
  }

  /** Index every change in the background so file marks and the rail are honest. */
  private startIndex(): void {
    if (!this.repo) return;
    this.indexController?.abort();
    const controller = new AbortController();
    this.indexController = controller;
    const pending = this.repo.changes.filter((change) => !this.cache.has(change.path));
    this.indexProgress = { done: 0, total: pending.length };
    if (pending.length === 0) return;
    this.version++;
    this.tui.requestRender();

    const workers = Array.from({ length: Math.min(INDEX_WORKERS, pending.length) }, async () => {
      while (pending.length > 0 && !controller.signal.aborted) {
        const change = pending.shift()!;
        try {
          const file = await this.data.loadChange(change, controller.signal);
          if (controller.signal.aborted) return;
          this.cache.set(change.path, file);
          this.review.observe([...this.cache.values()]);
        } catch {
          // One unreadable change does not stop the review index.
        }
        if (controller.signal.aborted) return;
        this.indexProgress.done++;
        this.version++;
        this.tui.requestRender();
      }
    });
    void Promise.all(workers).then(() => {
      if (!controller.signal.aborted) {
        this.version++;
        this.tui.requestRender();
      }
    });
  }

  // ----- layout ---------------------------------------------------------

  private availablePanes(): Pane[] {
    const panes: Pane[] = ["changes"];
    if (this.repo) panes.push("branches", "commits", "stash");
    panes.push("diff");
    return panes;
  }

  // ----- git operations -------------------------------------------------

  private stagedCount(): number {
    return (this.repo?.changes ?? []).filter(
      (change) => change.letters[0] !== " " && change.letters[0] !== "?",
    ).length;
  }

  private hasStaged(): boolean {
    return this.stagedCount() > 0;
  }

  private focusedLine(): { line: number; side: "new" | "old" } | undefined {
    const row = this.rowAtCursor();
    if (!row || row.kind === "file") return undefined;
    const line = row.kind === "line"
      ? row.line
      : (() => {
          const hunk = this.view.files[row.fileIndex]?.diff.hunks[row.hunkIndex];
          return (
            hunk?.lines.find((entry) => entry.kind === "add" && entry.newLine !== undefined) ??
            hunk?.lines.find((entry) => entry.kind === "del" && entry.oldLine !== undefined) ??
            hunk?.lines.find((entry) => entry.newLine !== undefined || entry.oldLine !== undefined)
          );
        })();
    if (!line) return undefined;
    const at = lineNumber(line);
    return at ? { line: at.value, side: at.side } : undefined;
  }

  private async runOp(
    verb: string,
    target: string,
    run: (signal: AbortSignal) => Promise<OpResult>,
    refresh = true,
  ): Promise<void> {
    if (this.busy) {
      this.flash = "an operation is already running";
      return;
    }
    this.busy = true;
    const controller = new AbortController();
    this.opController?.abort();
    this.opController = controller;
    this.version++;
    this.tui.requestRender();
    try {
      const result = await run(controller.signal);
      this.addEvent(
        "git",
        verb,
        target,
        result.ok ? result.command : result.stderr.split("\n")[0] || "failed",
        result.ok ? "ok" : "error",
      );
      if (!result.ok) {
        this.flash = result.stderr.split("\n")[0] || `${verb} failed`;
      } else {
        if (refresh) await this.refresh();
        this.flash = `${verb} · ${target}`;
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        this.flash = errorText(error);
        this.addEvent("git", verb, target, errorText(error), "error");
      }
    } finally {
      this.busy = false;
      this.version++;
      this.tui.requestRender();
    }
  }

  private async toggleFileStage(): Promise<void> {
    const ops = this.data.ops;
    const change = this.selectedChange();
    if (!ops) {
      this.flash = "git operations need a work tree";
      return;
    }
    if (!change) return;
    const stagedOnly =
      change.letters[0] !== " " && change.letters[0] !== "?" && change.letters[1] === " ";
    const verb = stagedOnly ? "unstage" : "stage";
    await this.runOp(verb, change.displayPath, (signal) =>
      stagedOnly ? ops.unstageFile(change, signal) : ops.stageFile(change, signal),
    );
  }

  private async toggleHunkStage(): Promise<void> {
    const ops = this.data.ops;
    if (!ops) {
      this.flash = "git operations need a work tree";
      return;
    }
    if (!this.view.key.startsWith("change:")) {
      this.flash = "stage hunks from the working tree";
      return;
    }
    const change = this.selectedChange();
    const at = this.focusedLine();
    if (!change || !at) {
      this.flash = "put the cursor on a changed line";
      return;
    }
    const stage = change.untracked || change.letters[1] !== " ";
    const verb = stage ? "stage" : "unstage";
    await this.runOp(verb, `${change.displayPath}:${at.line} hunk`, (signal) =>
      stage
        ? ops.stageHunk(change.path, at.line, at.side, signal)
        : ops.unstageHunk(change.path, at.line, at.side, signal),
    );
  }

  private openCommit(amend: boolean): void {
    if (!this.data.ops) {
      this.flash = "git operations need a work tree";
      return;
    }
    if (!this.hasStaged()) {
      this.flash = amend ? "nothing staged to amend" : "stage something first";
      return;
    }
    this.compose = { kind: "commit", amend };
    this.editor.setText("");
    this.editor.focused = true;
  }

  private openStash(): void {
    if (!this.data.ops) {
      this.flash = "git operations need a work tree";
      return;
    }
    if (!this.repo?.changes.length) {
      this.flash = "nothing to stash";
      return;
    }
    this.compose = { kind: "stash" };
    this.editor.setText("");
    this.editor.focused = true;
  }

  private openBranchCreate(): void {
    if (!this.data.ops) {
      this.flash = "git operations need a work tree";
      return;
    }
    this.compose = { kind: "branch" };
    this.editor.setText("");
    this.editor.focused = true;
  }

  private async discardSelected(): Promise<void> {
    const ops = this.data.ops;
    const change = this.selectedChange();
    if (!ops || !change) return;
    const confirmed = this.data.confirm
      ? await this.data.confirm("Discard changes?", `${change.displayPath} returns to HEAD. /diff cannot undo this.`)
      : false;
    if (!confirmed) {
      this.flash = "cancelled";
      return;
    }
    await this.runOp("discard", change.displayPath, (signal) => ops.discard(change, signal));
  }

  private async applyStash(pop: boolean): Promise<void> {
    const ops = this.data.ops;
    const stash = this.selectedStash();
    if (!ops || !stash) return;
    await this.runOp(pop ? "pop" : "apply", stash.ref, (signal) => ops.stashApply(stash, pop, signal));
  }

  private async dropStash(): Promise<void> {
    const ops = this.data.ops;
    const stash = this.selectedStash();
    if (!ops || !stash) return;
    const confirmed = this.data.confirm
      ? await this.data.confirm("Drop stash?", `${stash.ref} · ${stash.subject}`)
      : false;
    if (!confirmed) {
      this.flash = "cancelled";
      return;
    }
    await this.runOp("stash drop", stash.ref, (signal) => ops.stashDrop(stash, signal));
  }

  private async checkoutBranch(): Promise<void> {
    const ops = this.data.ops;
    const branch = this.selectedBranch();
    if (!ops || !branch) return;
    if (branch.current) {
      this.flash = "already on that branch";
      return;
    }
    await this.runOp("checkout", branch.name, (signal) => ops.checkout(branch, signal));
  }

  private async deleteBranch(): Promise<void> {
    const ops = this.data.ops;
    const branch = this.selectedBranch();
    if (!ops || !branch) return;
    if (branch.current) {
      this.flash = "cannot delete the current branch";
      return;
    }
    const confirmed = this.data.confirm
      ? await this.data.confirm("Delete branch?", `${branch.name} · ${branch.subject}`)
      : false;
    if (!confirmed) {
      this.flash = "cancelled";
      return;
    }
    await this.runOp("branch delete", branch.name, (signal) => ops.deleteBranch(branch, signal));
  }

  private async undoCommit(): Promise<void> {
    const ops = this.data.ops;
    if (!ops) return;
    const confirmed = this.data.confirm
      ? await this.data.confirm("Undo the last commit?", "The commit is reset softly; its changes stay staged.")
      : false;
    if (!confirmed) {
      this.flash = "cancelled";
      return;
    }
    await this.runOp("undo commit", "HEAD", (signal) => ops.undoCommit(signal));
  }

  private build(width: number, rows: number): string[] {
    const theme = this.theme;
    const branch = this.repo?.branch ?? (this.repo?.head ? "detached" : "no commits");
    const sync = this.repo
      ? [
          branch,
          ...(this.repo.ahead > 0 ? [`↑${this.repo.ahead}`] : []),
          ...(this.repo.behind > 0 ? [`↓${this.repo.behind}`] : []),
        ].join(" ")
      : "session changes";
    const globalFiles = this.repo ? [...this.cache.values()] : this.data.sessionFiles;
    const global = this.review.totals(globalFiles);
    const indexing = this.indexProgress.total > 0 && this.indexProgress.done < this.indexProgress.total;
    const globalDone = global.hunks > 0 && global.reviewedHunks === global.hunks;
    const coverage = indexing
      ? `indexing ${this.indexProgress.done}/${this.indexProgress.total}`
      : global.hunks > 0
        ? `${globalDone ? "✓ " : ""}${global.reviewedHunks}/${global.hunks} hunks · ${global.reviewedLines}/${global.lines} lines`
        : "";
    const notes = this.comments.length;
    const header = this.spread(
      this.theme.bold(theme.fg("accent", "◆ /diff")),
      theme.fg(
        "muted",
        `${sync} · ${this.repo ? `${this.visibleChanges().length}/${this.repo.changes.length} changes` : `${this.data.sessionFiles.length} file${this.data.sessionFiles.length === 1 ? "" : "s"}`}${coverage ? ` · ${coverage}` : ""}${notes > 0 ? ` · ${notes} note${notes === 1 ? "" : "s"}` : ""}`,
      ),
      width,
    );

    let extras: string[] = [];
    if (this.compose?.kind === "send") {
      extras = [this.composeLabel(), ...this.sendNotes(width), ...this.editor.render(width)];
    } else if (this.compose) {
      extras = [this.composeLabel(), ...this.editor.render(width)];
    }

    const ledgerH = this.ledgerOpen ? clamp(Math.floor(rows * 0.28), 5, 10) : 0;
    const framesH = Math.max(1, rows - 2 - extras.length - ledgerH);
    const leftW = width < 50 ? 0 : clamp(Math.floor(width * 0.3), 24, 38);
    const out: string[] = [header];
    const rects: PaneRect[] = [];

    if (leftW === 0) {
      // Narrow terminal: the proof sheet keeps the whole width; the lists stay
      // reachable by keyboard and the footer names the focused pane.
      const diffFrame = this.buildDiff(width, framesH, width, rects, 0);
      out.push(...padList(diffFrame, framesH));
    } else {
      const stack = this.buildLeft(leftW, framesH, rects);
      const diffFrame = this.buildDiff(width - leftW, framesH, width - leftW, rects, leftW);
      const leftRows = padList(stack, framesH);
      const rightRows = padList(diffFrame, framesH);
      for (let i = 0; i < framesH; i++) {
        out.push(truncateToWidth(padRow(leftRows[i] ?? "", leftW), leftW) + (rightRows[i] ?? ""));
      }
    }

    this.rects = rects;
    out.push(...extras);
    if (this.ledgerOpen) out.push(...this.buildLedger(width, ledgerH, 1 + framesH + extras.length, rects));
    out.push(this.footer(width));
    return out.slice(0, rows);
  }

  /** Stack the list panes, dropping the lower-value ones when height is scarce. */
  private buildLeft(width: number, height: number, rects: PaneRect[]): string[] {
    const list = this.availablePanes().filter((pane): pane is ListPane => pane !== "diff");
    const room = height - list.length * 2;
    let panes: ListPane[];
    if (list.length <= 2) panes = list;
    else if (room >= 13) panes = list;
    else if (height >= 14) panes = ["changes", "commits"];
    else panes = ["changes"];

    const borders = panes.length * 2;
    const interior = Math.max(panes.length, height - borders);
    const fixed = panes.reduce((sum, pane) => sum + (pane === "changes" ? 0 : 3), 0);
    const changesRows = Math.max(3, interior - fixed);
    const lines: string[] = [];
    let y = 1;

    for (const pane of panes) {
      const rows = pane === "changes" ? changesRows : 3;
      const content = this.paneRows(pane, rows, width - 4);
      const focused = this.pane === pane;
      const frame = this.frame({
        theme: this.theme,
        width,
        rows: content,
        corners: {
          topLeft: this.theme.bold(this.theme.fg(focused ? "accent" : "muted", ` ${this.paneTitle(pane)} `)),
          topRight: this.paneRight(pane),
        },
        inset: 1,
        color: focused ? this.theme.colors.borderAccent : this.theme.colors.borderMuted,
        textColor: this.theme.colors.muted,
        minWidth: 14,
        weight: focused ? "heavy" : "light",
      });
      rects.push({ pane, x: 0, y, width, height: frame.length, rows, rowsTop: y + 1 });
      lines.push(...frame);
      y += frame.length;
    }
    return lines;
  }

  private buildDiff(width: number, height: number, contentWidth: number, rects: PaneRect[], x: number): string[] {
    const contentW = Math.max(8, width - 6);
    const interior = Math.max(1, height - 2);
    const files = this.view.files;
    const content = this.loading
      ? { lines: [this.theme.fg("muted", "Loading…")], hunks: [] as HunkAnchor[], rows: [null] as (RowAnchor | null)[] }
      : this.loadError
        ? { lines: [this.theme.fg("error", `× ${this.loadError}`)], hunks: [] as HunkAnchor[], rows: [null] as (RowAnchor | null)[] }
        : this.view.notice
          ? { lines: [this.theme.fg("muted", this.view.notice)], hunks: [] as HunkAnchor[], rows: [null] as (RowAnchor | null)[] }
          : this.buildContent(contentW, files);

    this.lastContentLen = content.lines.length;
    this.lastInterior = interior;
    this.lastHunks = content.hunks;
    this.lastRows = content.rows;
    this.normalizeCursor();

    const view = this.viewport(this.view.key, content.lines, interior);
    this.lastTop = view.top;
    const rail = this.scrollRail(content.lines.length, interior, view.top);
    const railRows = view.lines.map((row, i) => padRow(row, contentW) + " " + rail[i]);
    const hunk = this.currentHunk(content.hunks, this.cursor);
    const totals = this.review.totals(files);
    const additions = files.reduce((sum, file) => sum + file.diff.additions, 0);
    const deletions = files.reduce((sum, file) => sum + file.diff.deletions, 0);
    const railMark = reviewRail(totals);
    const topRight = this.diffTopRight(totals, railMark, additions, deletions);
    const focused = this.pane === "diff";
    const label = truncateToWidth(this.view.label, Math.max(4, width - 24));
    const frame = this.frame({
      theme: this.theme,
      width,
      rows: railRows,
      corners: {
        topLeft: this.theme.bold(this.theme.fg(focused ? "accent" : "muted", ` ${label} `)),
        topRight,
        bottomRight:
          content.hunks.length > 0
            ? this.theme.fg("dim", `hunk ${hunk + 1}/${content.hunks.length} · line ${this.cursor + 1} `)
            : undefined,
      },
      inset: 1,
      color: focused ? this.theme.colors.borderAccent : this.theme.colors.borderMuted,
      textColor: this.theme.colors.muted,
      minWidth: 20,
      weight: focused ? "heavy" : "light",
    });
    rects.push({ pane: "diff", x, y: 1, width, height: frame.length, rowsTop: 2, rows: interior });
    return frame;
  }

  private diffTopRight(
    totals: { hunks: number; reviewedHunks: number },
    rail: { bar: string },
    additions: number,
    deletions: number,
  ): string {
    const theme = this.theme;
    const parts: string[] = [this.counts(additions, deletions)];
    if (totals.hunks > 0) {
      const done = totals.reviewedHunks === totals.hunks;
      parts.push(
        theme.fg(done ? "success" : "accent", rail.bar) +
          theme.fg("dim", ` ${totals.reviewedHunks}/${totals.hunks}`),
      );
      if (done) parts.push(theme.fg("success", "✓ Reviewed"));
    }
    return parts.join(theme.fg("dim", " · ")) + " ";
  }

  private paneTitle(pane: ListPane): string {
    if (pane === "changes") return this.filterText !== null ? "Changes · filtered" : "Changes";
    return pane[0]!.toUpperCase() + pane.slice(1);
  }

  private paneRight(pane: ListPane): string {
    if (pane === "changes") {
      const visible = this.visibleChanges().length;
      const total = this.repo?.changes.length ?? this.data.sessionFiles.length;
      return this.theme.fg("dim", `${visible === total ? visible : `${visible}/${total}`} `);
    }
    if (pane === "branches") return this.theme.fg("dim", `${this.repo?.branches.length ?? 0} `);
    if (pane === "commits") {
      const label = this.commitsFrom ? `${this.commitsFrom} ` : "";
      return this.theme.fg("dim", `${this.commits.length} ${label}`);
    }
    return this.theme.fg("dim", `${this.repo?.stashes.length ?? 0} `);
  }

  private paneRows(pane: ListPane, interior: number, width: number): string[] {
    const rows: string[] = [];
    const visible = this.visibleChanges();
    const count = this.listLength(pane);
    if (count === 0) {
      const empty =
        pane === "changes"
          ? this.repo
            ? "No changes"
            : "No session edits"
          : pane === "branches"
            ? "No local branches"
            : pane === "commits"
              ? "No commits"
              : "No stashes";
      rows.push(this.theme.fg("dim", empty));
    }
    const top = this.ensureVisible(pane, interior, count);
    const end = Math.min(count, top + interior);
    for (let i = top; i < end; i++) {
      const selected = this.pane === pane && this.selIndex(pane) === i;
      if (pane === "changes") {
        const change = this.changeAt(visible[i] ?? -1);
        rows.push(change ? this.changeRow(change, selected, width) : "");
      } else if (pane === "branches") {
        const branch = this.repo?.branches[i];
        rows.push(branch ? this.listRow(selected, `${branch.current ? "*" : " "} ${branch.name}`, width) : "");
      } else if (pane === "commits") {
        const commit = this.commits[i];
        rows.push(commit ? this.listRow(selected, `${commit.short} ${commit.subject}`, width) : "");
      } else {
        const stash = this.repo?.stashes[i];
        rows.push(stash ? this.listRow(selected, `${stash.ref} ${stash.subject}`, width) : "");
      }
    }
    while (rows.length < interior) rows.push("");
    return rows;
  }

  private changeRow(change: WorkbenchChange, selected: boolean, width: number): string {
    const theme = this.theme;
    const marker = selected ? theme.fg("accent", "▸ ") : "  ";
    const cached = this.cache.get(change.path);
    const state: FileReviewState | undefined = cached ? this.review.fileState(cached) : undefined;
    const stateGlyph =
      state === "done"
        ? theme.fg("success", "✓")
        : state === "partial"
          ? theme.fg("accent", "◉")
          : state === "todo"
            ? theme.fg("dim", "○")
            : theme.fg("dim", "·");
    const letters = change.unmerged ? "UU" : change.untracked ? "??" : change.letters;
    const glyph = letters === "??" ? theme.fg("muted", letters) : theme.fg("warning", letters);
    // Counts are read from the same diff the proof sheet draws, so a row answers
    // "how much" before the file is opened. An unindexed change says nothing yet.
    const counts = cached ? this.counts(cached.diff.additions, cached.diff.deletions) : "";
    const countsW = visibleWidth(counts);
    const prefix = marker + stateGlyph + " " + glyph + " ";
    const nameWidth = Math.max(1, width - visibleWidth(prefix) - (countsW > 0 ? countsW + 1 : 0));
    const name = truncateToWidth(change.displayPath, nameWidth);
    const row = prefix + (selected ? theme.fg("accent", name) : name);
    return countsW > 0 ? padRow(row, width - countsW) + counts : row;
  }

  /** The counts grammar every diff surface shares: added green, removed red, and a
   * side with nothing on it stays dim, so a quiet file reads quietly. */
  private counts(additions: number, deletions: number): string {
    const theme = this.theme;
    return (
      (additions > 0 ? theme.fg("success", `+${additions}`) : theme.fg("dim", "+0")) +
      " " +
      (deletions > 0 ? theme.fg("error", `−${deletions}`) : theme.fg("dim", "−0"))
    );
  }

  private listRow(selected: boolean, text: string, width: number): string {
    const marker = selected ? this.theme.fg("accent", "▸ ") : "  ";
    const body = truncateToWidth(text, Math.max(1, width - 2));
    return marker + (selected ? this.theme.fg("accent", body) : body);
  }

  private buildLedger(width: number, height: number, y: number, rects: PaneRect[]): string[] {
    const interior = Math.max(1, height - 2);
    const rows = this.ledgerLines(interior, width - 4);
    const focused = this.ledgerFocus;
    const frame = this.frame({
      theme: this.theme,
      width,
      rows,
      corners: {
        topLeft: this.theme.bold(this.theme.fg(focused ? "accent" : "muted", " Activity ")),
        topRight: this.theme.fg("dim", "@ close "),
      },
      inset: 1,
      color: focused ? this.theme.colors.borderAccent : this.theme.colors.borderMuted,
      textColor: this.theme.colors.muted,
      minWidth: 20,
      weight: focused ? "heavy" : "light",
    });
    rects.push({ pane: "ledger", x: 0, y, width, height: frame.length, rowsTop: y + 1, rows: interior });
    return frame;
  }

  private ledgerLines(interior: number, width: number): string[] {
    const events = this.ledger.newestFirst();
    if (events.length === 0) {
      const rows = [this.theme.fg("dim", " No actions yet.")];
      while (rows.length < interior) rows.push("");
      return rows;
    }
    let top = this.ledgerTop;
    if (this.ledgerSel < top) top = this.ledgerSel;
    if (this.ledgerSel >= top + interior) top = this.ledgerSel - interior + 1;
    top = clamp(top, 0, Math.max(0, events.length - interior));
    this.ledgerTop = top;
    const rows: string[] = [];
    for (let i = top; i < Math.min(events.length, top + interior); i++) {
      const event = events[i]!;
      const selected = i === this.ledgerSel;
      const marker = selected ? this.theme.fg("accent", "▸ ") : "  ";
      const time = this.theme.fg("dim", ledgerTime(event.at));
      const actor = this.theme.fg(event.status === "error" ? "error" : "muted", event.actor.padEnd(5));
      const verb = this.theme.fg(event.status === "error" ? "error" : "accent", event.verb.padEnd(6));
      const rest = `${event.target}${event.detail ? `  ${event.detail}` : ""}${event.status === "error" ? "  ×" : ""}`;
      rows.push(marker + time + " " + actor + " " + verb + " " + truncateToWidth(rest, Math.max(1, width - 21)));
    }
    while (rows.length < interior) rows.push("");
    return rows;
  }

  private moveLedger(delta: number): void {
    const count = this.ledger.newestFirst().length;
    if (count === 0) return;
    this.ledgerSel = clamp(this.ledgerSel + delta, 0, count - 1);
  }

  private addEvent(actor: LedgerActor, verb: string, target: string, detail?: string, status?: "ok" | "error"): void {
    this.ledger.add({
      at: Date.now(),
      actor,
      verb,
      target,
      ...(detail ? { detail } : {}),
      ...(status ? { status } : {}),
    });
  }

  private buildContent(
    w: number,
    files: ViewerFile[],
  ): { lines: string[]; hunks: HunkAnchor[]; rows: (RowAnchor | null)[] } {
    const theme = this.theme;
    const lines: string[] = [];
    const rows: (RowAnchor | null)[] = [];
    const hunks: HunkAnchor[] = [];
    const push = (row: RowAnchor | null, text: string) => {
      rows.push(row);
      lines.push(text);
    };

    const numW = Math.max(
      1,
      ...files.flatMap((file) => file.diff.hunks.flatMap((hunk) => hunk.lines.map((line) => line.gutter.length))),
    );
    const bodyW = Math.max(1, w - numW - 3);
    const multi = files.length > 1;

    const margin = (index: number, reviewed: boolean, kind: "line" | "hunk" | "file"): string => {
      if (index === this.cursor) return theme.fg("accent", "▸");
      if (kind === "hunk") return reviewed ? theme.fg("success", "✓") : theme.fg("dim", "·");
      if (kind === "line") return reviewed ? theme.fg("success", "▏") : " ";
      return " ";
    };

    files.forEach((file, fileIndex) => {
      if (multi) {
        const index = lines.length;
        const counts = `+${file.diff.additions} −${file.diff.deletions}`;
        push(
          { kind: "file", fileIndex },
          margin(index, false, "file") + theme.fg("accent", `◆ ${file.displayPath}`) + " " + theme.fg("dim", counts),
        );
      }

      for (const comment of this.comments) {
        if (comment.file === file.path && comment.hunkIndex === -1) {
          for (const row of this.noteLines(comment, w)) push(null, " " + row);
        }
      }

      if (file.binary) {
        push(null, " " + theme.fg("dim", "Binary file — not shown"));
        return;
      }

      if (file.diff.hunks.length === 0) {
        push(
          null,
          " " +
            theme.fg(
              "dim",
              file.diff.status === "unchanged" ? "No differences vs session baseline (reverted?)" : "No changes.",
            ),
        );
        return;
      }

      file.diff.hunks.forEach((hunk, hi) => {
        const elision = theme.fg("toolDiffContext", `${" ".repeat(numW + 2)}...`);
        if ((hi === 0 && hunk.elidedBefore) || hi > 0) push(null, " " + elision);

        const reviewed = this.review.isReviewed(hunkKey(file.path, hunk));
        const headerIndex = lines.length;
        push(
          { kind: "hunk", fileIndex, hunkIndex: hi },
          margin(headerIndex, reviewed, "hunk") + theme.fg("toolDiffContext", hunk.header),
        );
        hunks.push({ fileIndex, hunkIndex: hi, line: headerIndex });

        for (const comment of this.comments) {
          if (comment.file === file.path && comment.hunkIndex === hi && comment.line === undefined) {
            for (const row of this.noteLines(comment, w)) push(null, "  " + row);
          }
        }

        // A note whose line vanished with an edit still appears, beside the hunk
        // it belonged to, rather than disappearing silently.
        for (const comment of this.comments) {
          if (comment.file !== file.path || comment.hunkIndex !== hi || comment.line === undefined) continue;
          const found = hunk.lines.some((line) =>
            comment.side === "old" ? line.oldLine === comment.line : line.newLine === comment.line,
          );
          if (!found) {
            for (const row of this.noteLines(comment, w)) push(null, "  " + row);
          }
        }

        const spans = this.spansFor(file, hi, hunk);
        hunk.lines.forEach((line, li) => {
          const side: "new" | "old" = line.kind === "del" ? "old" : "new";
          const lineNo = side === "old" ? line.oldLine : line.newLine;
          if (lineNo !== undefined) {
            for (const comment of this.comments) {
              if (
                comment.file === file.path &&
                comment.hunkIndex === hi &&
                comment.line === lineNo &&
                (comment.side ?? "new") === side
              ) {
                for (const row of this.noteLines(comment, w)) push(null, "  " + row);
              }
            }
          }

          // The edit tool's own foreground roles, so a diff reads the same in
          // the transcript and in this pane: red removed, green added, dim context.
          const role =
            line.kind === "add" ? "toolDiffAdded" : line.kind === "del" ? "toolDiffRemoved" : "toolDiffContext";
          const text = line.text.replace(/\t/g, "   ");
          const changed = spans.get(li);
          const body = changed ? wrapSpans(text, changed, (chunk) => theme.inverse(chunk)) : text;
          const head = `${line.prefix}${line.gutter} `;
          for (const [index, row] of wrapTextWithAnsi(body, bodyW).entries()) {
            const rowIndex = lines.length;
            const m = index === 0 ? margin(rowIndex, reviewed, "line") : " ";
            push(
              index === 0 ? { kind: "line", fileIndex, hunkIndex: hi, lineIndex: li, line } : null,
              m + theme.fg(role, (index === 0 ? head : " ".repeat(head.length)) + row) + "\x1b[0m",
            );
          }
        });

        if (hi === file.diff.hunks.length - 1 && hunk.elidedAfter) push(null, " " + elision);
      });
    });

    return { lines, hunks, rows };
  }

  private spansFor(file: ViewerFile, hunkIndex: number, hunk: Hunk): Map<number, Span[]> {
    let perFile = this.spansCache.get(file.path);
    if (!perFile) {
      perFile = new Map();
      this.spansCache.set(file.path, perFile);
    }
    let spans = perFile.get(hunkIndex);
    if (!spans) {
      spans = changeSpans(hunk.lines);
      perFile.set(hunkIndex, spans);
    }
    return spans;
  }

  private noteLines(comment: DiffComment, w: number): string[] {
    const out: string[] = [];
    const bodyW = Math.max(1, w - 3);
    let first = true;
    for (const raw of comment.text.split("\n")) {
      for (const seg of wrapTextWithAnsi(raw, bodyW)) {
        out.push((first ? this.theme.fg("accent", "▌ ") : "  ") + seg);
        first = false;
      }
    }
    return out;
  }

  private viewport(key: string, lines: string[], interior: number): { top: number; lines: string[] } {
    const maxTop = Math.max(0, lines.length - interior);
    let top = clamp(this.scrollTop.get(key) ?? 0, 0, maxTop);
    if (this.cursor < top + 2) top = Math.max(0, this.cursor - 2);
    if (this.cursor >= top + interior - 1) top = Math.min(maxTop, this.cursor - interior + 2);
    this.scrollTop.set(key, top);
    const sliced = lines.slice(top, top + interior);
    while (sliced.length < interior) sliced.push("");
    return { top, lines: sliced };
  }

  // ----- lists ------------------------------------------------------------

  private visibleChanges(): number[] {
    const changes = this.repo?.changes ?? [];
    if (!this.repo) return this.data.sessionFiles.map((_, index) => index);
    if (this.filterText === null) return changes.map((_, index) => index);
    const query = this.filterText.toLowerCase();
    const out: number[] = [];
    changes.forEach((change, index) => {
      if (change.displayPath.toLowerCase().includes(query)) out.push(index);
    });
    return out;
  }

  private listLength(pane: Pane): number {
    if (pane === "changes") return this.visibleChanges().length;
    if (pane === "branches") return this.repo?.branches.length ?? 0;
    if (pane === "commits") return this.commits.length;
    if (pane === "stash") return this.repo?.stashes.length ?? 0;
    return 0;
  }

  private selIndex(pane: ListPane): number {
    if (pane === "changes") return this.sel.changes;
    if (pane === "branches") return this.sel.branches;
    if (pane === "commits") return this.sel.commits;
    return this.sel.stash;
  }

  private setSelection(pane: ListPane, index: number): void {
    const count = this.listLength(pane);
    if (count === 0) return;
    const next = clamp(index, 0, count - 1);
    if (pane === "changes") this.sel.changes = next;
    else if (pane === "branches") this.sel.branches = next;
    else if (pane === "commits") this.sel.commits = next;
    else this.sel.stash = next;
  }

  private ensureVisible(pane: ListPane, interior: number, count: number): number {
    const selected = this.selIndex(pane);
    let top = this.listTop[pane] ?? 0;
    if (selected < top) top = selected;
    if (selected >= top + interior) top = selected - interior + 1;
    top = clamp(top, 0, Math.max(0, count - interior));
    this.listTop[pane] = top;
    return top;
  }

  private cyclePane(dir: number): void {
    const panes = this.availablePanes();
    const current = Math.max(0, panes.indexOf(this.pane));
    const next = panes[(current + dir + panes.length) % panes.length]!;
    this.pane = next;
    this.ledgerFocus = false;
    if (next !== "diff") this.ensureVisible(next, 4, this.listLength(next));
    void this.loadView();
  }

  private paneAt(x: number, y: number): PaneRect | undefined {
    for (let i = this.rects.length - 1; i >= 0; i--) {
      const rect = this.rects[i]!;
      if (x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height) return rect;
    }
    for (const rect of this.rects) {
      if (x >= rect.x && x < rect.x + rect.width && y === rect.y + rect.height) return rect;
    }
    return undefined;
  }

  // ----- input actions ----------------------------------------------------

  private moveSel(dir: number): void {
    const pane = this.pane === "diff" ? "changes" : this.pane;
    const count = this.listLength(pane);
    if (count === 0) return;
    this.setSelection(pane, clamp(this.selIndex(pane) + dir, 0, count - 1));
    void this.loadView();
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

  private normalizeCursor(): void {
    if (this.lastRows.length === 0) {
      this.cursor = 0;
      return;
    }
    this.cursor = clamp(this.cursor, 0, this.lastRows.length - 1);
    if (this.lastRows[this.cursor]) return;
    for (let i = this.cursor + 1; i < this.lastRows.length; i++) {
      if (this.lastRows[i]) {
        this.cursor = i;
        return;
      }
    }
    for (let i = this.cursor - 1; i >= 0; i--) {
      if (this.lastRows[i]) {
        this.cursor = i;
        return;
      }
    }
    this.cursor = 0;
  }

  private setCursor(row: number): void {
    if (this.lastRows.length === 0) return;
    this.cursor = clamp(row, 0, this.lastRows.length - 1);
    this.normalizeCursor();
    this.cursorByView.set(this.view.key, this.cursor);
    this.version++;
  }

  private moveCursor(delta: number): void {
    if (this.lastRows.length === 0) return;
    if (delta === 0) return;
    const step = Math.sign(delta);
    let index = this.cursor;
    for (let n = 0; n < Math.abs(delta); n++) {
      let next = index + step;
      while (next >= 0 && next < this.lastRows.length && this.lastRows[next] === null) next += step;
      if (next < 0 || next >= this.lastRows.length) break;
      index = next;
    }
    this.cursor = index;
    this.cursorByView.set(this.view.key, index);
  }

  private jumpHunk(dir: number): void {
    if (this.lastHunks.length === 0) {
      this.flash = "no hunks in this view";
      return;
    }
    this.pane = "diff";
    const cur = this.currentHunk(this.lastHunks, this.cursor);
    const target = clamp(cur + dir, 0, this.lastHunks.length - 1);
    this.setCursor(this.lastHunks[target]!.line);
  }

  private currentHunk(hunks: HunkAnchor[], at: number): number {
    let index = 0;
    for (let i = 0; i < hunks.length; i++) {
      if (hunks[i]!.line <= at) index = i;
    }
    return index;
  }

  private rowAtCursor(): RowAnchor | undefined {
    return this.lastRows[this.cursor] ?? undefined;
  }

  /** Hunk under the cursor, if the cursor is on a hunk header or one of its lines. */
  private hunkAtCursor(): { fileIndex: number; hunkIndex: number; file: ViewerFile; hunk: Hunk } | undefined {
    const row = this.rowAtCursor();
    if (!row || row.kind === "file") return undefined;
    const file = this.view.files[row.fileIndex];
    const hunk = file?.diff.hunks[row.hunkIndex];
    if (!file || !hunk) return undefined;
    return { fileIndex: row.fileIndex, hunkIndex: row.hunkIndex, file, hunk };
  }

  private toggleReview(): void {
    const at = this.hunkAtCursor();
    if (!at) {
      this.flash = "put the cursor on a hunk to mark it";
      return;
    }
    const key = hunkKey(at.file.path, at.hunk);
    const on = this.review.toggle(key);
    this.review.observe(this.view.files);
    this.flash = on ? "hunk marked reviewed" : "hunk marked unreviewed";
    this.addEvent("you", "mark", `${at.file.displayPath} · hunk ${at.hunkIndex + 1}`, on ? "reviewed" : "unreviewed");
  }

  private markView(reviewed: boolean): void {
    if (this.view.files.length === 0) {
      this.flash = "nothing to mark";
      return;
    }
    this.review.setAll(this.view.files, reviewed);
    this.review.observe(this.view.files);
    const hunks = reviewHunks(this.view.files).length;
    this.flash = reviewed ? `${hunks} hunk${hunks === 1 ? "" : "s"} marked reviewed` : "review marks cleared";
    this.addEvent("you", reviewed ? "mark" : "clear", `${hunks} hunk${hunks === 1 ? "" : "s"}`, reviewed ? "reviewed" : "unmarked");
  }

  private anchorLine(line: DiffLine): { value: number; side: "new" | "old" } | undefined {
    return lineNumber(line);
  }

  private openComment(): void {
    const row = this.rowAtCursor();
    if (this.view.files.length === 0) {
      this.flash = "nothing to note here";
      return;
    }
    if (!row) {
      this.compose = { kind: "note", fileIndex: 0, hunkIndex: -1 };
    } else if (row.kind === "file") {
      this.compose = { kind: "note", fileIndex: row.fileIndex, hunkIndex: -1 };
    } else if (row.kind === "hunk") {
      this.compose = { kind: "note", fileIndex: row.fileIndex, hunkIndex: row.hunkIndex };
    } else {
      this.compose = {
        kind: "note",
        fileIndex: row.fileIndex,
        hunkIndex: row.hunkIndex,
        lineIndex: row.lineIndex,
        line: row.line,
      };
    }
    this.editor.setText("");
    this.editor.focused = true;
  }

  private openSend(): void {
    this.sendAnchor = this.anchorForAsk();
    this.compose = { kind: "send" };
    this.editor.setText("");
    this.editor.focused = true;
  }

  private anchorForAsk(): ReviewAnchor | undefined {
    const row = this.rowAtCursor();
    if (!row || row.kind === "file") return undefined;
    const file = this.view.files[row.fileIndex];
    const hunk = file?.diff.hunks[row.hunkIndex];
    if (!file || !hunk) return undefined;
    const line =
      row.kind === "line"
        ? row.line
        : hunk.lines.find((candidate) => candidate.kind === "add" && candidate.newLine !== undefined) ??
          hunk.lines.find((candidate) => candidate.kind === "del" && candidate.oldLine !== undefined) ??
          hunk.lines.find((candidate) => candidate.newLine !== undefined || candidate.oldLine !== undefined);
    if (!line) return undefined;
    const at = lineNumber(line);
    if (!at) return undefined;
    return {
      file: file.path,
      displayPath: file.displayPath,
      line: at.value,
      side: at.side,
      text: `${line.prefix}${line.text}`,
    };
  }

  private deleteNote(): void {
    const row = this.rowAtCursor();
    let file: ViewerFile | undefined;
    let hunkIndex = -1;
    let lineNo: number | undefined;
    let side: "new" | "old" | undefined;
    if (row?.kind === "file") {
      file = this.view.files[row.fileIndex];
    } else if (row?.kind === "hunk") {
      file = this.view.files[row.fileIndex];
      hunkIndex = row.hunkIndex;
    } else if (row?.kind === "line") {
      file = this.view.files[row.fileIndex];
      hunkIndex = row.hunkIndex;
      const at = lineNumber(row.line);
      lineNo = at?.value;
      side = at?.side;
    } else {
      file = this.view.files[0];
    }
    if (!file) {
      this.flash = "no note here";
      return;
    }
    for (let i = this.comments.length - 1; i >= 0; i--) {
      const comment = this.comments[i]!;
      if (
        comment.file === file.path &&
        comment.hunkIndex === hunkIndex &&
        comment.line === lineNo &&
        (comment.side ?? "new") === (side ?? "new")
      ) {
        this.comments.splice(i, 1);
        this.flash = "note removed";
        this.addEvent("you", "note", file.displayPath, "removed");
        return;
      }
    }
    this.flash = "no note at this anchor";
  }

  private closeCompose(message: string): void {
    this.compose = null;
    this.sendAnchor = undefined;
    this.editor.focused = false;
    this.editor.setText("");
    this.flash = message;
  }

  private commitCompose(text: string): void {
    const compose = this.compose;
    if (!compose) return;

    if (compose.kind === "commit" || compose.kind === "stash" || compose.kind === "branch") {
      const message = text.trim();
      if (!message) {
        this.flash = "a message is required";
        return;
      }
      const ops = this.data.ops;
      if (!ops) {
        this.flash = "git operations need a work tree";
        return;
      }
      this.compose = null;
      this.editor.focused = false;
      this.editor.setText("");
      if (compose.kind === "commit") {
        void this.runOp(compose.amend ? "amend" : "commit", message.slice(0, 48), (signal) =>
          ops.commit(message, compose.amend, signal),
        );
      } else if (compose.kind === "stash") {
        void this.runOp("stash", message.slice(0, 48), (signal) => ops.stashCreate(message, signal));
      } else {
        void this.runOp("branch", message, (signal) => ops.createBranch(message, signal));
      }
      return;
    }

    if (compose.kind === "send") {
      const ask = text.trim();
      if (!ask && this.comments.length === 0) {
        this.flash = "type a question or add a note first";
        return;
      }
      this.compose = null;
      this.editor.focused = false;
      this.editor.setText("");
      const message = composeFeedback(this.view.files, this.comments, {
        ...(ask ? { lead: ask } : {}),
        ...(this.sendAnchor ? { anchor: this.sendAnchor } : {}),
      });
      this.sendAnchor = undefined;
      this.addEvent("you", "send", `${this.comments.length} note${this.comments.length === 1 ? "" : "s"}`, ask || "question");
      this.send(message);
      this.done("sent");
      return;
    }

    if (compose.kind !== "note") return;
    const trimmed = text.trim();
    this.compose = null;
    this.editor.focused = false;
    this.editor.setText("");
    if (!trimmed) {
      this.flash = "discarded empty note";
      return;
    }
    const file = this.view.files[compose.fileIndex];
    if (!file) {
      this.flash = "that file left the view — note dropped";
      return;
    }
    const at = compose.line ? this.anchorLine(compose.line) : undefined;
    const lineNo = at?.value;
    const side = at?.side;
    const existing = this.comments.findIndex(
      (comment) =>
        comment.file === file.path &&
        comment.hunkIndex === compose.hunkIndex &&
        comment.line === lineNo &&
        (comment.side ?? "new") === (side ?? "new"),
    );
    if (existing >= 0) this.comments[existing]!.text = trimmed;
    else
      this.comments.push({
        file: file.path,
        hunkIndex: compose.hunkIndex,
        ...(lineNo !== undefined ? { line: lineNo } : {}),
        ...(side ? { side } : {}),
        text: trimmed,
      });
    this.flash = lineNo !== undefined ? `note saved at line ${lineNo}` : "note saved";
    this.addEvent("you", "note", `${file.displayPath}${lineNo !== undefined ? `:${lineNo}` : ""}`, trimmed.slice(0, 48));
    this.version++;
    this.tui.requestRender();
  }

  // ----- chrome -------------------------------------------------------------

  private composeLabel(): string {
    if (this.compose?.kind === "commit") {
      return (
        this.theme.fg("accent", ` ${this.compose.amend ? "Amend" : "Commit"} · ${this.stagedCount()} staged `) +
        this.theme.fg("dim", `— Enter ${this.compose.amend ? "amend" : "commit"} · Esc cancel `)
      );
    }
    if (this.compose?.kind === "stash") {
      return this.theme.fg("accent", " Stash working tree ") + this.theme.fg("dim", "— Enter stash · Esc cancel ");
    }
    if (this.compose?.kind === "branch") {
      return this.theme.fg("accent", " New branch ") + this.theme.fg("dim", "— Enter create · Esc cancel ");
    }
    if (this.compose?.kind === "send") {
      const notes = this.comments.length;
      const files = new Set(this.comments.map((comment) => comment.file)).size;
      return (
        this.theme.fg(
          "accent",
          ` Send review${notes > 0 ? ` · ${notes} note${notes === 1 ? "" : "s"} · ${files} file${files === 1 ? "" : "s"}` : " · your question"}`,
        ) + this.theme.fg("dim", " — Enter send · Esc back ")
      );
    }
    const file = this.view.files[this.compose?.fileIndex ?? 0];
    const hunkIndex = this.compose?.kind === "note" ? this.compose.hunkIndex : -1;
    const line = this.compose?.kind === "note" ? this.compose.line : undefined;
    const at = line ? this.anchorLine(line) : undefined;
    const anchor = at
      ? `${file?.displayPath ?? ""}:${at.value}${at.side === "old" ? " (old)" : ""}`
      : hunkIndex === -1
        ? "general note"
        : `hunk ${hunkIndex + 1}`;
    return (
      this.theme.fg("accent", ` Note on ${anchor} `) + this.theme.fg("dim", "— Enter save · Esc cancel ")
    );
  }

  private sendNotes(width: number): string[] {
    const rows: string[] = [];
    if (this.comments.length === 0) {
      rows.push(this.theme.fg("dim", "  No notes — your question goes alone."));
    } else {
      for (const comment of this.comments.slice(0, MAX_SEND_NOTES)) {
        const file = this.view.files.find((entry) => entry.path === comment.file);
        const anchor = comment.line !== undefined ? `${file?.displayPath ?? comment.file}:${comment.line}` : (file?.displayPath ?? comment.file);
        const text = comment.text.replace(/\s+/g, " ").trim();
        rows.push(
          "  " +
            this.theme.fg("success", "✓") +
            " " +
            truncateToWidth(`${anchor}  ${text}`, Math.max(8, width - 4)),
        );
      }
      if (this.comments.length > MAX_SEND_NOTES) {
        rows.push(this.theme.fg("dim", `  +${this.comments.length - MAX_SEND_NOTES} more notes`));
      }
    }
    if (this.sendAnchor) {
      rows.push(
        this.theme.fg(
          "dim",
          `  Asking about ${this.sendAnchor.displayPath}:${this.sendAnchor.line}${this.sendAnchor.side === "old" ? " (old)" : ""}`,
        ),
      );
    }
    return rows;
  }

  private hints(): string {
    if (this.filterEditing) return "type to filter changes · Enter apply · Esc clear";
    if (this.busy) return "working…";
    if (this.compose?.kind === "send") return "type your question · Enter send · Esc back";
    if (this.compose?.kind === "note") return "type the note · Enter save · Esc cancel";
    if (this.compose?.kind === "commit") return "type the commit message · Enter commit · Esc cancel";
    if (this.compose?.kind === "stash") return "type the stash message · Enter stash · Esc cancel";
    if (this.compose?.kind === "branch") return "type the branch name · Enter create · Esc cancel";
    if (this.ledgerOpen) return "↑↓ action · @ close";
    if (this.pane === "changes") return "Space stage · C commit · A amend · S stash · x discard · @ activity";
    if (this.pane === "branches") return "Space checkout · n new · d delete · Enter diff · @ activity";
    if (this.pane === "commits") return "z undo commit · Enter diff · @ activity";
    if (this.pane === "stash") return "Enter apply · p pop · d drop · @ activity";
    if (this.pane === "diff") return "↑↓ line · Space stage hunk · m mark · c note · s send · @ activity";
    return "↑↓ select · Tab pane · Enter diff · @ activity";
  }

  private footer(width: number): string {
    const last = this.ledger.last();
    const lastLine = last ? this.theme.fg("dim", ` ${ledgerLine(last)}`) : "";
    const left = this.filterEditing
      ? this.theme.fg("accent", ` /${this.filterText ?? ""}▌ `)
      : this.flash
        ? this.theme.fg("warning", ` ${this.flash} `)
        : this.loading
          ? this.theme.fg("muted", " loading… ")
          : lastLine;
    return this.spread(left, this.theme.fg("dim", this.hints()), width);
  }

  private spread(left: string, right: string, width: number): string {
    const lw = visibleWidth(left);
    const rightFitted = truncateToWidth(right, Math.max(0, width - lw));
    const mid = " ".repeat(Math.max(0, width - lw - visibleWidth(rightFitted)));
    return left + mid + rightFitted;
  }
}

/** The session-only data source: the fallback when `cwd` is not a git work tree. */
export function sessionWorkbench(files: ViewerFile[]): WorkbenchData {
  const byPath = new Map(files.map((file) => [file.path, file]));
  return {
    repo: null,
    sessionFiles: files,
    async loadChange(change, signal) {
      if (signal.aborted) throw new Error("aborted");
      const file = byPath.get(change.path);
      if (!file) throw new Error(`no session baseline for ${change.displayPath}`);
      return file;
    },
    async loadCommit() {
      return [];
    },
    async loadStash() {
      return [];
    },
    async loadBranch() {
      return { commits: [], files: [] };
    },
    async refresh() {
      return null;
    },
  };
}

export async function runWorkbench(
  ui: ExtensionUIContext,
  data: WorkbenchData,
  send: SendFeedback,
): Promise<"sent" | undefined> {
  const frameRows = await loadFrameRows();
  return await ui.custom<"sent" | undefined>(
    (tui, theme, keybindings, done) =>
      new DiffViewer({ tui, theme, keybindings, frameRows, data, send, done }),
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

/** Back-compat entry for the preview and session-only callers. */
export async function runDiffViewer(
  ui: ExtensionUIContext,
  files: ViewerFile[],
  send: SendFeedback,
): Promise<"sent" | undefined> {
  return runWorkbench(ui, sessionWorkbench(files), send);
}

export type { FileDiffStatus };
