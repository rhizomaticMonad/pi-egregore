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

test("legacy appearance, Ask and transcript migrate on read without altering the old file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "suite-egregore-"));
  try {
    const legacy = '{"style":"powerline","questionLabels":"hierarchy","ask":{"version":99},"transcript":{"version":99}}\n';
    writeFileSync(join(dir, "pi-footer.json"), legacy);
    const prefs = readEgregoreSettings(dir).prefs;
    assert.equal(prefs.style, "powerline"); assert.equal(prefs.displayName, "jordan");
    assert.equal(prefs.density, "spaced"); assert.equal(prefs.ask.version, 99); assert.equal(prefs.transcript.version, 99);
    writeFileSync(join(dir, "pi-egregore.json"), '{"version":1,"displayName":"Alex 界面","density":"compact"}');
    const current = readEgregoreSettings(dir).prefs;
    assert.equal(current.displayName, "Alex 界面"); assert.equal(current.density, "compact");
    const futureAppearance = '{"version":1,"appearance":{"version":2,"elements":{}}}';
    writeFileSync(join(dir, "pi-egregore.json"), futureAppearance);
    assert.throws(() => readEgregoreSettings(dir), /Unsupported Composer appearance version/);
    assert.equal(readFileSync(join(dir, "pi-egregore.json"), "utf8"), futureAppearance);
    writeFileSync(join(dir, "pi-egregore.json"), '{"version":2}');
    assert.throws(() => readEgregoreSettings(dir), /Unsupported Egregore settings version/);
    assert.equal(readFileSync(join(dir, "pi-footer.json"), "utf8"), legacy);
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test("future Tasks section/presentation versions fail before normalization and preserve either authority byte-for-byte", async () => {
  for (const name of ["pi-egregore.json", "pi-footer.json"]) for (const tasks of [{ version: 2, title: "Future" }, { version: 1, presentation: { version: 2 } }]) {
    const dir = mkdtempSync(join(tmpdir(), "suite-future-tasks-"));
    try {
      const bytes = JSON.stringify({ version: 1, tasks }) + "\n", path = join(dir, name);
      writeFileSync(path, bytes);
      assert.throws(() => readEgregoreSettings(dir), /Unsupported Tasks (appearance|presentation) version/);
      assert.equal(readFileSync(path, "utf8"), bytes);
    } finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  }
});

test("Save rejects a changed settings file or legacy file and leaves external changes untouched", async () => {
  const dir = mkdtempSync(join(tmpdir(), "suite-egregore-save-"));
  const path = join(dir, "pi-egregore.json");
  try {
    const initial = egregoreSnapshot(dir);
    writeFileSync(path, '{"version":1,"displayName":"Other session"}\n');
    await assert.rejects(saveFooter(path, FOOTER_DEFAULTS, initial), /changed in another session/);
    assert.match(readFileSync(path, "utf8"), /Other session/);
    const current = egregoreSnapshot(dir);
    writeFileSync(join(dir, "pi-footer.json"), '{"style":"quiet"}');
    await assert.rejects(saveFooter(path, FOOTER_DEFAULTS, current), /changed in another session/);
    assert.match(readFileSync(path, "utf8"), /Other session/);
    await saveFooter(path, FOOTER_DEFAULTS, egregoreSnapshot(dir));
    assert.equal(JSON.parse(readFileSync(path, "utf8")).version, 1);
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
