// The bench audit. It loads the declared packages through the real Pi host and
// compares what actually registers with workbench.json. A drift is a failure,
// not a warning: the record is the contract a future extension is designed against.
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hostModules } from "./host-modules.mjs";

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const registry = JSON.parse(readFileSync(join(checkout, "workbench.json"), "utf8"));
const PLACEMENTS = new Set(["input", "panel", "dock", "transcript", "chrome"]);
const OWNER_IDS = new Set(registry.owners.map((owner) => owner.id));
const TOOL_SHELLS = new Set(["self", "custom", "native"]);

const host = hostModules();
const { loadExtensions } = await import(pathToFileURL(join(host, "@earendil-works/pi-coding-agent/dist/core/extensions/loader.js")).href);

function manifestOf(pkg) {
  const path = join(checkout, pkg.manifest);
  assert.ok(existsSync(path), `${pkg.id}: missing manifest ${pkg.manifest}`);
  return JSON.parse(readFileSync(path, "utf8"));
}

function packageRelative(pkg, entry) {
  const path = entry.replace(/^\.\//, "");
  return pkg.root && pkg.root !== "." && path.startsWith(`${pkg.root}/`) ? path.slice(pkg.root.length + 1) : path;
}

function entryPaths(pkg) {
  return pkg.extensions.map((entry) => resolve(checkout, entry));
}

function registryCommands(pkg) {
  const names = new Set(registry.commands.map((command) => command.name));
  return pkg.requiredCommands.filter((name) => names.has(name));
}

test("the bench record is internally complete and its paths exist", () => {
  assert.equal(registry.version, 1, "workbench.json has one reviewed schema version");
  assert.equal(new Set(registry.owners.map((owner) => owner.id)).size, registry.owners.length, "owner ids are unique");
  for (const owner of registry.owners) {
    assert.ok(OWNER_IDS.has(owner.id), `unknown owner ${owner.id}`);
    assert.ok(existsSync(join(checkout, owner.path)), `${owner.id}: missing path ${owner.path}`);
    assert.ok(owner.owns.trim().length > 0, `${owner.id}: record what it owns`);
  }
  assert.equal(new Set(registry.packages.map((pkg) => pkg.id)).size, registry.packages.length, "package ids are unique");
  for (const pkg of registry.packages) {
    assert.ok(Array.isArray(pkg.extensions) && pkg.extensions.length > 0, `${pkg.id}: no extension entries`);
    for (const entry of pkg.extensions) assert.ok(existsSync(join(checkout, entry)), `${pkg.id}: missing extension ${entry}`);
    assert.ok(Array.isArray(pkg.requiredCommands), `${pkg.id}: requiredCommands must be a list`);
  }
  assert.equal(new Set(registry.surfaces.map((surface) => surface.id)).size, registry.surfaces.length, "surface ids are unique");
  for (const surface of registry.surfaces) {
    assert.ok(OWNER_IDS.has(surface.owner), `${surface.id}: unknown owner ${surface.owner}`);
    assert.ok(PLACEMENTS.has(surface.placement), `${surface.id}: invalid placement ${surface.placement}`);
    assert.ok(existsSync(join(checkout, surface.mount)), `${surface.id}: missing mount ${surface.mount}`);
    assert.ok(surface.fallback.trim().length > 0, `${surface.id}: every surface needs a native/absent fallback`);
    if (surface.test) assert.ok(existsSync(join(checkout, surface.test)), `${surface.id}: missing test ${surface.test}`);
    for (const file of surface.settings ?? []) {
      assert.ok(registry.settings.some((setting) => setting.file === file), `${surface.id}: unrecorded settings file ${file}`);
    }
  }
  assert.equal(new Set(registry.tools.map((tool) => tool.name)).size, registry.tools.length, "tool names are unique");
  for (const tool of registry.tools) {
    assert.ok(OWNER_IDS.has(tool.owner), `${tool.name}: unknown owner ${tool.owner}`);
    assert.ok(TOOL_SHELLS.has(tool.shell), `${tool.name}: shell must be self, custom or native`);
    assert.ok(existsSync(join(checkout, tool.registrar)), `${tool.name}: missing registrar ${tool.registrar}`);
    if (tool.renderer !== "native") assert.ok(existsSync(join(checkout, tool.renderer)), `${tool.name}: missing renderer ${tool.renderer}`);
  }
  assert.equal(new Set(registry.commands.map((command) => command.name)).size, registry.commands.length, "command names are unique");
  for (const command of registry.commands) {
    assert.ok(OWNER_IDS.has(command.owner), `${command.name}: unknown owner ${command.owner}`);
    assert.ok(existsSync(join(checkout, command.registrar)), `${command.name}: missing registrar ${command.registrar}`);
  }
  assert.equal(new Set(registry.settings.map((setting) => setting.file)).size, registry.settings.length, "one owner per settings file");
  for (const setting of registry.settings) {
    assert.ok(OWNER_IDS.has(setting.owner) || ["external", "pi-host"].includes(setting.owner), `${setting.file}: unknown owner ${setting.owner}`);
    assert.ok(setting.scope.trim().length > 0, `${setting.file}: record the preference scope`);
    assert.ok(setting.save.trim().length > 0, `${setting.file}: record the save mode`);
    if (setting.version !== null) assert.equal(typeof setting.version, "number", `${setting.file}: version is a number or null`);
  }
  for (const adapter of registry.nativeAdapters) {
    assert.ok(OWNER_IDS.has(adapter.owner), `${adapter.id}: unknown owner`);
    assert.ok(existsSync(join(checkout, adapter.source)), `${adapter.id}: missing source ${adapter.source}`);
    assert.ok(existsSync(join(checkout, adapter.canary)), `${adapter.id}: missing canary ${adapter.canary}`);
    assert.ok(adapter.fallback.trim().length > 0, `${adapter.id}: native fallback required`);
  }
  for (const preview of registry.previews) {
    assert.ok(existsSync(join(checkout, preview.source)), `${preview.id}: missing preview ${preview.source}`);
    assert.ok(registry.surfaces.some((surface) => surface.id === preview.surface), `${preview.id}: unknown surface ${preview.surface}`);
  }
  const previewDir = join(checkout, "ops/dev/preview");
  if (existsSync(previewDir)) {
    const recordedPreviews = new Set(registry.previews.map((p) => p.source));
    for (const file of readdirSync(previewDir).filter((name) => name.endsWith(".ts")).sort()) {
      const rel = `ops/dev/preview/${file}`;
      assert.ok(recordedPreviews.has(rel), `unrecorded preview module: ${rel} — add it to workbench.json`);
    }
  }
  const recordedVendored = new Set(registry.vendored.map((v) => v.path));
  for (const dir of ["extensions", "lib", "packages", "personal"]) {
    const walk = (base) => {
      for (const entry of readdirSync(base, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === "test" || entry.name === "tests") continue;
        const full = join(base, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name === "frame.ts") {
          const rel = full.slice(checkout.length + 1).replace(/\\/g, "/");
          assert.ok(recordedVendored.has(rel), `unrecorded frame bridge/copy: ${rel} — use pi-embeddable-frame or record it in workbench.json`);
        }
      }
    };
    const root = join(checkout, dir);
    if (existsSync(root)) walk(root);
  }
  for (const vendor of registry.vendored) {
    assert.ok(existsSync(join(checkout, vendor.path)), `${vendor.path}: missing vendored file`);
    assert.ok(existsSync(join(checkout, vendor.source)), `${vendor.path}: missing upstream ${vendor.source}`);
    assert.ok(vendor.reason.trim().length > 0, `${vendor.path}: record why the copy exists`);
  }
});

test("package manifests are the same authority as the bench record", () => {
  for (const pkg of registry.packages) {
    const manifest = manifestOf(pkg);
    assert.deepEqual([...(manifest.pi?.extensions ?? [])].map((entry) => entry.replace(/^\.\//, "")).sort(),
      [...pkg.extensions].map((entry) => packageRelative(pkg, entry)).sort(),
      `${pkg.id}: package.json pi.extensions and workbench.json disagree`);
    assert.deepEqual([...(manifest.egregoreSync?.requiredCommands ?? [])].sort(), [...pkg.requiredCommands].sort(),
      `${pkg.id}: package.json egregoreSync.requiredCommands and workbench.json disagree`);
  }
});

test("every declared extension cold-loads with one owner per tool and command", async () => {
  const loaded = [];
  for (const pkg of registry.packages) {
    const result = await loadExtensions(entryPaths(pkg), pkg.id === "personal" ? join(checkout, "personal") : checkout);
    assert.deepEqual(result.errors, [], `${pkg.id}: ${JSON.stringify(result.errors)}`);
    loaded.push({ pkg, extensions: result.extensions });
  }
  const tools = loaded.flatMap(({ extensions }) => extensions.flatMap((extension) => [...extension.tools.entries()].map(([name, tool]) => ({ name, tool, extension }))));
  const commands = loaded.flatMap(({ extensions }) => extensions.flatMap((extension) => [...extension.commands.keys()]));
  assert.equal(tools.length, new Set(tools.map((tool) => tool.name)).size, "one owner per tool name");
  assert.equal(commands.length, new Set(commands).size, "one owner per command name");

  const registeredTools = new Set(registry.tools.map((tool) => tool.name));
  for (const { name } of tools) assert.ok(registeredTools.has(name), `unrecorded tool: ${name} — add it to workbench.json`);
  const loadedToolNames = new Set(tools.map((tool) => tool.name));
  for (const name of registeredTools) assert.ok(loadedToolNames.has(name), `recorded tool does not load: ${name}`);

  const registeredCommands = new Set(registry.commands.map((command) => command.name));
  for (const name of commands) assert.ok(registeredCommands.has(name), `unrecorded command: /${name} — add it to workbench.json`);
  for (const name of registeredCommands) assert.ok(commands.includes(name), `recorded command does not load: /${name}`);
});

test("tool renderers match their recorded strategy", async () => {
  const loaded = [];
  for (const pkg of registry.packages) {
    const result = await loadExtensions(entryPaths(pkg), pkg.id === "personal" ? join(checkout, "personal") : checkout);
    assert.deepEqual(result.errors, [], `${pkg.id}: ${JSON.stringify(result.errors)}`);
    loaded.push(...result.extensions.flatMap((extension) => [...extension.tools.entries()]));
  }
  const byName = new Map(loaded);
  for (const tool of registry.tools) {
    const registered = byName.get(tool.name);
    assert.ok(registered, `${tool.name}: not loaded`);
    const definition = registered.definition ?? registered;
    if (tool.shell === "native") {
      assert.equal(definition.renderShell, undefined, `${tool.name}: native shell must not claim renderShell`);
      assert.equal(definition.renderCall, undefined, `${tool.name}: native shell must not draw a call`);
      assert.equal(definition.renderResult, undefined, `${tool.name}: native shell must not draw a result`);
      assert.equal(tool.renderer, "native", `${tool.name}: native tools record renderer: "native"`);
    } else if (tool.shell === "self") {
      assert.equal(definition.renderShell, "self", `${tool.name}: self shell must declare renderShell: "self"`);
      assert.equal(typeof definition.renderCall, "function", `${tool.name}: self shell needs renderCall`);
      assert.equal(typeof definition.renderResult, "function", `${tool.name}: self shell needs renderResult`);
    } else {
      assert.equal(typeof definition.renderCall, "function", `${tool.name}: custom shell needs renderCall`);
      assert.equal(typeof definition.renderResult, "function", `${tool.name}: custom shell needs renderResult`);
    }
  }
});

test("every required command is recorded and every shipped command is deploy-checked", async () => {
  const loaded = [];
  for (const pkg of registry.packages) {
    const result = await loadExtensions(entryPaths(pkg), pkg.id === "personal" ? join(checkout, "personal") : checkout);
    assert.deepEqual(result.errors, [], `${pkg.id}: ${JSON.stringify(result.errors)}`);
    loaded.push(...result.extensions.flatMap((extension) => [...extension.commands.keys()]));
  }
  const shipped = new Set(loaded);
  const required = new Set(registry.packages.flatMap((pkg) => pkg.requiredCommands));
  for (const name of required) assert.ok(shipped.has(name), `required command does not register: /${name}`);
  for (const name of shipped) assert.ok(required.has(name), `shipped command is not in egregoreSync.requiredCommands: /${name} — update package.json and workbench.json`);
  for (const command of registry.commands) assert.ok(required.has(command.name), `recorded command is not deploy-checked: /${command.name}`);
});

test("the record ships and the laws are part of the working instructions", () => {
  const manifest = JSON.parse(readFileSync(join(checkout, "package.json"), "utf8"));
  for (const path of ["workbench.json", "docs/WORKBENCH.md", "docs/DESIGN-LANGUAGE.md"]) {
    assert.ok((manifest.files ?? []).includes(path), `package.json files must ship ${path}`);
  }
  const agents = readFileSync(join(checkout, "AGENTS.md"), "utf8");
  assert.match(agents, /docs\/WORKBENCH\.md/, "AGENTS.md must point at the workbench record");
  assert.match(agents, /docs\/DESIGN-LANGUAGE\.md/, "AGENTS.md must point at the binding design law");
  const index = readFileSync(join(checkout, "docs/README.md"), "utf8");
  assert.match(index, /WORKBENCH\.md/, "docs/README.md must link the workbench");
  assert.match(index, /DESIGN-LANGUAGE\.md/, "docs/README.md must link the design law");
});
