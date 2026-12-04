import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { energyAt, heldPhase, readEnergyLap, wallTurn } from "../energy.ts";

describe("portal energy", () => {
	test("keeps the top edge in phase with the interior", () => {
		assert.equal(heldPhase(10, 0, 80, 12), heldPhase(10, 5, 80, 12));
		assert.ok(heldPhase(79, 0, 80, 12) > heldPhase(0, 0, 80, 12));
	});

	test("returns an RGB colour at every perimeter cell", () => {
		for (const [x, y] of [[0, 0], [40, 0], [79, 0], [0, 5], [79, 11], [40, 11]]) {
			const [r, g, b] = energyAt(x, y, 80, 12, 0.25);
			for (const channel of [r, g, b]) assert.ok(Number.isInteger(channel) && channel >= 0 && channel <= 255);
		}
	});

	test("a still lap stands at zero", () => {
		assert.equal(wallTurn(0, 10_000), 0);
		assert.ok(wallTurn(7, 7_000) > 0);
	});

	test("reads the shared energy file without requiring it", () => {
		const root = mkdtempSync(join(tmpdir(), "pi-portal-energy-"));
		try {
			const path = join(root, "energy.json");
			assert.equal(readEnergyLap(path), undefined);
			writeFileSync(path, JSON.stringify({ version: 1, lap: 0 }));
			assert.equal(readEnergyLap(path), Infinity);
			writeFileSync(path, JSON.stringify({ version: 1, lap: 3 }));
			assert.equal(readEnergyLap(path), 3);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
