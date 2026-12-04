/**
 * Model roles: `plan` and `implement`, resolved independently of pi's default.
 *
 * Switches are phase-scoped, never per-turn. A switch requested while the agent
 * is streaming is deferred to the turn boundary: pi records model changes in
 * session history and a live change resets the provider session, so switching
 * mid-turn would corrupt the run and waste a cache fill.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface RoleSpec {
	provider: string;
	id: string;
	thinking?: ThinkingLevel;
}

const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** Coerce a stored thinking level back into the union, or `undefined` when unknown. */
export function parseThinking(value: string | null | undefined): ThinkingLevel | undefined {
	const level = (value ?? "").trim().toLowerCase();
	return (THINKING_LEVELS as readonly string[]).includes(level) ? (level as ThinkingLevel) : undefined;
}

/**
 * Parse `provider/model[:thinking]`. The provider is the text before the first
 * `/`, so ids that themselves contain slashes (openrouter) round-trip.
 */
export function parseModelSpec(spec: string): RoleSpec | null {
	const trimmed = (spec ?? "").trim();
	if (!trimmed) return null;
	const colon = trimmed.lastIndexOf(":");
	let base = trimmed;
	let thinking: ThinkingLevel | undefined;
	if (colon > 0) {
		const suffix = trimmed.slice(colon + 1).trim().toLowerCase();
		if ((THINKING_LEVELS as readonly string[]).includes(suffix)) {
			thinking = suffix as ThinkingLevel;
			base = trimmed.slice(0, colon);
		}
	}
	const slash = base.indexOf("/");
	if (slash <= 0 || slash === base.length - 1) return null;
	return { provider: base.slice(0, slash), id: base.slice(slash + 1), thinking };
}

export function modelLabel(model: Pick<Model<Api>, "provider" | "id"> | null | undefined): string {
	return model ? `${model.provider}/${model.id}` : "";
}

export function specLabel(spec: RoleSpec | null): string {
	if (!spec) return "";
	return `${spec.provider}/${spec.id}${spec.thinking ? `:${spec.thinking}` : ""}`;
}

/** Resolve a role spec against the registry; falls back to a bare-id match. */
export function resolveModel(
	registry: Pick<ExtensionContext["modelRegistry"], "find" | "getAvailable">,
	spec: string | null | undefined,
): Model<Api> | null {
	const parsed = parseModelSpec(spec ?? "");
	if (!parsed) return null;
	const exact = registry.find(parsed.provider, parsed.id);
	if (exact) return exact;
	const available = registry.getAvailable() as Model<Api>[];
	return (
		available.find((m) => m.provider === parsed.provider && m.id === parsed.id) ??
		available.find((m) => m.id === parsed.id && m.provider === parsed.provider) ??
		available.find((m) => `${m.provider}/${m.id}` === `${parsed.provider}/${parsed.id}`) ??
		null
	);
}

export interface ApplyResult {
	ok: boolean;
	switched?: string;
	error?: string;
	deferred?: boolean;
}

export class ModelSwitcher {
	private pending: { model: Model<Api>; thinking?: ThinkingLevel; reason: string } | null = null;

	get isPending(): boolean {
		return this.pending !== null;
	}

	get pendingLabel(): string {
		return this.pending ? modelLabel(this.pending.model) : "";
	}

	/** Queue a switch. Always deferred; call `flush` at a safe boundary. */
	request(model: Model<Api>, thinking: ThinkingLevel | undefined, reason: string): void {
		this.pending = { model, thinking, reason };
	}

	cancel(): void {
		this.pending = null;
	}

	/** Apply the pending switch now. Safe to call when nothing is pending. */
	async flush(pi: Pick<ExtensionAPI, "setModel" | "setThinkingLevel">): Promise<ApplyResult> {
		const pending = this.pending;
		if (!pending) return { ok: true };
		this.pending = null;
		const label = modelLabel(pending.model);
		const ok = await pi.setModel(pending.model);
		if (!ok) {
			return { ok: false, error: `No working authentication for ${label}; staying on the current model.` };
		}
		if (pending.thinking) pi.setThinkingLevel(pending.thinking);
		return { ok: true, switched: label };
	}

	/**
	 * Switch now when idle, otherwise queue. Returns whether it was applied.
	 * `ctx.isIdle()` is the authority: a streaming session defers.
	 */
	async applyOrDefer(
		pi: Pick<ExtensionAPI, "setModel" | "setThinkingLevel">,
		ctx: Pick<ExtensionContext, "isIdle">,
		model: Model<Api>,
		thinking: ThinkingLevel | undefined,
		reason: string,
	): Promise<ApplyResult> {
		if (!ctx.isIdle()) {
			this.request(model, thinking, reason);
			return { ok: true, deferred: true, switched: modelLabel(model) };
		}
		this.request(model, thinking, reason);
		return this.flush(pi);
	}
}

/** Settings shape for the extension (subset of `pi.getSettings()`). */
export interface PlanLedgerSettings {
	planModel?: string;
	implementModel?: string;
	dir?: string;
	enabled?: boolean;
	strictTools?: boolean;
	notify?: boolean;
}

/** Read `planMode` from settings, tolerating string or object forms. */
export function readSettings(raw: unknown): PlanLedgerSettings {
	if (!raw || typeof raw !== "object") return {};
	const value = (raw as Record<string, unknown>).planMode;
	if (typeof value === "string") return { planModel: value };
	if (!value || typeof value !== "object") return {};
	const obj = value as Record<string, unknown>;
	const str = (key: string): string | undefined => (typeof obj[key] === "string" ? (obj[key] as string) : undefined);
	const bool = (key: string): boolean | undefined => (typeof obj[key] === "boolean" ? (obj[key] as boolean) : undefined);
	return {
		planModel: str("planModel"),
		implementModel: str("implementModel"),
		dir: str("dir"),
		enabled: bool("enabled"),
		strictTools: bool("strictTools"),
		notify: bool("notify"),
	};
}


