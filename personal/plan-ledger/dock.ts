/**
 * The live plan surface.
 *
 * Two hosts, one shape. When another extension answers the dock probe, the plan
 * is published as data (`pi-home:dock:v1:update`) and that host draws it. When
 * nothing answers — the usual case — the extension draws the same rows itself as
 * a widget above the editor. Either way the content comes from
 * `presentation.planFrame`, so both look the same and neither can drift.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { MAX_DOCK_ROWS } from "pi-agent-contracts/dock";
import { placeWidth, railRows } from "./frame.ts";
import { dockSnapshot, frameThemeFrom, paintFrom, planFrame, type DockRow, type PlanView, type UiTheme } from "./presentation.ts";

/** Wire ids from pi-agent-contracts (`pi-home:dock:v1`), kept stable for hosts. */
export const DOCK = {
	probe: "pi-home:dock:v1:probe",
	host: "pi-home:dock:v1:host",
	update: "pi-home:dock:v1:update",
	ack: "pi-home:dock:v1:ack",
} as const;

export const WIDGET_ID = "plan-ledger";
/** The v1 widget id; cleared so an upgrade never leaves a stale wall of text. */
export const LEGACY_WIDGET_ID = "plan-ledger-status";

export interface DockHost {
	version: 1;
	sessionId: string;
	available: boolean;
}

/** Rows the wire may carry: presentation rows plus the contract's optional tags. */
export interface DockWireRow extends DockRow {
	kind?: "question" | "task" | "header";
	ref?: string;
}

export interface DockWireSnapshot {
	version: 1;
	sessionId: string;
	id: string;
	title: string;
	rows: DockWireRow[];
	hint?: string;
	summary?: string;
	more?: number;
	overview?: {
		revision: string;
		total: number;
		done: number;
		blocked: number;
		cancelled: number;
		activeRef?: string;
		activeTitle?: string;
	};
}

const TONES = new Set(["text", "muted", "accent", "success", "warning", "error"]);

function validOverview(overview: NonNullable<DockWireSnapshot["overview"]>): boolean {
	return (
		!!overview &&
		typeof overview.revision === "string" &&
		overview.revision.length <= 200 &&
		[overview.total, overview.done, overview.blocked, overview.cancelled].every(
			(value) => Number.isSafeInteger(value) && value >= 0 && value <= 10000,
		) &&
		overview.done + overview.blocked + overview.cancelled <= overview.total &&
		(overview.activeRef === undefined || /^[\w:-]{1,80}$/.test(overview.activeRef)) &&
		(overview.activeTitle === undefined ||
			(typeof overview.activeTitle === "string" && overview.activeTitle.length >= 1 && overview.activeTitle.length <= 200))
	);
}

/** Strip control sequences: the host renders this text, not a terminal. */
export function cleanText(text: string): string {
	return String(text ?? "")
		.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))/g, "")
		.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ");
}

/** Mirror of the contract's `isSnapshot`, minus fields we never send. The row bound is the
 * contract's own exported one: a duplicate number here is exactly how a real plan stops
 * reaching the dock when the producer's limit grows. */
export function validSnapshot(value: unknown): value is DockWireSnapshot {
	if (!value || typeof value !== "object") return false;
	const snapshot = value as DockWireSnapshot;
	return (
		snapshot.version === 1 &&
		typeof snapshot.sessionId === "string" &&
		typeof snapshot.id === "string" &&
		/^[\w:-]{1,80}$/.test(snapshot.id) &&
		typeof snapshot.title === "string" &&
		snapshot.title.length <= 400 &&
		(snapshot.hint === undefined || (typeof snapshot.hint === "string" && snapshot.hint.length <= 200)) &&
		(snapshot.summary === undefined || (typeof snapshot.summary === "string" && snapshot.summary.length <= 100)) &&
		(snapshot.overview === undefined || validOverview(snapshot.overview)) &&
		Array.isArray(snapshot.rows) &&
		snapshot.rows.length <= MAX_DOCK_ROWS &&
		snapshot.rows.every(
			(row) =>
				!!row &&
				typeof row.text === "string" &&
				row.text.length <= 600 &&
				(row.tone === undefined || TONES.has(row.tone)) &&
				(row.kind === undefined || ["question", "task", "header"].includes(row.kind)) &&
				(row.ref === undefined || /^[\w:-]{1,80}$/.test(row.ref)),
		)
	);
}

export function toWire(snapshot: ReturnType<typeof dockSnapshot>, sessionId: string): DockWireSnapshot {
	const activeRef = snapshot.overview.active ?? undefined;
	return {
		version: 1,
		sessionId,
		id: snapshot.id,
		title: cleanText(snapshot.title).slice(0, 400),
		rows: snapshot.rows.slice(0, MAX_DOCK_ROWS).map((row) => ({
			text: cleanText(row.text).slice(0, 600),
			tone: row.tone === "dim" ? "muted" : row.tone,
			kind: "task" as const,
		})),
		hint: cleanText(snapshot.hint).slice(0, 200),
		summary: cleanText(snapshot.summary).slice(0, 100),
		overview: {
			revision: `${snapshot.overview.done}-${snapshot.overview.total}-${snapshot.overview.blocked}-${activeRef ?? ""}`,
			total: snapshot.overview.total,
			done: snapshot.overview.done,
			blocked: snapshot.overview.blocked,
			cancelled: 0,
			...(activeRef ? { activeRef } : {}),
			...(snapshot.overview.activeTitle ? { activeTitle: cleanText(snapshot.overview.activeTitle).slice(0, 200) } : {}),
		},
	};
}

/**
 * One dock per extension instance. Probing is harmless when no host exists:
 * `pi.events` simply has no listener for the id.
 */
export class PlanDock {
	private host: DockHost | null = null;
	private sessionId = "";
	private listening = false;
	private mounted = false;
	private lastWire = "";

	constructor(
		private readonly pi: Pick<ExtensionAPI, "events">,
		private readonly onChange?: () => void,
	) {}

	/** Announce availability and listen for a host. Safe to call on every session start. */
	start(sessionId: string): void {
		this.sessionId = sessionId;
		this.mounted = false;
		this.lastWire = "";
		if (!this.listening) {
			this.listening = true;
			try {
				this.pi.events.on(DOCK.host, (payload) => {
					const host = payload as DockHost | undefined;
					if (!host || host.version !== 1 || host.sessionId !== this.sessionId) return;
					const wasAvailable = this.host?.available === true;
					this.host = host.available ? host : null;
					if (wasAvailable !== host.available) {
						this.mounted = false;
						this.lastWire = "";
						this.onChange?.();
					}
				});
				this.pi.events.on(DOCK.ack, (payload) => {
					const ack = payload as { version?: number; sessionId?: string; id?: string; mounted?: boolean } | undefined;
					if (!ack || ack.version !== 1 || ack.id !== "plan-ledger" || ack.sessionId !== this.sessionId) return;
					const mounted = ack.mounted === true;
					if (mounted === this.mounted) return;
					this.mounted = mounted;
					this.onChange?.();
				});
			} catch {
				// An older host without an event bus: the widget path handles everything.
			}
		}
		try {
			this.pi.events.emit(DOCK.probe, { version: 1, sessionId });
		} catch {
			// Ignore: no bus means no dock.
		}
	}

	/** True when a host has mounted the snapshot. False means "draw the widget yourself". */
	publish(snapshot: ReturnType<typeof dockSnapshot>): boolean {
		if (!this.host?.available) return false;
		const wire = toWire(snapshot, this.host.sessionId || this.sessionId);
		if (!validSnapshot(wire)) {
			// Never leave a stale dock on screen when this snapshot cannot be sent.
			this.clear();
			return false;
		}
		const key = JSON.stringify(wire);
		if (key === this.lastWire) return this.mounted;
		try {
			this.pi.events.emit(DOCK.update, wire);
			this.lastWire = key;
			return this.mounted;
		} catch {
			return false;
		}
	}

	/** Retract the dock without tearing down the provider. */
	clear(): void {
		this.mounted = false;
		this.lastWire = "";
		if (!this.host?.available) return;
		try {
			this.pi.events.emit(DOCK.update, {
				version: 1,
				sessionId: this.host.sessionId || this.sessionId,
				id: "plan-ledger",
				title: "Plan",
				rows: [],
			} satisfies DockWireSnapshot);
		} catch {
			// Ignore.
		}
	}
}

/** Draw the same frame as a widget component, at whatever width the host gives. */
export function planWidget(view: PlanView): (tui: unknown, theme: UiTheme) => { render(width: number): string[] } {
	return (_tui, theme) => ({
		render(width: number): string[] {
			const cells = Math.max(0, Math.floor(Number(width) || 80));
			const rows = planFrame({
				view,
				width: placeWidth(cells),
				maxRows: 6,
				theme: frameThemeFrom(theme),
				paint: paintFrom(theme),
			});
			return railRows(rows, cells);
		},
	});
}

/** Remove every surface this extension owns. Called on mode changes and shutdown. */
export function clearSurfaces(ui: Pick<ExtensionContext["ui"], "setStatus" | "setWidget">, dock?: PlanDock): void {
	ui.setStatus(WIDGET_ID, undefined);
	ui.setWidget(WIDGET_ID, undefined);
	ui.setWidget(LEGACY_WIDGET_ID, undefined);
	dock?.clear();
}
