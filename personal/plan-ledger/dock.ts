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
import {
	DOCK,
	MAX_DOCK_ROWS,
	cleanText,
	isSnapshot,
	type DockHost,
	type DockRow as ContractDockRow,
	type DockSnapshot as ContractDockSnapshot,
} from "pi-agent-contracts/dock";
import { rememberFrameCopy } from "pi-agent-contracts/copy";
import { placeWidth, railRows } from "./frame.ts";
import { dockSnapshot, frameThemeFrom, paintFrom, planFrame, type PlanView, type UiTheme } from "./presentation.ts";

export { DOCK, cleanText };
export type { DockHost };
export type DockWireRow = ContractDockRow;
export type DockWireSnapshot = ContractDockSnapshot;

export const WIDGET_ID = "plan-ledger";
/** The v1 widget id; cleared so an upgrade never leaves a stale wall of text. */
export const LEGACY_WIDGET_ID = "plan-ledger-status";

export function validSnapshot(value: unknown): value is DockWireSnapshot {
	return isSnapshot(value);
}

export function toWire(snapshot: ReturnType<typeof dockSnapshot>, sessionId: string): DockWireSnapshot {
	const activeRef = snapshot.overview.active ?? undefined;
	return {
		version: 1,
		sessionId,
		id: snapshot.id,
		kind: "checklist",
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
				kind: "checklist",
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
	return (_tui, theme) => {
		let copyRevision = 0;
		const component = {
			render(width: number): string[] {
				const cells = Math.max(0, Math.floor(Number(width) || 80));
				const inner = placeWidth(cells);
				const rows = planFrame({
					view,
					width: inner,
					maxRows: 6,
					theme: frameThemeFrom(theme),
					paint: paintFrom(theme),
				});
				const rendered = railRows(rows, cells);
				return rememberFrameCopy(component, "plan-ledger:dock", cells, rendered, ++copyRevision, { inset: inner >= 24 ? 1 : 0, rail: 1 });
			},
		};
		return component;
	};
}

/** Remove every surface this extension owns. Called on mode changes and shutdown. */
export function clearSurfaces(ui: Pick<ExtensionContext["ui"], "setStatus" | "setWidget">, dock?: PlanDock): void {
	ui.setStatus(WIDGET_ID, undefined);
	ui.setWidget(WIDGET_ID, undefined);
	ui.setWidget(LEGACY_WIDGET_ID, undefined);
	dock?.clear();
}
