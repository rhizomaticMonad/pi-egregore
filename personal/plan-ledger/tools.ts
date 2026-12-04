/**
 * The four plan tools. These are the only way the model touches the ledger:
 * append-only by construction, with status transitions that require evidence.
 * Questions are Ask's `consult`, not a second picker; the ledger records what
 * Ask asked and heard.
 */

import * as path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import {
	appendEntry,
	createShell,
	deriveState,
	metaStatusAfter,
	parseDoc,
	refreshState,
	renderStateLine,
	setBody,
	setMeta,
	type EntryKind,
} from "./ledger.ts";
import { formatValidation, validatePlan } from "./validate.ts";
import { planFilePath } from "./state.ts";
import { toolRenderers, type ToolDetails } from "./render.ts";
import type { PlanRuntime } from "./runtime.ts";

const APPEND_KINDS = {
	finding: "F",
	decision: "D",
	risk: "R",
	note: "N",
	assumption: "A",
} as const satisfies Record<string, EntryKind>;

type AppendKind = keyof typeof APPEND_KINDS;

function authorOf(runtime: PlanRuntime): "plan" | "implement" {
	return runtime.state().enabled ? "plan" : "implement";
}

function text(value: string, details?: ToolDetails): {
	content: { type: "text"; text: string }[];
	details: ToolDetails | undefined;
} {
	return { content: [{ type: "text", text: value }], details };
}

export function registerPlanTools(pi: ExtensionAPI, runtime: PlanRuntime): void {
	pi.registerTool({
		name: "plan_read",
		...toolRenderers("plan_read"),
		defaultActive: false,
		label: "Read plan",
		description:
			"Read the active plan document. Use this instead of reading the file from disk — the ledger is the source of truth for decisions, open questions, and step status.",
		promptSnippet: "Read the active plan document (all, goal, steps, ledger, or state)",
		parameters: Type.Object({
			section: Type.Optional(
				StringEnum(["all", "goal", "steps", "ledger", "state"] as const, {
					description: "Which part to return. Default: all.",
				}),
			),
		}),
		async execute(_id, params) {
			const md = await runtime.requireDoc();
			const parsed = parseDoc(md);
			const section = params.section ?? "all";
			const details: ToolDetails = { tool: "plan_read", ok: true, detail: section };
			if (section === "goal") {
				return text(`# ${parsed.title}\n\n## Goal\n\n${parsed.goal}\n\n## Done when\n\n${parsed.doneWhen.map((d) => `- ${d}`).join("\n")}`, details);
			}
			if (section === "steps") {
				const state = deriveState(md);
				return text(
					state.steps
						.map((s) => `${s.step.id} [${s.status}] ${s.step.title}\n  files: ${s.step.files}\n  verify: ${s.step.verify}${s.evidence ? `\n  evidence: ${s.evidence}` : ""}${s.reason ? `\n  reason: ${s.reason}` : ""}`)
						.join("\n\n"),
					details,
				);
			}
			if (section === "state") {
				return text(renderStateLine(deriveState(md), runtime.models()), details);
			}
			if (section === "ledger") {
				const entries = parsed.entries;
				if (entries.length === 0) return text("The ledger is empty.", details);
				return text(
					entries
						.map((e) => `### ${e.id} · ${e.at} · ${e.author} · ${e.verb}${e.refs.length ? ` · ${e.refs.join(" ")}` : ""}\n\n${e.body || "—"}`)
						.join("\n\n"),
					details,
				);
			}
			return text(md, details);
		},
	});

	pi.registerTool({
		name: "plan_append",
		...toolRenderers("plan_append"),
		defaultActive: false,
		label: "Append to plan",
		description:
			"Append one entry to the plan ledger. Use it as you learn: findings from reading code, decisions with rationale, risks, notes, and assumptions. Questions are asked with consult; the harness records them. Never defer writing to the end. The document cannot be edited in place.",
		promptSnippet: "Append a finding, decision, risk, note, or assumption to the plan ledger",
		promptGuidelines: [
			"Use plan_append to record what you learn as you learn it — the plan document is append-only.",
			"Questions are asked with consult, not recorded here. Use plan_append with kind \"assumption\" and refs [\"Q1\"] to resolve an open question without blocking.",
		],
		parameters: Type.Object({
			kind: StringEnum(Object.keys(APPEND_KINDS) as AppendKind[], {
				description: "Entry kind.",
			}),
			body: Type.String({ description: "Markdown body. Be concrete: paths, symbols, commands." }),
			refs: Type.Optional(
				Type.Array(Type.String(), { description: "Entry ids or step ids this refers to, e.g. [\"Q1\"] or [\"S2\"]." }),
			),
			verb: Type.Optional(Type.String({ description: "Short verb, e.g. finding, decision, resolved." })),
		}),
		async execute(_id, params) {
			if (!params.body.trim()) throw new Error("plan_append needs a non-empty body.");
			const kind = APPEND_KINDS[params.kind];
			const entryKind = (kind ?? "N") as EntryKind;
			await runtime.ensureDoc();
			const { value: entry, doc } = await runtime.mutateDoc((md) => {
				const result = appendEntry(md, {
					kind: entryKind,
					author: authorOf(runtime),
					verb: params.verb ?? params.kind,
					body: params.body,
					refs: params.refs,
					now: runtime.now(),
				});
				return { doc: result.doc, value: result.entry };
			});
			const state = deriveState(doc);
			return text(`Appended ${entry.id}.\n\n${renderStateLine(state, runtime.models())}`, {
				tool: "plan_append",
				ok: true,
				entryId: entry.id,
				verb: params.verb ?? params.kind,
				body: params.body.slice(0, 500),
			});
		},
	});

	pi.registerTool({
		name: "plan_step",
		...toolRenderers("plan_step"),
		defaultActive: false,
		label: "Update plan step",
		description:
			"Record a step transition in the ledger. `start` before working, `done` only with evidence (the command and its observed output, or file:line), `blocked` with a reason when reality diverges, `superseded` when the step no longer applies.",
		promptSnippet: "Transition a plan step (start | done | blocked | superseded | reset), with evidence for done",
		promptGuidelines: [
			"Use plan_step before and after each plan step; `done` requires evidence and is rejected without it.",
			"If reality diverges from the plan, use plan_step with status \"blocked\" and a reason rather than improvising silently.",
		],
		parameters: Type.Object({
			id: Type.String({ description: "Step id, e.g. S3." }),
			status: StringEnum(["start", "done", "blocked", "superseded", "reset"] as const, {
				description: "Transition to apply.",
			}),
			evidence: Type.Optional(
				Type.String({ description: "Required for done: the command and what it printed, or file:line." }),
			),
			note: Type.Optional(Type.String({ description: "What happened, or why the step is blocked." })),
		}),
		async execute(_id, params) {
			const { value: entry, doc } = await runtime.mutateDoc((md) => {
				const parsed = parseDoc(md);
				const step = parsed.steps.find((s) => s.id === params.id);
				if (!step) throw new Error(`Unknown step "${params.id}". Steps: ${parsed.steps.map((s) => s.id).join(", ") || "none"}.`);

				if (params.status === "done") {
					if (!params.evidence?.trim()) {
						throw new Error(
							`plan_step(${params.id}, done) needs evidence — the command you ran and what it printed, or file:line. ` +
								`Without it the claim cannot be verified.`,
						);
					}
					if (parsed.meta.status === "draft") {
						throw new Error("This plan is still a draft. Submit it with plan_propose and get approval before executing.");
					}
				}
				if (params.status === "blocked" && !params.note?.trim()) {
					throw new Error("plan_step(status: blocked) needs a note explaining what diverged.");
				}

				const body = [
					params.evidence?.trim() ? `**Evidence:** ${params.evidence.trim()}` : "",
					params.note?.trim() ? `**Note:** ${params.note.trim()}` : "",
				]
					.filter(Boolean)
					.join("\n\n");

				const result = appendEntry(md, {
					kind: "T",
					author: authorOf(runtime),
					verb: params.status,
					refs: [params.id],
					body,
					now: runtime.now(),
				});
				const derived = deriveState(result.doc);
				const nextStatus = metaStatusAfter(derived, parsed.meta.status);
				const doc = nextStatus === parsed.meta.status ? result.doc : setMeta(result.doc, { status: nextStatus });
				return { doc, value: result.entry };
			});
			const planState = deriveState(doc);
			const metaStatus = parseDoc(doc).meta.status;
			const session = runtime.state();
			if (session.status !== metaStatus) {
				runtime.setState({ ...session, status: metaStatus });
				await runtime.save();
			}
			return text(`Recorded ${entry.id}: ${params.id} → ${params.status}.\n\n${renderStateLine(planState, runtime.models())}`, {
				tool: "plan_step",
				ok: params.status !== "blocked",
				entryId: entry.id,
				stepId: params.id,
				verb: params.status,
				evidence: params.evidence?.slice(0, 400),
				reason: params.note?.slice(0, 300),
			});
		},
	});

	pi.registerTool({
		name: "plan_propose",
		...toolRenderers("plan_propose"),
		defaultActive: false,
		label: "Propose plan",
		description:
			"Fill the plan body (Goal, Done when, Steps) and submit it for human review. Only call this when the plan is decision-complete: every step has a verify command, no open questions, no unverified markers. Prose cannot submit a plan.",
		promptSnippet: "Submit the decision-complete plan for approval (fills Goal / Done when / Steps, then opens review)",
		parameters: Type.Object({
			title: Type.String({ description: "Short human title." }),
			goal: Type.String({ description: "2–4 sentences: the literal ask, why, and the intended end state." }),
			doneWhen: Type.Array(Type.String(), { description: "Observable checks that prove the plan is complete." }),
			steps: Type.Array(
				Type.Object({
					title: Type.String(),
					files: Type.Optional(Type.String({ description: "Files this step touches." })),
					verify: Type.String({ description: "Command or check that proves the step landed." }),
				}),
				{ description: "Execution-ordered steps." },
			),
			summary: Type.Optional(Type.String({ description: "One or two lines for the review screen." })),
			slug: Type.Optional(Type.String({ description: "Filename stem. Defaults to the slugified title." })),
		}),
		async execute(_id, params) {
			const state = runtime.state();
			if (!state.path) throw new Error("No active plan document. Enter plan mode with /plan <goal> first.");
			await runtime.ensureDoc();

			const { value: proposedEntry, doc: proposedDoc } = await runtime.mutateDoc((current) => {
				const md = current.trim()
					? current
					: createShell({
							title: params.title,
							slug: params.slug,
							goal: params.goal,
							now: runtime.now(),
							planModel: state.planModel ?? undefined,
							implementModel: state.implementModel ?? undefined,
						});

				const parsed = parseDoc(md);
				let next = setBody(
					md,
					{
						goal: params.goal,
						doneWhen: params.doneWhen,
						steps: params.steps.map((s) => ({ title: s.title, files: s.files, verify: s.verify })),
					},
					params.title,
				);
				if (params.slug && params.slug !== parsed.meta.slug) {
					if (!/^[a-z0-9][a-z0-9-]*$/.test(params.slug)) throw new Error(`Invalid slug "${params.slug}".`);
					next = setMeta(next, { slug: params.slug });
				}
				next = refreshState(next);

				const validation = validatePlan(next);
				if (!validation.ok) {
					throw new Error(`${formatValidation(validation)}\n\nFix these and call plan_propose again.`);
				}

				const proposed = appendEntry(next, {
					kind: "P",
					author: authorOf(runtime),
					verb: "propose",
					body: params.summary?.trim() || `Plan proposed with ${params.steps.length} step(s).`,
					now: runtime.now(),
				});
				return { doc: proposed.doc, value: proposed.entry };
			});

			const finalSlug = parseDoc(proposedDoc).meta.slug;
			const nextPath = planFilePath(path.dirname(state.path), finalSlug);
			if (nextPath !== state.path) {
				// A slug change moves the document; moveTextFile refuses to clobber an existing plan.
				await runtime.moveDoc(nextPath);
			}
			runtime.setState({ ...runtime.state(), title: parseDoc(proposedDoc).title || runtime.state().title, slug: finalSlug, status: "draft" });
			await runtime.save();
			runtime.flagReview();
			runtime.resetNudge();

			const stateLine = renderStateLine(deriveState(proposedDoc), runtime.models());
			return text(
				`Plan submitted (${proposedEntry.id}) with ${params.steps.length} step(s).\n${stateLine}\n\nThe review screen opens when this turn ends; nothing executes until you approve.`,
				{ tool: "plan_propose", ok: true, entryId: proposedEntry.id, detail: `${params.steps.length} steps` },
			);
		},
	});

}

/** Format one Ask answer (option, other, text, or several) for the ledger. */
function consultedAnswer(value: unknown): string {
	if (typeof value === "string") return value.trim();
	if (Array.isArray(value)) return value.map(consultedAnswer).filter(Boolean).join(", ");
	if (value && typeof value === "object") {
		const answer = value as { label?: unknown; value?: unknown };
		const label = typeof answer.label === "string" ? answer.label.trim() : "";
		const raw = typeof answer.value === "string" ? answer.value.trim() : "";
		return label || raw;
	}
	return "";
}

interface ConsultAnswerRow {
	questionIndex?: number;
	answer?: unknown;
	note?: unknown;
	skipped?: unknown;
}

interface ConsultDetails {
	status?: unknown;
	questions?: unknown;
	question?: unknown;
	answers?: unknown;
	note?: unknown;
}

/**
 * Ask owns the question UI. Plan Ledger only records what Ask asked and heard,
 * so the ledger's open-question check sees the same answers the person gave.
 * A skipped or unanswered question stays open; the model records the assumption.
 */
export async function recordConsultResult(runtime: PlanRuntime, input: Record<string, unknown>, details: unknown): Promise<void> {
	const state = runtime.state();
	if (!state.enabled || !state.path) return;
	const raw = Array.isArray(input.questions) ? input.questions : [];
	if (raw.length === 0) return;
	const result = (details ?? {}) as ConsultDetails;
	const normalized = Array.isArray(result.questions) ? result.questions : [];
	const batch = Array.isArray(result.questions);
	const answers = Array.isArray(result.answers) ? (result.answers as ConsultAnswerRow[]) : [];
	const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
	const questions = raw.map((value, index) => {
		const item = (value ?? {}) as Record<string, unknown>;
		const parsed = (normalized[index] ?? {}) as Record<string, unknown>;
		const answer = batch
			? answers.find((row) => row.questionIndex === index)
			: { answer: result.answers, note: result.note, skipped: result.status === "skipped" };
		const optionsRaw = Array.isArray(parsed.options) ? parsed.options : Array.isArray(item.options) ? item.options : [];
		const options = optionsRaw
			.map((option) => (option && typeof option === "object" && typeof (option as { label?: unknown }).label === "string"
				? (option as { label: string }).label.trim()
				: ""))
			.filter(Boolean);
		const callRaw = parsed.call ?? item.call;
		const call = callRaw && typeof callRaw === "object" ? (callRaw as Record<string, unknown>) : undefined;
		const callOption = call?.option;
		const callText = call
			? [
					Array.isArray(callOption) ? callOption.join(", ") : typeof callOption === "string" ? callOption : "none",
					typeof call.why === "string" ? call.why : "",
					typeof call.revisit === "string" ? `revisit: ${call.revisit}` : "",
				]
					.filter(Boolean)
					.join(" · ")
			: "";
		return {
			question: text(parsed.question) || text(item.question),
			details: text(parsed.details) || text(item.details),
			options,
			call: callText,
			answer: consultedAnswer(answer?.answer),
			note: text(answer?.note),
			skipped: answer?.skipped === true,
		};
	});
	await runtime.mutateDoc((md) => {
		let doc = md;
		const ids: string[] = [];
		for (const question of questions) {
			if (!question.question) continue;
			const body = [
				question.question,
				question.details ? `_${question.details}_` : "",
				question.options.length ? `**Options:** ${question.options.join(" · ")}` : "",
				question.call ? `**Call:** ${question.call}` : "",
			]
				.filter(Boolean)
				.join("\n\n")
				.slice(0, 2000);
			const appended = appendEntry(doc, {
				kind: "Q",
				author: "plan",
				verb: "open",
				body,
				now: runtime.now(),
			});
			doc = appended.doc;
			ids.push(appended.entry.id);
		}
		for (const [index, question] of questions.entries()) {
			if (!question.answer || question.skipped || !ids[index]) continue;
			const appended = appendEntry(doc, {
				kind: "A",
				author: "plan",
				verb: "answered",
				refs: [ids[index]],
				body: [question.answer, question.note ? `\n\n**Note:** ${question.note}` : ""].filter(Boolean).join("\n"),
				now: runtime.now(),
			});
			doc = appended.doc;
		}
		return { doc, value: ids };
	});
}
