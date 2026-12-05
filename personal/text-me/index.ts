/**
 * text-me — per-session attention over Photon iMessage.
 *
 * /textme on registers this Pi session with the text-me gateway. The gateway
 * owns the Photon conversation; this extension only sends attention events and
 * turns a gateway reply into a real user message or a pi-ask answer.
 */

import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import {
	QUESTION_ATTENTION, isAttentionAck, isAttentionUpdate, type AttentionAck, type AttentionQuestion, type AttentionUpdate,
} from "pi-agent-contracts/attention";
import { MAX_TEXT, isTextMeMessage, type TextMeMessage } from "../../ops/text-me/message.mjs";
import { CLIENT_CONFIG, readClientConfig } from "./config.ts";
import { readImageAttachment, textMeUnavailable } from "./attachment.ts";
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

interface PendingMessage {
	timer: ReturnType<typeof setTimeout>;
	resolve: (messageId: string | null) => void;
	reject: (error: Error) => void;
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
	let pendingMessages = new Map<string, PendingMessage>();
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
			rejectPendingMessages("Text-me disconnected before the gateway confirmed the message.");
			if (enabled && !userClosed) scheduleReconnect();
		};
	}

	function rejectPendingMessages(message: string): void {
		for (const pending of pendingMessages.values()) {
			clearTimeout(pending.timer);
			pending.reject(new Error(message));
		}
		pendingMessages.clear();
	}

	function closeSocket(): void {
		userClosed = true;
		if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = undefined; }
		rejectPendingMessages("Text-me disconnected before the gateway confirmed the message.");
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
		if (value.type === "sent") {
			const pending = typeof value.id === "string" ? pendingMessages.get(value.id) : undefined;
			if (pending) {
				clearTimeout(pending.timer);
				pendingMessages.delete(value.id);
				pending.resolve(typeof value.messageId === "string" ? value.messageId : null);
			}
			return;
		}
		if (value.type === "error") {
			const pending = typeof value.id === "string" ? pendingMessages.get(value.id) : undefined;
			if (pending) {
				clearTimeout(pending.timer);
				pendingMessages.delete(value.id);
				pending.reject(new Error(typeof value.message === "string" ? value.message : "The gateway rejected the message."));
			}
			lastError = typeof value.message === "string" ? value.message : "Gateway error.";
			return;
		}
		// pong and attention acknowledgements need no action.
	}

	function requestMessage(message: TextMeMessage): Promise<string | null> {
		const unavailable = textMeUnavailable(enabled, connected);
		if (unavailable) return Promise.reject(new Error(unavailable));
		if (!isTextMeMessage(message)) return Promise.reject(new Error("The text-me message is invalid."));
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				pendingMessages.delete(message.id);
				reject(new Error("The gateway did not confirm the message."));
			}, 15_000);
			pendingMessages.set(message.id, { timer, resolve, reject });
			if (!send(message)) {
				clearTimeout(timer);
				pendingMessages.delete(message.id);
				reject(new Error("Text-me is not connected."));
			}
		});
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
		// A reply to an agent-initiated text is chat, even when a question is waiting.
		if (reply.kind === "message") { injectChat(text); ack(reply.replyId, "delivered"); return; }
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

	const TEXT_ME_PARAMS = Type.Object({
		text: Type.String({ minLength: 1, maxLength: MAX_TEXT, description: "Message to text the owner. Max 4000 characters." }),
		image_path: Type.Optional(Type.String({ description: "PNG/JPEG/WebP screenshot path from cua-driver get_window_state/get_desktop_state (screenshot_out_file) or macOS screencapture. Omit for a text-only message." })),
	});

	pi.registerTool({
		name: "text_me",
		label: "Text me",
		description: "Text the owner on iMessage. Use only when the person explicitly asks to be texted. To send a screenshot, capture the requested window with cua-driver get_window_state and its screenshot_out_file (get_desktop_state for the whole screen), or macOS screencapture as the fallback, then pass the PNG/JPEG/WebP path as image_path. Requires /textme on and a connected gateway. Never capture or attach a screenshot unless the person asked for one.",
		promptSnippet: "Text the owner on iMessage; optional image_path sends one screenshot.",
		promptGuidelines: [
			"Use text_me only when the person explicitly asks to be texted.",
			"For a screenshot, capture the exact window first with cua-driver get_window_state and its screenshot_out_file; use macOS screencapture only as the fallback.",
			"Never capture or attach a screenshot unless the person asked for one.",
			"Pass the screenshot as image_path and trust the tool result for whether it was sent.",
		],
		parameters: TEXT_ME_PARAMS,
		annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
		async execute(_toolCallId, params: Static<typeof TEXT_ME_PARAMS>, signal, _onUpdate, context) {
			const unavailable = textMeUnavailable(enabled, connected);
			if (unavailable) throw new Error(unavailable);
			if (!ctx || context.sessionManager.getSessionId() !== sessionId()) throw new Error("Text-me session changed; retry in the current session.");
			ctx = context;
			if (signal?.aborted) throw new Error("Text cancelled.");
			const text = params.text.trim();
			if (!text) throw new Error("text is required.");
			const attachments = params.image_path ? [await readImageAttachment(params.image_path, context.cwd)] : [];
			if (signal?.aborted) throw new Error("Text cancelled.");
			const id = randomUUID();
			const message: TextMeMessage = { type: "message", version: 1, id, text, ...(attachments.length ? { attachments } : {}) };
			const messageId = await requestMessage(message);
			return { content: [{ type: "text" as const, text: `Sent to your phone${messageId ? ` · ${messageId}` : ""}.` }], details: { id, messageId } };
		},
	});
}
