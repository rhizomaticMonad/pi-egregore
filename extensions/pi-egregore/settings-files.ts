import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { footerPrefs, FOOTER_DEFAULTS, type FooterPrefs } from "./footer-state.ts";

export const EGREGORE_SETTINGS = "pi-egregore.json";
export const PREVIOUS_SETTINGS = "pi-workspace.json";
export const LEGACY_SETTINGS = "pi-footer.json";
export const EGREGORE_VERSION = 1;

/** Current file first, then the older names it replaces. One authority: the first file read. */
const SETTINGS_FILES = [EGREGORE_SETTINGS, PREVIOUS_SETTINGS, LEGACY_SETTINGS];

/** The three appearance files as they are on disk; `null` for one that does not exist.
 * A file that exists but cannot be read throws rather than being treated as missing. */
function settingsTexts(dir: string): (string | null)[] {
  return SETTINGS_FILES.map(name => {
    try { return readFileSync(join(dir, name), "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  });
}

/** The raw bytes Save compares against, so an edit from another session is noticed. */
export function egregoreSnapshot(dir = getAgentDir()): string {
  return JSON.stringify(settingsTexts(dir));
}

/** Reject unknown versions before `footerPrefs` can normalize them away. */
function parsePrefs(text: string, name: string): FooterPrefs {
  const raw: unknown = JSON.parse(text);
  if (name !== LEGACY_SETTINGS && (raw as { version?: unknown } | null)?.version !== EGREGORE_VERSION)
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
 * The same pass yields the snapshot the Save transaction compares against, so the files are
 * read once per session instead of twice.
 */
export function readEgregoreSettings(dir = getAgentDir()): { prefs: FooterPrefs; snapshot: string } {
  const texts = settingsTexts(dir);
  const snapshot = JSON.stringify(texts);
  for (let index = 0; index < texts.length; index++) {
    const text = texts[index];
    if (text === null) continue;
    return { prefs: parsePrefs(text, SETTINGS_FILES[index]), snapshot };
  }
  return { prefs: { ...FOOTER_DEFAULTS }, snapshot };
}
