// Which Pi host the tests load.
//
// Three populations use this: CI pins a host through an environment variable to
// prove a release other than the locked one; a contributor has `npm ci` and the
// checkout's own host; a machine has Pi installed globally. Resolve in that
// order and never invent a fourth, because a test that cannot find its host
// must name the one remedy a person can act on.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const OVERRIDES = [
  "PI_EGREGORE_HOST_MODULES",
  "PI_ASK_HOST_MODULES",
  "PI_FRAME_HOST_MODULES",
  "PI_WORKSPACE_HOST_MODULES",
  "PI_HOME_HOST_MODULES",
];

function isPiHost(directory) {
  return existsSync(join(directory, "@earendil-works/pi-coding-agent/dist/index.js"))
    && existsSync(join(directory, "jiti/lib/jiti.mjs"));
}

function installedHost() {
  const home = process.env.PI_CODING_AGENT_DIR || join(process.env.HOME || process.env.USERPROFILE || "", ".pi/agent");
  const install = join(home, "install");
  const current = join(install, "current-version");
  if (!existsSync(current)) return undefined;
  return join(install, "releases", readFileSync(current, "utf8").trim(), "node_modules");
}

export function hostModules() {
  for (const name of OVERRIDES) {
    if (process.env[name]) return process.env[name];
  }
  const local = join(checkout, "node_modules");
  if (isPiHost(local)) return local;
  const installed = installedHost();
  if (installed && isPiHost(installed)) return installed;
  throw new Error(
    "Pi test host unavailable. Run `npm ci` in the checkout, or set PI_EGREGORE_HOST_MODULES " +
    "(also honoured: PI_ASK_HOST_MODULES, PI_FRAME_HOST_MODULES, PI_WORKSPACE_HOST_MODULES) " +
    "to a Pi host's node_modules directory.",
  );
}
