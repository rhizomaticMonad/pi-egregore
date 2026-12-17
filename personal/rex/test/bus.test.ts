import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AGENT_ID,
	MAILBOX_CAP,
	MAX_MESSAGE_CHARS,
	allocateAgentId,
	claimNextMessage,
	drainMessages,
	listAgents,
	mailboxExists,
	parseMessage,
	parsePresence,
	peekMessages,
	readPresence,
	removePresence,
	sendMessage,
	unreadCount,
	waitForMessage,
	watchInbox,
	writePresence,
	type AgentPresence,
} from "../bus.ts";

function tempBase(): string {
	return mkdtempSync(join(tmpdir(), "rex-bus-"));
}

function presence(id: string, extra: Partial<AgentPresence> = {}): AgentPresence {
	const now = Date.now();
	return {
		version: 1,
		agentId: id,
		depth: 0,
		pid: process.pid,
		status: "idle",
		startedAt: now,
		updatedAt: now,
		...extra,
	};
}

describe("presence and agent ids", () => {
	test("writes, reads, lists and removes presence only for the owning pid", async () => {
		const base = tempBase();
		try {
			await writePresence(base, presence("Main", { status: "running", model: "provider/model", cwd: "/tmp" }));
			const read = await readPresence(base, "Main");
			assert.equal(read?.status, "running");
			assert.equal(read?.model, "provider/model");
			const agents = await listAgents(base);
			assert.deepEqual(agents.map((agent) => agent.agentId), ["Main"]);

			await removePresence(base, "Main", process.pid + 1);
			assert.ok(await readPresence(base, "Main"), "another pid must not remove the record");
			await removePresence(base, "Main", process.pid);
			assert.equal(await readPresence(base, "Main"), undefined);
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});

	test("dead presence records are omitted from peers", async () => {
		const base = tempBase();
		try {
			await writePresence(base, presence("Ghost", { pid: 2_147_000_000 }));
			assert.deepEqual(await listAgents(base), []);
			await writePresence(base, presence("Main"));
			assert.deepEqual((await listAgents(base)).map((agent) => agent.agentId), ["Main"]);
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});

	test("allocateAgentId avoids live ids and reclaims dead presence with empty mail", async () => {
		const base = tempBase();
		try {
			assert.equal(await allocateAgentId(base, "worker"), "worker");
			await writePresence(base, presence("worker"));
			assert.equal(await allocateAgentId(base, "worker"), "worker-2");
			// The blank reservation for worker-2 exists; replace it with a dead record and empty mail.
			await writePresence(base, presence("worker-2", { pid: 2_147_000_000 }));
			assert.equal(await allocateAgentId(base, "worker"), "worker-2");
			// A name with pending mail is never handed to a new agent.
			await sendMessage(base, { from: "Main", to: "worker-2", message: "waiting" });
			await writePresence(base, presence("worker-2", { pid: 2_147_000_000 }));
			assert.equal(await allocateAgentId(base, "worker"), "worker-3");
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});

	test("sanitizes hints into valid bus ids", async () => {
		const base = tempBase();
		try {
			const id = await allocateAgentId(base, "Fluency: Phase 3 / Harvest & Agent");
			assert.match(id, AGENT_ID);
			assert.ok(!id.includes(":") && !id.includes("/") && !id.includes(" "));
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});

	test("parsePresence and parseMessage reject drifted or oversized shapes", () => {
		assert.equal(parsePresence({ version: 2, agentId: "Main" }), undefined);
		assert.equal(parsePresence({ version: 1, agentId: "bad id", depth: 0, pid: 1, status: "idle", startedAt: 0, updatedAt: 0 }), undefined);
		assert.equal(parsePresence({ version: 1, agentId: "Main", depth: 0, pid: -1, status: "idle", startedAt: 0, updatedAt: 0 }), undefined);
		assert.equal(parseMessage({ version: 1, id: "m", from: "Main", to: "Main", message: "", sentAt: 1 }), undefined);
		assert.equal(parseMessage({ version: 1, id: "m", from: "Main", to: "agent", message: "x".repeat(MAX_MESSAGE_CHARS + 1), sentAt: 1 }), undefined);
		assert.ok(parseMessage({ version: 1, id: "m", from: "Main", to: "agent", message: "hi", sentAt: 1 }));
	});
});

describe("mailboxes", () => {
	test("send, peek, claim and drain preserve order and thread info", async () => {
		const base = tempBase();
		try {
			const first = await sendMessage(base, { from: "Main", to: "worker-1", message: "one", sentAt: 10 });
			await sendMessage(base, { from: "worker-2", to: "worker-1", message: "two", replyTo: first.id, sentAt: 20 });
			const peeked = await peekMessages(base, "worker-1");
			assert.deepEqual(peeked.map((message) => message.message), ["one", "two"]);
			assert.equal(await unreadCount(base, "worker-1"), 2);
			assert.ok(await mailboxExists(base, "worker-1"));

			const fromOther = await claimNextMessage(base, "worker-1", { from: "worker-2" });
			assert.equal(fromOther?.message, "two");
			assert.equal(fromOther?.replyTo, first.id);
			assert.equal(await unreadCount(base, "worker-1"), 1);

			const rest = await drainMessages(base, "worker-1");
			assert.deepEqual(rest.map((message) => message.message), ["one"]);
			assert.deepEqual(await drainMessages(base, "worker-1"), []);
			assert.equal(await unreadCount(base, "worker-1"), 0);
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});

	test("rejects self-send, empty messages, bad ids and oversized messages", async () => {
		const base = tempBase();
		try {
			await assert.rejects(() => sendMessage(base, { from: "Main", to: "Main", message: "hi" }), /yourself/);
			await assert.rejects(() => sendMessage(base, { from: "Main", to: "worker-1", message: "   " }), /empty/);
			await assert.rejects(() => sendMessage(base, { from: "Main", to: "../evil", message: "hi" }), /Invalid recipient/);
			await assert.rejects(() => sendMessage(base, { from: "Main", to: "worker-1", message: "x".repeat(MAX_MESSAGE_CHARS + 1) }), /too long/);
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});

	test("the mailbox keeps at most MAILBOX_CAP oldest-dropped messages", async () => {
		const base = tempBase();
		try {
			const total = MAILBOX_CAP + 2;
			for (let index = 0; index < total; index++) {
				await sendMessage(base, { from: "Main", to: "worker-1", message: `m${index}`, sentAt: index + 1 });
			}
			const remaining = await peekMessages(base, "worker-1");
			assert.equal(remaining.length, MAILBOX_CAP);
			assert.equal(remaining[0]!.message, "m2");
			assert.equal(remaining.at(-1)!.message, `m${total - 1}`);
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});

	test("waitForMessage returns the next matching message or times out cleanly", async () => {
		const base = tempBase();
		try {
			await sendMessage(base, { from: "worker-1", to: "Main", message: "first" });
			const immediate = await waitForMessage(base, "Main", { timeoutMs: 50, pollMs: 5 });
			assert.equal(immediate?.message, "first");
			const timeout = await waitForMessage(base, "Main", { timeoutMs: 30, pollMs: 5 });
			assert.equal(timeout, undefined);

			await sendMessage(base, { from: "worker-2", to: "Main", message: "not for filter" });
			const filteredPromise = waitForMessage(base, "Main", { from: "worker-1", timeoutMs: 1000, pollMs: 5 });
			setTimeout(() => void sendMessage(base, { from: "worker-1", to: "Main", message: "for filter" }), 20);
			const filtered = await filteredPromise;
			assert.equal(filtered?.message, "for filter");
			// The non-matching message stayed queued.
			assert.deepEqual((await peekMessages(base, "Main")).map((message) => message.message), ["not for filter"]);
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});

	test("waitForMessage rejects when aborted", async () => {
		const base = tempBase();
		try {
			const controller = new AbortController();
			const waiting = waitForMessage(base, "Main", { timeoutMs: 5000, pollMs: 5, signal: controller.signal });
			setTimeout(() => controller.abort(new Error("stopped")), 10);
			await assert.rejects(() => waiting, /stopped/);
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});

	test("watchInbox drains queued mail and delivers new mail until stopped", async () => {
		const base = tempBase();
		try {
			await sendMessage(base, { from: "worker-1", to: "Main", message: "early" });
			const seen: string[] = [];
			let resolveLater: (() => void) | undefined;
			const later = new Promise<void>((resolve) => {
				resolveLater = resolve;
			});
			const stop = watchInbox(
				base,
				"Main",
				(messages) => {
					for (const message of messages) seen.push(message.message);
					if (seen.includes("late")) resolveLater?.();
				},
				{ intervalMs: 20 },
			);
			try {
				await sendMessage(base, { from: "worker-2", to: "Main", message: "late" });
				await Promise.race([
					later,
					new Promise((_resolve, reject) => setTimeout(() => reject(new Error("watchInbox did not deliver in time")), 3000)),
				]);
				assert.ok(seen.includes("early"));
				assert.ok(seen.includes("late"));
			} finally {
				stop();
			}
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});
});
