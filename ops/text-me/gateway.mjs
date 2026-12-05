#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { expandHome, loadGatewayConfig, loadPhotonConfig, tokenFor } from "./config.mjs";
import { Router } from "./router.mjs";
import { createPhoton } from "./photon.mjs";
import { MAX_FRAME_BYTES, isTextMeMessage } from "./message.mjs";

/**
 * The text-me gateway owns the single Photon conversation and the routing table
 * between that conversation and every connected Pi session. Pi clients connect
 * outbound and authenticate in their first frame; the gateway never exposes the
 * Photon secret to them.
 */
export class Gateway {
	constructor({ config, photon, router = new Router(), log = console, createPhotonFn = createPhoton } = {}) {
		this.config = config;
		this.photon = photon;
		this.router = router;
		this.log = log;
		this.createPhotonFn = createPhotonFn;
		this.server = undefined;
		this.connections = new WeakMap();
		this.pending = new Map();
		this.sent = new Map();
		this.stopped = false;
	}

	async start() {
		if (!this.photon) {
			const photonConfig = loadPhotonConfig(expandHome(this.config.photonConfig));
			this.photon = await this.createPhotonFn({ config: photonConfig, onMessage: message => this.onInbound(message), log: this.log });
		}
		await this.photon.start?.();
		this.server = new WebSocketServer({ host: this.config.listen.host, port: this.config.listen.port, maxPayload: MAX_FRAME_BYTES });
		this.server.on("connection", socket => this.onConnection(socket));
		await new Promise((resolvePromise, reject) => {
			this.server.once("listening", resolvePromise);
			this.server.once("error", reject);
		});
		this.log.info?.(`text-me gateway listening on ${this.config.listen.host}:${this.config.listen.port}`);
		return this;
	}

	send(socket, value) {
		if (!socket || socket.readyState > 1) return;
		try { socket.send(JSON.stringify(value)); } catch (error) { this.log.error?.("text-me client send failed", error); }
	}

	reject(socket, message) {
		this.send(socket, { type: "error", message });
		try { socket.close?.(1008, "unauthorized"); } catch { /* already closed */ }
	}

	onConnection(socket) {
		this.connections.set(socket, { authenticated: false });
		socket.on("message", data => { void this.onClientMessage(socket, data).catch(error => this.log.error?.("text-me client frame failed", error)); });
		socket.on("close", () => { void this.onClose(socket); });
		socket.on("error", error => this.log.error?.("text-me client socket error", error));
	}

	async onClientMessage(socket, raw) {
		let value;
		try { value = JSON.parse(Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw)); } catch { return; }
		const state = this.connections.get(socket);
		if (!state) return;
		if (!state.authenticated) {
			if (!value || value.type !== "hello" || value.version !== 1) return this.reject(socket, "Expected a version 1 hello.");
			const { machine, sessionId, token, title, cwd, pid } = value;
			if (typeof machine !== "string" || typeof sessionId !== "string" || !sessionId || sessionId.length > 200 ||
				typeof token !== "string" || !tokenFor(this.config, machine, token)) return this.reject(socket, "Unauthorized.");
			const session = this.router.register({
				machine, sessionId,
				title: typeof title === "string" ? title.slice(0, 200) : "",
				cwd: typeof cwd === "string" ? cwd.slice(0, 1000) : "",
				pid: Number.isSafeInteger(pid) ? pid : undefined,
			}, socket);
			state.authenticated = true;
			state.sessionKey = session.sessionKey;
			this.send(socket, { type: "welcome", version: 1, sessionKey: session.sessionKey, code: session.code, gateway: this.config.name });
			this.log.info?.(`text-me connected ${session.sessionKey} (${session.code})`);
			return;
		}
		if (!value || typeof value.type !== "string") return;
		if (value.type === "ping") return this.send(socket, { type: "pong", at: Date.now() });
		if (value.type === "attention") return this.onAttention(socket, value);
		if (value.type === "message") return this.onMessage(socket, value);
		if (value.type === "ack") return this.onAck(value);
	}

	/** An agent-initiated text with an optional image. Replies route like any other
	 * notification; the client injects them as chat when no question is waiting. */
	async onMessage(socket, value) {
		const state = this.connections.get(socket);
		const session = state?.sessionKey ? this.router.session(state.sessionKey) : undefined;
		if (!session) return;
		const id = typeof value?.id === "string" ? value.id : "";
		if (!isTextMeMessage(value)) return this.send(socket, { type: "error", id, message: "Invalid text-me message." });
		const key = `${session.sessionKey}:${id}`;
		if (this.sent.has(key)) return this.send(socket, { type: "sent", id, messageId: this.sent.get(key) ?? null });
		const text = this.router.formatMessage({
			machine: session.machine, code: session.code, text: value.text,
			maxChars: this.config.notify.maxChars,
		});
		try {
			const sent = await this.photon.send(text, { attachments: value.attachments });
			const messages = Array.isArray(sent?.messages) ? sent.messages : sent ? [sent] : [];
			const ids = messages.map(message => message?.id).filter(Boolean);
			if (ids.length) this.router.recordMessage({ sessionKey: session.sessionKey, notificationId: id, photonMessageIds: ids });
			this.sent.set(key, ids[0] ?? null);
			this.send(socket, { type: "sent", id, messageId: ids[0] ?? null });
		} catch (error) {
			this.log.error?.("text-me outbound message failed", error);
			this.send(socket, { type: "error", id, message: "Photon did not accept the message. Check the gateway logs." });
		}
	}

	async onAttention(socket, value) {
		const state = this.connections.get(socket);
		const session = state?.sessionKey ? this.router.session(state.sessionKey) : undefined;
		if (!session) return;
		const id = typeof value.id === "string" ? value.id.slice(0, 200) : "";
		if (!id) return;
		if (value.status === "closed") { this.router.closeNotification(id); return; }
		if (value.status !== "open") return;
		const key = `${session.sessionKey}:${id}`;
		if (this.sent.has(key)) return this.send(socket, { type: "sent", id, messageId: this.sent.get(key) ?? null });
		const text = this.router.format({
			machine: session.machine, code: session.code,
			title: value.title, body: value.body, footer: value.footer,
			maxChars: this.config.notify.maxChars,
		});
		if (!text) return;
		try {
			const sent = await this.photon.send(text);
			const questionId = value.questionId ?? value.question?.id;
			this.router.recordNotification({ sessionKey: session.sessionKey, notificationId: id, photonMessageId: sent?.id, kind: value.kind ?? "attention", questionId });
			this.sent.set(key, sent?.id ?? null);
			this.send(socket, { type: "sent", id, messageId: sent?.id ?? null });
		} catch (error) {
			this.log.error?.("text-me Photon send failed", error);
			this.send(socket, { type: "error", id, message: "Photon did not accept the notification. Check the gateway logs." });
		}
	}

	async onInbound(message) {
		if (!message || !this.router.markInbound(message.id)) return;
		const routed = this.router.routeInbound({ text: message.text, replyToId: message.replyToId });
		if (routed.error) { await this.replyUser(message, routed.error); return; }
		const socket = routed.session.connection;
		if (!socket || socket.readyState > 1) { await this.replyUser(message, "That Pi session is no longer connected. Nothing was sent."); return; }
		const replyId = randomUUID();
		const timer = setTimeout(() => {
			this.pending.delete(replyId);
			void this.replyUser(message, "Pi did not acknowledge the reply. It may not have been delivered.");
		}, this.config.notify.replyTimeoutMs);
		this.pending.set(replyId, { socket, sessionKey: routed.session.sessionKey, message, timer });
		this.send(socket, {
			type: "reply", version: 1, replyId, text: routed.text,
			notificationId: routed.notification?.notificationId,
			questionId: routed.notification?.questionId,
			kind: routed.notification?.kind ?? "attention",
		});
	}

	async onAck(value) {
		if (!value || typeof value.replyId !== "string") return;
		const pending = this.pending.get(value.replyId);
		if (!pending) return;
		clearTimeout(pending.timer);
		this.pending.delete(value.replyId);
		if (value.status === "delivered") return;
		const text = typeof value.message === "string" && value.message.trim()
			? value.message.trim().slice(0, 1000)
			: value.status === "rejected" ? "Pi rejected that reply. Nothing was applied." : "Pi did not confirm the reply. It may not have been delivered.";
		await this.replyUser(pending.message, text);
	}

	async replyUser(message, text) {
		try { await this.photon.send(text, { space: message.space, replyTo: message.message }); }
		catch (error) { this.log.error?.("text-me reply to owner failed", error); }
	}

	async onClose(socket) {
		const state = this.connections.get(socket);
		if (!state?.sessionKey) return;
		this.router.unregister(state.sessionKey, socket);
		for (const [replyId, pending] of this.pending) {
			if (pending.socket !== socket) continue;
			clearTimeout(pending.timer);
			this.pending.delete(replyId);
			await this.replyUser(pending.message, "Pi disconnected before acknowledging. The message may not have been delivered.");
		}
		this.log.info?.(`text-me disconnected ${state.sessionKey}`);
	}

	async stop() {
		this.stopped = true;
		for (const pending of this.pending.values()) clearTimeout(pending.timer);
		this.pending.clear();
		await new Promise(resolvePromise => this.server ? this.server.close(() => resolvePromise()) : resolvePromise());
		await this.photon?.stop?.();
	}
}

async function main() {
	const config = loadGatewayConfig();
	const gateway = new Gateway({ config });
	await gateway.start();
	let closing = false;
	const shutdown = async signal => {
		if (closing) return;
		closing = true;
		console.log(`text-me gateway stopping (${signal})`);
		await gateway.stop();
		process.exit(0);
	};
	process.once("SIGINT", () => { void shutdown("SIGINT"); });
	process.once("SIGTERM", () => { void shutdown("SIGTERM"); });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
	main().catch(error => { console.error(`text-me gateway failed: ${error.message}`); process.exit(1); });
}
