import type { AttentionLine, AttentionQuestion, AttentionUpdate } from "pi-agent-contracts/attention";

export interface ClientConfig {
	url: string;
	token: string;
	machine: string;
}

export interface GatewayReply {
	type: "reply";
	version: 1;
	replyId: string;
	text: string;
	notificationId?: string;
	questionId?: string;
	kind?: string;
}

export interface BatchReply {
	lines: AttentionLine[];
	submit: boolean;
	cancel?: boolean;
	invalid?: string;
}

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

export function summarize(text: string, max = 700): string {
	const cleaned = String(text ?? "").replace(/\u001b\[[0-9;]*m/g, "").replace(CONTROL, "").replace(/\s+/g, " ").trim();
	return cleaned.length > max ? `${cleaned.slice(0, Math.max(0, max - 1)).trimEnd()}…` : cleaned;
}

export function formatDuration(ms: number): string {
	const seconds = Math.floor(Math.max(0, Number.isFinite(ms) ? ms : 0) / 1000);
	if (seconds < 60) return `${seconds}s`;
	if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
	return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`;
}

function optionLine(label: string, description?: string, tradeoff?: string): string {
	const detail = description || tradeoff;
	return `${label}${detail ? ` — ${summarize(detail, 160)}` : ""}`;
}

export function formatInboundQuestion(update: AttentionUpdate): { title: string; body: string; footer: string } {
	const questions: AttentionQuestion[] = update.questions ?? (update.question ? [update.question] : []);
	const batch = questions.length > 1;
	const title = batch ? `Waiting on ${questions.length} questions` : "Waiting on you";
	const body = questions.map((question, index) => {
		const head = batch ? `${index + 1}) ${question.question}` : question.question;
		const details = question.details ? `\n${summarize(question.details, 500)}` : "";
		const options = question.options.length
			? `\n${question.options.map((option, optionIndex) => `${optionIndex + 1}. ${optionLine(option.label, option.description, option.tradeoff)}`).join("\n")}`
			: "";
		return `${head}${details}${options}`;
	}).join("\n\n");
	const first = questions[0];
	const footer = batch ? "Reply with numbered lines (1: …), then submit. chat: to talk instead."
		: first?.mode === "text" ? "Reply with your answer. chat: to talk instead."
			: first?.mode === "multi-select" ? "Reply with numbers or labels separated by commas. chat: to talk instead."
				: "Reply with a number, a label, or `other: …`. chat: to talk instead.";
	return { title, body: body.slice(0, 3500), footer };
}

export function parseChatPrefix(text: string): string | undefined {
	const match = /^chat\s*:\s*([\s\S]*)$/i.exec(String(text ?? "").trim());
	return match ? match[1].trim() : undefined;
}

export function parseBatchLines(text: string): BatchReply {
	const trimmed = String(text ?? "").trim();
	if (/^cancel$/i.test(trimmed)) return { lines: [], submit: false, cancel: true };
	const lines: AttentionLine[] = [];
	let submit = /^(submit|done)$/i.test(trimmed);
	for (const raw of trimmed.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line) continue;
		if (/^(submit|done)$/i.test(line)) { submit = true; continue; }
		const match = /^(\d+)\s*[:.)-]\s*(.+)$/.exec(line);
		if (!match) return { lines, submit: false, invalid: "Use numbered lines like `1: SQLite`, then `submit`." };
		const index = Number(match[1]) - 1;
		if (!Number.isSafeInteger(index) || index < 0 || index > 3) return { lines, submit: false, invalid: "Question numbers are 1–4." };
		lines.push({ index, text: match[2]!.trim() });
	}
	if (!lines.length && !submit) return { lines: [], submit: false, invalid: "Reply with numbered lines, then `submit`." };
	return { lines, submit };
}

export function questionRevision(questions: AttentionQuestion[]): number | undefined {
	return questions.length ? questions[0]!.revision : undefined;
}

export function sessionLabel(title: string | undefined, cwd: string | undefined): string {
	const clean = summarize(title ?? "", 80);
	if (clean) return clean;
	const folder = String(cwd ?? "").split(/[\\/]/).filter(Boolean).at(-1);
	return folder ? summarize(folder, 80) : "Pi session";
}
