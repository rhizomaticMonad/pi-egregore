import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const CUT = "…";

/**
 * A label that must be cut keeps both of its ends: the start names the thing, and for a question
 * the end usually carries what distinguishes it ("…or send it to the studio?"). `truncateToWidth`
 * keeps only the head, which reads as if the label were unfinished. Plain text in, plain text out;
 * the caller styles the result, so no style is reopened around the ellipsis.
 */
export function fitMiddle(value: string, width: number, head = 0.55): string {
  if (width <= 0) return "";
  const plain = String(value).replace(/\s+/g, " ").trim();
  if (visibleWidth(plain) <= width) return plain;
  if (width <= 1) return CUT;
  const keep = width - CUT.length;
  const budget = Math.max(1, Math.round(keep * head));
  let first = truncateToWidth(plain, budget, "").trimEnd();
  // A cut lands on a word when one is close: half a word at either end reads as noise.
  const word = first.lastIndexOf(" ");
  if (word >= Math.floor(budget * 0.5)) first = first.slice(0, word).trimEnd();
  const parts: string[] = [];
  let used = 0;
  const segments = [...segmenter.segment(plain)].map(part => part.segment);
  for (let index = segments.length - 1; index >= 0; index--) {
    const cells = visibleWidth(segments[index]!);
    if (used + cells > keep - visibleWidth(first)) break;
    parts.unshift(segments[index]!);
    used += cells;
  }
  // Drop a half-kept leading word rather than printing its tail as if it were a word.
  while (parts.length > 1 && parts[0]!.trim() && parts[0] !== " " && !plain.includes(` ${parts.join("")}`)) parts.shift();
  const last = parts.join("").trimStart();
  return last ? first + CUT + last : first + CUT;
}

/**
 * The cells a frame rail leaves for its left label. `frameRail` owns this rule: a center label
 * stays centered in terminal cells, so each side gets what is left of the rail after it, and the
 * right label is trimmed before the left one. A caller that sizes its own label must not ask for
 * more than this, or the rail cuts it again — at the tail, which is the cut this helper exists to
 * avoid. `inner` is the rail inside its corners, and the labels are measured as they are drawn,
 * padding included.
 */
export function railSideRoom(inner: number, { center = "", right = "" } = {}): number {
  const cells = Math.max(0, Math.floor(inner));
  if (center) return Math.max(0, Math.floor((cells - visibleWidth(center)) / 2) - 1);
  return Math.max(0, cells - visibleWidth(right));
}
