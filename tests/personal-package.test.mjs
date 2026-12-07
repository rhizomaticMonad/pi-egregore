import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const install = join(homedir(), ".pi/agent/install");
const hostModules = process.env.PI_EGREGORE_HOST_MODULES || process.env.PI_HOME_HOST_MODULES
  || join(install, "releases", readFileSync(join(install, "current-version"), "utf8").trim(), "node_modules");
const loader = join(hostModules, "@earendil-works/pi-coding-agent/dist/core/extensions/loader.js");

test("personal package cold-loads every declared entry and command", { timeout: 60_000 }, async () => {
  const manifest = JSON.parse(readFileSync(join(checkout, "personal/package.json"), "utf8"));
  assert.deepEqual(manifest.pi.extensions, [
    "./session-id.ts", "./context/index.ts", "./checkpoints/index.ts", "./pi-diff/index.ts", "./plan-ledger/index.ts", "./portal/index.ts", "./recall/index.ts", "./at-path-navigation/index.ts", "./text-me/index.ts",
  ]);
  assert.deepEqual(manifest.egregoreSync.requiredCommands, ["sid", "context", "diff", "plan", "portal", "recall", "textme"]);

  const agent = mkdtempSync(join(tmpdir(), "pi-personal-agent-"));
  const project = mkdtempSync(join(tmpdir(), "pi-personal-project-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agent;
  try {
    const { loadExtensions } = await import(pathToFileURL(loader));
    const entries = manifest.pi.extensions.map(path => join(checkout, "personal", path));
    const result = await loadExtensions(entries, project);
    assert.deepEqual(result.errors, []);
    assert.equal(result.extensions.length, 9);
    const commands = result.extensions.flatMap(extension => [...extension.commands.keys()]);
    for (const name of ["sid", "context", "diff", "plan", "portal", "recall", "textme"]) assert.ok(commands.includes(name), name);
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  }
});
