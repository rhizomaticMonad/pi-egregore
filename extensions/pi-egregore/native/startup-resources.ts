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
 */

import { stripVTControlCharacters } from "node:util";
import { truncateToWidth } from "@earendil-works/pi-tui";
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
        if (rows.some(row => /^\s*\[(Context|Skills|Prompts|Extensions)\]/.test(stripVTControlCharacters(row)))) return node;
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

/** One leading cell for every non-empty native row, matching Frame's place rail. */
export function alignStartupRows(rows: string[]): string[] {
  return rows.map(row => row.length > 0 ? ` ${row}` : row);
}

/** `[MCP]` under the same rail and two-cell body indent as Pi's native sections. */
export function mcpRows(servers: McpInventoryEntry[], theme: Theme, width: number): string[] {
  const cells = Math.max(1, Math.floor(width));
  const rows = [truncateToWidth(` ${theme.fg("mdHeading", "[MCP]")}`, cells, "…")];
  if (servers.length === 0) {
    rows.push(truncateToWidth(`   ${theme.fg("dim", "none connected")}`, cells, "…"));
    return rows;
  }
  for (const server of [...servers].sort((a, b) => a.name.localeCompare(b.name))) {
    const detail = server.description?.trim() ? ` · ${server.description.trim()}` : "";
    rows.push(truncateToWidth(`   ${theme.fg("dim", server.name + detail)}`, cells, "…"));
  }
  return rows;
}

/** Compose the native listing with the shared rail and the MCP section. */
export function decorateStartupRows(rows: string[], servers: McpInventoryEntry[], theme: Theme, width: number): string[] {
  const aligned = alignStartupRows(rows);
  // Native sections end with a spacer. Keep that spacer below MCP rather than
  // leaving a gap between the last native section and the new inventory.
  while (aligned.length > 0 && stripVTControlCharacters(aligned.at(-1) ?? "").trim() === "") aligned.pop();
  aligned.push(...mcpRows(servers, theme, width));
  aligned.push("");
  return aligned;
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
      const rows = original!.call(this, width);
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
