/**
 * The single rules authority for Rex orchestration: pi-rex.json version 1.
 *
 * One file owns the per-machine host/root guardrails, the model role map, and
 * the named agent presets. It is operator-managed: the extension reads it fresh
 * for every spawn and `/rex`, and never rewrites or "repairs" it. A malformed
 * file or an unknown newer version fails closed — every action refuses with
 * the reason — rather than being normalized away or overwritten.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, posix, relative, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export const SETTINGS_VERSION = 1;
export const SETTINGS_FILE = "pi-rex.json";

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export const PRESET_KINDS = ["agent", "task", "command"] as const;
export type PresetKind = (typeof PRESET_KINDS)[number];

export interface RexPreset {
	name: string;
	description: string;
	kind: PresetKind;
	host: string;
	model?: string;
	thinking?: ThinkingLevel;
	instructions?: string;
	tools?: string[];
	cwd?: string;
	argv?: string[];
	spawns?: string[];
	session?: string;
	pi?: string;
}

export interface RexRules {
	/** Host label -> allowed working roots. "local" is this machine. */
	roots: Record<string, string[]>;
	maxDepth: number;
	allowModelOverride: boolean;
	/** Optional executable allowlist for command presets (exact or basename). */
	commands?: string[];
}

export interface RexSettings {
	version: 1;
	models: Record<string, string>;
	defaults: { model?: string; thinking?: ThinkingLevel };
	rules: RexRules;
	presets: Record<string, RexPreset>;
}

export interface LoadedSettings {
	ok: true;
	settings: RexSettings;
	source: "file" | "default";
	filePath: string;
}

export interface BrokenSettings {
	ok: false;
	error: string;
	filePath: string;
}

export type SettingsResult = LoadedSettings | BrokenSettings;

export const DEFAULT_PRESETS: Record<string, RexPreset> = {
	worker: {
		name: "worker",
		description: "Steerable Pi subagent in a new Rex tab; give it a self-contained brief and talk to it while it runs.",
		kind: "agent",
		host: "local",
	},
	task: {
		name: "task",
		description: "One-shot headless Pi subagent; wait for it and capture its answer.",
		kind: "task",
		host: "local",
	},
};

const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const ROLE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const HOST = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,47}$/;
const SESSION = /^session:[0-9a-z-]+$/i;

function isObject(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function isThinking(value: unknown): value is ThinkingLevel {
	return typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function settingsPath(): string {
	const override = process.env.PI_REX_CONFIG?.trim();
	return override || join(getAgentDir(), SETTINGS_FILE);
}

/** Defaults used only when the file is absent (or omits a section). */
export function defaultSettings(): RexSettings {
	const presets: Record<string, RexPreset> = {};
	for (const [name, preset] of Object.entries(DEFAULT_PRESETS)) presets[name] = { ...preset };
	return { version: 1, models: {}, defaults: {}, rules: { roots: { local: ["."] }, maxDepth: 1, allowModelOverride: false }, presets };
}

function parsePreset(name: string, raw: unknown): RexPreset | string {
	if (!NAME.test(name)) return `preset name "${name}" must match ${NAME}`;
	if (!isObject(raw)) return `preset "${name}" must be an object`;
	const kindRaw = raw.kind ?? "agent";
	if (typeof kindRaw !== "string" || !(PRESET_KINDS as readonly string[]).includes(kindRaw)) {
		return `preset "${name}" kind must be one of ${PRESET_KINDS.join(", ")}`;
	}
	const kind = kindRaw as PresetKind;
	const host = raw.host === undefined ? "local" : raw.host;
	if (typeof host !== "string" || !HOST.test(host)) return `preset "${name}" host must be a short host label`;
	const preset: RexPreset = { name, description: "", kind, host };
	if (raw.description !== undefined) {
		if (typeof raw.description !== "string") return `preset "${name}" description must be a string`;
		preset.description = raw.description;
	}
	if (raw.model !== undefined) {
		if (typeof raw.model !== "string" || !raw.model.trim()) return `preset "${name}" model must be a non-empty selector or @role`;
		preset.model = raw.model.trim();
	}
	if (raw.thinking !== undefined) {
		if (!isThinking(raw.thinking)) return `preset "${name}" thinking must be one of ${THINKING_LEVELS.join(", ")}`;
		preset.thinking = raw.thinking;
	}
	if (raw.instructions !== undefined) {
		if (typeof raw.instructions !== "string") return `preset "${name}" instructions must be a string`;
		preset.instructions = raw.instructions;
	}
	if (raw.tools !== undefined) {
		if (!isStringArray(raw.tools) || raw.tools.some((tool) => !tool.trim())) return `preset "${name}" tools must be a list of tool names`;
		preset.tools = raw.tools.map((tool) => tool.trim());
	}
	if (raw.cwd !== undefined) {
		if (typeof raw.cwd !== "string" || !raw.cwd.trim()) return `preset "${name}" cwd must be a path`;
		preset.cwd = raw.cwd;
	}
	if (raw.spawns !== undefined) {
		if (!isStringArray(raw.spawns) || raw.spawns.length === 0) {
			return `preset "${name}" spawns must be a non-empty list of preset names or "*" (use [] to forbid spawning)`;
		}
		if (raw.spawns.some((entry) => entry !== "*" && !NAME.test(entry))) {
			return `preset "${name}" spawns entries must be preset names or "*"`;
		}
		preset.spawns = [...raw.spawns];
	}
	if (raw.session !== undefined) {
		if (typeof raw.session !== "string" || !SESSION.test(raw.session)) return `preset "${name}" session must be a Rex session id (session:...)`;
		preset.session = raw.session;
	}
	if (raw.pi !== undefined) {
		if (typeof raw.pi !== "string" || !raw.pi.trim()) return `preset "${name}" pi must be an executable path or name`;
		preset.pi = raw.pi;
	}
	if (kind === "command") {
		if (!isStringArray(raw.argv) || raw.argv.length === 0 || raw.argv.some((arg) => typeof arg !== "string")) {
			return `command preset "${name}" needs a non-empty argv string array`;
		}
		if (!raw.argv[0].trim()) return `command preset "${name}" argv[0] must be executable`;
		preset.argv = [...raw.argv];
	}
	return preset;
}

/** Parse and validate a pi-rex.json document. Returns a settings object or an error message. */
export function parseSettings(raw: unknown): { ok: true; settings: RexSettings } | { ok: false; error: string } {
	if (!isObject(raw)) return { ok: false, error: "pi-rex.json must be a JSON object." };
	if (raw.version !== SETTINGS_VERSION) {
		return {
			ok: false,
			error: `pi-rex.json version ${JSON.stringify(raw.version)} is not supported; this extension reads version ${SETTINGS_VERSION}.`,
		};
	}
	const defaults = defaultSettings();
	const models: Record<string, string> = {};
	if (raw.models !== undefined) {
		if (!isObject(raw.models)) return { ok: false, error: "models must be an object mapping role names to model selectors." };
		for (const [role, selector] of Object.entries(raw.models)) {
			if (!ROLE.test(role)) return { ok: false, error: `models role "${role}" must be a simple name.` };
			if (typeof selector !== "string" || !selector.trim() || /[\r\n]/.test(selector)) {
				return { ok: false, error: `models.${role} must be a non-empty model selector string.` };
			}
			models[role] = selector.trim();
		}
	}

	const outDefaults: RexSettings["defaults"] = {};
	if (raw.defaults !== undefined) {
		if (!isObject(raw.defaults)) return { ok: false, error: "defaults must be an object." };
		if (raw.defaults.model !== undefined && raw.defaults.model !== null) {
			if (typeof raw.defaults.model !== "string" || !raw.defaults.model.trim()) {
				return { ok: false, error: "defaults.model must be a model selector or @role." };
			}
			outDefaults.model = raw.defaults.model.trim();
		}
		if (raw.defaults.thinking !== undefined && raw.defaults.thinking !== null) {
			if (!isThinking(raw.defaults.thinking)) return { ok: false, error: `defaults.thinking must be one of ${THINKING_LEVELS.join(", ")}.` };
			outDefaults.thinking = raw.defaults.thinking;
		}
	}

	let roots: Record<string, string[]> = { ...defaults.rules.roots };
	let maxDepth = defaults.rules.maxDepth;
	let allowModelOverride = defaults.rules.allowModelOverride;
	let commands: string[] | undefined;
	if (raw.rules !== undefined) {
		if (!isObject(raw.rules)) return { ok: false, error: "rules must be an object." };
		if (raw.rules.roots !== undefined) {
			if (isStringArray(raw.rules.roots)) {
				if (raw.rules.roots.some((root) => !root.trim())) return { ok: false, error: "rules.roots entries must be non-empty paths." };
				roots = { local: [...raw.rules.roots] };
			} else if (isObject(raw.rules.roots)) {
				roots = {};
				for (const [host, list] of Object.entries(raw.rules.roots)) {
					if (!HOST.test(host)) return { ok: false, error: `rules.roots host label "${host}" is not valid.` };
					if (!isStringArray(list) || list.some((root) => !root.trim())) {
						return { ok: false, error: `rules.roots.${host} must be a list of paths.` };
					}
					roots[host] = [...list];
				}
			} else {
				return { ok: false, error: "rules.roots must be a list of local roots or an object keyed by host label." };
			}
		}
		if (raw.rules.maxDepth !== undefined) {
			if (typeof raw.rules.maxDepth !== "number" || !Number.isInteger(raw.rules.maxDepth) || raw.rules.maxDepth < 0 || raw.rules.maxDepth > 16) {
				return { ok: false, error: "rules.maxDepth must be an integer from 0 to 16." };
			}
			maxDepth = raw.rules.maxDepth;
		}
		if (raw.rules.allowModelOverride !== undefined) {
			if (typeof raw.rules.allowModelOverride !== "boolean") return { ok: false, error: "rules.allowModelOverride must be true or false." };
			allowModelOverride = raw.rules.allowModelOverride;
		}
		if (raw.rules.commands !== undefined) {
			if (!isStringArray(raw.rules.commands) || raw.rules.commands.some((entry) => !entry.trim())) {
				return { ok: false, error: "rules.commands must be a list of executable names or paths." };
			}
			commands = raw.rules.commands.map((entry) => entry.trim());
		}
	}

	let presets: Record<string, RexPreset>;
	if (raw.presets === undefined) {
		presets = defaults.presets;
	} else {
		if (!isObject(raw.presets)) return { ok: false, error: "presets must be an object keyed by preset name." };
		presets = {};
		for (const [name, value] of Object.entries(raw.presets)) {
			const parsed = parsePreset(name, value);
			if (typeof parsed === "string") return { ok: false, error: parsed };
			presets[name] = parsed;
		}
	}

	return {
		ok: true,
		settings: {
			version: 1,
			models,
			defaults: outDefaults,
			rules: { roots, maxDepth, allowModelOverride, ...(commands ? { commands } : {}) },
			presets,
		},
	};
}

/** Read pi-rex.json. A missing file uses built-in defaults; anything unreadable or invalid fails closed. */
export function loadSettings(path = settingsPath()): SettingsResult {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
			return { ok: true, settings: defaultSettings(), source: "default", filePath: path };
		}
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, error: `Cannot read ${path}: ${message}`, filePath: path };
	}
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, error: `${path} is not valid JSON: ${message}`, filePath: path };
	}
	const parsed = parseSettings(raw);
	if (!parsed.ok) return { ok: false, error: `${path}: ${parsed.error}`, filePath: path };
	return { ok: true, settings: parsed.settings, source: "file", filePath: path };
}

/** Resolve a model selector through @role aliases. One role can alias another; cycles fail closed. */
export function resolveModelSelector(settings: RexSettings, selector: string): { ok: true; selector: string } | { ok: false; error: string } {
	let current = selector.trim();
	if (!current) return { ok: false, error: "Model selector is empty." };
	const seen = new Set<string>();
	while (current.startsWith("@")) {
		const role = current.slice(1);
		if (!role) return { ok: false, error: `Model role selector "${selector}" has no role name.` };
		if (seen.has(role)) return { ok: false, error: `Model role "${role}" aliases itself in a cycle.` };
		seen.add(role);
		const next = settings.models[role];
		if (!next) {
			const known = Object.keys(settings.models).sort();
			return { ok: false, error: `Model role "@${role}" is not defined in pi-rex.json models${known.length ? ` (roles: ${known.map((name) => `@${name}`).join(", ")})` : ""}.` };
		}
		current = next.trim();
		if (!current) return { ok: false, error: `Model role "@${role}" is empty.` };
	}
	return { ok: true, selector: current };
}

export interface EffectiveModel {
	model?: string;
	thinking?: ThinkingLevel;
}

/** Resolve the model and thinking level for one spawn, enforcing the per-spawn override rule. */
export function effectiveModel(
	settings: RexSettings,
	preset: RexPreset,
	override: { model?: string; thinking?: string } = {},
): { ok: true; value: EffectiveModel } | { ok: false; error: string } {
	const wantsOverride = override.model !== undefined || override.thinking !== undefined;
	if (wantsOverride && !settings.rules.allowModelOverride) {
		return { ok: false, error: "Per-spawn model overrides are disabled by pi-rex.json (set rules.allowModelOverride to true)." };
	}
	let model: string | undefined;
	if (override.model !== undefined) {
		if (typeof override.model !== "string" || !override.model.trim()) return { ok: false, error: "model override must be a non-empty selector or @role." };
		const resolved = resolveModelSelector(settings, override.model);
		if (!resolved.ok) return resolved;
		model = resolved.selector;
	} else if (preset.model !== undefined) {
		const resolved = resolveModelSelector(settings, preset.model);
		if (!resolved.ok) return resolved;
		model = resolved.selector;
	} else if (settings.defaults.model !== undefined) {
		const resolved = resolveModelSelector(settings, settings.defaults.model);
		if (!resolved.ok) return resolved;
		model = resolved.selector;
	}
	let thinking: ThinkingLevel | undefined = preset.thinking ?? settings.defaults.thinking;
	if (override.thinking !== undefined) {
		if (!isThinking(override.thinking)) return { ok: false, error: `thinking override must be one of ${THINKING_LEVELS.join(", ")}.` };
		thinking = override.thinking;
	}
	return { ok: true, value: { ...(model ? { model } : {}), ...(thinking ? { thinking } : {}) } };
}

function expandLocal(path: string, base: string): string {
	let value = path;
	if (value === "~") value = homedir();
	else if (value.startsWith("~/") || value.startsWith("~\\")) value = join(homedir(), value.slice(2));
	return resolve(base, value);
}

function localInside(root: string, candidate: string): boolean {
	const rel = relative(root, candidate);
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function normalizeRemote(path: string): string | undefined {
	if (!path.startsWith("/") || /[\x00-\x1f\x7f]/.test(path)) return undefined;
	const normalized = posix.normalize(path);
	return normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized;
}

function remoteInside(root: string, candidate: string): boolean {
	const rel = posix.relative(root, candidate);
	return rel === "" || (!rel.startsWith("..") && !posix.isAbsolute(rel));
}

/** The host labels named by rules.roots, in file order (local first when present). */
export function allowedHosts(settings: RexSettings): string[] {
	const hosts = Object.keys(settings.rules.roots);
	return hosts.sort((a, b) => (a === "local" ? -1 : b === "local" ? 1 : a.localeCompare(b)));
}

/** Check a host label and resolve its working directory inside that host's allowed roots. */
export function resolveCwd(
	settings: RexSettings,
	host: string,
	requested: string | undefined,
	sessionCwd: string,
): { ok: true; host: string; cwd: string } | { ok: false; error: string } {
	if (!settings.rules.roots[host]) {
		const hosts = allowedHosts(settings);
		return { ok: false, error: `Host "${host}" is not allowed by pi-rex.json rules.roots (allowed: ${hosts.length ? hosts.join(", ") : "none"}).` };
	}
	const rawRoots = settings.rules.roots[host];
	if (host === "local") {
		const roots = rawRoots.map((root) => expandLocal(root, sessionCwd));
		if (roots.length === 0) return { ok: false, error: `No local roots are allowed by pi-rex.json rules.roots.local.` };
		const candidate = expandLocal(requested ?? ".", sessionCwd);
		if (!roots.some((root) => localInside(root, candidate))) {
			return {
				ok: false,
				error: `Working directory ${candidate} is outside pi-rex.json rules.roots.local (${rawRoots.join(", ")}).`,
			};
		}
		return { ok: true, host, cwd: candidate };
	}
	const roots = rawRoots.map(normalizeRemote);
	if (roots.length === 0 || roots.some((root) => root === undefined)) {
		return { ok: false, error: `Host "${host}" roots in pi-rex.json must be absolute paths.` };
	}
	if (!requested) {
		return { ok: false, error: `Host "${host}" needs an absolute working directory (set cwd on the preset or pass cwd).` };
	}
	const candidate = normalizeRemote(requested);
	if (!candidate) return { ok: false, error: `Working directory for host "${host}" must be an absolute path.` };
	if (!(roots as string[]).some((root) => remoteInside(root, candidate))) {
		return {
			ok: false,
			error: `Working directory ${candidate} is outside pi-rex.json rules.roots.${host} (${rawRoots.join(", ")}).`,
		};
	}
	return { ok: true, host, cwd: candidate };
}

/** Command presets may be constrained to an executable allowlist in rules.commands. */
export function commandAllowed(settings: RexSettings, argv: string[]): { ok: true } | { ok: false; error: string } {
	const allow = settings.rules.commands;
	if (allow === undefined) return { ok: true };
	const executable = argv[0] ?? "";
	const candidates = new Set([executable, basename(executable), posix.basename(executable)]);
	if (allow.some((entry) => candidates.has(entry))) return { ok: true };
	return {
		ok: false,
		error: `Command "${executable}" is not allowed by pi-rex.json rules.commands (${allow.join(", ") || "none"}).`,
	};
}

export function presetNames(settings: RexSettings): string[] {
	return Object.keys(settings.presets).sort();
}

export interface Identity {
	agentId: string;
	parent?: string;
	preset?: string;
	depth: number;
	/** undefined = unrestricted (top-level); [] = may not spawn; ["*"] = any preset. */
	spawns?: string[];
}

export function parseDepth(value: unknown): number {
	const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : 0;
	return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
}

export function parseSpawnsList(value: string): string[] {
	return value.split(",").map((entry) => entry.trim()).filter(Boolean);
}

/** Check whether the current agent may spawn a preset name. */
export function spawnAllowed(settings: RexSettings, identity: Identity, presetName: string): { ok: true } | { ok: false; error: string } {
	if (identity.depth >= settings.rules.maxDepth) {
		return {
			ok: false,
			error: `Subagent depth limit reached (${identity.depth}/${settings.rules.maxDepth}); raise rules.maxDepth only for agents whose job is to coordinate.`,
		};
	}
	if (identity.spawns === undefined) return { ok: true };
	if (identity.spawns.length === 0) {
		return { ok: false, error: "This agent's preset does not allow spawning subagents (add names or \"*\" to its spawns list)." };
	}
	if (identity.spawns.includes("*") || identity.spawns.includes(presetName)) return { ok: true };
	return {
		ok: false,
		error: `Preset "${presetName}" is not in this agent's spawns allowlist (${identity.spawns.join(", ")}).`,
	};
}

/** A compact human summary used by `/rex`. */
export function describeSettings(loaded: LoadedSettings, identity?: Identity): string {
	const { settings } = loaded;
	const lines: string[] = [];
	lines.push(`Rex orchestration — pi-rex.json v${SETTINGS_VERSION}${loaded.source === "default" ? " (built-in defaults; no file yet)" : ""}`);
	if (loaded.source === "file") lines.push(`file: ${loaded.filePath}`);
	if (identity) {
		const who = identity.parent ? `child of ${identity.parent}${identity.preset ? ` · preset ${identity.preset}` : ""}` : "top-level";
		const spawnText = identity.spawns === undefined ? "any preset" : identity.spawns.length === 0 ? "none" : identity.spawns.join(", ");
		lines.push(`you: ${identity.agentId} · depth ${identity.depth} · ${who} · may spawn: ${spawnText}`);
	}
	lines.push("");
	lines.push("Rules");
	const hosts = allowedHosts(settings);
	if (hosts.length === 0) lines.push("  hosts: none");
	for (const host of hosts) lines.push(`  ${host}: ${settings.rules.roots[host]?.join(", ") || "(no roots)"}`);
	lines.push(`  maxDepth: ${settings.rules.maxDepth} · per-spawn model override: ${settings.rules.allowModelOverride ? "on" : "off"}`);
	if (settings.rules.commands) lines.push(`  commands: ${settings.rules.commands.join(", ") || "none"}`);
	const roles = Object.keys(settings.models).sort();
	if (roles.length) lines.push(`Models: ${roles.map((role) => `@${role} → ${settings.models[role]}`).join(" · ")}`);
	const defaultParts: string[] = [];
	if (settings.defaults.model) defaultParts.push(`default ${settings.defaults.model}`);
	if (settings.defaults.thinking) defaultParts.push(`thinking ${settings.defaults.thinking}`);
	if (defaultParts.length) lines.push(`Defaults: ${defaultParts.join(" · ")}`);
	lines.push("");
	const names = presetNames(settings);
	lines.push(`Presets (${names.length})`);
	if (names.length === 0) lines.push("  (none)");
	for (const name of names) {
		const preset = settings.presets[name]!;
		const model = effectiveModel(settings, preset);
		const modelText = model.ok
			? [model.value.model ? `model ${model.value.model}` : "", model.value.thinking ? `thinking ${model.value.thinking}` : ""].filter(Boolean).join(" · ")
			: `model! ${model.error}`;
		const spawns = preset.spawns ? ` · spawns ${preset.spawns.join(", ")}` : "";
		const where = `${preset.kind} · ${preset.host}${preset.cwd ? ` · ${preset.cwd}` : ""}`;
		lines.push(`  ${name} [${where}]${modelText ? ` — ${modelText}` : ""}${spawns}`);
		if (preset.description) lines.push(`    ${preset.description}`);
		if (preset.kind === "command" && preset.argv) lines.push(`    argv: ${preset.argv.join(" ")}`);
	}
	return lines.join("\n");
}
