import assert from "node:assert/strict";
import { test } from "node:test";
import { rgbColor } from "@earendil-works/pi-tui";
import { MeterState, categoryPalette } from "../meter.ts";

const palette = { background: rgbColor(0, 0, 0), free: rgbColor(200, 200, 200), reserve: rgbColor(230, 160, 60), white: rgbColor(255, 255, 255) };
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
  assert.ok(frames > 3 && frames < 90);
  const settled = meter.render(40, 1, palette, plain, () => color)[0]!;
  assert.ok(used(early) < used(settled));
  assert.ok(used(settled) >= 18);
  assert.equal([...settled].filter(c => c === "F").length, 20);
});

test("focus fades without restarting width motion and refresh eases from the current widths", () => {
  const meter = new MeterState();
  const color = rgbColor(120, 140, 255);
  meter.model = { segments: [{ id: "a", fraction: 0.5, color }], focus: null };
  settle(meter);
  meter.model.focus = "a";
  assert.ok(settle(meter) > 0);
  meter.model = { segments: [{ id: "a", fraction: 0.1, color }], focus: null };
  meter.step(1 / 30);
  const shrinking = used(meter.render(40, 1, palette, plain, () => color)[0]!);
  assert.ok(shrinking > 4);
  settle(meter);
  assert.ok(used(meter.render(40, 1, palette, plain, () => color)[0]!) <= 4);
});

test("palette is one accent-anchored family with neutral overhead", () => {
  const p = categoryPalette(["system", "tools", "user", "other"], rgbColor(170, 130, 255), false);
  assert.equal(p.size, 4);
  assert.equal(new Set([...p.values()].map(c => JSON.stringify(c))).size, 4);
});
