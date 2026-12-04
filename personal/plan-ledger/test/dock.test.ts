import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { appendEntry, createDoc, deriveState } from "../ledger.ts";
import { dockSnapshot, type PlanView } from "../presentation.ts";
import { DOCK, PlanDock, toWire, validSnapshot } from "../dock.ts";

const NOW = "2025-11-30T13:10:00.000Z";
const GOAL = "Rotate refresh tokens behind a frozen clock so a session survives a provider outage.";

function view(): PlanView {
	let md = createDoc({
		title: "Auth token refresh",
		goal: GOAL,
		doneWhen: ["node --test test/auth.test.ts → 0 fail"],
		steps: [
			{ title: "Add clock injection", files: "src/auth.ts", verify: "node --test test/auth.test.ts" },
			{ title: "Cover Retry-After", files: "src/http.ts", verify: "node --test test/http.test.ts" },
			{ title: "Wire the dock contract", files: "dock.ts", verify: "node --test test/dock.test.ts" },
		],
		now: NOW,
	});
	md = appendEntry(md, { kind: "T", author: "implement", verb: "start", refs: ["S2"], now: NOW }).doc;
	return {
		title: "Auth token refresh",
		slug: "auth-token-refresh",
		status: "draft",
		state: deriveState(md),
		goal: GOAL,
		doneWhen: ["node --test test/auth.test.ts → 0 fail"],
	};
}

/** A tiny event bus: handlers by id plus a record of every emit. */
function bus() {
	const handlers = new Map<string, Array<(payload: unknown) => void>>();
	const emitted: Array<{ name: string; payload: unknown }> = [];
	return {
		emitted,
		on(name: string, handler: (payload: unknown) => void): void {
			const list = handlers.get(name) ?? [];
			list.push(handler);
			handlers.set(name, list);
		},
		emit(name: string, payload: unknown): void {
			emitted.push({ name, payload });
			for (const handler of handlers.get(name) ?? []) handler(payload);
		},
	};
}

describe("plan dock wire", () => {
	test("publishes summary and the generic active ref", () => {
		const snapshot = dockSnapshot(view(), 3);
		const wire = toWire(snapshot, "s1");
		assert.match(wire.summary ?? "", /0\/3/);
		assert.equal(wire.overview?.activeRef, "S2");
		assert.equal(wire.overview?.activeTitle, "Cover Retry-After");
		assert.equal(validSnapshot(wire), true);
	});

	test("rejects a tone outside the shared contract", () => {
		const wire = toWire(dockSnapshot(view(), 2), "s1");
		const invalid = { ...wire, rows: [{ text: "+ 1 more", tone: "dim" }] };
		assert.equal(validSnapshot(invalid), false);
	});

	test("rejects an invalid active ref", () => {
		const wire = toWire(dockSnapshot(view(), 3), "s1");
		const invalid = { ...wire, overview: { ...wire.overview!, activeRef: "not a step id" } };
		assert.equal(validSnapshot(invalid), false);
	});
});

describe("plan dock host lifecycle", () => {
	test("waits for ack, falls back on rejection, and releases on host loss", () => {
		const events = bus();
		let changes = 0;
		const dock = new PlanDock({ events } as never, () => changes++);
		const snapshot = dockSnapshot(view(), 3);

		dock.start("s1");
		events.emit(DOCK.host, { version: 1, sessionId: "s1", available: true });
		assert.equal(changes, 1, "host availability changed");

		assert.equal(dock.publish(snapshot), false, "the widget owns the first paint");
		assert.ok(events.emitted.some((event) => event.name === DOCK.update), "the snapshot was offered");

		events.emit(DOCK.ack, { version: 1, sessionId: "s1", id: "plan-ledger", mounted: true });
		assert.equal(changes, 2, "a mounted host releases the widget");
		assert.equal(dock.publish(snapshot), true, "the mounted host owns the surface");

		events.emit(DOCK.ack, { version: 1, sessionId: "s1", id: "plan-ledger", mounted: false });
		assert.equal(changes, 3, "a rejected snapshot returns the widget");
		assert.equal(dock.publish(snapshot), false);

		events.emit(DOCK.host, { version: 1, sessionId: "s1", available: false });
		assert.equal(changes, 4, "host loss returns the widget");
		assert.equal(dock.publish(snapshot), false);
	});
});
