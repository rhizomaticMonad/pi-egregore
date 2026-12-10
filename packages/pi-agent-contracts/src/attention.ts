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
	/** Stable pane/agent identifier (`block:...` for Rex, `thought:...` for Chronomancer, `pane:...` or `agent:...` for other launchers). */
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
	/** The OSC 7501 or status report time, in Unix milliseconds; 0 when the report had no usable time. */
	updatedAt: number;
	/** Optional thought identifier when spawned from Chronomancer or another thought launcher. */
	thoughtId?: string;
	/** Optional launcher name (e.g. "rex", "chronomancer", "tmux"). */
	launcher?: string;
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

const AGENT_ID = /^(?:block|thought|pane|agent):[^\x00-\x1f\x7f\s]{1,180}$/;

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
			AGENT_ID.test(agent.blockId) &&
			clean(agent.name, 200) &&
			STATES.includes(agent.state) &&
			KINDS.includes(agent.attention) &&
			(agent.kind === undefined || QUESTION_KINDS.includes(agent.kind)) &&
			optionalText(agent.message, 240) &&
			optionalText(agent.thoughtId, 160) &&
			optionalText(agent.launcher, 60) &&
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
/**
 * Attention and remote-answer protocol.
 *
 * This is a data-only contract between a Pi question surface (pi-ask), a
 * notifier (text-me, desktop alerts) and a transport (the text-me gateway).
 * It deliberately contains no callbacks, Pi types or provider types.
 *
 * One `update` announces a question (or a whole batch) that is waiting on the
 * user. One `reply` carries the user's answer back. The question surface emits
 * one `ack` so the transport can tell the user whether the answer was accepted.
 */

export const QUESTION_ATTENTION = {
	/** A question opened, changed or closed. */
	update: "pi-agent-contracts:attention:v1:update",
	/** A remote answer for an open question. */
	reply: "pi-agent-contracts:attention:v1:reply",
	/** The question surface's response to a reply. */
	ack: "pi-agent-contracts:attention:v1:ack",
} as const;

export type AttentionSource = "consult" | "posted";
export type AttentionStatus = "open" | "closed";
export type AttentionMode = "text" | "single-select" | "multi-select";
export type AttentionUrgency = "blocking" | "deferred";
export type AttentionReplyAction = "answer" | "chat" | "cancel";
export type AttentionAckStatus = "delivered" | "rejected" | "unknown";

export interface AttentionOption {
	label: string;
	value: string;
	description?: string;
	tradeoff?: string;
}

export interface AttentionQuestion {
	/** Stable within the session: the consult tool-call id, or the posted question id. */
	id: string;
	/** Posted-question revision. Consult questions omit it. */
	revision?: number;
	source: AttentionSource;
	mode: AttentionMode;
	question: string;
	details?: string;
	options: AttentionOption[];
	multiSelect?: boolean;
	urgency: AttentionUrgency;
	/** Why this question holds work, when the surface knows. */
	boundary?: string;
	/** 1-based position when this question belongs to a batch. */
	batch?: { index: number; count: number };
	/** Display-only recommendation; the transport never interprets it. */
	call?: unknown;
}

export interface AttentionUpdate {
	version: 1;
	sessionId: string;
	status: AttentionStatus;
	/** Consult tool-call id, or posted question id. */
	id: string;
	source: AttentionSource;
	/** One question for a focused consult or a posted question. */
	question?: AttentionQuestion;
	/** Every question, in order, for a batch consult. */
	questions?: AttentionQuestion[];
	reason?: "answered" | "cancelled" | "stale";
}

export interface AttentionLine {
	/** 0-based index into `AttentionUpdate.questions`. */
	index: number;
	text: string;
}

export interface AttentionReply {
	version: 1;
	sessionId: string;
	/** Transport-generated id used to match the acknowledgement. */
	replyId: string;
	/** Consult tool-call id, or posted question id. */
	id: string;
	/**
	 * Posted questions must include the revision the user answered. This keeps a
	 * stale text from being applied after the question has been replaced.
	 */
	revision?: number;
	source: AttentionSource;
	action: AttentionReplyAction;
	/** A single-question answer, or the text to inject for `chat`. */
	text?: string;
	/** Batch answers. */
	lines?: AttentionLine[];
}

export interface AttentionAck {
	version: 1;
	sessionId: string;
	replyId: string;
	status: AttentionAckStatus;
	/** A short, user-facing clarification when the answer was not accepted. */
	message?: string;
}

const MAX_ID = 200;
const MAX_TEXT = 4000;
const MAX_DETAILS = 4000;
const MAX_OPTION_LABEL = 1000;
const MAX_OPTION_DESCRIPTION = 2000;
const MAX_BOUNDARY = 1200;
const MAX_OPTIONS = 20;
const MAX_BATCH = 4;

function stringValue(value: unknown, max: number, optional = false): value is string {
	return (optional && value === undefined) || (typeof value === "string" && value.length > 0 && value.length <= max);
}

function validId(value: unknown): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= MAX_ID && !/[\u0000-\u001f\u007f]/.test(value);
}

function validOption(value: unknown): value is AttentionOption {
	const option = value as AttentionOption;
	return !!option && stringValue(option.label, MAX_OPTION_LABEL) && stringValue(option.value, MAX_OPTION_LABEL) &&
		(option.description === undefined || stringValue(option.description, MAX_OPTION_DESCRIPTION)) &&
		(option.tradeoff === undefined || stringValue(option.tradeoff, MAX_OPTION_DESCRIPTION));
}

export function isAttentionQuestion(value: unknown): value is AttentionQuestion {
	const question = value as AttentionQuestion;
	if (!question || !validId(question.id) || !["consult", "posted"].includes(question.source) ||
		!["text", "single-select", "multi-select"].includes(question.mode) ||
		!stringValue(question.question, 2000) || (question.details !== undefined && !stringValue(question.details, MAX_DETAILS)) ||
		(question.boundary !== undefined && !stringValue(question.boundary, MAX_BOUNDARY)) ||
		!["blocking", "deferred"].includes(question.urgency) ||
		!Array.isArray(question.options) || question.options.length > MAX_OPTIONS || !question.options.every(validOption) ||
		(question.revision !== undefined && (!Number.isSafeInteger(question.revision) || question.revision < 1)) ||
		(question.multiSelect !== undefined && typeof question.multiSelect !== "boolean") ||
		(question.batch !== undefined && (!question.batch || !Number.isSafeInteger(question.batch.index) ||
			question.batch.index < 1 || question.batch.index > MAX_BATCH || !Number.isSafeInteger(question.batch.count) ||
			question.batch.count < 1 || question.batch.count > MAX_BATCH))) return false;
	return question.mode === "text" ? question.options.length === 0 && question.multiSelect !== true :
		question.mode === "multi-select" ? question.options.length > 0 && question.multiSelect === true :
			question.options.length > 0 && question.multiSelect !== true;
}

export function isAttentionUpdate(value: unknown): value is AttentionUpdate {
	const update = value as AttentionUpdate;
	if (!update || update.version !== 1 || !validId(update.sessionId) || !validId(update.id) ||
		!["open", "closed"].includes(update.status) || !["consult", "posted"].includes(update.source) ||
		(update.reason !== undefined && !["answered", "cancelled", "stale"].includes(update.reason))) return false;
	if (update.question !== undefined && !isAttentionQuestion(update.question)) return false;
	if (update.questions !== undefined && (!Array.isArray(update.questions) || update.questions.length < 1 ||
		update.questions.length > MAX_BATCH || !update.questions.every(isAttentionQuestion))) return false;
	if (update.status === "open") {
		if (update.source === "posted") return !!update.question && update.questions === undefined && update.question.source === "posted";
		return update.question !== undefined ? update.questions === undefined && update.question.source === "consult" :
			!!update.questions && update.questions.every(q => q.source === "consult");
	}
	// A close needs only the id; question metadata is advisory if present.
	return true;
}

export function isAttentionReply(value: unknown): value is AttentionReply {
	const reply = value as AttentionReply;
	return !!reply && reply.version === 1 && validId(reply.sessionId) && validId(reply.replyId) && validId(reply.id) &&
		["consult", "posted"].includes(reply.source) && ["answer", "chat", "cancel"].includes(reply.action) &&
		(reply.revision === undefined || (Number.isSafeInteger(reply.revision) && reply.revision > 0)) &&
		(reply.text === undefined || stringValue(reply.text, MAX_TEXT)) &&
		(reply.lines === undefined || (Array.isArray(reply.lines) && reply.lines.length >= 1 && reply.lines.length <= MAX_BATCH &&
			reply.lines.every(line => !!line && Number.isSafeInteger(line.index) && line.index >= 0 && line.index < MAX_BATCH &&
				stringValue(line.text, MAX_TEXT)))) &&
		(reply.action === "chat" ? reply.text !== undefined : reply.action === "cancel" ? true : reply.text !== undefined || reply.lines !== undefined);
}

export function isAttentionAck(value: unknown): value is AttentionAck {
	const ack = value as AttentionAck;
	return !!ack && ack.version === 1 && validId(ack.sessionId) && validId(ack.replyId) &&
		["delivered", "rejected", "unknown"].includes(ack.status) &&
		(ack.message === undefined || stringValue(ack.message, MAX_TEXT));
}

/** The user-readable sentence a transport can append to a clarification. */
export function attentionReplyHint(mode: AttentionMode): string {
	return mode === "text" ? "Reply with your answer."
		: mode === "multi-select" ? "Reply with numbers or labels separated by commas, e.g. 1,3."
			: "Reply with a number or an exact label.";
}
