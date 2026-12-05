/**
 * The portal's view model: which Rex blocks are Pi agents, what they are doing,
 * and the order the surface presents them in.
 *
 * Everything here is derived from one `PortalData` snapshot. There is no timer,
 * no stored selection and no mutation of Rex state.
 */

import type { AttentionAgent, AttentionSnapshot } from "pi-agent-contracts/attention";
import type { PortalData, RexBlock, RexProcessInfo, RexProgramRecord } from "./rex.ts";
import { isPiProcess, isPiRecord } from "./rex.ts";
import { hasSeen, type Visit } from "./visits.ts";
import {
	formatAge,
	isDefaultBlockLabel,
	isDefaultWindowLabel,
	lastPathPart,
	sanitizeDisplayText,
} from "./text.ts";

export type PortalState = "blocked" | "error" | "done" | "working" | "idle" | "unknown";
export type PortalKind = "question" | "permission" | "auth" | undefined;
/** What the pane asks of the person: the OSC state plus whether its result was seen. */
export type PortalAttention = "waiting" | "unread" | "read" | "working" | "idle" | "unknown";
export type SectionKey = "waiting" | "unread" | "working" | "read" | "idle" | "notReporting";

export interface PortalTarget {
	blockId: string;
	name: string;
	state: PortalState;
	attention: PortalAttention;
	kind: PortalKind;
	/** The blocking reason or the first line of an error. Never a prompt or model output. */
	message?: string;
	age: string;
	tabLabel: string;
	isCurrent: boolean;
	reporting: boolean;
	updatedAt: number;
	/** The exact OSC 7501 `updated_at`, so a visit can name the status it saw. */
	statusKey?: string;
	seenAt?: number;
}

export interface PortalSection {
	key: SectionKey;
	label: string;
	targets: PortalTarget[];
}

export interface PortalSnapshot {
	sessionLabel: string;
	sections: PortalSection[];
	targets: PortalTarget[];
	waiting: PortalTarget[];
	unread: PortalTarget[];
	working: PortalTarget[];
	read: PortalTarget[];
	idle: PortalTarget[];
	notReporting: PortalTarget[];
	waitingCount: number;
	unreadCount: number;
	readCount: number;
	failedCount: number;
	statusAvailable: boolean;
	selectionBlockId?: string;
	now: number;
}

function stateOf(record: RexProgramRecord | undefined): PortalState {
	if (!record) return "unknown";
	if (record.state === "blocked" || record.state === "error" || record.state === "done" || record.state === "working" || record.state === "idle") {
		return record.state;
	}
	// The protocol says an unknown state is idle. Never turn a future state into an alarm.
	return "idle";
}

function kindOf(record: RexProgramRecord | undefined): PortalKind {
	if (!record || record.state !== "blocked") return undefined;
	return record.kind === "question" || record.kind === "permission" || record.kind === "auth" ? record.kind : undefined;
}

function attentionOf(state: PortalState, seen: boolean): PortalAttention {
	if (state === "blocked") return "waiting";
	if (state === "working") return "working";
	if (state === "idle") return "idle";
	if (state === "done" || state === "error") return seen ? "read" : "unread";
	return "unknown";
}

function firstNonEmpty(...values: (string | undefined)[]): string | undefined {
	for (const value of values) {
		const text = sanitizeDisplayText(value);
		if (text) return text;
	}
	return undefined;
}

/**
 * Pi sets its terminal title to `π - <session name> - <cwd folder>`. A blocked
 * status carries the dialog title instead of the session name, so the block's
 * title is the only name source for a blocked agent.
 */
export function nameFromTitle(title: string | undefined, cwd: string | undefined): string | undefined {
	const clean = sanitizeDisplayText(title);
	if (!clean) return undefined;
	const folder = lastPathPart(cwd);
	let rest = clean.replace(/^π\s*-\s*/i, "").replace(/^pi\s*-\s*/i, "");
	if (folder) {
		const suffix = ` - ${folder}`;
		if (rest.endsWith(suffix)) rest = rest.slice(0, -suffix.length);
	}
	rest = rest.trim();
	if (!rest || rest === folder) return undefined;
	return rest;
}

function shortId(blockId: string): string {
	return blockId.replace(/^block:/, "").slice(-6);
}

function cwdOf(process: RexProcessInfo | undefined): string | undefined {
	return process?.foreground?.cwd || process?.child?.cwd;
}

function buildTarget(block: RexBlock, record: RexProgramRecord | undefined, process: RexProcessInfo | undefined, title: string | undefined, currentBlockId: string | undefined, now: number, visit?: Visit): PortalTarget | undefined {
	const reporting = isPiRecord(record);
	if (!reporting && !isPiProcess(process)) return undefined;
	const state = stateOf(record);
	const updatedAt = Date.parse(record?.updated_at ?? "") || 0;
	const seen = state === "done" || state === "error" ? hasSeen(visit, updatedAt, record?.updated_at) : false;
	const cwd = cwdOf(process);
	const sessionName = state === "working" || state === "done" ? firstNonEmpty(record?.msg) : undefined;
	const usableSessionName = sessionName === "Compacting context" ? undefined : sessionName;
	const name =
		firstNonEmpty(
			usableSessionName,
			nameFromTitle(title, cwd),
			lastPathPart(cwd),
			!isDefaultWindowLabel(block.windowLabel) ? block.windowLabel : undefined,
			!isDefaultBlockLabel(block.label) ? block.label : undefined,
		) ?? `Pi ${shortId(block.blockId)}`;
	const message =
		state === "blocked" || state === "error"
			? firstNonEmpty(record?.msg)
			: state === "working" && sessionName === "Compacting context"
				? "Compacting context"
				: undefined;
	return {
		blockId: block.blockId,
		name,
		state,
		attention: attentionOf(state, seen),
		kind: kindOf(record),
		...(message ? { message } : {}),
		age: formatAge(updatedAt, now),
		tabLabel: block.tabLabel,
		isCurrent: block.blockId === currentBlockId,
		reporting,
		updatedAt,
		...(record?.updated_at ? { statusKey: record.updated_at } : {}),
		...(visit ? { seenAt: visit.visitedAt } : {}),
	};
}

function byName(a: PortalTarget, b: PortalTarget): number {
	return a.name.localeCompare(b.name);
}

function byOldest(a: PortalTarget, b: PortalTarget): number {
	if (a.updatedAt === 0 && b.updatedAt !== 0) return 1;
	if (b.updatedAt === 0 && a.updatedAt !== 0) return -1;
	return a.updatedAt - b.updatedAt || byName(a, b);
}

function byFinished(a: PortalTarget, b: PortalTarget): number {
	if (a.state !== b.state) return a.state === "error" ? -1 : 1;
	if (a.state === "error") return byOldest(a, b);
	if (a.updatedAt === 0 && b.updatedAt !== 0) return 1;
	if (b.updatedAt === 0 && a.updatedAt !== 0) return -1;
	return b.updatedAt - a.updatedAt || byName(a, b);
}

function selectionFor(targets: PortalTarget[], waiting: PortalTarget[], unread: PortalTarget[], working: PortalTarget[], read: PortalTarget[], idle: PortalTarget[], notReporting: PortalTarget[]): string | undefined {
	const other = (list: PortalTarget[]) => list.find((target) => !target.isCurrent);
	return (
		other(waiting)?.blockId ??
		other(unread)?.blockId ??
		other(working)?.blockId ??
		targets.find((target) => target.isCurrent)?.blockId ??
		read[0]?.blockId ??
		idle[0]?.blockId ??
		notReporting[0]?.blockId
	);
}

export function buildPortalSnapshot(data: PortalData, currentBlockId?: string, visits?: ReadonlyMap<string, Visit>): PortalSnapshot {
	const targets: PortalTarget[] = [];
	for (const block of data.session.blocks) {
		const facts = data.facts[block.blockId] ?? {};
		const target = buildTarget(block, facts.record, facts.process, facts.title, currentBlockId, data.now, visits?.get(block.blockId));
		if (target) targets.push(target);
	}
	const waiting = targets.filter((target) => target.attention === "waiting").sort(byOldest);
	const unread = targets.filter((target) => target.attention === "unread").sort(byFinished);
	const working = targets.filter((target) => target.attention === "working").sort(byName);
	const read = targets.filter((target) => target.attention === "read").sort(byFinished);
	const idle = targets.filter((target) => target.attention === "idle").sort(byName);
	const notReporting = targets.filter((target) => target.attention === "unknown").sort(byName);
	const sections: PortalSection[] = [];
	if (waiting.length) sections.push({ key: "waiting", label: "Waiting for you", targets: waiting });
	if (unread.length) sections.push({ key: "unread", label: "Unread", targets: unread });
	if (working.length) sections.push({ key: "working", label: "Working", targets: working });
	if (read.length) sections.push({ key: "read", label: "Read · still open", targets: read });
	if (idle.length) sections.push({ key: "idle", label: "Idle", targets: idle });
	if (notReporting.length) sections.push({ key: "notReporting", label: "Not reporting", targets: notReporting });
	// Navigation follows the visible section order, not the order Rex returned the blocks.
	const ordered = sections.flatMap((section) => section.targets);
	const selection = selectionFor(ordered, waiting, unread, working, read, idle, notReporting);
	return {
		sessionLabel: data.session.label,
		sections,
		targets: ordered,
		waiting,
		unread,
		working,
		read,
		idle,
		notReporting,
		waitingCount: waiting.length,
		unreadCount: unread.length,
		readCount: read.length,
		failedCount: ordered.filter((target) => target.state === "error").length,
		statusAvailable: ordered.some((target) => target.reporting),
		...(selection ? { selectionBlockId: selection } : {}),
		now: data.now,
	};
}

export function targetFor(snapshot: PortalSnapshot | undefined, blockId: string | undefined): PortalTarget | undefined {
	if (!snapshot || !blockId) return undefined;
	return snapshot.targets.find((target) => target.blockId === blockId);
}

/** One validated snapshot for the Composer. Names, not prompts; counts, not a second roster. */
export function toAttentionSnapshot(snapshot: PortalSnapshot, sessionId: string, at = snapshot.now): AttentionSnapshot {
	const agents: AttentionAgent[] = snapshot.targets.map((target) => ({
		blockId: target.blockId,
		name: target.name,
		state: target.state,
		attention: target.attention,
		...(target.kind ? { kind: target.kind } : {}),
		...(target.message ? { message: target.message } : {}),
		tabLabel: target.tabLabel,
		current: target.isCurrent,
		updatedAt: target.updatedAt,
	}));
	return {
		version: 1,
		sessionId,
		available: true,
		at,
		agents,
		counts: {
			waiting: snapshot.waitingCount,
			unread: snapshot.unreadCount,
			read: snapshot.readCount,
			working: snapshot.working.length,
			failed: snapshot.failedCount,
			idle: snapshot.idle.length,
		},
	};
}
