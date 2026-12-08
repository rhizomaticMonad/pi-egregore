/**
 * Guarded adapter for Pi's native startup resource listing.
 *
 * Pi draws `[Context]`, `[Skills]`, `[Prompts]` and `[Extensions]` in a private
 * container. Egregore keeps one left rail across the rest of the transcript, so
 * this adapter gives that native block the same rail and adds the missing
 * `[MCP]` inventory. It does not replace the host renderer, filter resources,
 * rewrite Pi settings, or read private fields directly: it finds a container
 * whose children are the host's expandable sections, wraps its render, and
 * restores the exact render method on disposal. If the shape is absent or
 * changes, Pi's listing stays exactly as it was.
 *
 * The rail is the adapter's only layout change, so the adapter also owns the
 * wrap it creates. Pi wraps a section body at the width it is handed and drops
 * the body's indent on every continuation line, which left a wrapped extension
 * list flush against the rail and under nothing. The adapter therefore asks for
 * the listing unwrapped and lays each logical line out itself: the rail, then
 * the line's own indent, repeated by any wrapped remainder.
 */

import { stripTerminalSequences, sliceByColumn, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { resolveReceiver } from "./shapes.ts";

export interface McpInventoryEntry {
  name: string;
  description?: string;
}

export interface StartupResourceNode {
  children?: unknown[];
  render?: (width: number) => string[];
  invalidate?: () => void;
  setExpanded?: unknown;
}

export interface StartupResourcesOptions {
  theme: () => Theme;
  enabled: () => boolean;
  mcpServers: () => McpInventoryEntry[];
  requestRender?: () => void;
}

export interface StartupResourcesAdapter {
  /** Called before each paint until the container is found. Bounded and idempotent. */
  prepare: () => boolean;
  dispose: () => void;
}

const MAX_DEPTH = 12;
const MAX_PREPARES = 24;

function isNode(value: unknown): value is StartupResourceNode {
  return !!value && typeof value === "object";
}

function hasExpandableSection(node: StartupResourceNode): boolean {
  if (!Array.isArray(node.children)) return false;
  return node.children.some(child => isNode(child) && typeof child.setExpanded === "function" && typeof child.render === "function");
}

/** A native resource container is the only container with expandable section children
 * whose own render is the `[Section]` listing. Render is probed at a fixed width and
 * never cached; an empty or rebuilt container is retried on the next paint. */
export function findStartupResources(reference: unknown): StartupResourceNode | undefined {
  const root = resolveReceiver<StartupResourceNode>(reference);
  if (!root) return;
  const seen = new Set<object>();
  const walk = (node: StartupResourceNode, depth: number): StartupResourceNode | undefined => {
    if (depth > MAX_DEPTH || seen.has(node)) return;
    seen.add(node);
    if (hasExpandableSection(node)) {
      try {
        const rows = node.render?.(80) ?? [];
        if (rows.some(row => /^\s*\[(Context|Skills|Prompts|Extensions)\]/.test(stripTerminalSequences(row)))) return node;
      } catch {
        // A throwing render is not the container we can safely wrap.
      }
    }
    if (!Array.isArray(node.children)) return;
    for (const child of node.children) if (isNode(child)) {
      const found = walk(child, depth + 1);
      if (found) return found;
    }
  };
  return walk(root, 0);
}

/** Frame's place rail: one blank cell before every transcript and chrome row. */
const RAIL = 1;

/** Pi wraps at whatever width it is handed, so the adapter asks for a width that
 *  keeps one row per logical line and does the wrapping itself. */
const UNWRAPPED_WIDTH = 1 << 14;

function isBlank(row: string): boolean {
  return stripTerminalSequences(row).trim() === "";
}

/** Lay the listing out on the shared rail: the rail, then each line's own indent,
 *  and every wrapped remainder repeats that indent instead of starting under it. */
export function railStartupRows(rows: string[], width: number): string[] {
  const cells = Math.max(1, Math.floor(width));
  return rows.flatMap(row => {
    if (isBlank(row)) return [""];
    const visible = stripTerminalSequences(row);
    const indent = visible.length - visible.trimStart().length;
    const lead = " ".repeat(Math.min(RAIL + indent, cells - 1));
    const body = sliceByColumn(row, indent, Math.max(1, visibleWidth(row) - indent));
    return wrapTextWithAnsi(body, Math.max(1, cells - RAIL - indent)).map(line => lead + line);
  });
}

/** `[MCP]` in Pi's own section grammar: a header and one dim comma list of names.
 *  A collapsed inventory names what is loaded; a server's description belongs to
 *  `mcp.json` and the tools it exposes, not to this row. Pi omits an empty
 *  section, so an unconfigured inventory draws nothing at all. */
export function mcpSectionRows(servers: McpInventoryEntry[], theme: Theme): string[] {
  const names = [...new Set(servers.map(server => server.name.trim()).filter(name => name.length > 0))].sort((a, b) => a.localeCompare(b));
  if (names.length === 0) return [];
  return [theme.fg("mdHeading", "[MCP]"), theme.fg("dim", `  ${names.join(", ")}`)];
}

/** Compose the native listing with the shared rail and the MCP section. */
export function decorateStartupRows(rows: string[], servers: McpInventoryEntry[], theme: Theme, width: number): string[] {
  const mcp = mcpSectionRows(servers, theme);
  if (mcp.length === 0) return railStartupRows(rows, width);
  // Native sections end with a spacer. Keep one blank line above MCP as well as
  // below it so the inventory reads as one more section, not an extension of the
  // last one.
  const native = [...rows];
  while (native.length > 0 && isBlank(native.at(-1) ?? "")) native.pop();
  return railStartupRows(native.length > 0 ? [...native, "", ...mcp, ""] : [...mcp, ""], width);
}

/**
 * Install the adapter on the renderer tree. `prepare` is called from NativeHost's
 * paint hook, so the listing is already populated when the container is first
 * found. After a bounded number of paints the adapter gives up and the native
 * listing remains authoritative.
 */
export function installStartupResources(reference: unknown, options: StartupResourcesOptions): StartupResourcesAdapter {
  let container: StartupResourceNode | undefined;
  let original: ((width: number) => string[]) | undefined;
  let wrapper: ((width: number) => string[]) | undefined;
  let prepares = 0;
  let disposed = false;

  const prepare = (): boolean => {
    if (disposed) return true;
    if (container) return true;
    if (prepares++ >= MAX_PREPARES) return true;
    const found = findStartupResources(reference);
    if (!found || typeof found.render !== "function") return false;
    container = found;
    original = found.render;
    wrapper = function (this: StartupResourceNode, width: number): string[] {
      const rows = original!.call(this, UNWRAPPED_WIDTH);
      if (!options.enabled()) return rows;
      return decorateStartupRows(rows, options.mcpServers(), options.theme(), width);
    };
    found.render = wrapper;
    try { found.invalidate?.(); } catch { /* invalidation is best-effort */ }
    options.requestRender?.();
    return true;
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    if (!container || !original || !wrapper) return;
    // Restore only the renderer this adapter installed; a later wrapper keeps ownership.
    if (container.render === wrapper) {
      try {
        container.render = original;
        container.invalidate?.();
      } catch { /* a disposed component keeps native behavior */ }
    }
    container = undefined;
    original = undefined;
    wrapper = undefined;
  };

  return { prepare, dispose };
}

/** The TUI forwarding reference also exposes requestRender; keep that read guarded. */
export function startupRequestRender(reference: unknown): (() => void) | undefined {
  const host = resolveReceiver<{ requestRender?: () => void }>(reference);
  return typeof host?.requestRender === "function" ? () => host.requestRender?.() : undefined;
}
