/**
 * The five plan tools. These are the only way the model touches the ledger:
 * append-only by construction, with status transitions that require evidence.
 */

import * as path from "node:path";
import type { ExtensionAPI, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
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
import { askChoice, type UiHost } from "./panel.ts";
import { toolRenderers, type ToolDetails } from "./render.ts";
import type { PlanRuntime } from "./runtime.ts";

const APPEND_KINDS = {
	finding: "F",
	decision: "D",
	risk: "R",
	question: "Q",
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
			if (section === "goal") {
				return text(`# ${parsed.title}\n\n## Goal\n\n${parsed.goal}\n\n## Done when\n\n${parsed.doneWhen.map((d) => `- ${d}`).join("\n")}`);
			}
			if (section === "steps") {
				const state = deriveState(md);
				return text(
					state.steps
						.map((s) => `${s.step.id} [${s.status}] ${s.step.title}\n  files: ${s.step.files}\n  verify: ${s.step.verify}${s.evidence ? `\n  evidence: ${s.evidence}` : ""}${s.reason ? `\n  reason: ${s.reason}` : ""}`)
						.join("\n\n"),
				);
			}
			if (section === "state") {
				return text(renderStateLine(deriveState(md), runtime.models()));
			}
			if (section === "ledger") {
				const entries = parsed.entries;
				if (entries.length === 0) return text("The ledger is empty.");
				return text(
					entries
						.map((e) => `### ${e.id} · ${e.at} · ${e.author} · ${e.verb}${e.refs.length ? ` · ${e.refs.join(" ")}` : ""}\n\n${e.body || "—"}`)
						.join("\n\n"),
				);
			}
			return text(md);
		},
	});

	pi.registerTool({
		name: "plan_append",
		...toolRenderers("plan_append"),
		defaultActive: false,
		label: "Append to plan",
		description:
			"Append one entry to the plan ledger. Use it as you learn: findings from reading code, decisions with rationale, risks, notes, questions, and assumptions. Never defer writing to the end. The document cannot be edited in place.",
		promptSnippet: "Append a finding, decision, risk, note, question, or assumption to the plan ledger",
		promptGuidelines: [
			"Use plan_append to record what you learn as you learn it — the plan document is append-only.",
			"Use plan_append with kind \"assumption\" and refs [\"Q1\"] to answer an open question without blocking.",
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
			runtime.setState({ ...runtime.state(), slug: finalSlug, status: "draft" });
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

	pi.registerTool({
		name: "plan_ask",
		...toolRenderers("plan_ask"),
		defaultActive: false,
		label: "Ask about the plan",
		description:
			"Ask the user about taste and direction: scope edges, naming, output shape, risk posture, what done means, what to leave out. Records the question in the ledger and, when options are given, opens a picker. Ask early — a plan shaped around a guess costs more than the question.",
		promptSnippet: "Ask about taste and direction (scope, naming, output shape, risk, what done means)",
		promptGuidelines: [
			"Ask about taste and direction early, before writing the plan body. These questions are expected work, not interruptions.",
			"Never ask what a read, a grep or `--help` can answer; if exploration settles it, go find out.",
			"Batch 2–4 related questions; give each 2–4 mutually exclusive options and name the recommended one with the tradeoff it carries.",
			"A skipped question becomes an assumption entry — but re-ask once if the choice is expensive to undo.",
		],
		parameters: Type.Object({
			question: Type.String(),
			options: Type.Optional(Type.Array(Type.String(), { description: "2–4 mutually exclusive options." })),
			recommended: Type.Optional(Type.String({ description: "The option you recommend." })),
			context: Type.Optional(Type.String({ description: "Why this is load-bearing." })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx: ExtensionToolContext) {
			await runtime.ensureDoc();
			const { value: questionEntry } = await runtime.mutateDoc((md) => {
				const appended = appendEntry(md, {
					kind: "Q",
					author: authorOf(runtime),
					verb: "open",
					body: [params.question.trim(), params.context?.trim() ? `\n_${params.context.trim()}_` : ""].filter(Boolean).join("\n"),
					now: runtime.now(),
				});
				return { doc: appended.doc, value: appended.entry };
			});
			const questionId = questionEntry.id;

			if (!params.options?.length) {
				return text(
					`Recorded ${questionId}. No options were given, so no picker opened. ` +
						`Proceed with your recommended default and record it with plan_append(kind: "assumption", refs: ["${questionId}"]).`,
				);
			}
			if (!ctx.hasUI) {
				return text(
					`Recorded ${questionId}. No UI is available to ask. Proceed with your recommended default ` +
						`and record it with plan_append(kind: "assumption", refs: ["${questionId}"]).`,
				);
			}

			const options = params.options.slice(0, 4).map((option) => ({
				label: option,
				marker: option === params.recommended ? ("recommended" as const) : ("none" as const),
			}));
			const choice = await askChoice(ctx as unknown as UiHost, params.question, options, params.context);
			if (!choice) {
				return text(`No answer to ${questionId}. Proceed with your recommended default and record it as an assumption.`);
			}
			const answer = choice;
			await runtime.mutateDoc((md) => {
				const answered = appendEntry(md, {
					kind: "A",
					author: authorOf(runtime),
					verb: "answered",
					refs: [questionId],
					body: answer,
					now: runtime.now(),
				});
				return { doc: answered.doc, value: answered.entry };
			});
			return text(`Answered ${questionId}: ${answer}`, { tool: "plan_ask", ok: true, entryId: questionId, detail: answer });
		},
	});
}
