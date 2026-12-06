// Word-level change emphasis for pi-diff, following the edit tool's card.
//
// Pi emphasises changed words with reverse video rather than tinted spans:
// common leading whitespace is left untouched, then word tokens are compared
// and the tokens that differ are wrapped. Pairs are emphasised only when a
// change run has exactly as many removed as added lines, so a lopsided rewrite
// never implies a correspondence that is not there.

import type { DiffLine } from "./diff.ts";

export interface Span {
  /** Inclusive start, in characters of the raw line text. */
  start: number;
  /** Exclusive end. */
  end: number;
}

/** Above this many tokens on either side, emphasis is skipped rather than costly. */
const MAX_TOKENS = 400;

interface Token {
  text: string;
  start: number;
  end: number;
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  for (const match of text.matchAll(/\s+|[^\s]+/gu)) {
    const start = match.index;
    tokens.push({ text: match[0], start, end: start + match[0].length });
  }
  return tokens;
}

function pushSpan(spans: Span[], start: number, end: number): void {
  if (end <= start) return;
  const last = spans[spans.length - 1];
  if (last && start <= last.end) last.end = Math.max(last.end, end);
  else spans.push({ start, end });
}

/** Length of the whitespace both lines share before their content diverges. */
function commonIndent(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i] && /\s/.test(a[i]!)) i++;
  return i;
}

/** A first span that starts mid-indentation begins at the first non-space character. */
function trimLeadingWhitespace(text: string, spans: Span[]): Span[] {
  const first = spans[0];
  if (!first) return spans;
  while (first.start < first.end && /\s/.test(text[first.start]!)) first.start++;
  return spans.filter((span) => span.end > span.start);
}

/**
 * Character spans of the tokens that differ between two line texts.
 * Returns empty arrays for identical lines, overly long token runs, or a
 * difference that is only indentation.
 */
export function wordSpans(a: string, b: string): { aSpans: Span[]; bSpans: Span[] } {
  if (a === b) return { aSpans: [], bSpans: [] };

  const indent = commonIndent(a, b);
  const ta = tokenize(a.slice(indent));
  const tb = tokenize(b.slice(indent));
  if (ta.length === 0 && tb.length === 0) return { aSpans: [], bSpans: [] };
  if (ta.length > MAX_TOKENS || tb.length > MAX_TOKENS) return { aSpans: [], bSpans: [] };

  const n = ta.length;
  const m = tb.length;
  const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] = ta[i]!.text === tb[j]!.text
        ? lcs[i + 1]![j + 1]! + 1
        : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }

  const aSpans: Span[] = [];
  const bSpans: Span[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (ta[i]!.text === tb[j]!.text) {
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      pushSpan(aSpans, ta[i]!.start + indent, ta[i]!.end + indent);
      i++;
    } else {
      pushSpan(bSpans, tb[j]!.start + indent, tb[j]!.end + indent);
      j++;
    }
  }
  while (i < n) {
    pushSpan(aSpans, ta[i]!.start + indent, ta[i]!.end + indent);
    i++;
  }
  while (j < m) {
    pushSpan(bSpans, tb[j]!.start + indent, tb[j]!.end + indent);
    j++;
  }

  return {
    aSpans: trimLeadingWhitespace(a, aSpans),
    bSpans: trimLeadingWhitespace(b, bSpans),
  };
}

/**
 * Changed word spans for every line of a hunk, paired by position (k-th
 * removed line with k-th added line) inside each run of changes. Runs with
 * unequal removed/added counts get no emphasis: there is no honest pairing.
 * Keys are indices into `lines`.
 */
export function changeSpans(lines: DiffLine[]): Map<number, Span[]> {
  const spans = new Map<number, Span[]>();
  let dels: Array<{ idx: number; line: DiffLine }> = [];
  let adds: Array<{ idx: number; line: DiffLine }> = [];

  const flush = () => {
    if (dels.length > 0 && dels.length === adds.length) {
      for (let k = 0; k < dels.length; k++) {
        const removed = dels[k]!;
        const added = adds[k]!;
        const pair = wordSpans(removed.line.text, added.line.text);
        if (pair.aSpans.length > 0) spans.set(removed.idx, pair.aSpans);
        if (pair.bSpans.length > 0) spans.set(added.idx, pair.bSpans);
      }
    }
    dels = [];
    adds = [];
  };

  lines.forEach((line, idx) => {
    if (line.kind === "del") dels.push({ idx, line });
    else if (line.kind === "add") adds.push({ idx, line });
    else flush();
  });
  flush();

  return spans;
}

/** Wrap each changed span of `text` with `wrap`, leaving everything else intact. */
export function wrapSpans(text: string, spans: Span[], wrap: (chunk: string) => string): string {
  if (spans.length === 0) return text;
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  let out = "";
  let position = 0;
  for (const span of sorted) {
    const start = Math.max(position, span.start);
    if (start > position) out += text.slice(position, start);
    if (span.end > start) out += wrap(text.slice(start, span.end));
    position = Math.max(position, span.end);
  }
  return out + text.slice(position);
}
