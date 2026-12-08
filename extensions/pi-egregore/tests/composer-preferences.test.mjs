import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jiti, source } from "./host.mjs";
const { loadComposerPreferences, saveComposerPreferences, COMPOSER_SETTINGS } = await jiti.import(join(source, "composer-preferences.ts"));
const { DEFAULTS } = await jiti.import(join(source, "state.ts"));

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "pi-composer-prefs-"));
  return { directory, close: () => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}

test("the Composer reads only its own file, writes it once on save, and leaves neighbours alone", async () => {
  const f = fixture();
  try {
    const egregore = '{"version":1,"sentName":"Existing identity"}\n';
    writeFileSync(join(f.directory, "pi-egregore.json"), egregore);
    writeFileSync(join(f.directory, "pi-home.json"), JSON.stringify({ ...DEFAULTS, enabled: false }));
    assert.deepEqual(await loadComposerPreferences(f.directory), DEFAULTS, "a retired file is inert");
    assert.equal(existsSync(join(f.directory, COMPOSER_SETTINGS)), false, "reading writes nothing");
    await saveComposerPreferences({ ...DEFAULTS, enabled: true, icons: "plain", motion: "off" }, f.directory);
    const saved = await loadComposerPreferences(f.directory);
    assert.equal(saved.enabled, true); assert.equal(saved.icons, "plain"); assert.equal(saved.motion, "off");
    assert.equal(readFileSync(join(f.directory, "pi-egregore.json"), "utf8"), egregore, "the appearance file is untouched");
  } finally { await f.close(); }
});

test("malformed Composer data fails closed instead of silently falling back to defaults", async () => {
  const f = fixture();
  try {
    assert.deepEqual(await loadComposerPreferences(f.directory), DEFAULTS);
    assert.equal(existsSync(join(f.directory, COMPOSER_SETTINGS)), false);
    writeFileSync(join(f.directory, COMPOSER_SETTINGS), "broken JSON");
    await assert.rejects(loadComposerPreferences(f.directory), SyntaxError);
    assert.equal(readFileSync(join(f.directory, COMPOSER_SETTINGS), "utf8"), "broken JSON");
  } finally { await f.close(); }
});
