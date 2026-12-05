import type {
	AttentionLine, AttentionQuestion, AttentionSource, AttentionUrgency,
} from "pi-agent-contracts/attention";
import type { AskAnswer, AskOption, QuestionDef, TabAnswer } from "./domain.ts";

/**
 * Remote answers are deliberately conservative. A reply either maps to an
 * exact option, a number, an explicit `other:` answer, or a free-text answer.
 * Anything ambiguous comes back as an error so the transport can ask again
 * without consuming the question.
 */

export type ParsedRemote =
	| { kind: "answer"; answer: AskAnswer | AskAnswer[] | string; note?: string }
	| { kind: "skip" }
	| { kind: "clarification"; text: string }
	| { kind: "regenerate"; note?: string }
	| { kind: "error"; message: string };

export type ParsedBatch =
	| { kind: "answers"; answers: TabAnswer[] }
	| { kind: "clarification"; text: string; answers: TabAnswer[]; index: number }
	| { kind: "regenerate"; answers: TabAnswer[] }
	| { kind: "error"; message: string };

const MAX_REMOTE_TEXT = 4000;

export function attentionQuestionFromDef(
	definition: QuestionDef,
	options: { id: string; source: AttentionSource; revision?: number; urgency?: AttentionUrgency;
		boundary?: string; batch?: { index: number; count: number } },
): AttentionQuestion {
	return {
		id: options.id,
		...(options.revision === undefined ? {} : { revision: options.revision }),
		source: options.source,
		mode: definition.mode,
		question: definition.question,
		...(definition.details ? { details: definition.details } : {}),
		options: definition.options.map(option => ({
			label: option.label, value: option.value,
			...(option.description ? { description: option.description } : {}),
			...(option.tradeoff ? { tradeoff: option.tradeoff } : {}),
		})),
		...(definition.mode === "multi-select" ? { multiSelect: true } : {}),
		urgency: options.urgency ?? "blocking",
		...(options.boundary ? { boundary: options.boundary } : {}),
		...(options.batch ? { batch: options.batch } : {}),
		...(definition.call ? { call: definition.call } : {}),
	};
}

export function cleanRemoteText(value: string): string {
	return value.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").trim().slice(0, MAX_REMOTE_TEXT);
}

function control(text: string): ParsedRemote | undefined {
	if (/^skip(?:\s+question)?$/i.test(text)) return { kind: "skip" };
	if (/^regenerate$/i.test(text)) return { kind: "regenerate" };
	const ask = /^ask\s*:\s*([\s\S]+)$/i.exec(text);
	if (ask) return { kind: "clarification", text: ask[1].trim() };
	return undefined;
}

function withNote(text: string, allowNote: boolean): { body: string; note?: string } {
	if (!allowNote) return { body: text };
	const kept: string[] = [];
	let note: string | undefined;
	for (const line of text.split("\n")) {
		const match = /^note\s*:\s*(.*)$/i.exec(line.trim());
		if (match && !note) note = match[1].trim();
		else kept.push(line);
	}
	return { body: kept.join("\n").trim(), note: note || undefined };
}

function exactOption(options: AskOption[], token: string): AskOption | undefined {
	const wanted = token.trim();
	if (!wanted) return undefined;
	const exact = options.find(option => option.label === wanted);
	if (exact) return exact;
	const folded = options.filter(option => option.label.toLowerCase() === wanted.toLowerCase());
	return folded.length === 1 ? folded[0] : undefined;
}

function optionAnswer(options: AskOption[], option: AskOption): AskAnswer {
	return { type: "option", label: option.label, value: option.value, index: options.indexOf(option) + 1 };
}

function otherAnswer(value: string): AskAnswer {
	return { type: "other", label: value, value };
}

function parseNumber(options: AskOption[], token: string): AskAnswer | undefined {
	const match = /^(\d+)$/.exec(token.trim());
	if (!match) return undefined;
	const index = Number(match[1]);
	return index >= 1 && index <= options.length ? optionAnswer(options, options[index - 1]!) : undefined;
}

function parseChoiceToken(options: AskOption[], token: string): AskAnswer | undefined {
	const number = parseNumber(options, token);
	if (number) return number;
	const option = exactOption(options, token);
	if (option) return optionAnswer(options, option);
	const other = /^other\s*:\s*([\s\S]+)$/i.exec(token.trim());
	if (other?.[1]?.trim()) return otherAnswer(other[1].trim());
	return undefined;
}

function choicesText(options: AskOption[]): string {
	return options.map((option, index) => `${index + 1}. ${option.label}`).join("; ");
}

function parseSingleChoice(definition: QuestionDef, text: string): ParsedRemote {
	const { body, note } = withNote(text, true);
	if (!body) return { kind: "error", message: note ? "Add an answer before the note." : "Reply with a choice or a typed answer." };
	const parsed = parseChoiceToken(definition.options, body);
	if (parsed) return { kind: "answer", answer: parsed, ...(note ? { note } : {}) };
	// A free-form reply is a legitimate "Something else…" answer. Keep it.
	if (body.includes(",") && body.split(",").every(part => /^\s*\d+\s*$/.test(part))) {
		return { kind: "error", message: `Choose one option. ${choicesText(definition.options)}` };
	}
	return { kind: "answer", answer: otherAnswer(body), ...(note ? { note } : {}) };
}

function parseMultiChoice(definition: QuestionDef, text: string): ParsedRemote {
	const { body, note } = withNote(text, true);
	if (!body) return { kind: "error", message: note ? "Add an answer before the note." : "Select at least one option." };
	// An exact label may itself contain a comma; try the whole reply first.
	const whole = parseChoiceToken(definition.options, body);
	if (whole) return { kind: "answer", answer: [whole], ...(note ? { note } : {}) };
	const tokens = body.split(/[,;\n]+|\s+and\s+/i).map(token => token.trim()).filter(Boolean);
	if (!tokens.length) return { kind: "error", message: `Select at least one: ${choicesText(definition.options)}` };
	const answers: AskAnswer[] = [];
	for (const token of tokens) {
		const parsed = parseChoiceToken(definition.options, token);
		if (!parsed) return { kind: "error", message: `"${token}" is not one of: ${choicesText(definition.options)}. Use other: … for a custom answer.` };
		const key = parsed.type === "option" ? `option:${parsed.value}` : parsed.value;
		if (!answers.some(answer => (answer.type === "option" ? `option:${answer.value}` : answer.value) === key)) answers.push(parsed);
	}
	return { kind: "answer", answer: answers, ...(note ? { note } : {}) };
}

/** Parse one free-form, single-select or multi-select question. */
export function parseSingleRemote(definition: QuestionDef, raw: string): ParsedRemote {
	const text = cleanRemoteText(raw);
	if (!text) return { kind: "error", message: "Reply with an answer." };
	const controlResult = control(text);
	if (controlResult) return controlResult;
	if (definition.mode === "text") return { kind: "answer", answer: text };
	if (definition.mode === "multi-select") return parseMultiChoice(definition, text);
	return parseSingleChoice(definition, text);
}

function tabAnswer(index: number, parsed: ParsedRemote): TabAnswer | undefined {
	if (parsed.kind === "skip") return { questionIndex: index, answer: null, skipped: true };
	if (parsed.kind !== "answer") return undefined;
	return { questionIndex: index, answer: parsed.answer, ...(parsed.note ? { note: parsed.note } : {}) };
}

/**
 * Parse numbered batch lines. Every question must be answered or explicitly
 * skipped before the batch can be submitted; this is the safety brake that
 * keeps a partial SMS reply from becoming a half-filled form.
 */
export function parseBatchRemote(definitions: QuestionDef[], lines: AttentionLine[]): ParsedBatch {
	const byIndex = new Map<number, string>();
	for (const line of lines) {
		if (line.index < 0 || line.index >= definitions.length) {
			return { kind: "error", message: `Question ${line.index + 1} is not part of this batch.` };
		}
		if (byIndex.has(line.index)) return { kind: "error", message: `Question ${line.index + 1} was answered twice.` };
		byIndex.set(line.index, line.text);
	}
	const missing = definitions.map((_definition, index) => index).filter(index => !byIndex.has(index));
	if (missing.length) {
		return { kind: "error", message: `Still waiting on ${missing.map(index => `Q${index + 1}`).join(", ")}. Reply with every line, then submit.` };
	}
	const answers: TabAnswer[] = [];
	for (let index = 0; index < definitions.length; index++) {
		const parsed = parseSingleRemote(definitions[index]!, byIndex.get(index) ?? "");
		if (parsed.kind === "error") return { kind: "error", message: `Q${index + 1}: ${parsed.message}` };
		if (parsed.kind === "clarification") return { kind: "clarification", text: parsed.text, answers, index };
		if (parsed.kind === "regenerate") return { kind: "regenerate", answers };
		const answer = tabAnswer(index, parsed);
		if (!answer) return { kind: "error", message: `Q${index + 1}: reply with an answer or skip.` };
		answers.push(answer);
	}
	return { kind: "answers", answers };
}

/** The questions a batch reply must cover, in display order. */
export function batchDefinitions(questions: AttentionQuestion[]): QuestionDef[] {
	return questions.map(question => ({
		question: question.question,
		...(question.details ? { details: question.details } : {}),
		mode: question.mode,
		options: question.options.map(option => ({ label: option.label, value: option.value,
			...(option.description ? { description: option.description } : {}),
			...(option.tradeoff ? { tradeoff: option.tradeoff } : {}) })),
		...(question.call ? { call: question.call as QuestionDef["call"] } : {}),
	}));
}
