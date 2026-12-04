// Line-level Myers diff producing review hunks for pi-diff.

export interface DiffLine {
  kind: "add" | "del" | "ctx";
  /** 1-based line number in the baseline (old) file. */
  oldLine?: number;
  /** 1-based line number in the current (new) file. */
  newLine?: number;
  text: string;
}

export interface Hunk {
  /** Unified-diff start in the old file (0 when the hunk begins with pure additions at the top). */
  oldStart: number;
  /** Unified-diff start in the new file (0 when the hunk begins with pure deletions at the top). */
  newStart: number;
  lines: DiffLine[];
}

export type FileDiffStatus = "modified" | "created" | "deleted" | "unchanged";

export interface FileDiff {
  status: FileDiffStatus;
  hunks: Hunk[];
  additions: number;
  deletions: number;
}

/** Split file content into diff lines; a trailing newline does not create an extra empty line. */
function toLines(content: string | null): string[] {
  if (content === null || content === "") return [];
  const lines = content.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

type Op = { kind: "add" | "del" | "ctx"; aLine?: number; bLine?: number; text: string };

function diffOps(a: string[], b: string[]): Op[] {
  const N = a.length;
  const M = b.length;
  const max = N + M;
  if (max === 0) return [];

  const offset = max;
  let v = new Int32Array(2 * max + 1);
  const trace: Int32Array[] = [];

  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < N && y < M && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= N && y >= M) return backtrack(trace, a, b, d, offset);
    }
  }
  return []; // unreachable for valid inputs
}

function backtrack(trace: Int32Array[], a: string[], b: string[], dFinal: number, offset: number): Op[] {
  const ops: Op[] = [];
  let x = a.length;
  let y = b.length;

  for (let d = dFinal; d > 0; d--) {
    const v = trace[d]!;
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = v[offset + prevK]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
      ops.push({ kind: "ctx", aLine: x + 1, bLine: y + 1, text: a[x]! });
    }
    if (prevK === k - 1) {
      x--;
      ops.push({ kind: "del", aLine: x + 1, text: a[x]! });
    } else {
      y--;
      ops.push({ kind: "add", bLine: y + 1, text: b[y]! });
    }
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    ops.push({ kind: "ctx", aLine: x + 1, bLine: y + 1, text: a[x]! });
  }
  ops.reverse();
  return ops;
}

function buildHunks(ops: Op[], context: number): Hunk[] {
  const changeIdx: number[] = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i]!.kind !== "ctx") changeIdx.push(i);
  }
  if (changeIdx.length === 0) return [];

  // Group changes whose context windows would touch (gap <= 2 * context), like unified diff.
  const groups: Array<[number, number]> = [];
  let start = changeIdx[0]!;
  let end = changeIdx[0]!;
  for (const i of changeIdx.slice(1)) {
    if (i - end <= context * 2) {
      end = i;
    } else {
      groups.push([start, end]);
      start = i;
      end = i;
    }
  }
  groups.push([start, end]);

  return groups.map(([cs, ce]) => {
    const from = Math.max(0, cs - context);
    const to = Math.min(ops.length - 1, ce + context);
    const lines: DiffLine[] = [];
    for (let i = from; i <= to; i++) {
      const op = ops[i]!;
      lines.push({ kind: op.kind, oldLine: op.aLine, newLine: op.bLine, text: op.text });
    }
    const oldStart = lines.find((l) => l.oldLine !== undefined)?.oldLine ?? 0;
    const newStart = lines.find((l) => l.newLine !== undefined)?.newLine ?? 0;
    return { oldStart, newStart, lines };
  });
}

/**
 * Diff a baseline snapshot against the current file content.
 * `baseline === null` means the file did not exist (created);
 * `current === null` means the file no longer exists (deleted).
 */
export function computeFileDiff(baseline: string | null, current: string | null, context = 3): FileDiff {
  const ops = diffOps(toLines(baseline), toLines(current));
  let additions = 0;
  let deletions = 0;
  for (const op of ops) {
    if (op.kind === "add") additions++;
    else if (op.kind === "del") deletions++;
  }
  if (additions === 0 && deletions === 0) {
    return { status: "unchanged", hunks: [], additions: 0, deletions: 0 };
  }

  let status: FileDiffStatus = "modified";
  if (baseline === null && current !== null) status = "created";
  else if (current === null && baseline !== null) status = "deleted";

  return { status, hunks: buildHunks(ops, context), additions, deletions };
}

/** Format a hunk's unified-diff header, e.g. `@@ -12,5 +13,9 @@`. */
export function hunkHeader(hunk: Hunk): string {
  const oldLines = hunk.lines.filter((l) => l.oldLine !== undefined).length;
  const newLines = hunk.lines.filter((l) => l.newLine !== undefined).length;
  return `@@ -${hunk.oldStart},${oldLines} +${hunk.newStart},${newLines} @@`;
}
