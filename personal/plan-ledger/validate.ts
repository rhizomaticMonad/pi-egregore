/**
 * Proposal validation for the plan ledger.
 *
 * `validatePlan` is what `plan_propose` runs before it will open the review
 * screen. The bar is omp's: another engineer, or a fresh agent, must be able to
 * execute the file top-to-bottom with zero design decisions.
 */

import { deriveState, parseDoc, type ParsedDoc } from "./ledger.ts";

export type IssueLevel = "error" | "warning";

export interface ValidationIssue {
	code: string;
	level: IssueLevel;
	message: string;
}

export interface ValidationResult {
	ok: boolean;
	issues: ValidationIssue[];
	parsed: ParsedDoc;
}

export interface ValidateOptions {
	/** Reject `unverified` markers anywhere above the ledger (default true). */
	blockUnverified?: boolean;
	/** Minimum characters for the Goal section (default 20). */
	minGoalChars?: number;
	/** Require at least one `Done when` item (default true). */
	requireDoneWhen?: boolean;
	/** Require every step's `Files` cell to name something (default false). */
	requireFiles?: boolean;
}

export function validatePlan(md: string, options: ValidateOptions = {}): ValidationResult {
	const parsed = parseDoc(md);
	const issues: ValidationIssue[] = [];
	const err = (code: string, message: string): void => {
		issues.push({ code, level: "error", message });
	};
	const warn = (code: string, message: string): void => {
		issues.push({ code, level: "warning", message });
	};

	if (!parsed.title.trim()) err("title", "The document has no `# Title` heading.");
	if (!/^[a-z0-9][a-z0-9-]*$/.test(parsed.meta.slug)) {
		err("slug", `Plan slug "${parsed.meta.slug || "(empty)"}" must be lowercase letters, numbers, and hyphens.`);
	}
	if (!["draft", "approved", "executing", "done", "abandoned"].includes(parsed.meta.status)) {
		err("status", `Unknown plan status "${parsed.meta.status}".`);
	}

	if (parsed.goal.trim().length < (options.minGoalChars ?? 20)) {
		err("goal", "Goal must state the ask, why, and the intended end state (at least a sentence or two).");
	}
	if ((options.requireDoneWhen ?? true) && parsed.doneWhen.length === 0) {
		err("done-when", "Add at least one observable `Done when` check.");
	}

	if (parsed.steps.length === 0) {
		err("steps", "The plan needs at least one step in the `## Steps` table.");
	}
	const seen = new Set<string>();
	for (const step of parsed.steps) {
		if (seen.has(step.id)) err("step-dup", `Duplicate step id ${step.id}.`);
		seen.add(step.id);
		if (!step.title.trim()) err("step-title", `${step.id} has no title.`);
		if (!step.verify.trim() || step.verify.trim() === "—") {
			err("step-verify", `${step.id} has no verification command or check. Every step needs a way to prove it landed.`);
		}
		if ((options.requireFiles ?? false) && (!step.files.trim() || step.files.trim() === "—")) {
			err("step-files", `${step.id} does not name the files it touches.`);
		}
	}

	// Unresolved questions: a Q entry is resolved when a later A (or N) entry references it.
	const resolved = new Set<string>();
	const open: string[] = [];
	for (const entry of parsed.entries) {
		if (entry.kind === "Q") {
			if (entry.verb === "resolved" || entry.verb === "answered") continue;
			open.push(entry.id);
		}
		if (entry.kind === "A" || entry.kind === "N") {
			for (const ref of entry.refs) resolved.add(ref);
		}
	}
	for (const id of open) {
		if (!resolved.has(id)) {
			err("open-question", `${id} is still open. Answer it with a plan_append of kind "assumption" and refs ["${id}"], or drop it.`);
		}
	}

	if (options.blockUnverified ?? true) {
		const header = parsed.header.toLowerCase();
		if (header.includes("unverified")) {
			err("unverified", "The plan still contains `unverified` markers above the ledger. Confirm or remove them before proposing.");
		}
	}

	const state = deriveState(md);
	if (state.counts.done > 0 && parsed.meta.status === "draft") {
		err("premature-done", "Steps are marked done in a draft plan. Propose the plan before executing it.");
	}

	if (!parsed.meta.planModel) {
		warn("no-plan-model", "No plan model recorded; the session model will be used.");
	}

	return { ok: issues.every((i) => i.level !== "error"), issues, parsed };
}

/** Human-readable report for the tool result / command output. */
export function formatValidation(result: ValidationResult): string {
	if (result.issues.length === 0) return "Plan validation passed.";
	const lines = result.issues.map((i) => `${i.level === "error" ? "✗" : "!"} [${i.code}] ${i.message}`);
	const errors = result.issues.filter((i) => i.level === "error").length;
	return `${errors === 0 ? "Plan has warnings" : `Plan has ${errors} error${errors === 1 ? "" : "s"}`}:\n${lines.join("\n")}`;
}

/**
 * Drop repeated `unverified` markers once a finding entry confirms the subject.
 * Cheap heuristic: a marker like "unverified — auth.ts:12" is cleared when any
 * ledger entry body contains the same path:line token. Returns the doc unchanged
 * when nothing can be cleared.
 */
export function clearConfirmedUnverified(md: string): string {
	const parsed = parseDoc(md);
	const ledgerText = parsed.entries.map((e) => e.body).join("\n");
	const markers = [...parsed.header.matchAll(/unverified\s*[—:-]\s*([^\s`,;)]+)/gi)];
	if (markers.length === 0) return md;
	let header = parsed.header;
	for (const match of markers) {
		const token = match[1].replace(/[.,;]+$/, "");
		if (token.length > 3 && ledgerText.includes(token)) {
			header = header.replace(match[0], `confirmed (${token})`);
		}
	}
	if (header === parsed.header) return md;
	return header + md.slice(parsed.header.length);
}
