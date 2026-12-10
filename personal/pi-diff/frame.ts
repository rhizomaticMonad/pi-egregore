// Loader for pi-embeddable-frame primitives.
//
// Uses the established bootstrap pattern (see the package README and Egregore
// integrations): resolve the installed package root with createRequire without
// evaluating its cached namespace, then import the package-owned
// `primitives.js` by file URL. Public subpath imports stay the normal API for
// fresh installations; this keeps loading working in processes that retain an
// older root export map.

import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { truncateToWidth, visibleWidth, type Color } from "@earendil-works/pi-tui";

export interface FrameCorners {
  topLeft?: string;
  topCenter?: string;
  topRight?: string;
  bottomLeft?: string;
  bottomCenter?: string;
  bottomRight?: string;
}

export interface FrameRowsOptions {
  /** App theme; the package only calls `theme.style` if present. */
  theme?: unknown;
  width: number;
  rows: string[];
  corners?: FrameCorners;
  color?: Color | string;
  textColor?: Color | string;
  inset?: number;
  minWidth?: number;
  /** Heavy for the focused pane; light for the rest. */
  weight?: "light" | "heavy";
}

export type FrameRowsFn = (options: FrameRowsOptions) => string[];

/** One blank cell beside each label, owned by the frame rather than the caller:
 * padding is idempotent and an empty label takes no room. */
function room(text: string): string {
  const plain = text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  if (!plain.trim()) return "";
  return (plain.startsWith(" ") ? "" : " ") + text + (plain.endsWith(" ") ? "" : " ");
}

let cached: FrameRowsFn | undefined | null = null;

/** Resolve `frameRows` from the installed package, or undefined when unavailable. */
export async function loadFrameRows(): Promise<FrameRowsFn | undefined> {
  if (cached !== null) return cached;
  try {
    const require = createRequire(import.meta.url);
    const root = require.resolve("pi-embeddable-frame");
    const mod = await import(pathToFileURL(path.join(path.dirname(root), "primitives.js")).href);
    cached = typeof mod.frameRows === "function" ? (mod.frameRows as FrameRowsFn) : undefined;
  } catch {
    cached = undefined;
  }
  return cached;
}

function borderRow(corners: FrameCorners, isTop: boolean, width: number): string {
  const inner = Math.max(1, width - 2);
  // Same law as the package this replaces: the frame owns one blank cell beside
  // every label, so a corner caption never runs into a rule or a corner.
  const leftText = truncateToWidth(room((isTop ? corners.topLeft : corners.bottomLeft) ?? ""), inner);
  const remaining = inner - visibleWidth(leftText);
  const rightText = remaining > 0 ? truncateToWidth(room((isTop ? corners.topRight : corners.bottomRight) ?? ""), remaining) : "";
  const used = visibleWidth(leftText) + visibleWidth(rightText);
  const mid = "━".repeat(Math.max(0, inner - used));
  return (isTop ? "┏" : "┗") + leftText + mid + rightText + (isTop ? "┓" : "┛");
}

/** Minimal box-drawing frame used when pi-embeddable-frame is unavailable.
 * Keeps the suite's heavy rule (┏━┓┃) so the fallback never drifts into thin hairlines. */
export function fallbackFrame(options: FrameRowsOptions): string[] {
  const corners = options.corners ?? {};
  const inner = Math.max(1, options.width - 2);
  const top = borderRow(corners, true, options.width);
  const bottom = borderRow(corners, false, options.width);
  const rows = options.rows.map((r) => {
    const fit = truncateToWidth(r, inner);
    return "┃" + fit + " ".repeat(inner - visibleWidth(fit)) + "┃";
  });
  return [top, ...rows, bottom];
}
