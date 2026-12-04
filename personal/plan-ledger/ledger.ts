/**
 * Plan ledger document format — pure functions, no pi imports, no session state.
 *
 * A plan document has four regions:
 *   1. `plan:meta`  — harness-written frontmatter (status, models, timestamps)
 *   2. body         — written once at propose time (Goal / Done when / Steps)
 *   3. `plan:state` — derived by the harness from the ledger; never hand-written
 *   4. `## Ledger`  — append-only; the only region the model may extend
 *
 * Invariant: everything before the ledger's last entry stays byte-identical.
 */

import { createHash } from "node:crypto";

export type PlanStatus = "draft" | "approved" | "executing" | "done" | "abandoned";

export type EntryKind =
	| "F" // finding
	| "D" // decision
	| "R" // risk
	| "Q" // question
	| "A" // assumption / answer
	| "N" // note
	| "U" // user edit
	| "T" // step transition
	| "P"; // plan proposed / re-approved

export type StepStatus = "pending" | "active" | "done" | "blocked" | "superseded";

export interface PlanMeta {
	slug: string;
	status: PlanStatus;
	planModel: string;
	implementModel: string;
	created: string;
	approved: string;
}

export interface PlanStep {
	id: string;
	title: string;
	files: string;
	verify: string;
}

export interface LedgerEntry {
	kind: EntryKind;
	/** Full id, e.g. `F3`. */
	id: string;
	/** ISO timestamp as written. */
	at: string;
	/** Who appended it. */
	author: "plan" | "implement" | "user" | "harness";
	/** Short verb: `start`, `done`, `blocked`, `superseded`, `propose`, `refine`, `edit`, … */
	verb: string;
	/** Optional step ids or entry ids this refers to, e.g. `["S3"]` or `["Q1","Q2"]`. */
	refs: string[];
	body: string;
	/** Offset of this entry's heading in the document. */
	start: number;
}

export interface StepState {
	step: PlanStep;
	status: StepStatus;
	evidence: string | null;
	reason: string | null;
	updatedAt: string | null;
	updatedBy: LedgerEntry["author"] | null;
}

export interface PlanState {
	steps: StepState[];
	counts: Record<StepStatus, number>;
	lastEntryId: string | null;
}

export interface ParsedDoc {
	title: string;
	meta: PlanMeta;
	goal: string;
	doneWhen: string[];
	steps: PlanStep[];
	entries: LedgerEntry[];
	stateText: string;
	/** Document text before the ledger section heading. */
	header: string;
	raw: string;
}

const META_OPEN = "<!-- plan:meta";
const META_CLOSE = "-->";
const STATE_OPEN = "<!-- plan:state:begin";
const STATE_CLOSE = "<!-- plan:state:end -->";
const LEDGER_HEADING = "## Ledger";
const APPEND_SENTINEL = "<!-- append-only below this line -->";

const KINDS: readonly EntryKind[] = ["F", "D", "R", "Q", "A", "N", "U", "T", "P"];

export function isEntryKind(value: string): value is EntryKind {
	return (KINDS as readonly string[]).includes(value);
}

const KIND_NAMES: Record<EntryKind, string> = {
	F: "finding",
	D: "decision",
	R: "risk",
	Q: "question",
	A: "assumption",
	N: "note",
	U: "user",
	T: "step",
	P: "proposal",
};

/** `2025-11-30T13:10:00.000Z` -> `2025-11-30T13:10Z` (second precision, no millis). */
export function stamp(iso: string): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) throw new Error(`Invalid timestamp: ${iso}`);
	return d.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/:00Z$/, "Z");
}

export function slugify(title: string, maxLength = 60): string {
	const slug = title
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	if (slug.length <= maxLength) return slug;
	const cut = slug.slice(0, maxLength);
	const boundary = cut.lastIndexOf("-");
	return (boundary > maxLength * 0.5 ? cut.slice(0, boundary) : cut).replace(/-+$/, "");
}

export function hashContent(md: string): string {
	return createHash("sha256").update(md, "utf8").digest("hex");
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export interface CreateDocInput {
	title: string;
	slug?: string;
	goal: string;
	doneWhen: string[];
	steps: Array<{ title: string; files?: string; verify: string }>;
	planModel?: string;
	implementModel?: string;
	now: string;
}

export function createDoc(input: CreateDocInput): string {
	const title = input.title.trim();
	if (!title) throw new Error("Plan title is required.");
	const slug = (input.slug ?? slugify(title)).trim();
	if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
		throw new Error(`Invalid slug "${slug}": use lowercase letters, numbers, and hyphens.`);
	}
	if (input.steps.length === 0) throw new Error("A plan needs at least one step.");
	for (const [i, step] of input.steps.entries()) {
		if (!step.title.trim()) throw new Error(`Step ${i + 1} has no title.`);
		if (!step.verify.trim()) throw new Error(`Step ${i + 1} has no verify command/check.`);
	}

	const weekdays = ""; // unused; keep formatting local
	void weekdays;

	const steps = input.steps.map((s, i) => ({
		id: `S${i + 1}`,
		title: s.title.trim(),
		files: (s.files ?? "—").trim() || "—",
		verify: s.verify.trim(),
	}));

	const meta: PlanMeta = {
		slug,
		status: "draft",
		planModel: input.planModel ?? "",
		implementModel: input.implementModel ?? "",
		created: input.now,
		approved: "",
	};

	const lines = [
		`# ${title}`,
		"",
		renderMeta(meta),
		"",
		"## Goal",
		"",
		input.goal.trim(),
		"",
		"## Done when",
		"",
		...(input.doneWhen.length > 0 ? input.doneWhen.map((d) => `- [ ] ${d.trim()}`) : ["- [ ] (not specified)"]),
		"",
		"## Steps",
		"",
		"| # | Step | Files | Verify |",
		"|---|------|-------|--------|",
		...steps.map(
			(s) => `| ${s.id} | ${oneLine(s.title)} | ${oneLine(s.files)} | ${oneLine(s.verify)} |`,
		),
		"",
		renderState(buildState(steps, [], null)),
		"",
		LEDGER_HEADING,
		"",
		APPEND_SENTINEL,
		"",
	];

	return lines.join("\n");
}

function oneLine(text: string): string {
	return text.replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|");
}

/**
 * A shell document: meta, goal, empty body sections, and a ledger. Created on
 * `/plan` so findings can be appended before the plan is decision-complete;
 * `plan_propose` then fills the body via {@link setBody}.
 */
export interface CreateShellInput {
	title: string;
	slug?: string;
	goal?: string;
	now: string;
	planModel?: string;
	implementModel?: string;
}

export function createShell(input: CreateShellInput): string {
	const title = input.title.trim() || "Untitled plan";
	const slug = (input.slug ?? slugify(title)).trim() || "plan";
	if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
		throw new Error(`Invalid slug "${slug}": use lowercase letters, numbers, and hyphens.`);
	}
	const meta: PlanMeta = {
		slug,
		status: "draft",
		planModel: input.planModel ?? "",
		implementModel: input.implementModel ?? "",
		created: input.now,
		approved: "",
	};
	const lines = [
		`# ${title}`,
		"",
		renderMeta(meta),
		"",
		renderBody({ goal: input.goal ?? "", doneWhen: [], steps: [], placeholder: true }),
		"",
		renderState(buildState([], [], null)),
		"",
		LEDGER_HEADING,
		"",
		APPEND_SENTINEL,
		"",
	];
	return lines.join("\n");
}

export interface PlanBodyInput {
	goal: string;
	doneWhen: string[];
	steps: Array<{ title: string; files?: string; verify: string }>;
	/** Body has not been written yet — render placeholders instead of empty sections. */
	placeholder?: boolean;
}

function renderBody(body: PlanBodyInput): string {
	const steps = body.steps.map((s, i) => ({
		id: `S${i + 1}`,
		title: s.title.trim(),
		files: (s.files ?? "—").trim() || "—",
		verify: s.verify.trim(),
	}));
	const lines = [
		"## Goal",
		"",
		body.goal.trim() || (body.placeholder ? "_To be written by plan_propose._" : ""),
		"",
		"## Done when",
		"",
		...(body.doneWhen.length > 0
			? body.doneWhen.map((d) => `- [ ] ${d.trim()}`)
			: [body.placeholder ? "- [ ] _To be written by plan_propose._" : "- [ ] (not specified)"]),
		"",
		"## Steps",
		"",
		"| # | Step | Files | Verify |",
		"|---|------|-------|--------|",
		...steps.map((s) => `| ${s.id} | ${oneLine(s.title)} | ${oneLine(s.files)} | ${oneLine(s.verify)} |`),
	];
	if (steps.length === 0 && body.placeholder) {
		lines.push("", "> No steps yet. `plan_propose` fills this table.");
	}
	return lines.join("\n");
}

/**
 * Replace the plan body (Goal / Done when / Steps) and optionally the title.
 * This is the harness's only body mutation; `plan_propose` calls it and records
 * a `P` ledger entry so the change is visible in history.
 */
export function setBody(md: string, body: PlanBodyInput, title?: string): string {
	const metaStart = md.indexOf(META_OPEN);
	const metaEnd = md.indexOf(META_CLOSE, metaStart);
	const stateStart = md.indexOf(STATE_OPEN);
	if (metaStart < 0 || metaEnd < 0 || stateStart < 0) {
		throw new Error("Plan document is missing its meta or state block.");
	}
	let head = md.slice(0, metaStart);
	if (title && title.trim()) {
		head = head.replace(/^#\s+.*$/m, `# ${title.trim()}`);
	}
	const metaBlock = md.slice(metaStart, metaEnd + META_CLOSE.length);
	return `${head}${metaBlock}\n\n${renderBody(body)}\n\n${md.slice(stateStart)}`;
}

function renderMeta(meta: PlanMeta): string {
	return [
		META_OPEN,
		`slug: ${meta.slug}`,
		`status: ${meta.status}`,
		`plan-model: ${meta.planModel}`,
		`implement-model: ${meta.implementModel}`,
		`created: ${meta.created}`,
		`approved: ${meta.approved}`,
		META_CLOSE,
	].join("\n");
}

function renderState(state: PlanState): string {
	const { done, total } = progress(state);
	const current = state.steps.find((s) => s.status === "active");
	const blocked = state.steps.filter((s) => s.status === "blocked");
	const marks = state.steps
		.map((s) => `${s.step.id} ${statusMark(s.status)}`)
		.join(" · ");
	const parts = [marks, `${done}/${total} verified`];
	if (current) parts.push(`now: ${current.step.id}`);
	if (blocked.length > 0) parts.push(`blocked: ${blocked.map((s) => s.step.id).join(", ")}`);
	return [`${STATE_OPEN} (derived — do not hand-edit)`, "## State", "", parts.join(" · "), STATE_CLOSE].join("\n");
}

export function statusMark(status: StepStatus): string {
	switch (status) {
		case "pending":
			return "○";
		case "active":
			return "◉";
		case "done":
			return "✓";
		case "blocked":
			return "!";
		case "superseded":
			return "–";
	}
}

/** Steps that still count toward completion. Superseded steps are history, not work. */
export function activeSteps(state: PlanState): StepState[] {
	return state.steps.filter((s) => s.status !== "superseded");
}

/**
 * Honest progress: the denominator excludes superseded steps, so a plan can
 * actually reach 100% after a step is dropped.
 */
export function progress(state: PlanState): { done: number; total: number } {
	const steps = activeSteps(state);
	return { done: steps.filter((s) => s.status === "done").length, total: steps.length };
}

/**
 * Where the plan should be after a step transition.
 *
 * `draft` and `abandoned` are terminal until the user acts; everything else
 * moves `approved → executing → done`. The last non-superseded `done` is what
 * promotes the document to `done`.
 */
export function metaStatusAfter(state: PlanState, current: PlanStatus): PlanStatus {
	if (current === "draft" || current === "abandoned") return current;
	const { done, total } = progress(state);
	if (total > 0 && done === total) return "done";
	const touched = state.steps.some((s) => s.status === "active" || s.status === "done" || s.status === "blocked");
	return touched ? "executing" : current;
}

export interface EntryDrift {
	expected: number;
	actual: number;
}

/**
 * Did the ledger shrink since approval? Entries can only be appended through
 * `plan_append`, so a smaller count means someone edited the file (or restored
 * an older copy) and earlier claims may no longer be backed by the record.
 */
export function detectEntryDrift(md: string, approvedEntries: number | null): EntryDrift | null {
	if (approvedEntries === null || approvedEntries <= 0) return null;
	let actual: number;
	try {
		actual = parseDoc(md).entries.length;
	} catch {
		return null;
	}
	return actual < approvedEntries ? { expected: approvedEntries, actual } : null;
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

export function parseDoc(md: string): ParsedDoc {
	const titleMatch = md.match(/^#\s+(.+)$/m);
	const title = titleMatch?.[1]?.trim() ?? "";

	const metaStart = md.indexOf(META_OPEN);
	const metaEnd = metaStart < 0 ? -1 : md.indexOf(META_CLOSE, metaStart);
	const meta = parseMeta(metaStart >= 0 && metaEnd > metaStart ? md.slice(metaStart + META_OPEN.length, metaEnd) : "");

	const goal = sectionText(md, "## Goal");
	const doneWhen = sectionLines(md, "## Done when")
		.filter((l) => /^[-*]\s+\[[ xX]\]/.test(l.trim()))
		.map((l) => l.trim().replace(/^[-*]\s+\[[ xX]\]\s*/, ""));

	const steps = parseSteps(md);

	const stateBegin = md.indexOf(STATE_OPEN);
	const stateEnd = md.indexOf(STATE_CLOSE);
	const stateText =
		stateBegin >= 0 && stateEnd > stateBegin ? md.slice(stateBegin, stateEnd + STATE_CLOSE.length) : "";

	const ledgerIndex = md.indexOf(`\n${LEDGER_HEADING}`);
	const headerEnd = ledgerIndex >= 0 ? ledgerIndex + 1 : md.length;
	const header = md.slice(0, headerEnd);
	const entries = ledgerIndex >= 0 ? parseEntries(md, ledgerIndex + LEDGER_HEADING.length) : [];

	return { title, meta, goal, doneWhen, steps, entries, stateText, header, raw: md };
}

function parseMeta(block: string): PlanMeta {
	const get = (key: string): string => {
		const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		// `[ \t]*` (not `\s*`) so an empty value does not swallow the next line.
		const m = block.match(new RegExp(`^[ \\t]*${escaped}:[ \\t]*(.*)$`, "m"));
		return (m?.[1] ?? "").trim();
	};
	return {
		slug: get("slug"),
		status: (get("status") as PlanStatus) || "draft",
		planModel: get("plan-model"),
		implementModel: get("implement-model"),
		created: get("created"),
		approved: get("approved"),
	};
}

function sectionText(md: string, heading: string): string {
	const start = md.indexOf(heading);
	if (start < 0) return "";
	const after = md.slice(start + heading.length);
	const next = after.search(/^\s*##\s/m);
	const body = next >= 0 ? after.slice(0, next) : after;
	return body.trim();
}

function sectionLines(md: string, heading: string): string[] {
	const text = sectionText(md, heading);
	return text.length === 0 ? [] : text.split("\n");
}

function parseSteps(md: string): PlanStep[] {
	const text = sectionText(md, "## Steps");
	const steps: PlanStep[] = [];
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed.startsWith("|")) continue;
		const cells = splitRow(trimmed);
		if (cells.length < 4) continue;
		if (!/^S\d+$/.test(cells[0])) continue;
		steps.push({
			id: cells[0],
			title: cells[1].replace(/\\\|/g, "|"),
			files: cells[2].replace(/\\\|/g, "|"),
			verify: cells[3].replace(/\\\|/g, "|"),
		});
	}
	return steps;
}

function splitRow(line: string): string[] {
	const cells: string[] = [];
	let current = "";
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (ch === "\\" && line[i + 1] === "|") {
			current += "\\|";
			i++;
			continue;
		}
		if (ch === "|") {
			cells.push(current.trim());
			current = "";
			continue;
		}
		current += ch;
	}
	cells.push(current.trim());
	// Drop the empty leading/trailing cells produced by the outer pipes.
	while (cells.length > 0 && cells[0] === "") cells.shift();
	while (cells.length > 0 && cells[cells.length - 1] === "") cells.pop();
	return cells;
}

const ENTRY_RE = new RegExp(
	`^###\\s+([${KINDS.join("")}])(\\d+)\\s+·\\s+([^·]+?)\\s+·\\s+(plan|implement|user|harness)\\s+·\\s+([^·\\n]+?)(?:\\s+·\\s+(.+?))?\\s*$`,
	"m",
);

function parseEntries(md: string, from: number): LedgerEntry[] {
	const region = md.slice(from);
	const entries: LedgerEntry[] = [];
	const matches = [...region.matchAll(new RegExp(ENTRY_RE.source, "gm"))];
	for (const [i, m] of matches.entries()) {
		const startInRegion = m.index ?? 0;
		const nextStart = i + 1 < matches.length ? (matches[i + 1].index ?? region.length) : region.length;
		const bodyStart = startInRegion + m[0].length;
		const body = region.slice(bodyStart, nextStart).trim();
		const kind = m[1] as EntryKind;
		entries.push({
			kind,
			id: `${kind}${m[2]}`,
			at: m[3].trim(),
			author: m[4] as LedgerEntry["author"],
			verb: m[5].trim(),
			refs: (m[6] ?? "")
				.split(/[\s,]+/)
				.map((s) => s.trim())
				.filter(Boolean),
			body,
			start: from + startInRegion,
		});
	}
	return entries;
}

// ---------------------------------------------------------------------------
// Append
// ---------------------------------------------------------------------------

export interface AppendInput {
	kind: EntryKind;
	author: LedgerEntry["author"];
	verb: string;
	body?: string;
	refs?: string[];
	now: string;
}

export interface AppendResult {
	doc: string;
	entry: LedgerEntry;
}

/** Append one entry. The prefix of `md` is preserved byte-for-byte. */
export function appendEntry(md: string, input: AppendInput): AppendResult {
	const parsed = parseDoc(md);
	const ledgerAt = md.indexOf(`\n${LEDGER_HEADING}`);
	if (ledgerAt < 0) throw new Error(`Plan document has no "${LEDGER_HEADING}" section.`);

	const nextNumber = nextEntryNumber(parsed.entries, input.kind);
	const id = `${input.kind}${nextNumber}`;
	const verb = sanitizeToken(input.verb) || "note";
	const refs = (input.refs ?? []).map(sanitizeToken).filter(Boolean);

	if ((input.kind === "T" || input.kind === "Q" || input.kind === "A") && refs.length === 0) {
		// T needs a step; Q/A may legitimately stand alone, but A usually answers a Q.
		if (input.kind === "T") throw new Error("A step transition needs a step reference, e.g. refs=[\"S2\"].");
	}

	const heading = [
		`### ${id}`,
		stamp(input.now),
		input.author,
		verb,
		...(refs.length > 0 ? [refs.join(" ")] : []),
	].join(" · ");

	const body = (input.body ?? "").trim();
	const block = [`${heading}`, "", body.length > 0 ? body : "_—_", ""].join("\n");

	const trimmed = md.replace(/\s+$/, "");
	const doc = `${trimmed}\n\n${block}`;

	const entry: LedgerEntry = {
		kind: input.kind,
		id,
		at: stamp(input.now),
		author: input.author,
		verb,
		refs,
		body,
		start: trimmed.length + 2,
	};

	const withState = replaceStateBlock(doc, renderState(deriveStateWith(doc)));
	return { doc: withState, entry };
}

export function sanitizeToken(value: string): string {
	return value
		.trim()
		.replace(/[^A-Za-z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

function nextEntryNumber(entries: LedgerEntry[], kind: EntryKind): number {
	let max = 0;
	for (const e of entries) {
		if (e.kind !== kind) continue;
		const n = Number(e.id.slice(1));
		if (Number.isFinite(n) && n > max) max = n;
	}
	return max + 1;
}

// ---------------------------------------------------------------------------
// Derived state
// ---------------------------------------------------------------------------

export function deriveState(md: string): PlanState {
	return deriveStateWith(md);
}

function deriveStateWith(md: string): PlanState {
	const parsed = parseDoc(md);
	return buildState(parsed.steps, parsed.entries, parsed.entries.at(-1)?.id ?? null);
}

export function buildState(
	steps: PlanStep[],
	entries: LedgerEntry[],
	lastEntryId: string | null,
): PlanState {
	const states = new Map<string, StepState>(
		steps.map((step) => [
			step.id,
			{ step, status: "pending", evidence: null, reason: null, updatedAt: null, updatedBy: null },
		]),
	);

	for (const entry of entries) {
		if (entry.kind !== "T") continue;
		for (const ref of entry.refs) {
			const state = states.get(ref);
			if (!state) continue;
			const status = transitionStatus(entry.verb, state.status);
			if (!status) continue;
			state.status = status;
			state.updatedAt = entry.at;
			state.updatedBy = entry.author;
			if (status === "done") {
				state.evidence = evidenceFrom(entry.body);
				state.reason = null;
			} else if (status === "blocked" || status === "superseded") {
				state.reason = entry.body.trim() || null;
			}
		}
	}

	const counts: Record<StepStatus, number> = {
		pending: 0,
		active: 0,
		done: 0,
		blocked: 0,
		superseded: 0,
	};
	for (const state of states.values()) counts[state.status]++;

	return { steps: [...states.values()], counts, lastEntryId };
}

function transitionStatus(verb: string, current: StepStatus): StepStatus | null {
	switch (verb) {
		case "start":
			return current === "done" ? null : "active";
		case "done":
			return "done";
		case "blocked":
			return "blocked";
		case "superseded":
			return "superseded";
		case "reset":
			return "pending";
		default:
			return null;
	}
}

export function evidenceFrom(body: string): string | null {
	const m = body.match(/\*\*Evidence:\*\*\s*([\s\S]*?)(?:\n\s*\*\*|$)/i);
	if (!m) return null;
	const text = m[1].trim();
	return text.length > 0 ? text : null;
}

// ---------------------------------------------------------------------------
// Meta / state block rewriting (the only in-place mutations)
// ---------------------------------------------------------------------------

export function setMeta(md: string, patch: Partial<PlanMeta>): string {
	const parsed = parseDoc(md);
	const next: PlanMeta = { ...parsed.meta, ...patch };
	const start = md.indexOf(META_OPEN);
	const end = md.indexOf(META_CLOSE, start);
	if (start < 0 || end < 0) throw new Error("Plan document has no plan:meta block.");
	return md.slice(0, start) + renderMeta(next) + md.slice(end + META_CLOSE.length);
}

export function getMeta(md: string): PlanMeta {
	return parseDoc(md).meta;
}

function replaceStateBlock(md: string, stateText: string): string {
	const start = md.indexOf(STATE_OPEN);
	const end = md.indexOf(STATE_CLOSE);
	if (start < 0 || end < 0) return md;
	return md.slice(0, start) + stateText + md.slice(end + STATE_CLOSE.length);
}

/** Refresh the derived `## State` block in place. Returns the doc unchanged if absent. */
export function refreshState(md: string): string {
	return replaceStateBlock(md, renderState(deriveStateWith(md)));
}

// ---------------------------------------------------------------------------
// Rendering helpers
// ---------------------------------------------------------------------------

export function kindName(kind: EntryKind): string {
	return KIND_NAMES[kind];
}

export function renderStateLine(state: PlanState, models?: { plan?: string; implement?: string }): string {
	const { done, total } = progress(state);
	const parts = [state.steps.map((s) => `${s.step.id} ${statusMark(s.status)}`).join(" · "), `${done}/${total} verified`];
	const current = state.steps.find((s) => s.status === "active");
	if (current) parts.push(`now: ${current.step.id}`);
	const blocked = state.steps.filter((s) => s.status === "blocked");
	if (blocked.length > 0) parts.push(`blocked: ${blocked.map((s) => s.step.id).join(", ")}`);
	if (models?.plan) parts.push(`plan ${models.plan}`);
	if (models?.implement) parts.push(`impl ${models.implement}`);
	return parts.join(" · ");
}

/** Render the whole ledger (used by the review screen / inline handoff). */
export function renderLedger(md: string): string {
	const parsed = parseDoc(md);
	if (parsed.entries.length === 0) return "";
	return parsed.entries
		.map((e) => `### ${e.id} · ${e.at} · ${e.author} · ${e.verb}${e.refs.length ? ` · ${e.refs.join(" ")}` : ""}\n\n${e.body || "_—_"}`)
		.join("\n\n");
}
