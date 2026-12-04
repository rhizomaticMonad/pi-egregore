// Intra-line change highlighting for pi-diff: character-level spans of what
// changed between paired del/add lines, and ANSI insertion of emphasis
// backgrounds into syntax-highlighted lines.

import type { DiffLine, Hunk } from "./diff.ts";

export interface Span {
  /** Inclusive start, in characters of the raw line text. */
  start: number;
  /** Exclusive end. */
  end: number;
}

const MAX_CHAR_DIFF_LEN = 400;

/**
 * Character-level changed regions between two line texts.
 * Spans are minimal: text outside them is common to both lines.
 * Returns empty arrays when either line is too long for the O(n*m) pass.
 */
export function charDiffSpans(a: string, b: string): { aSpans: Span[]; bSpans: Span[] } {
  if (a === b) return { aSpans: [], bSpans: [] };
  if (a.length > MAX_CHAR_DIFF_LEN || b.length > MAX_CHAR_DIFF_LEN) {
    return { aSpans: [], bSpans: [] };
  }

  const n = a.length;
  const m = b.length;
  // lcs[i][j] = LCS length of a.slice(i) vs b.slice(j)
  const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }

  const aSpans: Span[] = [];
  const bSpans: Span[] = [];
  const pushSpan = (spans: Span[], start: number, end: number) => {
    if (end <= start) return;
    const last = spans[spans.length - 1];
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else spans.push({ start, end });
  };

  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      pushSpan(aSpans, i, i + 1);
      i++;
    } else {
      pushSpan(bSpans, j, j + 1);
      j++;
    }
  }
  pushSpan(aSpans, i, n);
  pushSpan(bSpans, j, m);

  return { aSpans, bSpans };
}

/**
 * Pair del/add lines within each changed run of a hunk (k-th del with k-th
 * add) and compute the changed character spans for each. Unpaired lines are
 * entirely changed. Returns spans keyed by the line's index in `hunk.lines`.
 */
export function hunkChangeSpans(hunk: Hunk): Map<number, Span[]> {
  const spans = new Map<number, Span[]>();
  const dels: Array<{ idx: number; line: DiffLine }> = [];
  const adds: Array<{ idx: number; line: DiffLine }> = [];

  const flush = () => {
    const count = Math.max(dels.length, adds.length);
    for (let k = 0; k < count; k++) {
      const del = dels[k];
      const add = adds[k];
      if (del && add) {
        const { aSpans, bSpans } = charDiffSpans(del.line.text, add.line.text);
        spans.set(del.idx, aSpans);
        spans.set(add.idx, bSpans);
      } else if (del) {
        spans.set(del.idx, [{ start: 0, end: del.line.text.length }]);
      } else if (add) {
        spans.set(add.idx, [{ start: 0, end: add.line.text.length }]);
      }
    }
    dels.length = 0;
    adds.length = 0;
  };

  hunk.lines.forEach((line, idx) => {
    if (line.kind === "del") dels.push({ idx, line });
    else if (line.kind === "add") adds.push({ idx, line });
    else flush();
  });
  flush();

  return spans;
}

/**
 * Insert background-emphasis SGRs into an ANSI-styled line at the visible
 * character positions of each span. Safe on pi's highlightCode output because
 * its codes are fg-only ([38;5;Nm], [39m, [2m, [22;39m) and never reset the
 * background. `bandSgr` is re-inserted after each span closes.
 */
export function insertSpanBg(ansi: string, spans: Span[], spanSgr: string, bandSgr: string): string {
  if (spans.length === 0) return ansi;

  const sorted = [...spans].sort((x, y) => x.start - y.start);
  let out = bandSgr;
  let visible = 0;
  let spanIdx = 0;
  let inSpan = false;
  let i = 0;

  while (i < ansi.length) {
    if (ansi[i] === "\x1b") {
      const match = /^\x1b\[[0-9;]*m/.exec(ansi.slice(i));
      if (match) {
        out += match[0];
        i += match[0].length;
        continue;
      }
    }
    const codePoint = ansi.codePointAt(i)!;
    const ch = String.fromCodePoint(codePoint);
    const width = ch.length; // count code points as one visible cell each

    while (spanIdx < sorted.length && visible >= sorted[spanIdx]!.end) {
      if (inSpan) out += bandSgr;
      inSpan = false;
      spanIdx++;
    }
    if (spanIdx < sorted.length && visible === sorted[spanIdx]!.start && !inSpan) {
      out += spanSgr;
      inSpan = true;
    }

    out += ch;
    visible += width;
    i += ch.length;
  }
  if (inSpan) out += bandSgr;
  return out;
}
