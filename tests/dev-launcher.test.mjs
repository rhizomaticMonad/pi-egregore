import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("dev launcher loads the checkout and personal package without the release", (t) => {
	if (process.platform === "win32") {
		t.skip("the bash launcher is POSIX-only; Windows uses WSL");
		return;
	}
	const root = mkdtempSync(join(tmpdir(), "pi-dev-launcher-"));
	const fakePi = join(root, "pi");
	const argsFile = join(root, "args");
	writeFileSync(fakePi, '#!/bin/sh\nprintf "%s\\n" "$@" > "$OUT"\n');
	chmodSync(fakePi, 0o755);
	try {
		const result = spawnSync("bash", [join(checkout, "ops/dev/pi"), "--session", "dev"], {
			encoding: "utf8",
			env: { ...process.env, PI_BIN: fakePi, OUT: argsFile },
		});
		assert.equal(result.status, 0, result.stderr);
		const args = readFileSync(argsFile, "utf8").trim().split("\n");
		assert.deepEqual(args.slice(0, 5), ["-ne", "-e", checkout, "-e", join(checkout, "personal")]);
		assert.deepEqual(args.slice(-2), ["--session", "dev"]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
