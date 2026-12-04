/**
 * Prompt text for the two phases. Kept out of index.ts so it can be reviewed
 * and diffed like any other artifact.
 */

import type { PlanSessionState } from "./state.ts";
import type { PlanState } from "./ledger.ts";
import { renderStateLine } from "./ledger.ts";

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
		"- Every asserted path, symbol, signature, or behaviour must have been read this session.",
		"  If you could not confirm something, write exactly `unverified — <path:line>` next to it.",
		"- Asking is expected work, not an interruption: plan mode is where taste and direction get",
		"  decided. Ask early, before writing the body, about scope edges, naming and vocabulary,",
		"  output shape, risk posture, what \"done\" means to this user, and what to leave out.",
		"  Never ask what a read, a grep or `--help` already answers.",
		"- Batch 2–4 related questions in one `plan_ask` call; each carries a recommended option and",
		"  the tradeoff it buys. If a question goes unanswered, record an assumption with that default",
		"  and proceed — but a skip is not consent for a choice that is expensive to undo; re-ask once",
		"  with the consequence spelled out.",
		"",
		"## Tools",
		"- `plan_append(kind, body, refs?)` — kind is F finding, D decision, R risk, Q question,",
		"  N note, A assumption. Append as you learn; refs answer questions (refs=[\"Q1\"]).",
		"- `plan_read(section?)` — read the current document (all, goal, steps, ledger, state).",
		"- `plan_ask(question, options?, recommended?)` — ask the user a preference question.",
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
	const lines = [
		"[EXECUTING APPROVED PLAN]",
		"",
		options.keepContext
			? "Full tool access is restored. The planning discussion is above; if it conflicts with the plan, the plan wins."
			: "Full tool access is restored.",
		"",
		`Durable copy: \`${planPath}\``,
		"",
		"## Rules",
		"- Execute the plan step by step, in order. Verify each step before starting the next.",
		"- Call `plan_step({ id, status: \"start\" })` before a step and `plan_step({ id, status: \"done\", evidence })` after.",
		"  `done` is rejected without evidence: the command you ran and what it printed, or file:line.",
		"- If reality contradicts the plan, do not silently improvise. Call `plan_append` with",
		"  kind \"D\" or \"R\" describing the divergence, then `plan_step({ id, status: \"blocked\" })`,",
		"  and continue with the parts that are still valid.",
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
		"Choose one next action: call `plan_ask` for a remaining preference question, append what",
		"you learned with `plan_append`, or submit with `plan_propose` if the plan is complete.",
	].join("\n");
}
