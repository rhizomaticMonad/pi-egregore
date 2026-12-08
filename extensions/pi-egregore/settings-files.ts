import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { footerPrefs, FOOTER_DEFAULTS, type FooterPrefs } from "./footer-state.ts";

export const EGREGORE_SETTINGS = "pi-egregore.json";
export const EGREGORE_VERSION = 1;

/** The one appearance file as it is on disk; `null` when it is absent. A file that exists but
 * cannot be read throws rather than being treated as missing. */
function settingsText(dir: string): string | null {
  try { return readFileSync(join(dir, EGREGORE_SETTINGS), "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

/** The raw bytes Save compares against, so an edit from another session is noticed. */
export function egregoreSnapshot(dir = getAgentDir()): string {
  return JSON.stringify(settingsText(dir));
}

/** Reject unknown versions before `footerPrefs` can normalize them away. */
function parsePrefs(text: string): FooterPrefs {
  const raw: unknown = JSON.parse(text);
  if ((raw as { version?: unknown } | null)?.version !== EGREGORE_VERSION)
    throw new Error(`Unsupported Egregore settings version: ${String((raw as { version?: unknown } | null)?.version)}`);
  const appearance = (raw as { appearance?: unknown } | null)?.appearance;
  if (appearance !== undefined && (!appearance || typeof appearance !== "object" || (appearance as { version?: unknown }).version !== 1))
    throw new Error(`Unsupported Composer appearance version: ${String((appearance as { version?: unknown } | null)?.version)}`);
  const tasks = (raw as { tasks?: unknown } | null)?.tasks;
  if (tasks !== undefined) {
    if (!tasks || typeof tasks !== "object" || Array.isArray(tasks) || (tasks as { version?: unknown }).version !== 1)
      throw new Error(`Unsupported Tasks appearance version: ${String((tasks as { version?: unknown } | null)?.version)}`);
    const presentation = (tasks as { presentation?: unknown }).presentation;
    if (presentation !== undefined && (!presentation || typeof presentation !== "object" || Array.isArray(presentation)
      || (presentation as { version?: unknown }).version !== undefined && (presentation as { version?: unknown }).version !== 1))
      throw new Error(`Unsupported Tasks presentation version: ${String((presentation as { version?: unknown } | null)?.version)}`);
  }
  return footerPrefs(raw);
}

/**
 * Read the appearance once, synchronously. It must be synchronous because the first frame is
 * painted before an awaited read can resolve: an async read left `egregore.layout` undefined,
 * so the Composer drew its spaced default (two empty rows above and below the draft) and Pi's
 * native footer for a frame, then snapped to the saved compact density and Egregore's footer.
 * The same pass yields the snapshot the Save transaction compares against, so the file is
 * read once per session instead of twice.
 */
export function readEgregoreSettings(dir = getAgentDir()): { prefs: FooterPrefs; snapshot: string } {
  const text = settingsText(dir);
  return text === null
    ? { prefs: { ...FOOTER_DEFAULTS }, snapshot: JSON.stringify(null) }
    : { prefs: parsePrefs(text), snapshot: JSON.stringify(text) };
}
