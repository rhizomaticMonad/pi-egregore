import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type {
  AutocompleteItem,
  AutocompleteProvider,
  AutocompleteSuggestions,
} from "@earendil-works/pi-tui";
import atPathNavigationExtension, {
  createAtPathNavigationProvider,
  ensureFffToolsOnlyMode,
  extractAtToken,
  handleContinuousAtDirectorySelection,
  piFffLoaded,
  type ContinuousAtNavigationEditor,
} from "../index.ts";

function makeTree(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), "pi-at-navigation-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "alpha", "nested"), { recursive: true });
  mkdirSync(join(root, "space dir"), { recursive: true });
  writeFileSync(join(root, "alpha", "child.ts"), "");
  writeFileSync(join(root, "alpha", "nested", "deep.ts"), "");
  writeFileSync(join(root, "alpine.txt"), "");
  writeFileSync(join(root, "beta.txt"), "");
  writeFileSync(join(root, "space dir", "two words.md"), "");
  try {
    symlinkSync(join(root, "alpha"), join(root, "alpha-link"), "dir");
  } catch {
    // Windows without symlink permission still exercises direct children.
  }
  return root;
}

const withAlphaLink = (root: string, labels: string[]): string[] =>
  existsSync(join(root, "alpha-link")) ? labels : labels.filter((label) => label !== "alpha-link/");

function createCurrentProvider(
  getSuggestions: AutocompleteProvider["getSuggestions"] = async () => null,
): AutocompleteProvider & { calls: Array<{ lines: string[]; cursorCol: number }> } {
  const calls: Array<{ lines: string[]; cursorCol: number }> = [];
  return {
    calls,
    triggerCharacters: ["#"],
    async getSuggestions(lines, cursorLine, cursorCol, options) {
      calls.push({ lines: [...lines], cursorCol });
      return getSuggestions(lines, cursorLine, cursorCol, options);
    },
    applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
      const next = [...lines];
      next[cursorLine] = `delegated:${item.value}:${prefix}`;
      return { lines: next, cursorLine, cursorCol };
    },
    shouldTriggerFileCompletion() {
      return false;
    },
  };
}

async function suggestions(
  provider: AutocompleteProvider,
  line: string,
): Promise<AutocompleteSuggestions | null> {
  return provider.getSuggestions([line], 0, line.length, {
    signal: new AbortController().signal,
  });
}

test("extracts navigator and deep-search tokens only at path boundaries", () => {
  assert.deepEqual(extractAtToken("open @alpha/chi"), {
    prefix: "@alpha/chi",
    start: 5,
    deep: false,
    rawPath: "alpha/chi",
    quoted: false,
  });
  assert.deepEqual(extractAtToken('open @@"space dir/two'), {
    prefix: '@@"space dir/two',
    start: 5,
    deep: true,
    rawPath: "space dir/two",
    quoted: true,
  });
  assert.equal(extractAtToken("email@example.com"), undefined);
});

test("plain @ lists only direct children with directories first", async (t) => {
  const root = makeTree(t);
  const provider = createAtPathNavigationProvider(createCurrentProvider(), root);
  const result = await suggestions(provider, "@");

  assert.deepEqual(
    result?.items.map((item) => item.label),
    withAlphaLink(root, ["alpha/", "alpha-link/", "space dir/", "alpine.txt", "beta.txt"]),
  );
  assert.equal(result?.items.some((item) => item.label === "child.ts"), false);
  assert.equal(result?.items.find((item) => item.label === "space dir/")?.value, '@"space dir/"');
});

test("selecting a directory scopes the next listing to its direct children", async (t) => {
  const root = makeTree(t);
  const provider = createAtPathNavigationProvider(createCurrentProvider(), root);
  const result = await suggestions(provider, "@alpha/");

  assert.deepEqual(result?.items.map((item) => item.label), ["nested/", "child.ts"]);
  assert.equal(result?.items.some((item) => item.label === "deep.ts"), false);
  assert.deepEqual(result?.items.map((item) => item.value), ["@alpha/nested/", "@alpha/child.ts"]);
});

test("matching stays within the current directory and ranks exact then prefix then fuzzy", async (t) => {
  const root = makeTree(t);
  writeFileSync(join(root, "al"), "");
  const provider = createAtPathNavigationProvider(createCurrentProvider(), root);
  const result = await suggestions(provider, "@al");

  assert.deepEqual(result?.items.map((item) => item.label), ["al", "alpha/", "alpha-link/", "alpine.txt"]);
  assert.equal(result?.items.every((item) => !item.description?.includes("nested")), true);
});

test("absolute, parent, and quoted paths navigate normally", async (t) => {
  const root = makeTree(t);
  const provider = createAtPathNavigationProvider(createCurrentProvider(), root);
  const nestedProvider = createAtPathNavigationProvider(createCurrentProvider(), join(root, "alpha"));
  const absolute = await suggestions(provider, `@${root}/alpha/chi`);
  const parent = await suggestions(nestedProvider, "@../bet");
  const quoted = await suggestions(provider, '@"space dir/two');

  assert.deepEqual(absolute?.items.map((item) => item.label), ["child.ts"]);
  assert.deepEqual(parent?.items.map((item) => item.value), ["@../beta.txt"]);
  assert.deepEqual(quoted?.items, [
    {
      value: '@"space dir/two words.md"',
      label: "two words.md",
      description: "space dir/two words.md",
    },
  ]);
});

test("Tab or Enter on an @ directory immediately opens its children", () => {
  const calls: string[] = [];
  const editor: ContinuousAtNavigationEditor = {
    autocompleteState: "regular",
    autocompletePrefix: "@alp",
    autocompleteList: {
      getSelectedItem: () => ({ value: "@alpha/", label: "alpha/" }),
    },
    tryTriggerAutocomplete(explicitTab) {
      calls.push(`reopen:${String(explicitTab)}`);
    },
  };

  handleContinuousAtDirectorySelection(editor, true, () => calls.push("apply"));
  assert.deepEqual(calls, ["apply", "reopen:true"]);
});

test("continuous navigation ignores files, @@ search, and unrelated keys", () => {
  for (const { prefix, label, isSelectionKey } of [
    { prefix: "@alp", label: "alpine.txt", isSelectionKey: true },
    { prefix: "@@alp", label: "alpha/", isSelectionKey: true },
    { prefix: "@alp", label: "alpha/", isSelectionKey: false },
  ]) {
    let reopenCount = 0;
    const editor: ContinuousAtNavigationEditor = {
      autocompleteState: "regular",
      autocompletePrefix: prefix,
      autocompleteList: {
        getSelectedItem: () => ({ value: label, label }),
      },
      tryTriggerAutocomplete() {
        reopenCount += 1;
      },
    };

    handleContinuousAtDirectorySelection(editor, isSelectionKey, () => undefined);
    assert.equal(reopenCount, 0, `${prefix} ${label}`);
  }
});

test("cancelled local navigation does not publish stale suggestions", async (t) => {
  const provider = createAtPathNavigationProvider(createCurrentProvider(), makeTree(t));
  const controller = new AbortController();
  controller.abort();

  const result = await provider.getSuggestions(["@"], 0, 1, { signal: controller.signal });
  assert.equal(result, null);
});

test("@@ delegates to Pi's recursive fuzzy search and restores the deep marker", async (t) => {
  const current = createCurrentProvider(async (): Promise<AutocompleteSuggestions> => ({
    prefix: "@src/auth",
    items: [
      { value: "@src/deep/auth.ts", label: "auth.ts", description: "src/deep/auth.ts" },
      { value: '@"src/deep/auth test.ts"', label: "auth test.ts", description: "src/deep/auth test.ts" },
    ],
  }));
  const provider = createAtPathNavigationProvider(current, makeTree(t));
  const result = await suggestions(provider, "review @@src/auth");

  assert.deepEqual(current.calls, [{ lines: ["review @src/auth"], cursorCol: 16 }]);
  assert.equal(result?.prefix, "@@src/auth");
  assert.deepEqual(result?.items.map((item) => item.value), [
    "@@src/deep/auth.ts",
    '@@"src/deep/auth test.ts"',
  ]);
});

test("non-@ completion delegates unchanged", async (t) => {
  const expected: AutocompleteSuggestions = {
    prefix: "#12",
    items: [{ value: "#123", label: "#123" }],
  };
  const current = createCurrentProvider(async () => expected);
  const provider = createAtPathNavigationProvider(current, makeTree(t));

  assert.equal(await suggestions(provider, "issue #12"), expected);
  assert.deepEqual(current.calls, [{ lines: ["issue #12"], cursorCol: 9 }]);
});

test("file completion separates the next token while directory completion stays navigable", (t) => {
  const provider = createAtPathNavigationProvider(createCurrentProvider(), makeTree(t));
  const file = provider.applyCompletion(
    ["review @alp now"],
    0,
    11,
    { value: "@alpine.txt", label: "alpine.txt" },
    "@alp",
  );
  const directory = provider.applyCompletion(
    ['review @"spa" now'],
    0,
    12,
    { value: '@"space dir/"', label: "space dir/" },
    '@"spa',
  );

  assert.equal(file.lines[0], "review @alpine.txt now");
  assert.equal(file.cursorCol, 18);
  assert.equal(directory.lines[0], 'review @"space dir/" now');
  assert.equal(directory.cursorCol, 19, "cursor remains inside the closing quote");
});

test("session start installs navigation and leaves fff alone when pi-fff is absent", () => {
  let sessionStart: ((event: unknown, ctx: unknown) => void) | undefined;
  const calls: string[] = [];
  const pi = {
    on(event: string, handler: (event: unknown, ctx: unknown) => void) {
      if (event === "session_start") sessionStart = handler;
    },
    getCommands: () => [{ name: "egregore" }],
    appendEntry(customType: string, data: unknown) {
      calls.push(`append:${customType}:${JSON.stringify(data)}`);
    },
  } as unknown as ExtensionAPI;
  atPathNavigationExtension(pi);

  let factory: ((provider: AutocompleteProvider) => AutocompleteProvider) | undefined;
  sessionStart?.({}, {
    cwd: "/project",
    sessionManager: { getEntries: () => [] },
    ui: { addAutocompleteProvider(value: typeof factory) { calls.push("provider"); factory = value; } },
  });

  assert.deepEqual(calls, ["provider"]);
  assert.ok(factory);
  const wrapped = factory(createCurrentProvider());
  assert.deepEqual(wrapped.triggerCharacters, ["#"]);
});

test("pi-fff hosts get tools-only before FFF restores its mentions", () => {
  let sessionStart: ((event: unknown, ctx: unknown) => void) | undefined;
  const calls: string[] = [];
  const pi = {
    on(event: string, handler: (event: unknown, ctx: unknown) => void) {
      if (event === "session_start") sessionStart = handler;
    },
    getCommands: () => [{ name: "fff-status" }],
    appendEntry(customType: string, data: unknown) {
      calls.push(`append:${customType}:${JSON.stringify(data)}`);
    },
  } as unknown as ExtensionAPI;
  atPathNavigationExtension(pi);

  sessionStart?.({}, {
    cwd: "/project",
    sessionManager: { getEntries: () => [] },
    ui: { addAutocompleteProvider() { calls.push("provider"); } },
  });

  assert.deepEqual(calls, ['append:fff-mode:{"mode":"tools-only"}', "provider"]);
});

test("pi-fff detection ignores other extensions and tolerates a headless host", () => {
  assert.equal(piFffLoaded({ getCommands: () => [{ name: "egregore" }] } as unknown as ExtensionAPI), false);
  assert.equal(piFffLoaded({ getCommands: () => [{ name: "reindex-fff" }] } as unknown as ExtensionAPI), true);
  assert.equal(piFffLoaded({
    getCommands: () => { throw new Error("no UI"); },
  } as unknown as ExtensionAPI), false);
});

test("tools-only persistence follows the same latest-entry view as FFF", () => {
  const entries = [
    { type: "custom", customType: "fff-mode", data: { mode: "override" } },
    { type: "message", data: {} },
    { type: "custom", customType: "fff-mode", data: { mode: "tools-only" } },
  ];
  const appended: unknown[] = [];
  assert.equal(ensureFffToolsOnlyMode(entries, (...args) => appended.push(args)), false);
  assert.deepEqual([...appended], []);

  entries.push({ type: "custom", customType: "fff-mode", data: { mode: "tools-and-ui" } });
  assert.equal(ensureFffToolsOnlyMode(entries, (...args) => appended.push(args)), true);
  assert.deepEqual([...appended], [["fff-mode", { mode: "tools-only" }]]);

  // A later mode anywhere in FFF's getEntries() view must be overridden.
  assert.equal(ensureFffToolsOnlyMode(entries, (...args) => appended.push(args)), true);
  assert.deepEqual(appended.at(-1), ["fff-mode", { mode: "tools-only" }]);
});

test("real loader order disables only FFF mentions before its session restore", async (t) => {
  const root = makeTree(t);
  const handlers: Array<(event: unknown, ctx: any) => void> = [];
  const factories: Array<(provider: AutocompleteProvider) => AutocompleteProvider> = [];
  const entries: Array<{ type: string; customType?: string; data?: unknown }> = [];
  const pi = {
    on(event: string, handler: (event: unknown, ctx: any) => void) {
      if (event === "session_start") handlers.push(handler);
    },
    getCommands: () => [{ name: "fff-status" }],
    appendEntry(customType: string, data: unknown) { entries.push({ type: "custom", customType, data }); },
  } as unknown as ExtensionAPI;
  atPathNavigationExtension(pi);

  // Pi runs global extension handlers before configured package handlers.
  handlers.push((_event, ctx) => {
    const mode = [...ctx.sessionManager.getEntries()].reverse()
      .find((entry: any) => entry.customType === "fff-mode")?.data.mode;
    if (mode !== "tools-only") throw new Error("FFF would install mention autocomplete");
  });

  const ctx = {
    cwd: root,
    sessionManager: { getBranch: () => entries, getEntries: () => entries },
    ui: { addAutocompleteProvider: (factory: (provider: AutocompleteProvider) => AutocompleteProvider) => factories.push(factory) },
  };
  for (const handler of handlers) await handler({}, ctx);

  const builtIn = createCurrentProvider(async () => ({
    prefix: "@src", items: [{ value: "@deep/src.ts", label: "src.ts" }],
  }));
  const provider = factories.reduce<AutocompleteProvider>((current, factory) => factory(current), builtIn);
  assert.deepEqual(
    (await suggestions(provider, "@alpha"))?.items.map((item) => item.label),
    withAlphaLink(root, ["alpha/", "alpha-link/"]),
  );
  assert.deepEqual((await suggestions(provider, "@@src"))?.items.map((item) => item.value), ["@@deep/src.ts"]);
});
