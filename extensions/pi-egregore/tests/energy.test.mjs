import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jiti, source, theme, plain, CURSOR_MARKER } from "./host.mjs";

const { stripVTControlCharacters } = await import("node:util");
const { visibleWidth } = await jiti.import("@earendil-works/pi-tui");
const { along, wallTurn, Gyre, SharedGyre, heldPhase, energizeRow, energyPath, readEnergyLap, ENERGY_ANCHORS, GYRE_CELLS } =
  await jiti.import(join(source, "energy.ts"));

const { composerFrame, composerRail, composerSurface, composerEnergyMoving, ENERGY_IDLE_MS } = await jiti.import(join(source, "composer-style.ts"));
const { DEFAULTS, RunClock } = await jiti.import(join(source, "state.ts"));
const { useSharedGyre } = await jiti.import(join(source, "energy.ts"));

const hex = ([r, g, b]) => "#" + [r, g, b].map(c => c.toString(16).padStart(2, "0")).join("");

test("the energy passes through every anchor of the depth palette", () => {
  ENERGY_ANCHORS.forEach((anchor, i) => assert.equal(hex(along(i)), anchor));
  assert.equal(hex(along(6)), ENERGY_ANCHORS[0], "a closed loop");
});

test("every window stands at the same turn at the same moment", () => {
  const now = 1_700_000_000_000;
  assert.equal(new Gyre(7).turn(now), new Gyre(7).turn(now));
  assert.ok(Math.abs(wallTurn(7, 1003.5) - wallTurn(7, 1000) - 0.5) < 1e-9);
  assert.equal(wallTurn(Infinity, 1234), 0, "still stands at zero");
});

test("a new speed eases from where the colours stand into step", () => {
  const now = 1_700_000_000_000, gyre = new Gyre(7);
  const before = gyre.turn(now);
  gyre.setLap(0.9, now);
  const jump = gyre.turn(now) - before;
  assert.ok(Math.abs(jump - Math.round(jump)) < 1e-9, "no jump");
  assert.equal(gyre.turn(now + 2000), new Gyre(0.9).turn(now + 2000), "in step once eased");
});

test("the top edge is phased by column alone, and the ring closes in whole laps", () => {
  for (const x of [0, 5, 47]) assert.equal(heldPhase(x, 0, 60, 5), x / GYRE_CELLS);
  // Going round from the top-left corner and back to it covers a whole number of laps.
  const w = 60, h = 5, last = heldPhase(0, 1, w, h), first = heldPhase(0, 0, w, h);
  const step = heldPhase(0, 2, w, h) - last;
  const laps = last - step - first;
  assert.ok(Math.abs(laps - Math.round(laps)) < 1e-9, `${laps}`);
});

test("only the rules wear the energy; words, labels and escapes keep their ink", () => {
  const row = "\x1b[38;2;1;2;3m┏━━\x1b[1m label \x1b[22m━━┓\x1b[39m";
  const out = energizeRow(row, 0, 13, 3, 0, "truecolor", visibleWidth);
  assert.equal(stripVTControlCharacters(out), stripVTControlCharacters(row));
  const [r, g, b] = along(0);
  assert.ok(out.includes(`\x1b[38;2;${r};${g};${b}m┏\x1b[38;2;1;2;3m`), JSON.stringify(out));
  assert.ok(out.includes(" label "), "the words are left alone");
  const words = energizeRow("┃ hello ┃", 1, 9, 3, 0, "truecolor", visibleWidth);
  assert.equal((words.match(/\x1b\[38;2;/g) ?? []).length, 2, "two edges, no words");
});

test("the energy file is shared with Chronomancer and followed as it changes", () => {
  const dir = mkdtempSync(join(tmpdir(), "energy-"));
  try {
    assert.equal(energyPath({ ENERGY_FILE: join(dir, "e.json") }), join(dir, "e.json"));
    assert.equal(energyPath({ XDG_CONFIG_HOME: dir }), join(dir, "energy.json"));
    const file = join(dir, "energy.json");
    assert.equal(readEnergyLap(file), undefined);
    writeFileSync(file, JSON.stringify({ version: 1, speed: "swift", lap: 1.75 }));
    assert.equal(readEnergyLap(file), 1.75);
    writeFileSync(file, JSON.stringify({ version: 1, speed: "still", lap: 0 }));
    assert.equal(readEnergyLap(file), Infinity);
    writeFileSync(file, JSON.stringify({ version: 2, lap: 3 }));
    assert.equal(readEnergyLap(file), undefined, "a newer file is left alone");
    writeFileSync(file, JSON.stringify({ version: 1, speed: "still", lap: 0 }));
    const gyre = new SharedGyre(file, 0), now = 1_700_000_000_000;
    assert.equal(gyre.moving(now), false);
    writeFileSync(file, JSON.stringify({ version: 1, speed: "quick", lap: 3.5 }));
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    assert.equal(gyre.moving(now + 10), true);
    assert.equal(gyre.turn(now + 5000), new Gyre(3.5).turn(now + 5000));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the Composer's rules turn in the energy while its words, cursor and size stay", () => {
  const dir = mkdtempSync(join(tmpdir(), "energy-"));
  const file = join(dir, "energy.json");
  writeFileSync(file, JSON.stringify({ version: 1, speed: "flow", lap: 7 }));
  useSharedGyre(new SharedGyre(file, 0));
  try {
    const egregore = { prefs: { ...DEFAULTS, look: "composer" }, clock: new RunClock(), tools: new Map(), phase: "idle", promptDepth: 0, compacting: false, lastInputAt: 0 };
    const width = 60;
    const rows = [composerRail(theme, width, " Composer "), composerSurface(theme, "┃" + CURSOR_MARKER + "x".repeat(width - 2) + "┃", width), composerRail(theme, width, "", "", false), "completion menu"];
    const at = t => composerFrame(theme, rows, width, egregore, 1_700_000_000_000 + t, 2);
    const frames = [0, 500, 1000].map(at);
    assert.equal(new Set(frames.map(f => f[0])).size, 3, "the rules turn");
    for (const frame of frames) {
      assert.deepEqual(frame.map(plain), rows.map(plain), "the words stay");
      assert.equal(frame[3], rows[3], "rows past the frame are left alone");
      assert.equal(frame.join("").split(CURSOR_MARKER).length - 1, 1);
    }
    const now = Date.now();
    assert.equal(composerEnergyMoving(egregore, now), false, "an untouched idle prompt asks for no redraws");
    egregore.lastInputAt = now - ENERGY_IDLE_MS;
    assert.equal(composerEnergyMoving(egregore, now), false, "the energy rests after the idle window");
    egregore.lastInputAt = now - 1000;
    assert.equal(composerEnergyMoving(egregore, now), true, "typing turns the energy's own redraws on");
    egregore.lastInputAt = 0; egregore.clock.begin(1000);
    assert.equal(composerEnergyMoving(egregore, now), true, "live work keeps the energy redrawing while untouched");
    egregore.clock.settle(2000, "done");
    egregore.promptDepth = 1;
    assert.deepEqual(at(3000), at(1000), "a dialog holds the energy where it stood");
    assert.equal(composerEnergyMoving(egregore, now), false, "and asks for no redraws");
    egregore.promptDepth = 0; egregore.chronomancerDay = "2026-12-04";
    assert.deepEqual(at(3000), rows, "Chronomancer's red mode keeps its own frame");
    egregore.chronomancerDay = undefined; egregore.prefs.motion = "off";
    assert.deepEqual(at(3000), at(9000), "motion off stands still");
  } finally { useSharedGyre(); rmSync(dir, { recursive: true, force: true }); }
});
