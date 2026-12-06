import { questionCall, questionResult } from "./ask-user-question/question-history.ts";
import { registerPostedQuestions } from "./ask-user-question/posted.ts";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { askMultiChoice, askSingleChoice, askText, customWithAbort, setFinishSink, waitingQuestions } from "./ask-user-question/standalone-ui.ts";
import { TabbedQuestions, type BatchUIResult } from "./ask-user-question/batch-ui.ts";
import { savedAskAppearance, type Curiosity } from "./ask-user-question/appearance.ts";
import {
	AskQuestionsParams, AskUserQuestionParams, ConsultParams, type AskUserQuestionMode, type QuestionCall, type QuestionDef, type TextAnswer,
	batchCancelledResult, batchUnavailableResult, buildBatchClarificationResult, buildBatchResult, buildClarificationResult, buildRegenerateResult,
	buildResult, cancelledResult, normalizeCall, normalizeOptions, skippedResult, unavailableResult,
} from "./ask-user-question/domain.ts";
import { QUESTION_ATTENTION, isAttentionReply, type AttentionAck, type AttentionUpdate } from "pi-agent-contracts/attention";
import { attentionQuestionFromDef, parseBatchRemote, parseSingleRemote } from "./ask-user-question/remote-answer.ts";

export const CONSULT = "consult";

const DESCRIPTION = "Ask the user one to four questions and wait for their answers. Use it when an answer would change what you do. Every decision question carries one call.";
const SNIPPET = "Ask when the answer would change what you do; arrive with a call";
const GUIDELINES = [
	"Ask when the answer would change what you do: a fork between genuinely different paths, a value only the user holds, taste or naming, or something hard to undo.",
	"Don't ask what you can resolve yourself. Look it up, try the reversible version, or decide and say so; a spec detail you can undo is not a question.",
	"Every decision question carries one call: the option you would pick, why it wins now, what it buys later, and the bet (reversible, confidence, what would flip it). If nothing genuinely wins, call none and give the cheap test that would settle it.",
	"Alternatives get a one-line tradeoff, never their own endorsement. Keep two to four genuinely different choices; merge options that lead to the same next action.",
	"When you plan substantial work, share the plan and ask whether to adjust it. Put up to four related questions in one call; omit options for what only the user can answer in words.",
	"Apply the answer and any note. A skip is not consent. If the user asks back, answer them, then ask again only if it still matters. If the result is regenerate, rework the unanswered questions or explain why none remain.",
];
/** One line per curiosity level, appended to consult's guidelines for each run. */
export const CURIOSITY_GUIDANCE: Record<Curiosity, string> = {
	quiet: "The user prefers few interruptions: ask only when you are blocked or before something hard to undo; otherwise state your assumption and continue.",
	balanced: "",
	curious: "The user likes to be involved: also check in at milestones and whenever you notice a choice they may care about, even when a sensible default exists.",
};

let uiLock = Promise.resolve();
function withUILock<T>(fn: () => Promise<T>): Promise<T> {
	const prev = uiLock;
	let release: () => void;
	uiLock = new Promise<void>((r) => { release = r; });
	return prev.then(fn).finally(() => release!());
}

type RawQuestion = { question: string; label?: string; details?: string; options?: Parameters<typeof normalizeOptions>[0]; call?: QuestionCall; multiSelect?: boolean };

interface PendingConsult {
	id: string;
	sessionId: string;
	questions: QuestionDef[];
	batch: boolean;
	finish: (value: any) => void;
}

const pendingConsult = new Map<string, PendingConsult>();
let lastConsultContext: ExtensionContext | undefined;

function emitUpdate(pi: ExtensionAPI, update: AttentionUpdate): void {
	pi.events?.emit?.(QUESTION_ATTENTION.update, update);
}

function questionDefs(raw: RawQuestion[]): QuestionDef[] {
	return raw.map((q, index) => {
		const optionsProvided = q.options !== undefined;
		const options = normalizeOptions(q.options);
		if (optionsProvided && options.length === 0) throw new Error(`Question ${index + 1} needs at least one non-empty option when options are given.`);
		if (!optionsProvided && q.multiSelect) throw new Error(`Question ${index + 1} cannot use multiSelect without options.`);
		const mode: AskUserQuestionMode = !optionsProvided ? "text" : q.multiSelect ? "multi-select" : "single-select";
		const call = normalizeCall(q.call, options, mode, optionsProvided && !q.multiSelect);
		return { question: q.question, label: q.label?.trim() || undefined, details: q.details?.trim() || undefined, mode, options, call };
	});
}

/** One question: the focused standalone form. Its result keeps the single-question shape. */
async function askOne(pi: ExtensionAPI, q: QuestionDef, signal: AbortSignal | undefined, ctx: ExtensionContext, toolCallId: string) {
	const { question, details: context, mode, options, call } = q;
	if (signal?.aborted) return cancelledResult(question, mode, context);
	if (!ctx.hasUI || ctx.mode !== "tui") return unavailableResult(question, mode, `${CONSULT} requires interactive TUI mode`, context);
	const sessionId = ctx.sessionManager?.getSessionId?.() ?? "";
	lastConsultContext = ctx;
	let announced = false;
	let reason: "answered" | "cancelled" | "stale" = "stale";
	try {
		return await withUILock(async () => {
			if (signal?.aborted) { reason = "cancelled"; return cancelledResult(question, mode, context); }
			if (sessionId) {
				emitUpdate(pi, { version: 1, sessionId, status: "open", id: toolCallId, source: "consult",
					question: attentionQuestionFromDef(q, { id: toolCallId, source: "consult" }) });
				announced = true;
			}
			setFinishSink(finish => {
				pendingConsult.set(toolCallId, { id: toolCallId, sessionId, questions: [q], batch: false, finish });
				reason = "answered";
			});
			const result = mode === "text" ? await askText(ctx, question, context, signal)
				: mode === "single-select" ? await askSingleChoice(ctx, question, context, options, signal, call)
				: await askMultiChoice(ctx, question, context, options, signal, call);
			setFinishSink(undefined);
			if (!result) { reason = "cancelled"; return cancelledResult(question, mode, context); }
			reason = "answered";
			if ("action" in result) return result.action === "skip" ? skippedResult(question, mode, context)
				: result.action === "regenerate"
					? buildRegenerateResult([{ question, details: context, mode, options }], [{ questionIndex: 0, answer: null, note: result.note }])
					: buildClarificationResult(question, context, mode, options, result.clarification);
			if (mode === "text") {
				const answer: TextAnswer = { type: "text", label: result.answer as string, value: result.answer as string };
				return buildResult(question, context, mode, [answer], result.note);
			}
			const answers = (Array.isArray(result.answer) ? result.answer : [result.answer]) as Parameters<typeof buildResult>[3];
			return buildResult(question, context, mode, answers, result.note);
		});
	} finally {
		setFinishSink(undefined);
		pendingConsult.delete(toolCallId);
		if (announced && sessionId) emitUpdate(pi, { version: 1, sessionId, status: "closed", id: toolCallId, source: "consult", reason });
	}
}

/** Several related questions: one sequential form with Review. */
async function askMany(pi: ExtensionAPI, questions: QuestionDef[], signal: AbortSignal | undefined, ctx: ExtensionContext, toolCallId: string) {
	if (signal?.aborted) return batchCancelledResult(questions);
	if (!ctx.hasUI || ctx.mode !== "tui") return batchUnavailableResult(questions);
	const sessionId = ctx.sessionManager?.getSessionId?.() ?? "";
	lastConsultContext = ctx;
	let announced = false;
	let reason: "answered" | "cancelled" | "stale" = "stale";
	try {
		return await withUILock(async () => {
			if (signal?.aborted) { reason = "cancelled"; return batchCancelledResult(questions); }
			if (sessionId) {
				emitUpdate(pi, { version: 1, sessionId, status: "open", id: toolCallId, source: "consult",
					questions: questions.map((q, index) => attentionQuestionFromDef(q, { id: `${toolCallId}:${index + 1}`, source: "consult",
						batch: { index: index + 1, count: questions.length } })) });
				announced = true;
			}
			setFinishSink(finish => {
				pendingConsult.set(toolCallId, { id: toolCallId, sessionId, questions, batch: true, finish });
				reason = "answered";
			});
			const result: BatchUIResult = await customWithAbort<any>(ctx, signal,
				(tui: any, theme: any, kb: any, done: (r: any) => void) => new TabbedQuestions(questions, tui, theme, kb, done, ctx.cwd),
				waitingQuestions(questions.length));
			setFinishSink(undefined);
			if (!result) { reason = "cancelled"; return batchCancelledResult(questions); }
			reason = "answered";
			if (!Array.isArray(result)) {
				if (result.action === "clarification") return buildBatchClarificationResult(questions, result.answers, result.activeQuestionIndex, result.clarification);
				return buildRegenerateResult(questions, result.answers);
			}
			return buildBatchResult(questions, result);
		});
	} finally {
		setFinishSink(undefined);
		pendingConsult.delete(toolCallId);
		if (announced && sessionId) emitUpdate(pi, { version: 1, sessionId, status: "closed", id: toolCallId, source: "consult", reason });
	}
}

export default function consult(pi: ExtensionAPI) {
	registerPostedQuestions(pi, withUILock);
	pi.registerTool({
		name: CONSULT, label: "Consult", renderShell: "self",
		description: DESCRIPTION, promptSnippet: SNIPPET, promptGuidelines: GUIDELINES,
		parameters: ConsultParams,
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const questions = questionDefs(params.questions as RawQuestion[]);
			return questions.length === 1 ? askOne(pi, questions[0], signal, ctx, _toolCallId) : askMany(pi, questions, signal, ctx, _toolCallId);
		},
		renderCall: questionCall,
		renderResult: questionResult,
	});
	// Earlier sessions recorded these tool names. Keep them hidden from the model
	// but registered, so their transcript entries still render as question rows.
	for (const [name, parameters] of [["ask_user_question", AskUserQuestionParams], ["ask_questions", AskQuestionsParams]] as const) {
		pi.registerTool({
			name, label: "Question", renderShell: "self", exposure: "hidden", description: `Replaced by ${CONSULT}.`, parameters,
			async execute(_toolCallId, params: any, signal, _onUpdate, ctx) {
				const questions = questionDefs(params.questions ?? [params]);
				return questions.length === 1 && !params.questions ? askOne(pi, questions[0], signal, ctx, _toolCallId) : askMany(pi, questions, signal, ctx, _toolCallId);
			},
			renderCall: questionCall,
			renderResult: questionResult,
		});
	}
	// A remote transport (text-me) answers the active form. The question surface
	// validates and maps the text; it never trusts the transport to build a UI result.
	pi.events?.on?.(QUESTION_ATTENTION.reply, (value: unknown) => {
		if (!isAttentionReply(value) || value.source !== "consult") return;
		const context = lastConsultContext;
		if (!context || !value.sessionId || value.sessionId !== context.sessionManager?.getSessionId?.()) return;
		const ack = (status: AttentionAck["status"], message?: string) => {
			const payload: AttentionAck = { version: 1, sessionId: value.sessionId, replyId: value.replyId, status, ...(message ? { message } : {}) };
			pi.events?.emit?.(QUESTION_ATTENTION.ack, payload);
		};
		const pending = pendingConsult.get(value.id);
		if (!pending) { ack("rejected", "That question is no longer waiting."); return; }
		if (value.action === "chat" || value.action === "cancel") { pending.finish(null); ack("delivered"); return; }
		if (!pending.batch) {
			const parsed = parseSingleRemote(pending.questions[0]!, value.text ?? "");
			if (parsed.kind === "error") { ack("rejected", parsed.message); return; }
			if (parsed.kind === "skip") { pending.finish({ action: "skip" }); ack("delivered"); return; }
			if (parsed.kind === "clarification") { pending.finish({ action: "clarification", clarification: parsed.text }); ack("delivered"); return; }
			if (parsed.kind === "regenerate") { pending.finish({ action: "regenerate", note: parsed.note ?? "" }); ack("delivered"); return; }
			pending.finish({ answer: parsed.answer, note: parsed.note ?? "" });
			ack("delivered");
			return;
		}
		const parsed = parseBatchRemote(pending.questions, value.lines ?? []);
		if (parsed.kind === "error") { ack("rejected", parsed.message); return; }
		if (parsed.kind === "clarification") {
			pending.finish({ action: "clarification", clarification: parsed.text, answers: parsed.answers, activeQuestionIndex: parsed.index });
			ack("delivered");
			return;
		}
		if (parsed.kind === "regenerate") { pending.finish({ action: "regenerate", answers: parsed.answers }); ack("delivered"); return; }
		pending.finish(parsed.answers);
		ack("delivered");
	});
	pi.on("session_shutdown", () => { pendingConsult.clear(); lastConsultContext = undefined; setFinishSink(undefined); });
	// The user's curiosity setting adds one line to consult's guidance for each run.
	pi.on("before_agent_start", async (event) => {
		const line = CURIOSITY_GUIDANCE[savedAskAppearance().curiosity];
		const options = (event as any).systemPromptOptions;
		if (!line || !options?.toolGuidelines) return;
		const current: string[] = options.toolGuidelines[CONSULT] ?? [];
		if (!current.includes(line)) options.toolGuidelines[CONSULT] = [...current, line];
	});
}
