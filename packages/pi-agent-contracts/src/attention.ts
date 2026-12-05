/**
 * Portal-owned attention bridge for the Composer.
 *
 * `/portal` reads the current Rex session and owns the visit ledger that says
 * which finished agents have been seen. It publishes one validated snapshot;
 * Egregore renders the summary and never reads Rex or the ledger itself.
 * Independently loaded components stay independent: no shared callbacks or
 * implementation imports, and an absent snapshot leaves the Composer on its
 * normal local status.
 */
export const ATTENTION = {
	request: "pi-portal:attention:v1:request",
	update: "pi-portal:attention:v1:update",
} as const;

/** What the row is asking of the person right now, not the raw OSC 7501 state. */
export type AttentionKind = "waiting" | "unread" | "read" | "working" | "idle" | "unknown";
export type AttentionState = "blocked" | "error" | "done" | "working" | "idle" | "unknown";
export type AttentionQuestionKind = "question" | "permission" | "auth";

export interface AttentionAgent {
	blockId: string;
	/** The agent's name, already sanitized for one line. Never a prompt or model output. */
	name: string;
	state: AttentionState;
	attention: AttentionKind;
	kind?: AttentionQuestionKind;
	/** A blocking reason or the first line of an error. Never a prompt or model output. */
	message?: string;
	tabLabel: string;
	current: boolean;
	/** The OSC 7501 report time, in Unix milliseconds; 0 when the report had no usable time. */
	updatedAt: number;
}

export interface AttentionCounts {
	waiting: number;
	unread: number;
	read: number;
	working: number;
	failed: number;
	idle: number;
}

export interface AttentionSnapshot {
	version: 1;
	/** The Rex session these agents belong to (`REX_SESSION`), not Pi's own session id. */
	sessionId: string;
	/** False when Rex could not be read; consumers fall back rather than showing stale attention. */
	available: boolean;
	/** When the snapshot was taken, in Unix milliseconds. */
	at: number;
	agents: AttentionAgent[];
	counts: AttentionCounts;
	fault?: string;
}

/** A consumer asks for a fresh snapshot; the portal answers every request for its own session. */
export interface AttentionRequest {
	version: 1;
	sessionId: string;
}

const STATES: readonly AttentionState[] = ["blocked", "error", "done", "working", "idle", "unknown"];
const KINDS: readonly AttentionKind[] = ["waiting", "unread", "read", "working", "idle", "unknown"];
const QUESTION_KINDS: readonly AttentionQuestionKind[] = ["question", "permission", "auth"];
const COUNT_KEYS: readonly (keyof AttentionCounts)[] = ["waiting", "unread", "read", "working", "failed", "idle"];

function clean(value: unknown, max: number): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= max;
}

function optionalText(value: unknown, max: number): boolean {
	return value === undefined || (typeof value === "string" && value.length <= max);
}

function count(value: unknown): value is number {
	return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 100_000;
}

export function isAttentionSnapshot(value: unknown): value is AttentionSnapshot {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const s = value as AttentionSnapshot;
	if (
		s.version !== 1 ||
		!clean(s.sessionId, 200) ||
		typeof s.available !== "boolean" ||
		!Number.isFinite(s.at) ||
		!optionalText(s.fault, 240) ||
		!s.counts ||
		typeof s.counts !== "object" ||
		!COUNT_KEYS.every((key) => count(s.counts[key])) ||
		!Array.isArray(s.agents) ||
		s.agents.length > 200
	) {
		return false;
	}
	return s.agents.every((agent) => {
		if (!agent || typeof agent !== "object" || Array.isArray(agent)) return false;
		return (
			clean(agent.blockId, 200) &&
			agent.blockId.startsWith("block:") &&
			clean(agent.name, 200) &&
			STATES.includes(agent.state) &&
			KINDS.includes(agent.attention) &&
			(agent.kind === undefined || QUESTION_KINDS.includes(agent.kind)) &&
			optionalText(agent.message, 240) &&
			typeof agent.tabLabel === "string" &&
			agent.tabLabel.length <= 80 &&
			typeof agent.current === "boolean" &&
			Number.isFinite(agent.updatedAt) &&
			agent.updatedAt >= 0
		);
	});
}

/** The compact line Egregore may show in the Composer's right rail. Counts are enough
 * there; `/portal` carries the names. The caller owns colour and placement. */
export function attentionSummary(snapshot: AttentionSnapshot): { text: string; tone: "warning" | "error" | "success" | "muted" } | undefined {
	if (!snapshot.available) return undefined;
	const { waiting, unread, read, failed } = snapshot.counts;
	if (waiting > 0) return { text: `${waiting} waiting`, tone: "warning" };
	if (failed > 0) return { text: `${failed} failed`, tone: "error" };
	if (unread > 0) return { text: `${unread} unread`, tone: "success" };
	if (read > 0) return { text: `${read} read`, tone: "muted" };
	return undefined;
}
