import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

export const PRIVATE_DIR = join(homedir(), ".pi", "agent", "text-me");
export const GATEWAY_CONFIG = join(PRIVATE_DIR, "gateway.json");
export const PHOTON_CONFIG = join(PRIVATE_DIR, "config.json");
export const CLIENT_CONFIG = join(PRIVATE_DIR, "client.json");

export function expandHome(path) {
	if (path === "~") return homedir();
	if (path.startsWith("~/")) return join(homedir(), path.slice(2));
	return path;
}

export function normalizePhone(value) {
	return String(value ?? "").replace(/[^\d+]/g, "");
}

function privateStat(path, directory) {
	const stat = lstatSync(path);
	if (stat.isSymbolicLink()) throw new Error(`${path} must not be a symlink.`);
	if (directory ? !stat.isDirectory() : !stat.isFile()) throw new Error(`${path} has the wrong file type.`);
	if (process.platform !== "win32") {
		if ((stat.mode & 0o077) !== 0) throw new Error(`${path} must be private (directory 700, file 600).`);
		if (process.getuid && stat.uid !== process.getuid()) throw new Error(`${path} must belong to the current user.`);
	}
}

export function readPrivateJSON(path) {
	privateStat(path, false);
	try { return JSON.parse(readFileSync(path, "utf8")); }
	catch (error) { throw new Error(`${path} is unreadable or invalid JSON: ${error.message}`); }
}

export function writePrivateJSON(path, value) {
	const directory = dirname(path);
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	try { privateStat(directory, true); } catch (error) { if (error.code !== "ENOENT") throw error; }
	const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
	try {
		writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: "wx" });
		renameSync(temporary, path);
	} finally {
		try { unlinkSync(temporary); } catch { /* already renamed */ }
	}
}

function validPort(value) {
	return Number.isSafeInteger(value) && value >= 1 && value <= 65535;
}

export function validateGatewayConfig(value) {
	const config = value && typeof value === "object" ? value : {};
	const listen = config.listen && typeof config.listen === "object" ? config.listen : {};
	if (typeof listen.host !== "string" || !listen.host.trim()) throw new Error("gateway.listen.host is required.");
	if (!validPort(listen.port)) throw new Error("gateway.listen.port must be an integer from 1 to 65535.");
	if (!config.tokens || typeof config.tokens !== "object" || Array.isArray(config.tokens)) throw new Error("gateway.tokens must map machine names to tokens.");
	const tokens = {};
	for (const [machine, token] of Object.entries(config.tokens)) {
		if (!/^[a-z0-9][a-z0-9._-]{0,39}$/i.test(machine)) throw new Error(`Invalid machine name: ${machine}`);
		if (typeof token !== "string" || token.length < 24 || /[\u0000-\u0020]/.test(token)) throw new Error(`Token for ${machine} must be at least 24 non-whitespace characters.`);
		tokens[machine] = token;
	}
	if (!Object.keys(tokens).length) throw new Error("gateway.tokens needs at least one machine.");
	const notify = config.notify && typeof config.notify === "object" ? config.notify : {};
	const maxChars = notify.maxChars ?? 3500;
	if (!Number.isSafeInteger(maxChars) || maxChars < 500 || maxChars > 4000) throw new Error("gateway.notify.maxChars must be 500–4000.");
	const replyTimeoutMs = notify.replyTimeoutMs ?? 15000;
	if (!Number.isSafeInteger(replyTimeoutMs) || replyTimeoutMs < 2000 || replyTimeoutMs > 60000) throw new Error("gateway.notify.replyTimeoutMs must be 2000–60000.");
	return {
		listen: { host: listen.host.trim(), port: listen.port },
		tokens,
		name: typeof config.name === "string" && config.name.trim() ? config.name.trim().slice(0, 40) : "vps",
		photonConfig: typeof config.photonConfig === "string" && config.photonConfig.trim() ? config.photonConfig.trim() : PHOTON_CONFIG,
		notify: { maxChars, replyTimeoutMs },
	};
}

export function loadGatewayConfig(path = GATEWAY_CONFIG) {
	return validateGatewayConfig(readPrivateJSON(path));
}

export function validatePhotonConfig(value) {
	const config = value && typeof value === "object" ? value : {};
	if (typeof config.projectId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(config.projectId)) {
		throw new Error("Photon projectId is missing or invalid.");
	}
	if (typeof config.phone !== "string" || !/^\+[1-9]\d{7,14}$/.test(config.phone)) throw new Error("Photon phone must be E.164.");
	if (typeof config.projectSecret !== "string" || !config.projectSecret.trim() || /[\r\n\u0000]/.test(config.projectSecret)) {
		throw new Error("Photon projectSecret is missing or invalid.");
	}
	if (config.firstContactConfirmed !== true) throw new Error("Photon first contact is not confirmed. Text the assigned line once, then confirm in the existing setup.");
	return config;
}

export function loadPhotonConfig(path = PHOTON_CONFIG) {
	return validatePhotonConfig(readPrivateJSON(expandHome(path)));
}

export function tokenFor(config, machine, token) {
	const expected = config.tokens[machine];
	if (!expected || typeof token !== "string") return false;
	const a = createHash("sha256").update(expected).digest();
	const b = createHash("sha256").update(token).digest();
	return timingSafeEqual(a, b);
}

export function newToken() {
	return randomBytes(24).toString("base64url");
}

export function absoluteConfigPath(value) {
	const expanded = expandHome(value);
	return isAbsolute(expanded) ? expanded : resolve(process.cwd(), expanded);
}
