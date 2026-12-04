import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Load the meter the way Pi does: through the release's jiti with its pi-tui alias.
const here = dirname(fileURLToPath(import.meta.url));
const agentDir = resolve(here, "../../..");
const version = readFileSync(join(agentDir, "install/current-version"), "utf8").trim();
const releaseDir = join(agentDir, "install/releases", version, "node_modules/@earendil-works");
const tuiPath = join(releaseDir, "pi-tui/dist/index.js");
const { createJiti } = await import(pathToFileURL(join(releaseDir, "pi-coding-agent/dist/core/extensions/jiti-loader.js")).href);
const jiti = createJiti(import.meta.url, { moduleCache: false, alias: { "@earendil-works/pi-tui": tuiPath } });
const { rgbColor } = await import(pathToFileURL(tuiPath).href);
const { MeterState, categoryPalette } = await jiti.import(resolve(here, "../meter.ts"));
type MeterState = InstanceType<typeof MeterState>;

const palette = { background: rgbColor(0, 0, 0), free: rgbColor(200, 200, 200), reserve: rgbColor(230, 160, 60), white: rgbColor(255, 255, 255) };
// Segment cells carry a wash background; free/reserve cells do not.
const plain = (_text: string, _fg: unknown, bg?: unknown) => bg ? "S" : "F";
const used = (line: string) => [...line].filter(c => c === "S").length;

function settle(meter: MeterState, seconds = 3): number {
  let frames = 0;
  while (meter.step(1 / 30) && frames < seconds * 30) frames++;
  return frames;
}

test("segments ease from empty to their share, then settle", () => {
  const meter = new MeterState();
  const color = rgbColor(120, 140, 255);
  meter.model = { segments: [{ id: "a", fraction: 0.25, color }, { id: "b", fraction: 0.25, color }], focus: null };
  meter.step(1 / 30);
  const early = meter.render(40, 1, palette, plain, () => color)[0]!;
  const frames = settle(meter);
  expect(frames).toBeGreaterThan(3);
  expect(frames).toBeLessThan(90);
  const settled = meter.render(40, 1, palette, plain, () => color)[0]!;
  // Free space keeps faint dots, so compare painted-segment cells via the colorOf probe.
  expect(used(early)).toBeLessThan(used(settled));
  // Half the window is used; seams between blocks drop at most one dot each.
  expect(used(settled)).toBeGreaterThanOrEqual(18);
  expect([...settled].filter(c => c === "F").length).toBe(20);
});

test("focus fades without restarting width motion and refresh eases from the current widths", () => {
  const meter = new MeterState();
  const color = rgbColor(120, 140, 255);
  meter.model = { segments: [{ id: "a", fraction: 0.5, color }], focus: null };
  settle(meter);
  meter.model.focus = "a";
  expect(settle(meter)).toBeGreaterThan(0);
  meter.model = { segments: [{ id: "a", fraction: 0.1, color }], focus: null };
  meter.step(1 / 30);
  const shrinking = used(meter.render(40, 1, palette, plain, () => color)[0]!);
  expect(shrinking).toBeGreaterThan(4);
  settle(meter);
  expect(used(meter.render(40, 1, palette, plain, () => color)[0]!)).toBeLessThanOrEqual(4);
});

test("palette is one accent-anchored family with neutral overhead", () => {
  const p = categoryPalette(["system", "tools", "user", "other"], rgbColor(170, 130, 255), false);
  expect(p.size).toBe(4);
  expect(new Set([...p.values()].map(c => JSON.stringify(c))).size).toBe(4);
});
