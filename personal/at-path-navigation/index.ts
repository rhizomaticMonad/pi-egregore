// at-path-navigation: keep `@` path completion inside the directory you are in.
//
// Pi's `@` search walks the whole tree and ranks every match together, so a
// partial name can surface a deep file instead of the sibling you meant. This
// provider lists only the current path segment's direct children, ranked exact,
// prefix, substring, then fuzzy, with directories first. `@@` keeps Pi's
// recursive search by delegating to the provider it wraps. Directories complete
// as `@dir/`, so the next listing is scoped to their children; files get a
// trailing space so the next word starts cleanly. Quoted `@"space dir/…"` tokens
// stay quoted, and folding a directory into its closing quote leaves the cursor
// inside it.
//
// Continuity is an editor concern, not a provider one: Pi's editor closes the
// menu after any completion. `handleContinuousAtDirectorySelection` lets an
// editor wrapper reopen the listing right after Tab/Enter accepts a directory.
// The Egregore Composer only decorates the native editor's render, and pi-vim
// owns its own editor, so neither calls it yet; the helper is exported and
// tested for whichever editor adopts it.

import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type {
  AutocompleteItem,
  AutocompleteProvider,
  AutocompleteSuggestions,
} from "@earendil-works/pi-tui";

const MAX_SUGGESTIONS = 50;
/** pi-fff commands, used to tell whether pi-fff is loaded on this host. */
const FFF_COMMANDS = new Set(["fff-status", "fff-features", "reindex-fff"]);

type AtToken = {
  prefix: string;
  start: number;
  deep: boolean;
  rawPath: string;
  quoted: boolean;
};

type NavigationEntry = {
  name: string;
  isDirectory: boolean;
  displayPath: string;
  matchTier: number;
  matchOffset: number;
};

export type ContinuousAtNavigationEditor = {
  autocompleteState?: unknown;
  autocompletePrefix?: string;
  autocompleteList?: { getSelectedItem(): AutocompleteItem | undefined };
  tryTriggerAutocomplete(explicitTab?: boolean): void;
};

/** Apply a directory selection, then immediately open that directory's children. */
export function handleContinuousAtDirectorySelection(
  editor: ContinuousAtNavigationEditor,
  isSelectionKey: boolean,
  applySelection: () => void,
): void {
  const selected = editor.autocompleteList?.getSelectedItem();
  const shouldContinue =
    isSelectionKey &&
    editor.autocompleteState !== undefined &&
    editor.autocompleteState !== null &&
    editor.autocompletePrefix?.startsWith("@") === true &&
    !editor.autocompletePrefix.startsWith("@@") &&
    selected?.label.endsWith("/") === true;

  applySelection();
  if (shouldContinue) editor.tryTriggerAutocomplete(true);
}

function tokenStart(match: RegExpMatchArray, token: string): number {
  return (match.index ?? 0) + match[0].length - token.length;
}

/** Find an @ or @@ reference at the cursor, including an unfinished quoted path. */
export function extractAtToken(textBeforeCursor: string): AtToken | undefined {
  const quoted = textBeforeCursor.match(/(?:^|[ \t'=])(@@?"[^"]*)$/);
  const unquoted = textBeforeCursor.match(/(?:^|[ \t"'=])(@@?[^\s"'=]*)$/);
  const match = quoted ?? unquoted;
  const prefix = match?.[1];
  if (!match || !prefix) return undefined;

  const deep = prefix.startsWith("@@");
  let rawPath = prefix.slice(deep ? 2 : 1);
  const isQuoted = rawPath.startsWith('"');
  if (isQuoted) rawPath = rawPath.slice(1);

  return {
    prefix,
    start: tokenStart(match, prefix),
    deep,
    rawPath,
    quoted: isQuoted,
  };
}

function subsequenceOffset(value: string, query: string): number | undefined {
  let queryIndex = 0;
  let firstMatch = -1;
  for (let valueIndex = 0; valueIndex < value.length && queryIndex < query.length; valueIndex += 1) {
    if (value[valueIndex] !== query[queryIndex]) continue;
    if (firstMatch === -1) firstMatch = valueIndex;
    queryIndex += 1;
  }
  return queryIndex === query.length ? Math.max(0, firstMatch) : undefined;
}

function scoreName(name: string, query: string): { tier: number; offset: number } | undefined {
  if (!query) return { tier: 0, offset: 0 };

  const normalizedName = name.toLocaleLowerCase();
  const normalizedQuery = query.toLocaleLowerCase();
  if (normalizedName === normalizedQuery) return { tier: 0, offset: 0 };
  if (normalizedName.startsWith(normalizedQuery)) return { tier: 1, offset: 0 };

  const substringOffset = normalizedName.indexOf(normalizedQuery);
  if (substringOffset >= 0) return { tier: 2, offset: substringOffset };

  const fuzzyOffset = subsequenceOffset(normalizedName, normalizedQuery);
  return fuzzyOffset === undefined ? undefined : { tier: 3, offset: fuzzyOffset };
}

function splitNavigationPath(rawPath: string): { displayBase: string; query: string } {
  const normalized = rawPath.replaceAll("\\", "/");
  if (normalized === "~") return { displayBase: "~/", query: "" };

  const slashIndex = normalized.lastIndexOf("/");
  if (slashIndex === -1) return { displayBase: "", query: normalized };
  return {
    displayBase: normalized.slice(0, slashIndex + 1),
    query: normalized.slice(slashIndex + 1),
  };
}

function resolveDisplayBase(cwd: string, displayBase: string): string {
  if (displayBase === "~/") return homedir();
  if (displayBase.startsWith("~/")) return resolve(homedir(), displayBase.slice(2));
  if (isAbsolute(displayBase)) return resolve(displayBase);
  return resolve(cwd, displayBase || ".");
}

function isDirectoryEntry(baseDir: string, name: string, direntIsDirectory: boolean, isSymbolicLink: boolean): boolean {
  if (direntIsDirectory) return true;
  if (!isSymbolicLink) return false;
  try {
    return statSync(join(baseDir, name)).isDirectory();
  } catch {
    return false;
  }
}

function completionValue(displayPath: string, isDirectory: boolean, quoted: boolean): string {
  const path = isDirectory ? `${displayPath}/` : displayPath;
  return quoted || path.includes(" ") ? `@"${path}"` : `@${path}`;
}

/** List only the direct children of the path currently being navigated. */
export function getNavigationSuggestions(cwd: string, token: AtToken): AutocompleteItem[] {
  const { displayBase, query } = splitNavigationPath(token.rawPath);
  const baseDir = resolveDisplayBase(cwd, displayBase);

  try {
    const entries: NavigationEntry[] = [];
    for (const entry of readdirSync(baseDir, { withFileTypes: true })) {
      const score = scoreName(entry.name, query);
      if (!score) continue;

      entries.push({
        name: entry.name,
        isDirectory: isDirectoryEntry(baseDir, entry.name, entry.isDirectory(), entry.isSymbolicLink()),
        displayPath: `${displayBase}${entry.name}`,
        matchTier: score.tier,
        matchOffset: score.offset,
      });
    }

    entries.sort((left, right) =>
      left.matchTier - right.matchTier ||
      left.matchOffset - right.matchOffset ||
      Number(right.isDirectory) - Number(left.isDirectory) ||
      left.name.localeCompare(right.name),
    );

    return entries.slice(0, MAX_SUGGESTIONS).map((entry) => ({
      value: completionValue(entry.displayPath, entry.isDirectory, token.quoted),
      label: `${entry.name}${entry.isDirectory ? "/" : ""}`,
      description: entry.displayPath,
    }));
  } catch {
    return [];
  }
}

function withSingleAt(lines: string[], cursorLine: number, token: AtToken): string[] {
  const nextLines = [...lines];
  const line = nextLines[cursorLine] ?? "";
  nextLines[cursorLine] = `${line.slice(0, token.start)}${line.slice(token.start + 1)}`;
  return nextLines;
}

function toDeepReference(value: string): string {
  return value.startsWith("@") ? `@${value}` : `@@${value}`;
}

function applyReferenceCompletion(
  lines: string[],
  cursorLine: number,
  cursorCol: number,
  item: AutocompleteItem,
  prefix: string,
): { lines: string[]; cursorLine: number; cursorCol: number } {
  const line = lines[cursorLine] ?? "";
  const beforePrefix = line.slice(0, cursorCol - prefix.length);
  let afterCursor = line.slice(cursorCol);
  const itemClosesQuote = item.value.endsWith('"');
  if (itemClosesQuote && afterCursor.startsWith('"')) afterCursor = afterCursor.slice(1);

  const isDirectory = item.label.endsWith("/");
  const suffix = isDirectory || /^\s/.test(afterCursor) ? "" : " ";
  const nextLines = [...lines];
  nextLines[cursorLine] = `${beforePrefix}${item.value}${suffix}${afterCursor}`;

  const cursorOffset = isDirectory && itemClosesQuote ? item.value.length - 1 : item.value.length;
  return {
    lines: nextLines,
    cursorLine,
    cursorCol: beforePrefix.length + cursorOffset + suffix.length,
  };
}

export function createAtPathNavigationProvider(
  current: AutocompleteProvider,
  cwd: string,
): AutocompleteProvider {
  return {
    triggerCharacters: current.triggerCharacters,

    async getSuggestions(lines, cursorLine, cursorCol, options): Promise<AutocompleteSuggestions | null> {
      const line = lines[cursorLine] ?? "";
      const token = extractAtToken(line.slice(0, cursorCol));
      if (!token) return current.getSuggestions(lines, cursorLine, cursorCol, options);

      if (token.deep) {
        const delegated = await current.getSuggestions(
          withSingleAt(lines, cursorLine, token),
          cursorLine,
          cursorCol - 1,
          options,
        );
        if (!delegated || options.signal.aborted) return null;
        return {
          prefix: toDeepReference(delegated.prefix),
          items: delegated.items.map((item) => ({
            ...item,
            value: toDeepReference(item.value),
          })),
        };
      }

      if (options.signal.aborted) return null;
      const items = getNavigationSuggestions(cwd, token);
      if (options.signal.aborted) return null;
      return items.length > 0 ? { prefix: token.prefix, items } : null;
    },

    applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
      if (prefix.startsWith("@")) {
        return applyReferenceCompletion(lines, cursorLine, cursorCol, item, prefix);
      }
      return current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
    },

    shouldTriggerFileCompletion(lines, cursorLine, cursorCol) {
      return current.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true;
    },
  };
}

type SessionEntry = { type: string; customType?: string; data?: unknown };

/** Persist tools-only mode unless FFF's latest visible mode already matches. */
export function ensureFffToolsOnlyMode(
  entries: readonly SessionEntry[] | undefined,
  appendEntry: (customType: string, data: { mode: "tools-only" }) => void,
): boolean {
  const latestMode = [...(entries ?? [])]
    .reverse()
    .find((entry) => entry.type === "custom" && entry.customType === "fff-mode");
  if ((latestMode?.data as { mode?: unknown } | undefined)?.mode === "tools-only") return false;
  appendEntry("fff-mode", { mode: "tools-only" });
  return true;
}

/** pi-fff's mention autocomplete duplicates `@`; only quiet it where it is loaded. */
export function piFffLoaded(pi: ExtensionAPI): boolean {
  try {
    return pi.getCommands().some((command) => FFF_COMMANDS.has(command.name));
  } catch {
    return false;
  }
}

export default function atPathNavigationExtension(pi: ExtensionAPI): void {
  pi.on("session_start", (_event, ctx) => {
    // Global extensions load before configured packages, and pi-fff restores
    // from getEntries(), so append any conflicting mode before its handler
    // runs. Hosts without pi-fff keep no fff-mode entries at all.
    if (piFffLoaded(pi)) {
      ensureFffToolsOnlyMode(ctx.sessionManager?.getEntries(), (customType, data) =>
        pi.appendEntry(customType, data),
      );
    }
    ctx.ui.addAutocompleteProvider((current) => createAtPathNavigationProvider(current, ctx.cwd));
  });
}
