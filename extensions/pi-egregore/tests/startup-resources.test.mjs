import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const source = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const checkout = resolve(source, "../..");
const require = createRequire(join(checkout, "package.json"));
const jitiPath = (() => {
  for (const candidate of [
    () => require.resolve("jiti"),
    () => join(checkout, "node_modules/jiti/lib/jiti.mjs"),
  ]) {
    try { const path = candidate(); if (existsSync(path)) return path; } catch { /* try the next location */ }
  }
  throw new Error("startup-resources tests need jiti");
})();
const { createJiti } = await import(pathToFileURL(jitiPath).href);
const jiti = createJiti(import.meta.url, {
  alias: {
    "@earendil-works/pi-coding-agent": join(checkout, "node_modules/@earendil-works/pi-coding-agent/dist/index.js"),
    "@earendil-works/pi-tui": join(checkout, "node_modules/@earendil-works/pi-tui/dist/index.js"),
  },
});
const { decorateStartupRows, findStartupResources, installStartupResources, mcpSectionRows, railStartupRows } = await jiti.import(join(source, "native/startup-resources.ts"));

const theme = { fg: (_tone, text) => text };
const plain = row => String(row).replace(/\x1b\[[0-9;:]*m/g, "");

function fakeContainer({ nested = true } = {}) {
  const widths = [];
  const section = {
    setExpanded() {},
    render() { return ["[Context]", "  AGENTS.md"]; },
  };
  const container = {
    children: [section],
    render(width) {
      widths.push(width);
      return ["[Context]", "  AGENTS.md", ""];
    },
  };
  const root = nested ? { children: [{ children: [container] }] } : container;
  return { root, container, section, widths };
}

test("native rows take the shared rail and keep their own indent", () => {
  assert.deepEqual(railStartupRows(["[Context]", "  AGENTS.md", ""], 80), [" [Context]", "   AGENTS.md", ""]);
  assert.deepEqual(railStartupRows([], 80), []);
  assert.deepEqual(railStartupRows(["    user (npm:pi-vim)"], 80), ["     user (npm:pi-vim)"], "a deeper native indent keeps its column");
});

test("a wrapped body keeps its three-cell body column", () => {
  const names = ["context", "pi-diff", "pi-egregore", "pi-tasks", "plan-ledger", "portal", "questions.ts", "recall", "session-id.ts", "text-me"];
  const list = [`[Extensions]`, `  ${names.join(", ")}`];
  const rows = railStartupRows(list, 40).map(plain);
  assert.equal(rows[0], " [Extensions]");
  assert.ok(rows.length > 2, "the list must actually wrap at 40 cells");
  for (const row of rows.slice(1)) assert.match(row, /^ {3}\S/, `continuation left the body column: ${JSON.stringify(row)}`);
  for (const width of [1, 2, 3, 8, 20, 40]) {
    for (const row of railStartupRows(list, width)) {
      assert.ok(plain(row).length <= Math.max(width, 1), `row exceeds ${width}: ${JSON.stringify(plain(row))}`);
    }
  }
});

test("MCP is one section: a header and a sorted comma list of names, never descriptions", () => {
  assert.deepEqual(mcpSectionRows([], theme), [], "Pi omits an empty section");
  assert.deepEqual(mcpSectionRows([{ name: "  " }], theme), []);
  const rows = mcpSectionRows([{ name: "zeta" }, { name: "chrono", description: "Read-only Chronomancer record: an essay" }, { name: "chrono" }], theme);
  assert.deepEqual(rows, ["[MCP]", "  chrono, zeta"]);
});

test("decoration adds MCP as one more section with a blank line above and below", () => {
  const rows = decorateStartupRows(["[Context]", "  AGENTS.md", "", "[Skills]", "  rex", ""], [{ name: "chrono" }], theme, 80).map(plain);
  assert.deepEqual(rows, [" [Context]", "   AGENTS.md", "", " [Skills]", "   rex", "", " [MCP]", "   chrono", ""]);
  const none = decorateStartupRows(["[Context]", "  AGENTS.md", ""], [], theme, 80).map(plain);
  assert.deepEqual(none, [" [Context]", "   AGENTS.md", ""], "no servers leaves the native listing untouched");
  const only = decorateStartupRows([], [{ name: "chrono" }], theme, 80).map(plain);
  assert.deepEqual(only, [" [MCP]", "   chrono", ""], "without native sections MCP starts the listing");
});

test("the container is found only when it has expandable resource sections", () => {
  const { root, container } = fakeContainer();
  assert.equal(findStartupResources(root), container);
  assert.equal(findStartupResources({ children: [{ children: [] }] }), undefined);
  const throwing = { children: [{ setExpanded() {}, render() { throw new Error("host shape"); } }], render() { throw new Error("host shape"); } };
  assert.equal(findStartupResources({ children: [throwing] }), undefined);
  const unrelated = { children: [{ setExpanded() {}, render() { return ["Message"]; } }], render() { return ["Message"]; } };
  assert.equal(findStartupResources({ children: [unrelated] }), undefined);
});

test("installing is idempotent, bounded to the native listing, and restores the exact renderer", () => {
  const { root, container, widths } = fakeContainer();
  const original = container.render;
  let renders = 0;
  const adapter = installStartupResources(root, {
    theme: () => theme,
    enabled: () => true,
    mcpServers: () => [{ name: "chrono" }],
    requestRender: () => { renders++; },
  });
  assert.equal(adapter.prepare(), true);
  assert.equal(adapter.prepare(), true, "a second prepare is a no-op");
  const rows = container.render(80).map(plain);
  assert.deepEqual(rows, [" [Context]", "   AGENTS.md", "", " [MCP]", "   chrono", ""]);
  assert.ok(renders >= 1);
  assert.equal(widths.at(-1) > 1000, true, "the host is asked for an unwrapped listing so the adapter owns the wrap");
  assert.notEqual(container.render, original);
  adapter.dispose();
  assert.equal(container.render, original, "disposal restores the host's exact renderer");
  assert.deepEqual(container.render(80), ["[Context]", "  AGENTS.md", ""]);
});

test("disabled and unsupported hosts keep native behavior", () => {
  const { root, container } = fakeContainer();
  const original = container.render;
  const disabled = installStartupResources(root, {
    theme: () => theme,
    enabled: () => false,
    mcpServers: () => [{ name: "chrono" }],
  });
  assert.equal(disabled.prepare(), true);
  assert.deepEqual(container.render(80), ["[Context]", "  AGENTS.md", ""]);
  disabled.dispose();
  assert.equal(container.render, original);

  const missing = installStartupResources({ children: [] }, {
    theme: () => theme,
    enabled: () => true,
    mcpServers: () => [],
  });
  assert.equal(missing.prepare(), false);
  assert.equal(missing.prepare(), false);
  missing.dispose();
});

test("a later wrapper keeps ownership after disposal", () => {
  const { root, container } = fakeContainer();
  const adapter = installStartupResources(root, { theme: () => theme, enabled: () => true, mcpServers: () => [] });
  assert.equal(adapter.prepare(), true);
  const installed = container.render;
  const later = function (width) { return installed.call(this, width).map(row => row + ""); };
  container.render = later;
  adapter.dispose();
  assert.equal(container.render, later, "the adapter must not remove a newer owner");
});
