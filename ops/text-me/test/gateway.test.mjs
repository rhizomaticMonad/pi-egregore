import assert from "node:assert/strict";
import { test } from "node:test";
import { Gateway } from "../gateway.mjs";

const TOKEN = "a".repeat(24);
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=";

function socket() {
	const frames = [];
	return {
		readyState: 1,
		frames,
		on() {},
		close() {},
		send(data) { frames.push(JSON.parse(data)); },
	};
}

function config() {
	return {
		listen: { host: "127.0.0.1", port: 0 },
		tokens: { studio: TOKEN },
		name: "vps",
		notify: { maxChars: 3500, replyTimeoutMs: 15_000 },
		photonConfig: "unused",
	};
}

function photon() {
	const calls = [];
	return {
		calls,
		async send(text, options) {
			calls.push({ text, options });
			return { id: "photo-1", messages: [{ id: "text-1" }, { id: "photo-1" }] };
		},
	};
}

async function connected(gateway, ws) {
	await gateway.onClientMessage(ws, JSON.stringify({
		type: "hello", version: 1, machine: "studio", sessionId: "s1", token: TOKEN,
		title: "Screenshot test", cwd: "/tmp", pid: 1,
	}));
	const welcome = ws.frames.find(frame => frame.type === "welcome");
	assert.ok(welcome?.code, "the gateway welcomes the session with a reply code");
	return welcome.code;
}

test("an outbound message sends text and an image, records both ids and acks", async () => {
	const ws = socket(), sender = photon(), gateway = new Gateway({ config: config(), photon: sender, log: { error() {} } });
	gateway.onConnection(ws);
	const code = await connected(gateway, ws);
	await gateway.onClientMessage(ws, JSON.stringify({
		type: "message", version: 1, id: "msg-1", text: "Here is the current window",
		attachments: [{ name: "shot.png", mimeType: "image/png", data: PNG }],
	}));
	assert.equal(sender.calls.length, 1);
	assert.match(sender.calls[0].text, new RegExp(`^Pi · studio · ${code}`));
	assert.match(sender.calls[0].text, /Here is the current window/);
	assert.deepEqual(sender.calls[0].options.attachments, [{ name: "shot.png", mimeType: "image/png", data: PNG }]);
	assert.deepEqual(ws.frames.find(frame => frame.type === "sent"), { type: "sent", id: "msg-1", messageId: "text-1" });
	assert.equal(gateway.router.notification("msg-1:0").photonMessageId, "text-1");
	assert.equal(gateway.router.notification("msg-1:1").photonMessageId, "photo-1");
});

test("a reply to either the caption or the image returns to the session as chat", async () => {
	const ws = socket(), sender = photon(), gateway = new Gateway({ config: config(), photon: sender, log: { error() {} } });
	gateway.onConnection(ws);
	await connected(gateway, ws);
	await gateway.onClientMessage(ws, JSON.stringify({
		type: "message", version: 1, id: "msg-2", text: "Which window?",
		attachments: [{ name: "shot.png", mimeType: "image/png", data: PNG }],
	}));
	await gateway.onInbound({ id: "in-1", text: "Looks right", replyToId: "photo-1", space: {}, message: {} });
	const reply = ws.frames.find(frame => frame.type === "reply");
	assert.equal(reply.kind, "message");
	assert.equal(reply.text, "Looks right");
	await gateway.onAck({ replyId: reply.replyId, status: "delivered" });
	assert.equal(sender.calls.length, 1, "an inbound reply does not send another outbound message");
});

test("an invalid outbound frame is rejected before Photon sees it", async () => {
	const ws = socket(), sender = photon(), gateway = new Gateway({ config: config(), photon: sender, log: { error() {} } });
	gateway.onConnection(ws);
	await connected(gateway, ws);
	await gateway.onClientMessage(ws, JSON.stringify({
		type: "message", version: 1, id: "bad", text: "nope",
		attachments: [{ name: "shot.gif", mimeType: "image/gif", data: PNG }],
	}));
	assert.equal(sender.calls.length, 0);
	const error = ws.frames.find(frame => frame.type === "error");
	assert.equal(error.id, "bad");
	assert.match(error.message, /invalid/i);
});

test("a retried outbound id is acked without a second send", async () => {
	const ws = socket(), sender = photon(), gateway = new Gateway({ config: config(), photon: sender, log: { error() {} } });
	gateway.onConnection(ws);
	await connected(gateway, ws);
	const frame = JSON.stringify({ type: "message", version: 1, id: "msg-3", text: "once" });
	await gateway.onClientMessage(ws, frame);
	await gateway.onClientMessage(ws, frame);
	assert.equal(sender.calls.length, 1);
	assert.equal(ws.frames.filter(item => item.type === "sent").length, 2);
});
