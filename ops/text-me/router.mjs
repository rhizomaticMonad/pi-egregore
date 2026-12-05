import { createHash } from "node:crypto";

/**
 * Pure routing for the text-me gateway. No network, no Pi, no Photon — this is
 * where a reply finds the session that sent the notification, and where a
 * notification gets its stable, short reply code.
 */

export const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

export function codeFor(sessionKey, length = 4) {
	const digest = createHash("sha256").update(String(sessionKey)).digest();
	let code = "";
	for (let i = 0; i < length; i++) code += CODE_ALPHABET[digest[i] % CODE_ALPHABET.length];
	return code;
}

const clean = (value, max) => typeof value === "string" ? value.replace(/\u0000/g, "").replace(/\r\n?/g, "\n").trim().slice(0, max) : "";

export class Router {
	constructor({ codeLength = 4, maxNotifications = 100, maxInbound = 500 } = {}) {
		this.codeLength = codeLength;
		this.maxNotifications = maxNotifications;
		this.maxInbound = maxInbound;
		this.sessions = new Map();
		this.codes = new Map();
		this.notifications = new Map();
		this.latest = [];
		this.inbound = new Set();
	}

	register(meta, connection) {
		const sessionKey = `${meta.machine}:${meta.sessionId}`;
		const code = this.assignCode(sessionKey);
		this.sessions.set(sessionKey, { ...meta, sessionKey, code, connection, registeredAt: Date.now(), lastSeen: Date.now() });
		return this.sessions.get(sessionKey);
	}

	assignCode(sessionKey) {
		for (let length = this.codeLength; length <= this.codeLength + 4; length++) {
			const code = codeFor(sessionKey, length);
			const owner = this.codes.get(code);
			if (!owner || owner === sessionKey) { this.codes.set(code, sessionKey); return code; }
		}
		throw new Error("text-me: could not allocate a unique session code");
	}

	unregister(sessionKey, connection) {
		const session = this.sessions.get(sessionKey);
		if (!session || session.connection !== connection) return false;
		this.sessions.delete(sessionKey);
		return true;
	}

	touch(sessionKey) {
		const session = this.sessions.get(sessionKey);
		if (session) session.lastSeen = Date.now();
		return session;
	}

	session(sessionKey) {
		return this.sessions.get(sessionKey);
	}

	sessionByCode(code) {
		const sessionKey = this.codes.get(String(code || "").toLowerCase());
		return sessionKey ? this.sessions.get(sessionKey) : undefined;
	}

	recordNotification({ sessionKey, notificationId, photonMessageId, kind = "attention", questionId }) {
		const notification = { sessionKey, notificationId, photonMessageId, kind, questionId, closed: false, at: Date.now() };
		this.notifications.set(notificationId, notification);
		this.latest.push(notificationId);
		while (this.latest.length > this.maxNotifications) {
			const old = this.latest.shift();
			if (old) this.notifications.delete(old);
		}
		return notification;
	}

	notification(id) {
		return this.notifications.get(id);
	}

	closeNotification(id) {
		const notification = this.notifications.get(id);
		if (notification) notification.closed = true;
		return notification;
	}

	/** A reply target from the provider (iMessage reply/thread) wins over the latest notification. */
	routeInbound({ text, replyToId } = {}) {
		let body = clean(text, 4000);
		if (!body) return { error: "Reply with text." };
		let target;
		if (replyToId) {
			target = [...this.notifications.values()].find(item => item.photonMessageId === replyToId);
			if (target?.closed) return { error: "That question is no longer waiting. Nothing was sent." };
		}
		const explicit = /^\s*@?([a-z0-9]{4,8})(?:\s*:\s*|\s+)/i.exec(body);
		if (!target && explicit) {
			const session = this.sessionByCode(explicit[1]);
			if (session) { target = { sessionKey: session.sessionKey }; body = body.slice(explicit[0].length); }
		}
		if (!target) {
			const latest = [...this.latest].reverse().map(id => this.notifications.get(id)).find(item => item && !item.closed);
			if (latest) target = latest;
		}
		if (!target) return { error: "No Pi session has texted yet. Nothing was sent." };
		const session = this.sessions.get(target.sessionKey);
		if (!session) return { error: `That Pi session (${target.sessionKey}) is no longer running. Nothing was sent.` };
		return { session, text: body, notification: target };
	}

	markInbound(messageId) {
		if (!messageId) return true;
		if (this.inbound.has(messageId)) return false;
		this.inbound.add(messageId);
		while (this.inbound.size > this.maxInbound) this.inbound.delete(this.inbound.values().next().value);
		return true;
	}

	/** Format an agent-facing outbound message with the same reply code as attention. */
	formatMessage({ machine, code, text, maxChars = 3500 }) {
		const header = `Pi · ${clean(machine, 40) || "unknown"} · ${clean(code, 8) || "----"}`;
		const body = clean(text, 6000);
		const full = `${header}\n${body}`;
		if (full.length <= maxChars) return full;
		return `${header}\n${body.slice(0, Math.max(0, maxChars - header.length - 2)).trimEnd()}…`;
	}

	/** Record every provider message id so a reply to either the caption or the image finds the session. */
	recordMessage({ sessionKey, notificationId, photonMessageIds }) {
		const ids = (photonMessageIds ?? []).filter(id => typeof id === "string" && id);
		ids.forEach((photonMessageId, index) => this.recordNotification({
			sessionKey, notificationId: `${notificationId}:${index}`, photonMessageId, kind: "message",
		}));
		return ids;
	}

	format({ machine, code, title, body, footer, maxChars = 3500 }) {
		const header = `Pi · ${clean(machine, 40) || "unknown"} · ${clean(code, 8) || "----"}`;
		const head = clean(title, 200);
		const foot = clean(footer, 300);
		const bodyText = clean(body, 6000);
		const parts = [header, head, bodyText, foot].filter(Boolean);
		let text = parts.join("\n");
		if (text.length <= maxChars) return text;
		// The footer carries the reply instruction; truncate the body, never the footer.
		const fixed = [header, head, foot].filter(Boolean).join("\n").length + (bodyText ? 1 : 0);
		const available = Math.max(0, maxChars - fixed - 1);
		const clipped = bodyText.slice(0, available).trimEnd();
		text = [header, head, clipped ? `${clipped}…` : "", foot].filter(Boolean).join("\n");
		if (text.length > maxChars) text = text.slice(0, maxChars - 1).trimEnd() + "…";
		return text;
	}
}
