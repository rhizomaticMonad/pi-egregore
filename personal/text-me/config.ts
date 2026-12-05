import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ClientConfig } from "./protocol.ts";

export const PRIVATE_DIR = join(homedir(), ".pi", "agent", "text-me");
export const CLIENT_CONFIG = join(PRIVATE_DIR, "client.json");

/**
 * The client config contains only the gateway URL, the per-machine bearer
 * token, and the machine name. The Photon secret never leaves the gateway.
 */
export function readClientConfig(path = CLIENT_CONFIG): ClientConfig {
	const stat = lstatSync(path);
	if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`${path} must be a regular file, not a symlink.`);
	if (process.platform !== "win32") {
		if ((stat.mode & 0o077) !== 0) throw new Error(`${CLIENT_CONFIG} must be private (chmod 600).`);
		if (process.getuid && stat.uid !== process.getuid()) throw new Error(`${CLIENT_CONFIG} must belong to the current user.`);
	}
	let value: any;
	try { value = JSON.parse(readFileSync(path, "utf8")); }
	catch (error) { throw new Error(`${CLIENT_CONFIG} is unreadable or invalid JSON: ${(error as Error).message}`); }
	if (!value || typeof value.url !== "string" || typeof value.token !== "string" || typeof value.machine !== "string") {
		throw new Error(`${CLIENT_CONFIG} needs url, token, and machine.`);
	}
	let url: URL;
	try { url = new URL(value.url); } catch { throw new Error("client.json url must be a ws:// or wss:// URL."); }
	if (!["ws:", "wss:"].includes(url.protocol)) throw new Error("client.json url must be a ws:// or wss:// URL.");
	if (!/^[a-z0-9][a-z0-9._-]{0,39}$/i.test(value.machine)) throw new Error("client.json machine must be a short machine name.");
	if (value.token.length < 24 || /[\u0000-\u0020]/.test(value.token)) throw new Error("client.json token is invalid.");
	return { url: value.url, token: value.token, machine: value.machine };
}
