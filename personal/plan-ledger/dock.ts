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
	overview?: { revision: string; total: number; done: number; blocked: number; cancelled: number };
}

const TONES = new Set(["text", "muted", "accent", "success", "warning", "error"]);

/** Strip control sequences: the host renders this text, not a terminal. */
export function cleanText(text: string): string {
	return String(text ?? "")
		.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))/g, "")
		.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ");
}

/** Mirror of the contract's `isSnapshot`, minus fields we never send. */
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
		Array.isArray(snapshot.rows) &&
		snapshot.rows.length <= 12 &&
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
	return {
		version: 1,
		sessionId,
		id: snapshot.id,
		title: cleanText(snapshot.title).slice(0, 400),
		rows: snapshot.rows.slice(0, 12).map((row) => ({ text: cleanText(row.text).slice(0, 600), tone: row.tone, kind: "task" as const })),
		hint: cleanText(snapshot.hint).slice(0, 200),
		overview: {
			revision: `${snapshot.overview.done}-${snapshot.overview.total}-${snapshot.overview.blocked}`,
			total: snapshot.overview.total,
			done: snapshot.overview.done,
			blocked: snapshot.overview.blocked,
			cancelled: 0,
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

	constructor(private readonly pi: Pick<ExtensionAPI, "events">) {}

	/** Announce availability and listen for a host. Safe to call on every session start. */
	start(sessionId: string): void {
		this.sessionId = sessionId;
		if (!this.listening) {
			this.listening = true;
			try {
				this.pi.events.on(DOCK.host, (payload) => {
					const host = payload as DockHost | undefined;
					if (host && host.version === 1) this.host = host;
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

	/** True when a host took the snapshot. False means "draw the widget yourself". */
	publish(snapshot: ReturnType<typeof dockSnapshot>): boolean {
		if (!this.host?.available) return false;
		const wire = toWire(snapshot, this.host.sessionId || this.sessionId);
		if (!validSnapshot(wire)) return false;
		try {
			this.pi.events.emit(DOCK.update, wire);
			return true;
		} catch {
			return false;
		}
	}

	/** Retract the dock without tearing down the provider. */
	clear(): void {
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
