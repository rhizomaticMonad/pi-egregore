import assert from "node:assert/strict";
import { test } from "node:test";
import { computeFileDiff } from "./diff.ts";
import { fallbackFrame } from "./frame.ts";
import { DiffViewer, sessionWorkbench, type ViewerFile, type WorkbenchData } from "./viewer.ts";

const WIDTHS = [48, 60, 76, 96];

/** A theme that emits SGR like the host's: foreground tokens and reverse video. */
function sgrTheme(): any {
  const tone = (role: string) =>
    role === "toolDiffAdded" || role === "success" ? 2 : role === "toolDiffRemoved" || role === "error" ? 1 : 8;
  return {
    fg: (role: string, text: string) => `\x1b[38;5;${tone(role)}m${text}\x1b[39m`,
    bold: (text: string) => `\x1b[1m${text}\x1b[22m`,
    inverse: (text: string) => `\x1b[7m${text}\x1b[27m`,
    colors: { borderAccent: "", borderMuted: "", muted: "" },
  };
}

function sample(): ViewerFile {
  const baseline = [
    "export function drawComposer(width: number, rows: string[]): string[] {",
    "\tconst energy = loadEnergy();",
    "\treturn frameRows({ width, rows, color: energy.color });",
    "}",
  ].join("\n");
  const current = [
    "export function drawComposer(width: number, rows: string[], motion: boolean): string[] {",
    "\tconst energy = motion ? loadEnergy() : stillEnergy();",
    "\treturn frameRows({ width, rows, color: energy.color });",
    "}",
  ].join("\n");
  const path = "extensions/pi-egregore/composer.ts";
  return { path, displayPath: path, baseline, current, diff: computeFileDiff(baseline, current, path) };
}

/** Whether reverse video is still active after the row's last SGR. */
function reverseAtEnd(row: string): boolean {
  let active = false;
  for (const match of row.matchAll(/\x1b\[([0-9;]*)m/g)) {
    for (const code of match[1]!.split(";")) {
      if (code === "0" || code === "") active = false;
      else if (code === "7") active = true;
      else if (code === "27") active = false;
    }
  }
  return active;
}

test("wrapped diff rows close reverse video before the frame pads the row", () => {
  const viewer = new DiffViewer({
    tui: { terminal: { rows: 24 }, requestRender() {} } as any,
    theme: sgrTheme(),
    keybindings: { matches: () => false } as any,
    frameRows: undefined,
    data: sessionWorkbench([sample()]),
    send: () => {},
    done: () => {},
  });

  for (const width of WIDTHS) {
    const rows = viewer.render(width);
    assert.ok(rows.length > 0, `width ${width} rendered nothing`);
    for (const [index, row] of rows.entries()) {
      assert.equal(reverseAtEnd(row), false, `width ${width}, row ${index} leaks reverse video: ${JSON.stringify(row)}`);
    }
  }
});

test("a narrow pane keeps a long changed line instead of cutting it off", () => {
  const viewer = new DiffViewer({
    tui: { terminal: { rows: 24 }, requestRender() {} } as any,
    theme: sgrTheme(),
    keybindings: { matches: () => false } as any,
    frameRows: undefined,
    data: sessionWorkbench([sample()]),
    send: () => {},
    done: () => {},
  });

  const text = viewer.render(60).join("\n").replace(/\x1b\[[0-9;]*m/g, "");
  // The declaration is longer than the pane at this width; wrapping keeps its
  // tail instead of cutting it off at the frame edge.
  assert.match(text, /boolean\): string\[\]/);
});

function plain(rows: string[]): string {
  return rows.join("\n").replace(/\x1b\[[0-9;]*m/g, "");
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function repoFile(displayPath: string, baseline: string | null, current: string | null): ViewerFile {
  return {
    path: `/repo/${displayPath}`,
    displayPath,
    baseline,
    current,
    diff: computeFileDiff(baseline, current, displayPath),
  };
}

function repoData(): { data: WorkbenchData; files: Record<string, ViewerFile> } {
  const changed = repoFile("src/changed.ts", "one\ntwo\n", "one\nTWO\n");
  const staged = repoFile("src/staged.ts", null, "staged\n");
  const added = repoFile(
    "src/long.ts",
    null,
    Array.from({ length: 80 }, (_, i) => `line ${i + 1}`).join("\n") + "\n",
  );
  const files: Record<string, ViewerFile> = {
    [changed.path]: changed,
    [staged.path]: staged,
    [added.path]: added,
  };
  const repo = {
    branch: "main",
    head: "abc1234",
    upstream: "origin/main",
    ahead: 2,
    behind: 1,
    changes: [
      { path: changed.path, displayPath: changed.displayPath, letters: " M", untracked: false, unmerged: false },
      { path: staged.path, displayPath: staged.displayPath, letters: "M ", untracked: false, unmerged: false },
      { path: added.path, displayPath: added.displayPath, letters: "??", untracked: true, unmerged: false },
    ],
    branches: [
      { name: "main", current: true, upstream: "origin/main", subject: "latest" },
      { name: "feature/x", current: false, upstream: "", subject: "aside" },
    ],
    commits: [{ hash: "abc1234", short: "abc1234", author: "Jordan", relative: "1h", subject: "First change" }],
    stashes: [{ ref: "stash@{0}", subject: "WIP on main" }],
  };
  const data: WorkbenchData = {
    repo,
    sessionFiles: [],
    async loadChange(change) {
      return files[change.path]!;
    },
    async loadCommit() {
      return [changed];
    },
    async loadStash() {
      return [changed];
    },
    async loadBranch() {
      return { commits: repo.commits, files: [changed] };
    },
    async refresh() {
      return repo;
    },
  };
  return { data, files };
}

function viewer(data: WorkbenchData): DiffViewer {
  return new DiffViewer({
    tui: { terminal: { rows: 30 }, requestRender() {} } as any,
    theme: sgrTheme(),
    keybindings: { matches: () => false } as any,
    frameRows: undefined,
    data,
    send: () => {},
    done: () => {},
  });
}

test("the workbench draws all four repo panes and the selected change", async () => {
  const { data } = repoData();
  const surface = viewer(data);
  await tick();
  const text = plain(surface.render(100));
  for (const title of ["Changes", "Branches", "Commits", "Stash"]) assert.match(text, new RegExp(title));
  assert.match(text, /main/);
  assert.match(text, /First change/);
  assert.match(text, /stash@\{0\}/);
  assert.match(text, /\+2 TWO/);
});

test("a change row carries its coloured counts and no corner caption touches the rail", async () => {
  const { data } = repoData();
  const surface = viewer(data);
  await tick();
  // Counts arrive from the background index, which starts once the first view loads:
  // wait for the long file's own counts rather than guessing a tick count.
  let rows = surface.render(100);
  for (let i = 0; i < 400 && !plain(rows).includes("+80 −0"); i++) {
    await tick();
    rows = surface.render(100);
  }
  assert.match(plain(rows), /\+80 −0/, "the index reached the long file");
  const raw = rows.join("\n"), text = plain(rows);
  // Right of the file name, in /diff's grammar: added green, removed red.
  assert.match(raw, /\x1b\[38;5;2m\+1\x1b\[39m \x1b\[38;5;1m−1\x1b\[39m/);
  // A side with nothing on it stays quiet rather than wearing the other side's colour.
  assert.match(raw, /\x1b\[38;5;2m\+80\x1b\[39m \x1b\[38;5;8m−0\x1b\[39m/);
  // The proof sheet's own body wears the same two colours, so a line's side is readable
  // from its colour and not only from its gutter character.
  assert.ok(raw.includes("\x1b[38;5;2m+2 "), "an added line is green");
  assert.ok(raw.includes("\x1b[38;5;1m-2 "), "a removed line is red");
  // The frame owns the room around every caption: none runs into a rule or a corner.
  for (const row of text.split("\n")) {
    if (!/^[┌└]/.test(row)) continue;
    // A rail may meet its own corner; it may not meet a caption.
    assert.doesNotMatch(row, /─[^\s─┌┐└┘]/, `a caption runs into the rule: ${JSON.stringify(row)}`);
    assert.doesNotMatch(row, /[^\s─]┐$/, `a caption runs into the corner: ${JSON.stringify(row)}`);
  }
});

test("a click selects another change and the wheel scrolls the review stream", async () => {
  const { data } = repoData();
  const surface = viewer(data);
  await tick();
  surface.render(100);

  // Changes content starts at y = 2; the added file is the third row.
  assert.equal(surface.handleMouse({ type: "click", button: "left", x: 5, y: 4, screenX: 5, screenY: 4, width: 100, height: 30, shift: false, alt: false, ctrl: false })?.handled, true);
  await tick();
  const added = plain(surface.render(100));
  assert.match(added, /line 1/);
  assert.doesNotMatch(added, /line 80/);

  const wheel = surface.handleMouse({ type: "wheel", button: "none", x: 80, y: 10, screenX: 80, screenY: 10, width: 100, height: 30, shift: false, alt: false, ctrl: false, wheelDelta: 200 });
  assert.equal(wheel?.handled, true);
  const scrolled = plain(surface.render(100));
  assert.match(scrolled, /line 80/);
});

test("clicking the Branches pane loads that branch's tip view", async () => {
  const { data } = repoData();
  const surface = viewer(data);
  await tick();
  surface.render(100);

  // Changes takes 11 interior rows; the Branches frame starts at y = 14,
  // so its first content row is 15.
  surface.handleMouse({ type: "click", button: "left", x: 5, y: 15, screenX: 5, screenY: 15, width: 100, height: 30, shift: false, alt: false, ctrl: false });
  surface.handleInput("j");
  await tick();
  const text = plain(surface.render(100));
  assert.match(text, /feature\/x · 1 file/);
});

test("a narrow terminal keeps the review stream and drops the list column", async () => {
  const { data } = repoData();
  const surface = viewer(data);
  await tick();
  const text = plain(surface.render(48));
  assert.doesNotMatch(text, /Changes/);
  assert.match(text, /\+2 TWO/);
});

test("the cursor marks a hunk, notes the line, and sends the ask with the note", async () => {
  const sent: string[] = [];
  let finished: "sent" | undefined;
  const surface = new DiffViewer({
    tui: { terminal: { rows: 30 }, requestRender() {} } as any,
    theme: sgrTheme(),
    keybindings: { matches: () => false } as any,
    frameRows: undefined,
    data: sessionWorkbench([sample()]),
    send: (text) => sent.push(text),
    done: (result) => {
      finished = result;
    },
  });

  // Enter focuses the review stream; the first render establishes the rows.
  surface.handleInput("\r");
  await tick();
  surface.render(100);
  // Row 0 is the hunk header; j moves to the first code line.
  surface.handleInput("j");
  surface.handleInput("m");
  let text = plain(surface.render(100));
  assert.match(text, /1\/1/);
  assert.match(text, /✓ Reviewed/);

  surface.handleInput("c");
  surface.handleInput("Why is this line here?");
  surface.handleInput("\r");
  text = plain(surface.render(100));
  assert.match(text, /Why is this line here\?/);

  surface.handleInput("s");
  surface.handleInput("Is this intentional?");
  surface.handleInput("\r");
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /Is this intentional\?/);
  assert.match(sent[0]!, /Why is this line here\?/);
  assert.equal(finished, "sent");
});

test("the activity drawer opens on @, records a mark, and leaves the last action in the footer", async () => {
  const surface = new DiffViewer({
    tui: { terminal: { rows: 34 }, requestRender() {} } as any,
    theme: sgrTheme(),
    keybindings: { matches: () => false } as any,
    frameRows: undefined,
    data: sessionWorkbench([sample()]),
    send: () => {},
    done: () => {},
  });
  surface.handleInput("\r");
  await tick();
  surface.render(100);
  surface.handleInput("j");
  surface.handleInput("m");
  surface.handleInput("@");
  const text = plain(surface.render(100));
  assert.match(text, /Activity/);
  assert.match(text, /@ close/);
  assert.match(text, /mark/);
  assert.match(text, /reviewed/);

  surface.handleInput("@");
  const closed = plain(surface.render(100));
  assert.doesNotMatch(closed, /@ close/);
  assert.match(closed, /you/);
  assert.match(closed, /mark/);
});

function ok(command = "git ok") {
  return { ok: true, command, stdout: "", stderr: "", code: 0 };
}

test("the keyboard stages a file, stages a hunk and commits through the owner", async () => {
  const calls: string[] = [];
  const { data } = repoData();
  data.confirm = async () => true;
  data.ops = {
    async stageFile(change) {
      calls.push(`stage ${change.path}`);
      return ok();
    },
    async unstageFile(change) {
      calls.push(`unstage ${change.path}`);
      return ok();
    },
    async stageHunk(file, line) {
      calls.push(`stage hunk ${file}:${line}`);
      return ok();
    },
    async unstageHunk(file, line) {
      calls.push(`unstage hunk ${file}:${line}`);
      return ok();
    },
    async commit(message, amend) {
      calls.push(`commit ${message}${amend ? " amend" : ""}`);
      return ok();
    },
    async stashCreate(message) {
      calls.push(`stash ${message}`);
      return ok();
    },
    async stashApply(stash, pop) {
      calls.push(`${pop ? "pop" : "apply"} ${stash.ref}`);
      return ok();
    },
    async stashDrop(stash) {
      calls.push(`drop ${stash.ref}`);
      return ok();
    },
    async discard(change) {
      calls.push(`discard ${change.path}`);
      return ok();
    },
    async checkout(branch) {
      calls.push(`checkout ${branch.name}`);
      return ok();
    },
    async createBranch(name) {
      calls.push(`branch ${name}`);
      return ok();
    },
    async deleteBranch(branch) {
      calls.push(`delete ${branch.name}`);
      return ok();
    },
    async undoCommit() {
      calls.push("undo commit");
      return ok();
    },
  };

  const surface = viewer(data);
  await tick();
  surface.render(100);

  surface.handleInput(" ");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(calls.includes("stage /repo/src/changed.ts"), calls.join(", "));

  surface.handleInput("C");
  surface.handleInput("add the work");
  surface.handleInput("\r");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(calls.includes("commit add the work"), calls.join(", "));

  // Focus the stream and stage the hunk under its header.
  surface.handleInput("\r");
  await new Promise((resolve) => setTimeout(resolve, 10));
  surface.render(100);
  surface.handleInput(" ");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(calls.some((call) => call.startsWith("stage hunk /repo/src/changed.ts:")), calls.join(", "));
});

test("commit compose renders its editor visibly and passes theme into frame borders", async () => {
  const { data } = repoData();
  data.ops = {
    async stageFile() { return { ok: true, command: "git add", stdout: "", stderr: "", code: 0 }; },
    async unstageFile() { return { ok: true, command: "git reset", stdout: "", stderr: "", code: 0 }; },
    async stageHunk() { return { ok: true, command: "git apply", stdout: "", stderr: "", code: 0 }; },
    async unstageHunk() { return { ok: true, command: "git apply", stdout: "", stderr: "", code: 0 }; },
    async commit() { return { ok: true, command: "git commit", stdout: "", stderr: "", code: 0 }; },
    async stashCreate() { return { ok: true, command: "git stash", stdout: "", stderr: "", code: 0 }; },
    async stashApply() { return { ok: true, command: "git stash", stdout: "", stderr: "", code: 0 }; },
    async stashDrop() { return { ok: true, command: "git stash", stdout: "", stderr: "", code: 0 }; },
    async discard() { return { ok: true, command: "git restore", stdout: "", stderr: "", code: 0 }; },
    async checkout() { return { ok: true, command: "git switch", stdout: "", stderr: "", code: 0 }; },
    async createBranch() { return { ok: true, command: "git switch -c", stdout: "", stderr: "", code: 0 }; },
    async deleteBranch() { return { ok: true, command: "git branch -d", stdout: "", stderr: "", code: 0 }; },
    async undoCommit() { return { ok: true, command: "git reset", stdout: "", stderr: "", code: 0 }; },
  };
  let sawTheme = false;
  const surface = new DiffViewer({
    tui: { terminal: { rows: 30 }, requestRender() {} } as any,
    theme: sgrTheme(),
    keybindings: { matches: () => false } as any,
    frameRows: (options) => {
      if (options.theme) sawTheme = true;
      return fallbackFrame(options);
    },
    data,
    send() {},
    done() {},
  });
  await tick();
  surface.handleInput("C");
  surface.handleInput("feat: phone ready");
  const text = plain(surface.render(100));
  assert.equal(sawTheme, true, "frame calls receive theme so focused borders actually paint");
  assert.match(text, /Commit · 1 staged/);
  assert.match(text, /type the commit message/);
  assert.match(text, /feat: phone ready/);
});
