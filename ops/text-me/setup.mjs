#!/usr/bin/env node
/**
 * One-time text-me setup. Secrets are written with mode 0600 and are never
 * printed by `status`. `show-client` intentionally prints one machine token so
 * it can be copied to that machine; run it in your own terminal.
 */
import { existsSync } from "node:fs";
import {
	CLIENT_CONFIG, GATEWAY_CONFIG, PHOTON_CONFIG, expandHome, loadGatewayConfig, loadPhotonConfig,
	newToken, readPrivateJSON, validateGatewayConfig, writePrivateJSON,
} from "./config.mjs";

function option(name, fallback) {
	const index = process.argv.indexOf(`--${name}`);
	return index >= 0 ? process.argv[index + 1] : fallback;
}
function flag(name) { return process.argv.includes(`--${name}`); }
function usage() {
	console.log(`Usage:
  node setup.mjs init-gateway [--host 127.0.0.1] [--port 7577] [--machines studio,pc,vps] [--name vps] [--force]
  node setup.mjs show-client --machine <name> [--url ws://100.x.y.z:7577]
  node setup.mjs init-client --machine <name> --url <ws://...> [--token <token>]
  node setup.mjs status

The gateway needs the existing Photon config at ${PHOTON_CONFIG}.
Client config is written to ${CLIENT_CONFIG}.`);
}

function initGateway() {
	if (existsSync(GATEWAY_CONFIG) && !flag("force")) throw new Error(`${GATEWAY_CONFIG} already exists. Use --force to replace it.`);
	const machines = String(option("machines", "studio,pc,vps")).split(",").map(value => value.trim()).filter(Boolean);
	if (!machines.length) throw new Error("--machines needs at least one machine name.");
	const tokens = Object.fromEntries(machines.map(machine => [machine, newToken()]));
	const config = validateGatewayConfig({
		listen: { host: option("host", "127.0.0.1"), port: Number(option("port", "7577")) },
		name: option("name", "vps"),
		tokens,
		notify: { maxChars: 3500, replyTimeoutMs: 15000 },
	});
	writePrivateJSON(GATEWAY_CONFIG, config);
	console.log(`Wrote ${GATEWAY_CONFIG}`);
	console.log("Start the gateway, then create each client config with:");
	for (const machine of machines) console.log(`  node setup.mjs show-client --machine ${machine} --url ws://<tailscale-ip>:${config.listen.port}`);
}

function showClient() {
	const machine = option("machine");
	if (!machine) throw new Error("--machine is required.");
	const config = loadGatewayConfig();
	const token = config.tokens[machine];
	if (!token) throw new Error(`No token for machine ${machine} in ${GATEWAY_CONFIG}.`);
	console.log(JSON.stringify({ url: option("url", `ws://127.0.0.1:${config.listen.port}`), token, machine }, null, 2));
	console.error("This output contains a secret. Write it to the client machine's ~/.pi/agent/text-me/client.json with mode 600.");
}

function initClient() {
	const machine = option("machine");
	const url = option("url");
	const token = option("token", process.env.TEXT_ME_TOKEN);
	if (!machine || !url || !token) throw new Error("--machine, --url, and --token (or TEXT_ME_TOKEN) are required.");
	if (!/^wss?:\/\//.test(url)) throw new Error("--url must start with ws:// or wss://.");
	writePrivateJSON(CLIENT_CONFIG, { url, token, machine });
	console.log(`Wrote ${CLIENT_CONFIG}`);
}

function status() {
	const rows = [];
	const check = (label, path, validate) => {
		try { validate(readPrivateJSON(expandHome(path))); rows.push(`${label}: ready (${path})`); }
		catch (error) { rows.push(`${label}: not ready (${error.message})`); }
	};
	check("gateway", GATEWAY_CONFIG, validateGatewayConfig);
	check("photon", PHOTON_CONFIG, value => {
		if (!value || typeof value.projectId !== "string" || typeof value.phone !== "string" || typeof value.projectSecret !== "string") throw new Error("missing fields");
		if (value.firstContactConfirmed !== true) throw new Error("first contact not confirmed");
	});
	try { readPrivateJSON(CLIENT_CONFIG); rows.push(`client: ready (${CLIENT_CONFIG})`); }
	catch (error) { rows.push(`client: not ready (${error.message})`); }
	console.log(rows.join("\n"));
}

const command = process.argv[2];
try {
	if (command === "init-gateway") initGateway();
	else if (command === "show-client") showClient();
	else if (command === "init-client") initClient();
	else if (command === "status") status();
	else { usage(); process.exitCode = command ? 1 : 0; }
} catch (error) {
	console.error(`text-me setup: ${error.message}`);
	process.exitCode = 1;
}
