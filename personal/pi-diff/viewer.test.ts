import assert from "node:assert/strict";
import { test } from "node:test";
import { computeFileDiff } from "./diff.ts";
import { DiffViewer, type ViewerFile } from "./viewer.ts";

const WIDTHS = [48, 60, 76, 96];

/** A theme that emits SGR like the host's: foreground tokens and reverse video. */
function sgrTheme(): any {
  const tone = (role: string) => (role === "toolDiffAdded" ? 2 : role === "toolDiffRemoved" ? 1 : 8);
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
    files: [sample()],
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
    files: [sample()],
    send: () => {},
    done: () => {},
  });

  const text = viewer.render(60).join("\n").replace(/\x1b\[[0-9;]*m/g, "");
  // The declaration is longer than the pane at this width; wrapping keeps its
  // tail instead of cutting it off at the frame edge.
  assert.match(text, /boolean\): string\[\] \{/);
});
