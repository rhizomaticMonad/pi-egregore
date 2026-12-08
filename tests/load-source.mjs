// Loading a TypeScript source from a `.mjs` test.
//
// Node loads `.mjs` natively, so a static `import … from "./x.ts"` hands the
// TypeScript file to Node's ESM linker. jiti's register hook compiles it to
// CommonJS, and the ESM linker cannot see named exports on a transformed
// CommonJS module — the import fails with "does not provide an export named".
// Resolve the source through jiti itself instead; a `.ts` test file has no such
// problem because jiti compiles it and its own `require` calls keep the names.
//
// A test that only needs a value can stay in TypeScript and run under
// `node --import jiti/register --test`; this helper is for the `.mjs` callers.
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hostModules } from "./host-modules.mjs";

const root = hostModules();
const { createJiti } = await import(pathToFileURL(join(root, "jiti/lib/jiti.mjs")).href);
const jiti = createJiti(import.meta.url, {
  alias: {
    "@earendil-works/pi-coding-agent": join(root, "@earendil-works/pi-coding-agent/dist/index.js"),
    "@earendil-works/pi-tui": join(root, "@earendil-works/pi-tui/dist/index.js"),
    "@earendil-works/pi-ai": join(root, "@earendil-works/pi-ai/dist/index.js"),
    "typebox": join(root, "typebox/build/index.mjs"),
  },
});

/** Import a sibling TypeScript source: `loadSource(import.meta.url, "../src/copy.ts")`. */
export const loadSource = (metaUrl, relative) => jiti.import(fileURLToPath(new URL(relative, metaUrl)));
