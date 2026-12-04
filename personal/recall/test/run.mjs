/**
 * Run the recall unit tests on Node through jiti, the loader Pi itself uses for
 * extensions. Some Node builds ship without TypeScript type stripping, so
 * resolve jiti from the checkout first and from the Pi host as a fallback.
 *
 * Run: node personal/recall/test/run.mjs
 */

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const checkout = join(here, "..", "..", "..");
const require = createRequire(join(checkout, "package.json"));

function resolveRegister() {
	const candidates = [
		() => fileURLToPath(import.meta.resolve("jiti/register")),
		() => {
			// npm may hoist jiti to the top, but Pi's host always bundles it.
			const hostRoot = dirname(dirname(require.resolve("@earendil-works/pi-coding-agent")));
			return join(hostRoot, "node_modules", "jiti", "lib", "jiti-register.mjs");
		},
		() => join(checkout, "node_modules", "jiti", "lib", "jiti-register.mjs"),
	];
	for (const candidate of candidates) {
		try {
			const path = candidate();
			if (existsSync(path)) return path;
		} catch {
			// Try the next location.
		}
	}
	return null;
}

const register = resolveRegister();
if (!register) {
	console.error("recall tests need jiti; install the checkout's dependencies first.");
	process.exit(1);
}

const tests = readdirSync(here)
	.filter((name) => name.endsWith(".test.ts"))
	.sort()
	.map((name) => join(here, name));

// Spawn Node directly so the file list works on every shell, including cmd.exe.
const result = spawnSync(process.execPath, ["--import", pathToFileURL(register).href, "--test", ...tests], {
	stdio: "inherit",
});
process.exit(result.status ?? 1);
