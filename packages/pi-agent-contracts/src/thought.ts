/**
 * External launcher & thought-session protocol ("one Pi terminal per thought").
 *
 * Connects an external thought manager (such as Chronomancer / rune-weaver) or
 * workspace multiplexer to a spawned Pi session through validated, data-only
 * events and optional env/file projections — zero runtime coupling between repos.
 */
export const THOUGHT = {
	/** Consumer asks for the active thought context of this session. */
	probe: "pi-thought:v1:probe",
	/** Thought context announced on session start or mode change. */
	context: "pi-thought:v1:context",
	/** Live status emitted for out-of-process launchers (Chronomancer Orbit badges, etc.). */
	status: "pi-thought:v1:status",
} as const;

export type ThoughtRunState = "idle" | "working" | "waiting" | "done" | "error";

export interface ThoughtContext {
	version: 1;
	/** Stable thought / rune identifier from the launcher (e.g. rune id). */
	thoughtId: string;
	/** Human-readable thought title used to name the session and Composer badge. */
	title: string;
	/** Optional grouping / wormhole name. */
	wormhole?: string;
	/** Launcher identity (e.g. "chronomancer", "rex", "cli"). */
	launcher?: string;
	/** Optional Chronomancer day scope (YYYY-MM-DD). */
	day?: string;
}

export interface ThoughtStatus {
	version: 1;
	thoughtId: string;
	sessionId: string;
	title: string;
	state: ThoughtRunState;
	/** Short one-line detail (blocking question, active task, or error summary). */
	message?: string;
	tasks?: { done: number; total: number; blocked: number };
	waitingQuestions?: number;
	updatedAt: number;
	launcher?: string;
}

const RUN_STATES: readonly ThoughtRunState[] = ["idle", "working", "waiting", "done", "error"];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_ID = /^[\w.:-]{1,160}$/;

function cleanLine(value: unknown, max: number): string {
	return String(value ?? "")
		.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))/g, "")
		.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, max);
}

function nonEmpty(value: unknown, max: number): value is string {
	return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

function optionalString(value: unknown, max: number): boolean {
	return value === undefined || (typeof value === "string" && value.length <= max);
}

export function isThoughtContext(value: unknown): value is ThoughtContext {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const v = value as ThoughtContext;
	return (
		v.version === 1 &&
		typeof v.thoughtId === "string" &&
		SAFE_ID.test(v.thoughtId) &&
		nonEmpty(v.title, 200) &&
		optionalString(v.wormhole, 120) &&
		optionalString(v.launcher, 60) &&
		(v.day === undefined || (typeof v.day === "string" && DAY.test(v.day)))
	);
}

export function isThoughtStatus(value: unknown): value is ThoughtStatus {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const v = value as ThoughtStatus;
	if (
		v.version !== 1 ||
		typeof v.thoughtId !== "string" ||
		!SAFE_ID.test(v.thoughtId) ||
		!nonEmpty(v.sessionId, 200) ||
		!nonEmpty(v.title, 200) ||
		!RUN_STATES.includes(v.state) ||
		!optionalString(v.message, 240) ||
		!optionalString(v.launcher, 60) ||
		!Number.isFinite(v.updatedAt) ||
		v.updatedAt < 0
	) {
		return false;
	}
	if (v.waitingQuestions !== undefined && (!Number.isSafeInteger(v.waitingQuestions) || v.waitingQuestions < 0 || v.waitingQuestions > 100)) {
		return false;
	}
	if (v.tasks !== undefined) {
		const t = v.tasks;
		if (
			!t ||
			typeof t !== "object" ||
			![t.done, t.total, t.blocked].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 10_000) ||
			t.done + t.blocked > t.total
		) {
			return false;
		}
	}
	return true;
}

/** Read thought bootstrap context from launcher environment variables.
 * Supports both Chronomancer (`CHRONOMANCER_THOUGHT_*`) and generic (`PI_THOUGHT_*`) names. */
export function readThoughtEnv(env: Record<string, string | undefined> = process.env): ThoughtContext | undefined {
	const rawId = cleanLine(env.CHRONOMANCER_THOUGHT_ID ?? env.PI_THOUGHT_ID ?? "", 160);
	const rawTitle = cleanLine(env.CHRONOMANCER_THOUGHT_TITLE ?? env.PI_THOUGHT_TITLE ?? "", 200);
	if (!rawId || !SAFE_ID.test(rawId) || !rawTitle) return undefined;
	const wormhole = cleanLine(env.CHRONOMANCER_WORMHOLE ?? env.PI_THOUGHT_WORMHOLE ?? "", 120) || undefined;
	const launcher = cleanLine(env.PI_THOUGHT_LAUNCHER ?? (env.CHRONOMANCER_THOUGHT_ID ? "chronomancer" : ""), 60) || undefined;
	const rawDay = cleanLine(env.CHRONOMANCER_DAY ?? env.PI_THOUGHT_DAY ?? "", 16);
	const day = DAY.test(rawDay) ? rawDay : undefined;
	const context: ThoughtContext = {
		version: 1,
		thoughtId: rawId,
		title: rawTitle,
		...(wormhole ? { wormhole } : {}),
		...(launcher ? { launcher } : {}),
		...(day ? { day } : {}),
	};
	return isThoughtContext(context) ? context : undefined;
}

/** Compact display label for Composer / Portal: includes wormhole prefix when present. */
export function thoughtBadge(context: ThoughtContext): string {
	return context.wormhole ? `${context.wormhole} · ${context.title}` : context.title;
}

/** Safe filename stem for a thought's out-of-process JSON status file. */
export function thoughtStatusFilename(thoughtId: string): string {
	const safe = thoughtId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "thought";
	return `${safe}.json`;
}
