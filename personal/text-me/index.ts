/**
 * text-me — per-session attention over Photon iMessage.
 *
 * /textme on registers this Pi session with the text-me gateway. The gateway
 * owns the Photon conversation; this extension only sends attention events and
 * turns a gateway reply into a real user message or a pi-ask answer.
 */

import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	QUESTION_ATTENTION, isAttentionAck, isAttentionUpdate, type AttentionAck, type AttentionQuestion, type AttentionUpdate,
} from "pi-agent-contracts/attention";
import { CLIENT_CONFIG, readClientConfig } from "./config.ts";
import {
	formatDuration, formatInboundQuestion, parseBatchLines, parseChatPrefix, questionRevision, summarize,
	type ClientConfig, type GatewayReply,
} from "./protocol.ts";

const ENTRY = "text-me:state-v1";

interface PendingQuestion {
	id: string;
	questions: AttentionQuestion[];
	batch: boolean;
	source: "consult" | "posted";
	revision?: number;
}

interface PendingAck {
	timer: ReturnType<typeof setTimeout>;
	questionId?: string;
	chatText?: string;
}

export default function textMe(pi: ExtensionAPI) {
	let ctx: ExtensionContext | undefined;
	let config: ClientConfig | undefined;
	let enabled = false;
	let socket: any;
	let connected = false;
	let code: string | undefined;
	let gatewayName: string | undefined;
	let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
	let reconnectAttempt = 0;
	let userClosed = false;
	let pendingQuestion: PendingQuestion | undefined;
	let batchDraft = new Map<number, string>();
	let sentQuestions = new Set<string>();
	let outbox: string[] = [];
	let pendingAcks = new Map<string, PendingAck>();
	let lastError: string | undefined;
	let runStartedAt = 0;
	let lastAssistantText = "";
	let lastStopReason: string | undefined;
	let announceOnConnect = false;

	const sessionId = () => ctx?.sessionManager.getSessionId() ?? "";
	const isCurrent = (value: { sessionId: string }) => !!value.sessionId && value.sessionId === sessionId();

	function send(value: any): boolean {
		const raw = JSON.stringify(value);
		if (socket && socket.readyState === 1) {
			try { socket.send(raw); return true; } catch { /* fall through to the outbox */ }
		}
		if (value.type === "attention" && value.status === "open") {
			outbox.push(raw);
			if (outbox.length > 20) outbox.shift();
		}
		return false;
	}

	function ack(replyId: string, status: AttentionAck["status"], message?: string): void {
		send({ type: "ack", replyId, status, ...(message ? { message: summarize(message, 1000) } : {}) });
	}

	function closeAttention(id: string): void {
		send({ type: "attention", version: 1, id, status: "closed" });
	}

	function scheduleReconnect(): void {
		if (reconnectTimer) return;
		const delays = [1000, 2000, 5000, 10000, 30000];
		const delay = delays[Math.min(reconnectAttempt, delays.length - 1)]!;
		reconnectAttempt++;
		reconnectTimer = setTimeout(() => {
			reconnectTimer = undefined;
			if (enabled && !userClosed && ctx) connect(ctx);
		}, delay);
	}

	function connect(context: ExtensionContext): void {
		ctx = context;
		if (!enabled) return;
		if (socket && (socket.readyState === 0 || socket.readyState === 1)) return;
		let next: ClientConfig;
		try { next = readClientConfig(); }
		catch (error) { lastError = (error as Error).message; return; }
		const Ctor = (globalThis as any).WebSocket;
		if (!Ctor) { lastError = "This Pi runtime has no WebSocket client."; return; }
		config = next;
		lastError = undefined;
		userClosed = false;
		let ws: any;
		try { ws = new Ctor(next.url); }
		catch (error) { lastError = `Could not connect to ${next.url}: ${String(error)}`; return; }
		socket = ws;
		ws.onopen = () => {
			ws.send(JSON.stringify({
				type: "hello", version: 1, machine: next.machine, sessionId: sessionId(),
				title: (ctx?.sessionManager as any)?.getSessionName?.() ?? "",
				cwd: ctx?.cwd ?? "", pid: process.pid, token: next.token,
			}));
		};
		ws.onmessage = (event: any) => {
			try { handleGateway(JSON.parse(String(event.data))); } catch { /* ignore malformed frames */ }
		};
		ws.onerror = () => { lastError = `Gateway connection error (${next.url}).`; };
		ws.onclose = () => {
			if (socket !== ws) return;
			socket = undefined;
			connected = false;
			if (enabled && !userClosed) scheduleReconnect();
		};
	}

	function closeSocket(): void {
		userClosed = true;
		if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = undefined; }
		try { socket?.close(); } catch { /* already closed */ }
		socket = undefined;
		connected = false;
	}

	function handleGateway(value: any): void {
		if (!value || typeof value.type !== "string") return;
		if (value.type === "welcome") {
			connected = true;
			code = typeof value.code === "string" ? value.code : undefined;
			gatewayName = typeof value.gateway === "string" ? value.gateway : undefined;
			reconnectAttempt = 0;
			lastError = undefined;
			const queued = outbox;
			outbox = [];
			for (const raw of queued) { try { socket?.send(raw); } catch { /* reconnect will drain the rest */ } }
			if (announceOnConnect) {
				announceOnConnect = false;
				ctx?.ui.notify(`Text-me on · ${gatewayName ?? "gateway"} · code ${code ?? "—"}`, "info");
			}
			return;
		}
		if (value.type === "reply") { handleReply(value as GatewayReply); return; }
		if (value.type === "error") { lastError = typeof value.message === "string" ? value.message : "Gateway error."; return; }
		// pong and sent acknowledgements need no action.
	}

	function injectChat(text: string): void {
		if (!text.trim()) return;
		const idle = (ctx as any)?.isIdle?.() ?? true;
		const options = idle ? { expandPromptTemplates: false } : { deliverAs: "steer", expandPromptTemplates: false };
		try {
			void Promise.resolve((pi as any).sendUserMessage(text, options)).catch((error: unknown) => {
				lastError = `Could not deliver the reply: ${String(error)}`;
			});
		} catch (error) {
			lastError = `Could not deliver the reply: ${String(error)}`;
		}
	}

	function sendQuestionReply(reply: GatewayReply, action: "answer" | "chat" | "cancel", text?: string, lines?: { index: number; text: string }[]): void {
		const question = pendingQuestion;
		if (!question) { injectChat(text ?? ""); ack(reply.replyId, "delivered"); return; }
		const payload = {
			version: 1 as const, sessionId: sessionId(), replyId: reply.replyId, id: question.id, source: question.source,
			action, ...(text ? { text } : {}), ...(lines ? { lines } : {}), ...(question.revision ? { revision: question.revision } : {}),
		};
		const timer = setTimeout(() => {
			const pending = pendingAcks.get(reply.replyId);
			if (!pending) return;
			pendingAcks.delete(reply.replyId);
			ack(reply.replyId, "unknown", "No question surface acknowledged. The reply may not have been applied.");
		}, 5000);
		pendingAcks.set(reply.replyId, { timer, questionId: question.id, ...(action === "chat" ? { chatText: text } : {}) });
		try { (pi.events as any)?.emit?.(QUESTION_ATTENTION.reply, payload); }
		catch (error) {
			clearTimeout(timer);
			pendingAcks.delete(reply.replyId);
			ack(reply.replyId, "rejected", `The question surface could not accept the reply: ${String(error)}`);
		}
	}

	function handleReply(reply: GatewayReply): void {
		const text = String(reply.text ?? "").trim();
		if (!text) { ack(reply.replyId, "rejected", "Reply with text."); return; }
		const chat = parseChatPrefix(text);
		if (chat !== undefined) {
			if (!chat) { ack(reply.replyId, "rejected", "Add a message after `chat:`."); return; }
			if (pendingQuestion) sendQuestionReply(reply, "chat", chat);
			else { injectChat(chat); ack(reply.replyId, "delivered"); }
			return;
		}
		if (pendingQuestion) {
			if (pendingQuestion.batch) {
				const parsed = parseBatchLines(text);
				if (parsed.cancel) { sendQuestionReply(reply, "cancel"); return; }
				if (parsed.invalid) { ack(reply.replyId, "rejected", parsed.invalid); return; }
				for (const line of parsed.lines) batchDraft.set(line.index, line.text);
				if (!parsed.submit) {
					const saved = [...batchDraft.keys()].sort((a, b) => a - b).map(index => `Q${index + 1}`).join(", ");
					ack(reply.replyId, "rejected", `Saved ${saved || "nothing"}. Reply with the remaining lines, then \`submit\`.`);
					return;
				}
				sendQuestionReply(reply, "answer", undefined, [...batchDraft].sort((a, b) => a[0] - b[0]).map(([index, line]) => ({ index, text: line })));
				return;
			}
			sendQuestionReply(reply, "answer", text);
			return;
		}
		injectChat(text);
		ack(reply.replyId, "delivered");
	}

	(pi.events as any)?.on?.(QUESTION_ATTENTION.update, (value: unknown) => {
		if (!isAttentionUpdate(value) || !isCurrent(value)) return;
		if (value.status === "closed") {
			closeAttention(value.id);
			if (pendingQuestion?.id === value.id) { pendingQuestion = undefined; batchDraft.clear(); }
			return;
		}
		if (!enabled) return;
		const questions = value.questions ?? (value.question ? [value.question] : []);
		if (!questions.length) return;
		if (value.source === "posted" && questions.some(question => question.urgency !== "blocking")) return;
		const revision = questionRevision(questions);
		const key = `${value.id}:${revision ?? ""}`;
		if (sentQuestions.has(key)) return;
		if (sentQuestions.size > 200) sentQuestions.clear();
		sentQuestions.add(key);
		pendingQuestion = { id: value.id, questions, batch: questions.length > 1, source: value.source, ...(revision ? { revision } : {}) };
		batchDraft.clear();
		const formatted = formatInboundQuestion(value);
		send({
			type: "attention", version: 1, status: "open", id: value.id, kind: "question", questionId: questions[0]!.id,
			title: formatted.title, body: formatted.body, footer: formatted.footer,
		});
	});

	(pi.events as any)?.on?.(QUESTION_ATTENTION.ack, (value: unknown) => {
		if (!isAttentionAck(value) || !isCurrent(value)) return;
		const pending = pendingAcks.get(value.replyId);
		if (!pending) return;
		clearTimeout(pending.timer);
		pendingAcks.delete(value.replyId);
		ack(value.replyId, value.status, value.message);
		if (value.status !== "delivered") return;
		if (pending.chatText !== undefined) setTimeout(() => injectChat(pending.chatText!), 50);
		if (pending.questionId && pendingQuestion?.id === pending.questionId) {
			pendingQuestion = undefined;
			batchDraft.clear();
		}
	});

	pi.on("session_start", (_event, context) => {
		ctx = context;
		sentQuestions.clear();
		pendingQuestion = undefined;
		batchDraft.clear();
		const entries = context.sessionManager.getEntries().filter((entry: any) => entry.type === "custom" && entry.customType === ENTRY);
		enabled = (entries.at(-1) as any)?.data?.enabled === true;
		if (enabled) connect(context);
	});

	pi.on("session_shutdown", () => {
		closeSocket();
		pendingQuestion = undefined;
		batchDraft.clear();
		for (const pending of pendingAcks.values()) clearTimeout(pending.timer);
		pendingAcks.clear();
		ctx = undefined;
	});

	pi.on("agent_start", () => {
		runStartedAt = Date.now();
		lastAssistantText = "";
		lastStopReason = undefined;
	});

	pi.on("message_end", (event, _context) => {
		const message = (event as any).message;
		if (message?.role !== "assistant") return;
		lastStopReason = message.stopReason;
		const content = message.content;
		const text = typeof content === "string" ? content
			: Array.isArray(content) ? content.filter((part: any) => part?.type === "text").map((part: any) => part.text ?? "").join("") : "";
		if (text.trim()) lastAssistantText = text;
	});

	(pi.on as any)("agent_settled", (event: any) => {
		if (!enabled || event?.aborted || lastStopReason === "aborted") return;
		const title = lastStopReason === "error" ? "Stopped with an error"
			: runStartedAt ? `Finished in ${formatDuration(Date.now() - runStartedAt)}` : "Finished";
		const body = summarize(lastAssistantText) || "The run finished without a text reply.";
		send({
			type: "attention", version: 1, status: "open", id: `settled-${randomUUID()}`, kind: "settled",
			title, body, footer: "Reply to continue.",
		});
		runStartedAt = 0;
	});

	pi.registerCommand("textme", {
		description: "Text me when this session finishes or waits: /textme [on|off|status|test]",
		handler: async (args, context) => {
			const verb = args.trim().split(/\s+/)[0] ?? "";
			if (verb === "on") {
				try { config = readClientConfig(); }
				catch (error) { context.ui.notify(`Text-me: ${(error as Error).message} Create ${CLIENT_CONFIG}.`, "warning"); return; }
				enabled = true;
				ctx = context as unknown as ExtensionContext;
				pi.appendEntry(ENTRY, { enabled: true });
				announceOnConnect = true;
				connect(ctx);
				context.ui.notify(`Text-me on · ${config.machine} · connecting…`, "info");
				return;
			}
			if (verb === "off") {
				enabled = false;
				pi.appendEntry(ENTRY, { enabled: false });
				closeSocket();
				context.ui.notify("Text-me off for this session.", "info");
				return;
			}
			if (verb === "status") {
				const state = !enabled ? "off" : connected ? "connected" : "disconnected";
				const parts = [
					`Text-me ${state}`,
					config ? `${config.machine} → ${config.url}` : `no client config (${CLIENT_CONFIG})`,
					code ? `code ${code}` : "",
					pendingQuestion ? "question waiting" : "",
					lastError ?? "",
				].filter(Boolean);
				context.ui.notify(parts.join(" · "), lastError ? "warning" : "info");
				return;
			}
			if (verb === "test") {
				if (!enabled) { context.ui.notify("Text-me is off. Run /textme on first.", "info"); return; }
				const queued = !connected;
				send({
					type: "attention", version: 1, status: "open", id: `test-${randomUUID()}`, kind: "test",
					title: "Test", body: "Text-me is connected.", footer: "Reply to confirm.",
				});
				context.ui.notify(queued ? "Test text queued until the gateway reconnects." : "Test text sent.", "info");
				return;
			}
			context.ui.notify("Usage: /textme [on|off|status|test]", "info");
		},
	});
}
