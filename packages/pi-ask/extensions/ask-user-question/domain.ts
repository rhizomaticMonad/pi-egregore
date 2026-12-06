import { Type } from "typebox";

export type SuggestionKind = "evidence" | "fit" | "low-friction" | "explore";

export interface OptionSuggestion {
	kind: SuggestionKind;
	basis: string;
	caveat?: string;
}

export type CallConfidence = "low" | "medium" | "high";

/** One committed recommendation per question: the point of view the person can accept or overrule. */
export interface QuestionCall {
	/** Option label(s) the call names, normalized to exact option labels. Null when no option genuinely wins. */
	option: string | string[] | null;
	why: string;
	buys?: string;
	reversible: boolean;
	confidence: CallConfidence;
	revisit?: string;
	/** Required for a null call: the cheapest test that would settle the choice. */
	test?: string;
}

export interface AskOption {
	label: string;
	value: string;
	description?: string;
	/** What choosing this option costs, shown subordinate on any option that has one, the call's pick included. */
	tradeoff?: string;
	/** Legacy input retained for compatibility; never shown as an endorsement. */
	recommended?: boolean;
	/** Legacy input retained for old transcripts; never offered to the model. */
	suggestion?: OptionSuggestion;
}

export function suggestionLabel(kind: SuggestionKind): string {
	return {
		evidence: "Assistant's take · evidence",
		fit: "Assistant's take · possible fit",
		"low-friction": "Assistant's take · less friction",
		explore: "Assistant's take · explore",
	}[kind];
}

export interface TextAnswer {
	type: "text";
	label: string;
	value: string;
}

export interface OptionAnswer {
	type: "option";
	label: string;
	value: string;
	index: number;
}

export interface OtherAnswer {
	type: "other";
	label: string;
	value: string;
}

export type AskAnswer = TextAnswer | OptionAnswer | OtherAnswer;
export type AskUserQuestionStatus = "answered" | "skipped" | "cancelled" | "unavailable" | "regenerate" | "clarification_requested";
export type AskUserQuestionMode = "text" | "single-select" | "multi-select";

export interface QuestionDef {
	question: string;
	label?: string;
	details?: string;
	mode: AskUserQuestionMode;
	options: AskOption[];
	call?: QuestionCall;
}

export interface TabAnswer {
	questionIndex: number;
	answer: AskAnswer | AskAnswer[] | string | null;
	note?: string;
	skipped?: boolean;
}

export interface BatchQuestionResultDetails {
	status: AskUserQuestionStatus;
	questions: QuestionDef[];
	answers: TabAnswer[];
	unansweredQuestions?: QuestionDef[];
	unansweredNotes?: Array<{ questionIndex: number; note: string }>;
	skippedQuestionIndexes?: number[];
	clarification?: string;
	activeQuestionIndex?: number;
	activeDraft?: TabAnswer;
	message?: string;
}

export interface AskUserQuestionResultDetails {
	status: AskUserQuestionStatus;
	question: string;
	context?: string;
	mode: AskUserQuestionMode;
	answers: AskAnswer[];
	options?: AskOption[];
	clarification?: string;
	note?: string;
	message?: string;
}

export interface AnswerWithNote<T> {
	answer: T;
	note: string;
}

export interface ClarificationRequest {
	action: "clarification";
	clarification: string;
}

export interface RegenerateRequest {
	action: "regenerate";
	note: string;
}

export interface SkipRequest {
	action: "skip";
}

export interface TabState {
	/** Retain drafts locally, but omit this question's answer from results. */
	skipped: boolean;
	/** Free-text drafts become answers only when the person continues. */
	committed: boolean;
	questionIndex: number;
	mode: AskUserQuestionMode;
	answer: AskAnswer | AskAnswer[] | string | null;
	textBuffer: string;
	otherText: string;
	selected: Map<string, AskAnswer>;
	note: string;
}

export const OptionSchema = Type.Object({
	label: Type.String({
		description: "Display label for the option and, if chosen, the completed question record. Keep it concise, neutral, and understandable beneath the question without relying on position (not 'The first one'). Must contain non-whitespace text; put rationale in description or suggestion instead of changing the label.",
		pattern: "\\S",
	}),
	value: Type.Optional(
		Type.String({
			description: "Optional machine-readable value returned for the option. Defaults to the label.",
		}),
	),
	description: Type.Optional(Type.String({ description: "Optional extra detail shown below the option." })),
	tradeoff: Type.Optional(Type.String({
		description: "What choosing this option costs, in one line. Any option may carry one, the option your call names included; it reads as a cost, never a second endorsement.",
	})),
});

export const CallSchema = Type.Object({
	option: Type.Union([
		Type.String({ description: "Exact label of one of this question's `options`. Never your own phrase, and never a summary of several options." }),
		Type.Array(Type.String(), { description: "Exact labels you would pick together, for a multiple-choice question.", minItems: 1 }),
		Type.Null({ description: "No option genuinely wins. Requires a test that would settle it." }),
	], { description: "The option this call names, copied from `options`. It must match an option label exactly, or be null when nothing honestly wins." }),
	why: Type.String({ description: "Why this wins now: the mechanism, not a preference. One or two clauses.", pattern: "\\S" }),
	buys: Type.Optional(Type.String({ description: "What it buys later: the future it compounds into, or the class of work it removes. Required unless option is null.", pattern: "\\S" })),
	reversible: Type.Boolean({ description: "True if the choice can be undone cheaply." }),
	confidence: Type.Union([Type.Literal("low"), Type.Literal("medium"), Type.Literal("high")], { description: "Your confidence in the call, stated honestly." }),
	revisit: Type.Optional(Type.String({ description: "The trigger that would flip this call. Required unless option is null.", pattern: "\\S" })),
	test: Type.Optional(Type.String({ description: "Required when option is null: the cheapest test or piece of evidence that would break the tie.", pattern: "\\S" })),
}, { description: "One committed recommendation per decision question. The call points at an option you listed, so that option stays in `options` rather than moving into the question text. The others carry a tradeoff, not their own endorsement; the chosen one may carry one too." });

export const AskUserQuestionParams = Type.Object({
	question: Type.String({
		description: "The single question to ask the user. Ask exactly one question per tool call.",
	}),
	details: Type.Optional(
		Type.String({
			description: "Optional extra context or instructions shown under the question.",
		}),
	),
	options: Type.Optional(
		Type.Array(OptionSchema, {
			description:
				"Choices for a decision question. Omit this field for an open-ended prompt that should use a multiline free-form response. When provided, the UI also offers Something else….",
			minItems: 1,
		}),
	),
	call: Type.Optional(CallSchema),
	multiSelect: Type.Optional(
		Type.Boolean({
			description: "Set to true to allow multiple answers to be selected for a question.",
		}),
	),
});

export const AskQuestionsParams = Type.Object({
	questions: Type.Array(
		Type.Object({
			question: Type.String({
				description: "The question text to display.",
			}),
			label: Type.Optional(
				Type.String({ description: "Short semantic label used in batch progress, such as Database or Auth." }),
			),
			details: Type.Optional(
				Type.String({
					description: "Optional extra context or instructions shown under the question.",
				}),
			),
			options: Type.Optional(
				Type.Array(OptionSchema, {
					description:
						"Choices for a decision question. Omit this field for an open-ended prompt that should use a multiline free-form response. When provided, the UI also offers Something else….",
					minItems: 1,
				}),
			),
			call: Type.Optional(CallSchema),
			multiSelect: Type.Optional(
				Type.Boolean({
					description: "Set to true to allow multiple answers to be selected for this question.",
				}),
			),
		}),
		{
			description: "Array of questions to display in a sequential form with Review. At least one question is required.",
			minItems: 1,
		},
	),
});

/** consult: one to four questions in a single call. One question opens the focused form. */
export const ConsultParams = Type.Object({
	questions: Type.Array(AskQuestionsParams.properties.questions.items, {
		description: "One to four related questions. A single question opens a focused form; several open a sequential form with Review.",
		minItems: 1, maxItems: 4,
	}),
});

export function normalizeOptions(options: Array<{ label: string; value?: string; description?: string; tradeoff?: string; recommended?: boolean; suggestion?: OptionSuggestion }> | undefined): AskOption[] {
	return (options || [])
		.map((option) => {
			const rawLabel = option.label.trim();
			const legacyRecommended = /\s*\(Recommended\)$/i.test(rawLabel);
			const label = legacyRecommended ? rawLabel.replace(/\s*\(Recommended\)$/i, "").trim() : rawLabel;
			const basis = option.suggestion?.basis.trim();
			if (option.suggestion && !basis) throw new Error("A suggestion requires a nonblank basis");
			return {
				label,
				value: option.value?.trim() || label,
				description: option.description?.trim() || undefined,
				tradeoff: option.tradeoff?.trim() || undefined,
				recommended: option.recommended || legacyRecommended || undefined,
				...(option.suggestion ? { suggestion: {
					kind: option.suggestion.kind,
					basis: basis!,
					caveat: option.suggestion.caveat?.trim() || undefined,
				} } : {}),
			};
		})
		.filter((option) => option.label.length > 0);
}

const LABEL_STOPWORDS = new Set(["and", "or", "the", "of", "to", "for", "only", "just", "plus", "with", "my", "it", "is"]);

/** Comparison tokens for a label: lowercase, singular, without filler words. */
function labelTokens(value: string): string[] {
	return value
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((token) => token.length > 1 && !LABEL_STOPWORDS.has(token))
		.map((token) => (token.length > 3 && token.endsWith("s") ? token.slice(0, -1) : token));
}

function tokensMatch(a: string, b: string): boolean {
	const [short, long] = a.length <= b.length ? [a, b] : [b, a];
	return short === long || (short.length >= 4 && long.startsWith(short));
}

/** The listed label a rejected call most plausibly meant; nothing when no candidate clearly leads. */
function closestLabel(wanted: string, options: AskOption[]): string | undefined {
	const want = labelTokens(wanted);
	if (!want.length) return undefined;
	const scored = options
		.map((option) => {
			const tokens = labelTokens(option.label);
			const shared = want.filter((token) => tokens.some((candidate) => tokensMatch(token, candidate))).length;
			return { label: option.label, shared, size: want.length + tokens.length };
		})
		.sort((a, b) => b.shared - a.shared || a.size - b.size);
	const [best, runnerUp] = scored;
	if (!best || best.shared < 2) return undefined;
	if (runnerUp && runnerUp.shared === best.shared) return undefined;
	return best.label;
}

/** A rejection that carries the legal labels, so one retry can land on one of them. */
function notAnOptionMessage(wanted: string, options: AskOption[]): string {
	const shown = options.slice(0, 8);
	const listed = shown.length
		? `Options: ${shown.map((option) => `"${option.label}"`).join(", ")}`
		: "This question has no options.";
	const overflow = options.length > shown.length ? ` (+${options.length - shown.length} more)` : "";
	const nearest = closestLabel(wanted, options);
	const hint = nearest ? ` Nearest: "${nearest}".` : "";
	return `The call names "${wanted}", which is not an option. ${listed}${overflow}.${hint} The pick stays on the list: name one of those exactly, or null when nothing wins.`;
}

/**
 * Normalize and validate one question's call. A single-select decision question
 * must carry one; legacy posted records without a call are still readable.
 */
export function normalizeCall(
	call: QuestionCall | undefined,
	options: AskOption[],
	mode: AskUserQuestionMode,
	required: boolean,
): QuestionCall | undefined {
	if (!call) {
		if (required && mode === "single-select") {
			throw new Error("A decision question needs a call: name the option you would pick, why it wins now, what it buys later, and the bet (reversible, confidence, what would flip it). If nothing wins, call none and give the cheap test.");
		}
		return undefined;
	}
	if (mode === "text") throw new Error("A written-answer question cannot carry a call; state your assumption in details instead.");
	const why = call.why?.trim();
	if (!why) throw new Error("A call needs a why: the mechanism that makes it win now.");
	if (![...CONFIDENCE].includes(call.confidence)) throw new Error("A call's confidence must be low, medium or high.");
	if (typeof call.reversible !== "boolean") throw new Error("A call must say whether reversible is true or false.");
	const canonical = (label: string): string => {
		const wanted = label.trim();
		const exact = options.find((option) => option.label === wanted);
		if (exact) return exact.label;
		const folded = options.filter((option) => option.label.toLowerCase() === wanted.toLowerCase());
		if (folded.length === 1) return folded[0].label;
		throw new Error(notAnOptionMessage(wanted, options));
	};
	if (call.option === null) {
		const test = call.test?.trim();
		if (!test) throw new Error("A call of none needs the cheap test that would settle it.");
		return { option: null, why, reversible: call.reversible, confidence: call.confidence, test };
	}
	const buys = call.buys?.trim();
	const revisit = call.revisit?.trim();
	if (!buys) throw new Error("A call needs buys: what it makes possible later.");
	if (!revisit) throw new Error("A call needs revisit: the trigger that would flip it.");
	if (Array.isArray(call.option)) {
		if (mode === "single-select") throw new Error("A single-select call names one option, not a list.");
		if (!call.option.length) throw new Error("A multiple-choice call needs at least one option.");
		return { option: call.option.map(canonical), why, buys, reversible: call.reversible, confidence: call.confidence, revisit };
	}
	return { option: canonical(call.option), why, buys, reversible: call.reversible, confidence: call.confidence, revisit };
}

const CONFIDENCE: readonly CallConfidence[] = ["low", "medium", "high"];

/** Indexes of the options a call names; empty for a null call. */
export function callOptionIndexes(call: QuestionCall | undefined, options: AskOption[]): number[] {
	if (!call || call.option === null) return [];
	const labels = Array.isArray(call.option) ? call.option : [call.option];
	return labels.map((label) => options.findIndex((option) => option.label === label)).filter((index) => index >= 0);
}

/** One line for the model-facing result and the transcript record. */
export function formatCall(call: QuestionCall): string {
	const bet = `${call.reversible ? "reversible" : "one-way"} · ${call.confidence} confidence`;
	if (call.option === null) return `none because ${call.why}; test: ${call.test}; ${bet}`;
	const picked = Array.isArray(call.option) ? call.option.join(" + ") : call.option;
	return `${picked} — why: ${call.why}; buys: ${call.buys}; ${bet}; revisit: ${call.revisit}`;
}

export function getOtherLabel(options: AskOption[]): string {
	const label = "Something else…";
	return options.some((option) => option.label.toLowerCase() === label.toLowerCase())
		? `${label} (custom)`
		: label;
}

export function formatAnswerForModel(answer: AskAnswer): string {
	switch (answer.type) {
		case "text":
			return answer.label;
		case "other":
			return `Custom answer: ${answer.label}`;
		case "option":
			return `${answer.index}. ${answer.label}`;
	}
}

export function answerSortRank(answer: AskAnswer): number {
	switch (answer.type) {
		case "option":
			return answer.index;
		case "other":
			return Number.MAX_SAFE_INTEGER - 2;
		case "text":
			return Number.MAX_SAFE_INTEGER;
	}
}

export function sortAnswers(answers: AskAnswer[]): AskAnswer[] {
	return [...answers].sort((a, b) => answerSortRank(a) - answerSortRank(b));
}

export function buildStructuredResult(
	status: AskUserQuestionStatus,
	question: string,
	mode: AskUserQuestionMode,
	answers: AskAnswer[],
	context?: string,
	message?: string,
	note?: string,
) {
	return {
		status,
		question,
		context,
		mode,
		answers,
		note,
		message,
	} as AskUserQuestionResultDetails;
}

export function skippedResult(question: string, mode: AskUserQuestionMode, context?: string) {
	const message = "User skipped this question. The answer remains unknown, not agreement or consent. Continue only within already authorized scope; do not cross an unresolved approval boundary or treat this as a cancellation.";
	return {
		content: [{ type: "text" as const, text: message }],
		details: buildStructuredResult("skipped", question, mode, [], context, message),
	};
}

export function cancelledResult(question: string, mode: AskUserQuestionMode, context?: string) {
	const message = "User cancelled the question";
	return {
		content: [{ type: "text" as const, text: message }],
		details: buildStructuredResult("cancelled", question, mode, [], context, message),
	};
}

export function unavailableResult(question: string, mode: AskUserQuestionMode, message: string, context?: string) {
	return {
		content: [{ type: "text" as const, text: message }],
		details: buildStructuredResult("unavailable", question, mode, [], context, message),
	};
}

export function batchCancelledResult(questions: QuestionDef[]) {
	const message = "Questions cancelled.";
	return {
		content: [{ type: "text" as const, text: message }],
		details: { status: "cancelled" as const, questions, answers: [], message } as BatchQuestionResultDetails,
	};
}

export function batchUnavailableResult(questions: QuestionDef[]) {
	const message = "consult requires interactive TUI mode";
	return {
		content: [{ type: "text" as const, text: message }],
		details: { status: "unavailable" as const, questions, answers: [] } as BatchQuestionResultDetails,
	};
}

export function buildBatchResult(questions: QuestionDef[], answers: TabAnswer[]) {
	const isAnswered = (entry: TabAnswer | undefined) => {
		if (typeof entry?.answer === "string") return entry.answer.trim().length > 0;
		return entry?.answer !== null && entry?.answer !== undefined && (!Array.isArray(entry.answer) || entry.answer.length > 0);
	};
	const skippedQuestionIndexes = questions
		.map((_question, index) => index)
		.filter((index) => answers.find((answer) => answer.questionIndex === index)?.skipped === true);
	const answeredCount = answers.filter(isAnswered).length;
	const unansweredCount = questions.length - answeredCount - skippedQuestionIndexes.length;
	const lines = unansweredCount > 0
		? [`User submitted ${answeredCount} ${answeredCount === 1 ? "answer" : "answers"}; ${skippedQuestionIndexes.length} explicitly skipped; ${unansweredCount} unanswered.`]
		: skippedQuestionIndexes.length > 0
			? [`User submitted ${answeredCount} ${answeredCount === 1 ? "answer" : "answers"} and skipped ${skippedQuestionIndexes.length} ${skippedQuestionIndexes.length === 1 ? "question" : "questions"}.`]
			: [`User answered all ${questions.length} questions.`];

	questions.forEach((question, questionIndex) => {
		const tabAnswer = answers.find((answer) => answer.questionIndex === questionIndex);
		let answerText = tabAnswer?.skipped ? "(skipped by user)" : "(not answered)";
		if (typeof tabAnswer?.answer === "string" && tabAnswer.answer.trim()) {
			answerText = tabAnswer.answer.trim();
		} else if (Array.isArray(tabAnswer?.answer) && tabAnswer.answer.length > 0) {
			answerText = tabAnswer.answer.map(formatAnswerForModel).join(", ");
		} else if (tabAnswer?.answer && typeof tabAnswer.answer !== "string" && !Array.isArray(tabAnswer.answer)) {
			answerText = formatAnswerForModel(tabAnswer.answer);
		}

		lines.push(`Q${questionIndex + 1}: ${question.question}`);
		lines.push(`Answer: ${answerText}`);
		if (tabAnswer?.note?.trim()) lines.push(`Note: ${tabAnswer.note.trim()}`);
	});

	return {
		content: [{ type: "text" as const, text: lines.join("\n") }],
		details: {
			status: "answered" as const,
			questions,
			answers,
			...(skippedQuestionIndexes.length > 0 ? { skippedQuestionIndexes } : {}),
		} as BatchQuestionResultDetails,
	};
}

export function buildRegenerateResult(questions: QuestionDef[], answers: TabAnswer[]) {
	const answered = answers.filter((entry): entry is TabAnswer & { answer: Exclude<TabAnswer["answer"], null> } => {
		if (typeof entry.answer === "string") return entry.answer.trim().length > 0;
		return entry.answer !== null && (!Array.isArray(entry.answer) || entry.answer.length > 0);
	});
	const answeredIndexes = new Set(answered.map((entry) => entry.questionIndex));
	const unansweredQuestions = questions.filter((_question, index) => !answeredIndexes.has(index));
	const unansweredNotes = answers
		.filter((entry) => !answeredIndexes.has(entry.questionIndex) && entry.note?.trim())
		.map((entry) => ({ questionIndex: entry.questionIndex, note: entry.note!.trim() }));
	const unansweredNoteByIndex = new Map(unansweredNotes.map((entry) => [entry.questionIndex, entry.note]));
	const lines = [
		"Reassess the unanswered questions using the user's answers and notes as new understanding.",
		"Reconsider each unanswered question: drop it if resolved or no longer consequential. Do not repeat resolved questions. Ask only essential revised questions; if none remain, explain why and proceed with the work.",
	];
	for (const entry of answered) {
		const question = questions[entry.questionIndex];
		const values = typeof entry.answer === "string"
			? entry.answer.trim()
			: (Array.isArray(entry.answer) ? entry.answer : [entry.answer]).map(formatAnswerForModel).join(", ");
		lines.push(`Q${entry.questionIndex + 1}: ${question.question}`, `Answer: ${values}`);
		if (entry.note?.trim()) lines.push(`Note: ${entry.note.trim()}`);
	}
	questions.forEach((question, questionIndex) => {
		if (answeredIndexes.has(questionIndex)) return;
		const semantics = question.mode === "multi-select"
			? "multi-select (choose one or more choices)"
			: question.mode === "single-select"
				? "single-select (choose one choice)"
				: "text (free-text answer)";
		lines.push(`Unanswered Q${questionIndex + 1}: ${question.question}`);
		if (question.details) lines.push(`Details: ${question.details}`);
		lines.push(`Answer mode: ${semantics}`);
		if (question.options?.length) {
			lines.push(...describeQuestionChoices(question));
		}
		const note = unansweredNoteByIndex.get(questionIndex);
		if (note) lines.push(`Note: ${note}`);
	});
	return {
		content: [{ type: "text" as const, text: lines.join("\n") }],
		details: {
			status: "regenerate" as const,
			questions,
			answers: answered,
			unansweredQuestions,
			unansweredNotes,
			message: lines.slice(0, 2).join(" "),
		} as BatchQuestionResultDetails,
	};
}

export function buildClarificationResult(
	question: string,
	context: string | undefined,
	mode: AskUserQuestionMode,
	options: AskOption[],
	clarification: string,
) {
	const semantics = mode === "text" ? "text (free-text answer)" : mode === "multi-select" ? "multi-select (choose one or more choices)" : "single-select (choose one choice)";
	const lines = [
		`The user paused this question to ask: ${clarification}`,
		"Answer the clarification in normal assistant text. Reconsider whether the original question is still consequential; re-ask it only if needed, otherwise explain why it is no longer needed and proceed.",
		`Original question: ${question}`,
	];
	if (context) lines.push(`Details: ${context}`);
	lines.push(`Answer mode: ${semantics}`);
	if (options.length) lines.push(...describeQuestionChoices({ question, details: context, mode, options }));
	return {
		content: [{ type: "text" as const, text: lines.join("\n") }],
		details: { ...buildStructuredResult("clarification_requested", question, mode, [], context, lines[1]), clarification, options },
	};
}

export function buildBatchClarificationResult(questions: QuestionDef[], answers: TabAnswer[], activeQuestionIndex: number, clarification: string) {
	const activeDraft = answers.find((entry) => entry.questionIndex === activeQuestionIndex);
	const unresolvedAnswers = answers.map((entry) => entry.questionIndex === activeQuestionIndex
		? { ...entry, answer: null }
		: entry);
	const base = buildRegenerateResult(questions, unresolvedAnswers);
	const lines = [
		`The user paused the batch to ask: ${clarification}`,
		"Answer the clarification in normal assistant text, then reconsider the unanswered questions. Re-ask only the essential revised questions; if none remain, explain why and proceed.",
		"Do not repeat resolved questions. Committed answers and notes are resolved context.",
		`Current unresolved question: Q${activeQuestionIndex + 1}: ${questions[activeQuestionIndex]?.question ?? "(unknown)"}`,
	];
	const activeDraftAnswer = activeDraft?.answer;
	if (typeof activeDraftAnswer === "string") {
		if (activeDraftAnswer.trim()) lines.push(`Current draft: ${activeDraftAnswer.trim()}`);
	} else if (Array.isArray(activeDraftAnswer)) {
		if (activeDraftAnswer.length > 0) lines.push(`Current draft: ${activeDraftAnswer.map(formatAnswerForModel).join(", ")}`);
	} else if (activeDraftAnswer) {
		lines.push(`Current draft: ${formatAnswerForModel(activeDraftAnswer)}`);
	}
	lines.push(base.content[0].text);
	return {
		content: [{ type: "text" as const, text: lines.join("\n") }],
		details: {
			...base.details,
			status: "clarification_requested" as const,
			clarification,
			activeQuestionIndex,
			activeDraft,
			message: lines.slice(0, 3).join(" "),
		},
	};
}

/** One option as the model sees it when reworking or explaining a question. */
export function describeOption(option: AskOption): string {
	const value = option.value !== option.label ? ` [value: ${option.value}]` : "";
	const description = option.description ? ` — ${option.description}` : "";
	const tradeoff = option.tradeoff
		? `; tradeoff: ${option.tradeoff}`
		: option.suggestion
			? `; why: ${option.suggestion.basis}${option.suggestion.caveat ? `; caveat: ${option.suggestion.caveat}` : ""}`
			: "";
	return `- ${option.label}${value}${description}${tradeoff}`;
}

/** The call and choices, for a question the model must rework or explain. */
export function describeQuestionChoices(question: QuestionDef): string[] {
	if (!question.options.length) return [];
	return [
		...(question.call ? [`Call: ${formatCall(question.call)}`] : []),
		"Choices:",
		...question.options.map(describeOption),
	];
}

export function answerSelectionKey(answer: AskAnswer): string | undefined {
	if (answer.type === "option") return `option:${answer.index - 1}`;
	if (answer.type === "other") return "other";
	return undefined;
}

export function buildResult(
	question: string,
	context: string | undefined,
	mode: AskUserQuestionMode,
	answers: AskAnswer[],
	note = "",
) {
	let text: string;
	if (mode === "text") {
		const answer = answers[0];
		text = answer.label.trim().length > 0 ? `User answered: ${answer.label}` : "User submitted an empty response";
	} else if (mode === "single-select") {
		text = `User selected: ${formatAnswerForModel(answers[0])}`;
	} else {
		text = `User selected:\n${answers.map((answer) => `- ${formatAnswerForModel(answer)}`).join("\n")}`;
	}

	const trimmedNote = note.trim();
	if (trimmedNote) text += `\nNote: ${trimmedNote}`;

	return {
		content: [{ type: "text" as const, text }],
		details: buildStructuredResult("answered", question, mode, answers, context, undefined, trimmedNote || undefined),
	};
}
