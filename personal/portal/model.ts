/**
 * The portal's view model: which Rex blocks are Pi agents, what they are doing,
 * and the order the surface presents them in.
 *
 * Everything here is derived from one `PortalData` snapshot. There is no timer,
 * no stored selection and no mutation of Rex state.
 */

import type { PortalData, RexBlock, RexProcessInfo, RexProgramRecord } from "./rex.ts";
import { isPiProcess, isPiRecord } from "./rex.ts";
import {
	formatAge,
	isDefaultBlockLabel,
	isDefaultWindowLabel,
	lastPathPart,
	sanitizeDisplayText,
} from "./text.ts";

export type PortalState = "blocked" | "error" | "done" | "working" | "idle" | "unknown";
export type PortalKind = "question" | "permission" | "auth" | undefined;
export type SectionKey = "waiting" | "working" | "finished" | "idle" | "notReporting";

export interface PortalTarget {
	blockId: string;
	name: string;
	state: PortalState;
	kind: PortalKind;
	/** The blocking reason or the first line of an error. Never a prompt or model output. */
	message?: string;
	age: string;
	tabLabel: string;
	isCurrent: boolean;
	reporting: boolean;
	updatedAt: number;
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
	working: PortalTarget[];
	finished: PortalTarget[];
	idle: PortalTarget[];
	notReporting: PortalTarget[];
	waitingCount: number;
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

function buildTarget(block: RexBlock, record: RexProgramRecord | undefined, process: RexProcessInfo | undefined, title: string | undefined, currentBlockId: string | undefined, now: number): PortalTarget | undefined {
	const reporting = isPiRecord(record);
	if (!reporting && !isPiProcess(process)) return undefined;
	const state = stateOf(record);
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
	const updatedAt = Date.parse(record?.updated_at ?? "") || 0;
	return {
		blockId: block.blockId,
		name,
		state,
		kind: kindOf(record),
		...(message ? { message } : {}),
		age: formatAge(updatedAt, now),
		tabLabel: block.tabLabel,
		isCurrent: block.blockId === currentBlockId,
		reporting,
		updatedAt,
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

function selectionFor(targets: PortalTarget[], waiting: PortalTarget[], working: PortalTarget[], finished: PortalTarget[], idle: PortalTarget[], notReporting: PortalTarget[]): string | undefined {
	const other = (list: PortalTarget[]) => list.find((target) => !target.isCurrent);
	return (
		other(waiting)?.blockId ??
		other(working)?.blockId ??
		other(finished)?.blockId ??
		targets.find((target) => target.isCurrent)?.blockId ??
		idle[0]?.blockId ??
		notReporting[0]?.blockId
	);
}

export function buildPortalSnapshot(data: PortalData, currentBlockId?: string): PortalSnapshot {
	const targets: PortalTarget[] = [];
	for (const block of data.session.blocks) {
		const facts = data.facts[block.blockId] ?? {};
		const target = buildTarget(block, facts.record, facts.process, facts.title, currentBlockId, data.now);
		if (target) targets.push(target);
	}
	const waiting = targets.filter((target) => target.state === "blocked").sort(byOldest);
	const working = targets.filter((target) => target.state === "working").sort(byName);
	const finished = targets.filter((target) => target.state === "error" || target.state === "done").sort(byFinished);
	const idle = targets.filter((target) => target.state === "idle").sort(byName);
	const notReporting = targets.filter((target) => target.state === "unknown").sort(byName);
	const sections: PortalSection[] = [];
	if (waiting.length) sections.push({ key: "waiting", label: "Waiting for you", targets: waiting });
	if (working.length) sections.push({ key: "working", label: "Working", targets: working });
	if (finished.length) sections.push({ key: "finished", label: "Finished", targets: finished });
	if (idle.length) sections.push({ key: "idle", label: "Idle", targets: idle });
	if (notReporting.length) sections.push({ key: "notReporting", label: "Not reporting", targets: notReporting });
	// Navigation follows the visible section order, not the order Rex returned the blocks.
	const ordered = sections.flatMap((section) => section.targets);
	const selection = selectionFor(ordered, waiting, working, finished, idle, notReporting);
	return {
		sessionLabel: data.session.label,
		sections,
		targets: ordered,
		waiting,
		working,
		finished,
		idle,
		notReporting,
		waitingCount: waiting.length,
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
