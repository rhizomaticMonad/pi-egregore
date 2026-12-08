import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jiti, source } from "./host.mjs";
const { readEgregoreSettings, egregoreSnapshot } = await jiti.import(join(source, "settings-files.ts"));
const { saveFooter } = await jiti.import(join(source, "footer.ts"));
const { FOOTER_DEFAULTS } = await jiti.import(join(source, "footer-state.ts"));

test("one settings file is the authority: absence means defaults, a newer version fails closed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "suite-egregore-"));
  try {
    const retired = '{"style":"powerline","questionLabels":"hierarchy","ask":{"version":99},"transcript":{"version":99}}\n';
    writeFileSync(join(dir, "pi-footer.json"), retired);
    writeFileSync(join(dir, "pi-workspace.json"), retired);
    assert.equal(readEgregoreSettings(dir).prefs.density, FOOTER_DEFAULTS.density, "no appearance file means defaults");
    assert.equal(readEgregoreSettings(dir).prefs.style, FOOTER_DEFAULTS.style, "a retired file is inert");
    writeFileSync(join(dir, "pi-egregore.json"), '{"version":1,"displayName":"Alex 界面","density":"compact"}');
    const current = readEgregoreSettings(dir).prefs;
    assert.equal(current.displayName, "Alex 界面"); assert.equal(current.density, "compact");
    const futureAppearance = '{"version":1,"appearance":{"version":2,"elements":{}}}';
    writeFileSync(join(dir, "pi-egregore.json"), futureAppearance);
    assert.throws(() => readEgregoreSettings(dir), /Unsupported Composer appearance version/);
    assert.equal(readFileSync(join(dir, "pi-egregore.json"), "utf8"), futureAppearance);
    writeFileSync(join(dir, "pi-egregore.json"), '{"version":2}');
    assert.throws(() => readEgregoreSettings(dir), /Unsupported Egregore settings version/);
    assert.equal(readFileSync(join(dir, "pi-egregore.json"), "utf8"), '{"version":2}');
    assert.equal(readFileSync(join(dir, "pi-footer.json"), "utf8"), retired, "a retired file is never read, so never written");
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test("future Tasks section/presentation versions fail before normalization and preserve the authority byte-for-byte", async () => {
  for (const name of ["pi-egregore.json"]) for (const tasks of [{ version: 2, title: "Future" }, { version: 1, presentation: { version: 2 } }]) {
    const dir = mkdtempSync(join(tmpdir(), "suite-future-tasks-"));
    try {
      const bytes = JSON.stringify({ version: 1, tasks }) + "\n", path = join(dir, name);
      writeFileSync(path, bytes);
      assert.throws(() => readEgregoreSettings(dir), /Unsupported Tasks (appearance|presentation) version/);
      assert.equal(readFileSync(path, "utf8"), bytes);
    } finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  }
});

test("Save rejects a settings file changed by another session and leaves that change untouched", async () => {
  const dir = mkdtempSync(join(tmpdir(), "suite-egregore-save-"));
  const path = join(dir, "pi-egregore.json");
  try {
    const initial = egregoreSnapshot(dir);
    writeFileSync(path, '{"version":1,"displayName":"Other session"}\n');
    await assert.rejects(saveFooter(path, FOOTER_DEFAULTS, initial), /changed in another session/);
    assert.match(readFileSync(path, "utf8"), /Other session/);
    await saveFooter(path, FOOTER_DEFAULTS, egregoreSnapshot(dir));
    assert.equal(JSON.parse(readFileSync(path, "utf8")).version, 1);
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
