/**
 * Pure spawn planning: validate a spawn request against pi-rex.json's rules and
 * presets, resolve model/role/cwd/host, and build the exact argv and child
 * environment. No filesystem or Rex call happens here, so every guardrail is
 * unit-testable without a live server.
 */

import {
	commandAllowed,
	effectiveModel,
	presetNames,
	resolveCwd,
	spawnAllowed,
	type Identity,
	type PresetKind,
	type RexPreset,
	type RexSettings,
	type ThinkingLevel,
} from "./settings.ts";

export const MAX_BRIEF_CHARS = 16_000;

export interface SpawnRequest {
	preset?: string;
	brief?: string;
	name?: string;
	cwd?: string;
	host?: string;
	model?: string;
	thinking?: string;
}

export interface SpawnPlan {
	presetName: string;
	preset: RexPreset;
	kind: PresetKind;
	host: string;
	cwd: string;
	label: string;
	brief?: string;
	model?: string;
	thinking?: ThinkingLevel;
	instructions?: string;
	tools?: string[];
	commands?: string[];
	/** Path or name of the Pi executable used for agent/task presets. */
	piPath?: string;
	/** Preset allowlist handed to a spawned child (undefined for command presets). */
	childSpawns?: string[];
	/** Needed for agent/task presets; the caller allocates the actual bus id. */
	needsAgentId: boolean;
	agentIdHint?: string;
	session?: string;
	piArgv?: string[];
	commandArgv?: string[];
}

export type PlanResult = { ok: true; plan: SpawnPlan } | { ok: false; error: string };

function cleanLabel(value: string | undefined): string | undefined {
	if (typeof value !== "string") return undefined;
	const cleaned = value.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
	return cleaned || undefined;
}

export function planSpawn(
	settings: RexSettings,
	request: SpawnRequest,
	context: { sessionCwd: string; identity: Identity },
): PlanResult {
	const presetName = typeof request.preset === "string" ? request.preset.trim() : "";
	if (!presetName) {
		const names = presetNames(settings);
		return { ok: false, error: `spawn needs a preset name (available: ${names.length ? names.join(", ") : "none"}).` };
	}
	const preset = settings.presets[presetName];
	if (!preset) {
		const names = presetNames(settings);
		return { ok: false, error: `Unknown preset "${presetName}". Available presets: ${names.length ? names.join(", ") : "none"}.` };
	}
	const allowed = spawnAllowed(settings, context.identity, presetName);
	if (!allowed.ok) return allowed;

	const kind = preset.kind;
	let brief: string | undefined;
	if (kind === "agent" || kind === "task") {
		brief = typeof request.brief === "string" ? request.brief.trim() : "";
		if (!brief) {
			return {
				ok: false,
				error: `Preset "${presetName}" needs a brief: a self-contained assignment. The child gets its own context and does not see this conversation.`,
			};
		}
		if (brief.length > MAX_BRIEF_CHARS) {
			return {
				ok: false,
				error: `Brief is ${brief.length} chars (max ${MAX_BRIEF_CHARS}). Write it to a file and pass the brief as "@path" so Pi expands it.`,
			};
		}
	}

	const host = (typeof request.host === "string" && request.host.trim()) || preset.host;
	const cwdResult = resolveCwd(settings, host, request.cwd ?? preset.cwd, context.sessionCwd);
	if (!cwdResult.ok) return cwdResult;

	const modelResult = effectiveModel(settings, preset, {
		...(request.model !== undefined ? { model: request.model } : {}),
		...(request.thinking !== undefined ? { thinking: request.thinking } : {}),
	});
	if (!modelResult.ok) return modelResult;

	let commandArgv: string[] | undefined;
	if (kind === "command") {
		const argv = preset.argv;
		if (!argv || argv.length === 0) return { ok: false, error: `Command preset "${presetName}" has no argv.` };
		const check = commandAllowed(settings, argv);
		if (!check.ok) return check;
		commandArgv = [...argv];
	}

	const label = cleanLabel(request.name) ?? presetName;
	const needsAgentId = kind === "agent" || kind === "task";
	const plan: SpawnPlan = {
		presetName,
		preset,
		kind,
		host: cwdResult.host,
		cwd: cwdResult.cwd,
		label,
		needsAgentId,
		...(brief !== undefined ? { brief } : {}),
		...(modelResult.value.model ? { model: modelResult.value.model } : {}),
		...(modelResult.value.thinking ? { thinking: modelResult.value.thinking } : {}),
		...(preset.instructions ? { instructions: preset.instructions } : {}),
		...(preset.tools && preset.tools.length > 0 ? { tools: [...preset.tools] } : {}),
		...(kind === "command" && commandArgv ? { commandArgv } : {}),
		...(needsAgentId ? { childSpawns: [...(preset.spawns ?? [])] } : {}),
		...(needsAgentId ? { piPath: preset.pi ?? process.env.PI_REX_PI ?? "pi" } : {}),
		...(needsAgentId ? { agentIdHint: cleanLabel(request.name) ?? presetName } : {}),
		...(preset.session ? { session: preset.session } : {}),
	};
	if (needsAgentId) plan.piArgv = buildPiArgv(plan);
	return { ok: true, plan };
}

/** Build the Pi argv for an agent or task plan (flags before the brief). */
export function buildPiArgv(plan: SpawnPlan): string[] {
	const argv: string[] = [plan.piPath ?? "pi"];
	if (plan.model) argv.push("--model", plan.model);
	if (plan.thinking) argv.push("--thinking", plan.thinking);
	argv.push("--name", plan.label);
	if (plan.tools && plan.tools.length > 0) argv.push("--tools", plan.tools.join(","));
	if (plan.instructions) argv.push("--append-system-prompt", plan.instructions);
	if (plan.kind === "task") argv.push("-p");
	argv.push(plan.brief ?? "");
	return argv;
}

/** Environment passed through Rex's --env to a spawned agent/task child. */
export function buildChildEnv(plan: SpawnPlan, parent: Identity, agentId: string): Array<[string, string]> {
	return [
		["PI_REX_AGENT", agentId],
		["PI_REX_PARENT", parent.agentId],
		["PI_REX_DEPTH", String(parent.depth + 1)],
		["PI_REX_PRESET", plan.presetName],
		["PI_REX_SPAWNS", (plan.childSpawns ?? []).join(",")],
	];
}
