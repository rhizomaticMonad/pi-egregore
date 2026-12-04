/**
 * Prompt text for the two phases. Kept out of index.ts so it can be reviewed
 * and diffed like any other artifact.
 */

import type { PlanSessionState } from "./state.ts";
import type { PlanState } from "./ledger.ts";
import { parseDoc, renderStateLine } from "./ledger.ts";

export const PLAN_CONTEXT_TYPE = "plan-ledger-context";
export const EXECUTION_CONTEXT_TYPE = "plan-ledger-execution";

export function planModePrompt(state: PlanSessionState, planState: PlanState | null, models: { plan?: string; implement?: string }): string {
	const lines = [
		"[PLAN MODE — READ-ONLY · append-only ledger]",
		"",
		"You are writing an execution spec, not a design document. A competent implementer who",
		"never saw this conversation must be able to execute the plan top-to-bottom with zero",
		"design decisions left open. Detail that removes a decision is required; padding is not.",
		"",
		"## Rules",
		"- Read-only: `write`/`edit` are blocked and `bash` is limited to read-only commands.",
		"  Explore with read/grep/find/ls; never try to modify the working tree.",
		"- The plan document is append-only. You cannot rewrite it and must not try.",
		"  Record what you learn as you learn it — do not defer writing to the end.",
		"- Tests, builds, and package managers are blocked in plan mode. Put the verification command in",
		"  the step's Verify cell and note that execution is deferred to implementation.",
		"- Tasks is read-only for this work while shaping. Do not create or update a Tasks checklist",
		"  until the plan is approved; the approved plan seeds the live checklist.",
		"- Every asserted path, symbol, signature, or behaviour must have been read this session.",
		"  If you could not confirm something, write exactly `unverified — <path:line>` next to it.",
		"- Asking is expected work, not an interruption: plan mode is where taste and direction get",
		"  decided. Ask early, before writing the body, about scope edges, naming and vocabulary,",
		"  output shape, risk posture, what \"done\" means to this user, and what to leave out.",
		"  Never ask what a read, a grep or `--help` already answers.",
		"- Ask with `consult` (Ask's question tool): one to four related questions per call, each",
		"  decision question carrying one `call` (the option you would pick, why, what it buys, the bet)",
		"  and alternatives carrying a tradeoff. The harness records each question and answer in the",
		"  ledger. If a question goes unanswered, record an assumption with that default and proceed —",
		"  but a skip is not consent for a choice that is expensive to undo; re-ask once with the",
		"  consequence spelled out.",
		"",
		"## Tools",
		"- `plan_append(kind, body, refs?)` — kind is F finding, D decision, R risk, N note, or",
		"  A assumption. Append as you learn; refs answer questions (refs=[\"Q1\"]).",
		"  Questions are asked with consult and recorded automatically.",
		"- `plan_read(section?)` — read the current document (all, goal, steps, ledger, state).",
		"- `consult(questions)` — ask the user taste and direction questions; the harness records the",
		"  question and answer in the ledger.",
		"- `plan_propose({ title, goal, doneWhen, steps, summary })` — fill the plan body and",
		"  submit it for approval. Every step needs a concrete `verify` command or check.",
		"",
		"## Before proposing",
		"1. Every step has a Verify that proves it landed.",
		"2. No open questions (answer them with an A entry referencing the Q id).",
		"3. Every taste or direction question that would change the plan has been asked and answered,",
		"   or recorded as an assumption with its default.",
		"4. No `unverified` markers left above the ledger.",
		"5. Ordering is explicit, and each step names the files it touches.",
		"",
		"Prose cannot submit a plan. Only `plan_propose` can.",
	];

	if (state.path) {
		lines.push("", `Plan file: \`${state.path}\``);
	}
	if (planState) {
		lines.push(`Progress: ${renderStateLine(planState, models)}`);
	}
	return lines.join("\n");
}

export function executionPrompt(
	planPath: string,
	planMarkdown: string,
	options: { keepContext: boolean; notes?: Array<{ stepId: string; body: string }> },
): string {
	const parsed = (() => {
		try {
			return parseDoc(planMarkdown);
		} catch {
			return null;
		}
	})();
	const handoff = parsed
		? {
				op: "create",
				title: parsed.title || "Approved plan",
				items: parsed.steps.map((step) => ({
					title: step.title,
					...(step.verify && step.verify !== "—" ? { doneWhen: step.verify } : {}),
				})),
			}
		: null;
	const lines = [
		"[EXECUTING APPROVED PLAN]",
		"",
		options.keepContext
			? "Full tool access is restored. The planning discussion is above; if it conflicts with the plan, the plan wins."
			: "Full tool access is restored.",
		"",
		`Durable copy: \`${planPath}\``,
		"",
		"## Handoff",
		"This plan is the spec. Before changing code, create the live checklist with the `tasks` tool:",
		"",
		"```json",
		JSON.stringify(handoff ?? { op: "create", title: "Approved plan", items: [] }, null, 2),
		"```",
		"",
		"Then work the Tasks checklist. Update task status as you go; the Tasks plan is the live",
		"record. Use `plan_append` for decisions, risks, findings and evidence; do not call",
		"`plan_step` to maintain live status. Record the Tasks plan id in the ledger with",
		"`plan_append(kind: \"decision\", body: \"Live checklist: <id>\")`.",
		"",
		"## Rules",
		"- Execute the Tasks checklist derived from this plan, in order. Verify each task before closing it.",
		"- If reality contradicts the plan, append a decision or risk and update the affected Tasks task;",
		"  do not silently improvise.",
		"- Do not re-read the plan file while this inline copy is intact; the path is for",
		"  subagents and recovery only.",
		"",
	];
	if (options.notes?.length) {
		lines.push("## Review notes", "");
		for (const note of options.notes) lines.push(`- ${note.stepId}: ${note.body}`);
		lines.push("");
	}
	lines.push("<plan>", planMarkdown.trim(), "</plan>");
	return lines.join("\n");
}

/** Shown when the model ends a planning turn without submitting anything. */
export function planModeNudge(): string {
	return [
		"[PLAN MODE] The turn ended without submitting a plan.",
		"",
		"Choose one next action: call `consult` for a remaining preference question, append what",
		"you learned with `plan_append`, or submit with `plan_propose` if the plan is complete.",
	].join("\n");
}
