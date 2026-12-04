/**
 * Integration smoke test: load the real extension through jiti with pi's alias
 * map, drive a full plan → propose → review → approve cycle against a fake pi
 * and a throwaway cwd, and assert the ledger on disk.
 *
 * Run: node test/smoke.mjs
 */

import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const extensionDir = path.resolve(here, "..");
const checkout = path.resolve(here, "..", "..", "..");
const install = path.join(os.homedir(), ".pi", "agent", "install");

function locateHostModules() {
	if (process.env.PI_EGREGORE_HOST_MODULES) return process.env.PI_EGREGORE_HOST_MODULES;
	try {
		const version = readFileSync(path.join(install, "current-version"), "utf8").trim();
		if (version) return path.join(install, "releases", version, "node_modules");
	} catch {
		// No installed release on this machine; use the checkout's locked host.
	}
	return path.join(checkout, "node_modules");
}

const hostModules = locateHostModules();
const PI_ROOT = path.join(hostModules, "@earendil-works", "pi-coding-agent");
const piRequire = createRequire(path.join(PI_ROOT, "package.json"));
const jitiEntry = piRequire.resolve("jiti");
const { createJiti } = await import(pathToFileURL(jitiEntry).href);

// pi's loader gives extensions its own pi-ai surface; fall back to the package
// when this host version does not ship that view.
function importEntry(packageDir) {
	const manifest = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8"));
	const exported = manifest.exports?.["."];
	const entry = typeof exported === "string" ? exported : exported?.import ?? manifest.main ?? "index.js";
	return path.join(packageDir, entry);
}

const piAiView = path.join(PI_ROOT, "dist", "core", "extensions", "pi-ai-extension-view.js");
const piAi = existsSync(piAiView) ? piAiView : importEntry(path.join(hostModules, "@earendil-works", "pi-ai"));

const jiti = createJiti(path.join(extensionDir, "index.ts"), {
	alias: {
		"@earendil-works/pi-coding-agent": path.join(PI_ROOT, "dist", "index.js"),
		"@earendil-works/pi-ai": piAi,
		"@earendil-works/pi-tui": piRequire.resolve("@earendil-works/pi-tui"),
		typebox: piRequire.resolve("typebox"),
	},
});

const failures = [];
function check(condition, message) {
	if (condition) {
		console.log(`ok   ${message}`);
	} else {
		failures.push(message);
		console.log(`FAIL ${message}`);
	}
}

function makeFakePi(entries) {
	const tools = new Map();
	const commands = new Map();
	const flags = new Map();
	const handlers = new Map();
	const sent = [];
	const active = { names: ["read", "bash", "edit", "write", "grep"] };
	const calls = { setModel: [], setThinking: [], notifications: [], events: [] };

	const pi = {
		tools,
		commands,
		flags,
		handlers,
		sent,
		calls,
		active,
		registerTool: (tool) => tools.set(tool.name, tool),
		registerCommand: (name, opts) => commands.set(name, opts),
		registerShortcut: (key, opts) => handlers.set(`shortcut:${key}`, opts.handler),
		registerFlag: (name, opts) => flags.set(name, { ...opts, value: opts.default }),
		getFlag: (name) => flags.get(name)?.value,
		registerMessageRenderer: () => {},
		registerEntryRenderer: () => {},
		registerMarkdownTransformer: () => {},
		on: (event, handler) => {
			if (!handlers.has(event)) handlers.set(event, []);
			handlers.get(event).push(handler);
			return () => {};
		},
		getActiveTools: () => [...active.names],
		getAllTools: () => [...new Set([...active.names, ...tools.keys()])].map((name) => ({ name })),
		setActiveTools: (names) => {
			active.names = [...new Set(names)];
		},
		setModel: async (model) => {
			calls.setModel.push(`${model.provider}/${model.id}`);
			return true;
		},
		setThinkingLevel: (level) => calls.setThinking.push(level),
		getThinkingLevel: () => "medium",
		appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
		sendMessage: (message, options) => sent.push({ message, options }),
		sendUserMessage: (content, options) => sent.push({ user: content, options }),
		getSettings: () => ({}),
		getSessionName: () => undefined,
		setSessionName: (name) => {
			calls.sessionName = name;
		},
		exec: async () => ({ stdout: "", stderr: "", code: 0 }),
		events: { on: () => {}, emit: (name, payload) => calls.events.push({ name, payload }) },
	};

	pi.emit = async (event, payload, ctx) => {
		const list = handlers.get(event) ?? [];
		let result;
		for (const handler of list) {
			const value = await handler(payload ?? { type: event }, ctx);
			if (value !== undefined) result = value;
		}
		return result;
	};

	return pi;
}

function makeCtx({ cwd, entries, ui }) {
	const modelRegistry = {
		find: (provider, id) => (provider === "anthropic" && id === "claude-opus-4-5" ? { provider, id } : undefined),
		getAvailable: () => [
			{ provider: "anthropic", id: "claude-opus-4-5" },
			{ provider: "openai", id: "gpt-6.2-sol" },
		],
	};
	const ctx = {
		ui,
		mode: "tui",
		hasUI: true,
		cwd,
		model: { provider: "openai", id: "gpt-6.2-sol" },
		thinkingLevel: "medium",
		modelRegistry,
		scopedModels: [],
		sessionManager: {
			getBranch: () => entries,
			getEntries: () => entries,
			getSessionFile: () => path.join(cwd, "session.jsonl"),
			getSessionId: () => "smoke-session",
		},
		signal: undefined,
		isIdle: () => true,
		isProjectTrusted: () => true,
		abort: () => {},
		hasPendingMessages: () => false,
		shutdown: () => {},
		getContextUsage: () => ({ tokens: 1000, percent: 1 }),
		compact: (opts) => {
			ctx.compactCalls = ctx.compactCalls ?? [];
			ctx.compactCalls.push(opts);
		},
		getSystemPrompt: () => "",
		getSystemPromptOptions: () => ({}),
		waitForIdle: async () => {},
		newSession: async (opts) => {
			ctx.newSessionCalled = true;
			await opts?.withSession?.(ctx);
			return { cancelled: false };
		},
	};
	return ctx;
}

function makeUi(answers) {
	const queue = [...answers];
	const ui = {
		selects: [],
		editors: [],
		notifies: [],
		statuses: [],
		widgets: [],
		select: async (title, options) => {
			ui.selects.push({ title, options });
			const next = queue.shift();
			if (next === undefined) return options[0];
			return typeof next === "function" ? next(options) : next;
		},
		confirm: async () => true,
		input: async () => undefined,
		notify: (message, type) => ui.notifies.push({ message, type }),
		editor: async (title, prefill) => {
			ui.editors.push({ title, prefill });
			const next = queue.shift();
			return typeof next === "string" ? next : undefined;
		},
		setStatus: (id, text) => {
			ui.statuses.push({ id, text });
		},
		setWidget: (id, widget) => {
			ui.widgets.push({ id, widget });
		},
		setEditorText: (text) => {
			ui.editorText = text;
		},
		getEditorText: () => "",
		setTitle: () => {},
		setWorkingMessage: () => {},
		theme: { fg: (_c, t) => t, bold: (t) => t },
		customComponents: [],
		custom: async (factory, options) => {
			let settled = false;
			let result;
			const component = factory(
				{ terminal: { rows: 40 }, requestRender: () => {} },
				ui.theme,
				{},
				(value) => {
					settled = true;
					result = value;
				},
			);
			ui.customComponents.push({ component, options });
			const keys = queue.shift();
			for (const key of keys === undefined ? ["\x1b"] : keys) {
				component.handleInput?.(key);
				if (settled) break;
			}
			return settled ? result : undefined;
		},
	};
	return ui;
}

// ---------------------------------------------------------------------------

const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "plan-ledger-smoke-"));
process.chdir(cwd);

const entries = [];
const ui = makeUi([["\r"], ["\r"]]);
const ctx = makeCtx({ cwd, entries, ui });
const pi = makeFakePi(entries);

const mod = await jiti.import(path.join(extensionDir, "index.ts"));
const { visibleWidth } = await jiti.import(path.join(extensionDir, "text.ts"));
check(typeof mod.default === "function", "extension exports a default factory");
mod.default(pi);

check(pi.tools.has("plan_append"), "plan_append registered");
check(pi.tools.has("plan_step"), "plan_step registered");
check(pi.tools.has("plan_propose"), "plan_propose registered");
check(pi.commands.has("plan"), "/plan command registered");
check(pi.flags.has("plan"), "--plan flag registered");

// Session start
await pi.emit("session_start", { type: "session_start" }, ctx);
check(true, "session_start handled");

// /plan <goal>
await pi.commands.get("plan").handler("Replace the in-memory job queue with Postgres, preserving the public API.", ctx);
const docs = await fs.readdir(path.join(cwd, ".pi/plans"));
check(docs.length === 1, `plan document created (${docs.join(", ")})`);
const planPath = path.join(cwd, ".pi/plans", docs[0]);
let doc = await fs.readFile(planPath, "utf8");
check(doc.includes("## Ledger"), "document has a ledger section");
check(pi.active.names.includes("read") && !pi.active.names.includes("edit"), "plan mode drops edit from the active tools");
check(pi.sent.some((s) => typeof s.user === "string" && s.user.includes("Postgres")), "goal forwarded to the model");
check(pi.calls.setModel.length === 0, "no plan model configured → no switch");
const lastPlanWidget = [...ui.widgets].reverse().find((entry) => entry.id === "plan-ledger")?.widget;
check(lastPlanWidget === undefined, "starting a plan leaves the live frame off until there are steps");
const startStatus = [...ui.statuses].reverse().find((entry) => entry.id === "plan-ledger")?.text ?? "";
check(!/no document|0\/0/i.test(startStatus), `starting status reads as a sentence, not a placeholder (${startStatus})`);
check(/Replace the in-memory job queue with/.test(startStatus), "starting status names the plan title");

// Read-only guard: bash mutation blocked, read allowed
const bashBlocked = await pi.emit("tool_call", { type: "tool_call", toolName: "bash", input: { command: "rm -rf src" } }, ctx);
check(bashBlocked?.block === true, "plan mode blocks a mutating bash command");
const writeBlocked = await pi.emit("tool_call", { type: "tool_call", toolName: "write", input: { path: planPath } }, ctx);
check(writeBlocked?.block === true, "plan mode blocks direct writes to the plan document");
const readAllowed = await pi.emit("tool_call", { type: "tool_call", toolName: "read", input: { path: planPath } }, ctx);
check(!readAllowed?.block, "plan mode allows read");

// plan_append
const appendTool = pi.tools.get("plan_append");
await appendTool.execute("t1", { kind: "finding", body: "`src/queue.ts:40` owns the in-memory queue." }, undefined, undefined, ctx);
doc = await fs.readFile(planPath, "utf8");
check(doc.includes("### F1"), "plan_append wrote F1");
check(doc.includes("src/queue.ts:40"), "finding body persisted");
check(entries.some((entry) => entry.customType === "plan-ledger" && entry.data?.display === false), "routine writes keep state without transcript noise");

// Ask's consult is the question surface; Plan Ledger records the exchange.
check(!pi.tools.has("plan_ask"), "plan ledger does not register a second question tool");
await pi.emit(
	"tool_result",
	{
		type: "tool_result",
		toolName: "consult",
		toolCallId: "consult-1",
		input: {
			questions: [
				{
					question: "Keep the retry cap configurable?",
					details: "The default is a fixed 5.",
					options: [{ label: "Yes" }, { label: "No" }],
					call: { option: "Yes", why: "The default already works.", reversible: true, confidence: "high", revisit: "if the cap needs tuning" },
				},
			],
		},
		content: [{ type: "text", text: "User answered all 1 questions." }],
		details: {
			status: "answered",
			question: "Keep the retry cap configurable?",
			mode: "text",
			answers: [{ type: "text", label: "Yes", value: "Yes" }],
			note: "Keep the existing default.",
		},
		isError: false,
	},
	ctx,
);
doc = await fs.readFile(planPath, "utf8");
check(doc.includes("### Q1"), "consult recorded Q1 in the ledger");
check(doc.includes("### A1"), "consult recorded the answer as A1");
check(doc.includes('refs: ["Q1"]') || doc.includes("Q1"), "the answer references its question");
check(doc.includes("**Options:** Yes · No"), "the ledger keeps the question options");
check(doc.includes("**Call:** Yes"), "the ledger keeps the recommendation");

// A batch consult records every question and answer, including a note.
await pi.emit(
	"tool_result",
	{
		type: "tool_result",
		toolName: "consult",
		toolCallId: "consult-2",
		input: {
			questions: [
				{ question: "Which store should the default use?", details: "The adapter is shared." },
				{ question: "Should callers migrate in the same change?" },
			],
		},
		content: [{ type: "text", text: "User answered all 2 questions." }],
		details: {
			status: "answered",
			questions: [
				{ question: "Which store should the default use?", details: "The adapter is shared.", mode: "single-select", options: [] },
				{ question: "Should callers migrate in the same change?", mode: "single-select", options: [] },
			],
			answers: [
				{ questionIndex: 0, answer: { type: "option", label: "Postgres", value: "Postgres" }, note: "Use the managed instance." },
				{ questionIndex: 1, answer: { type: "option", label: "Yes", value: "Yes" } },
			],
		},
		isError: false,
	},
	ctx,
);
doc = await fs.readFile(planPath, "utf8");
check(doc.includes("### Q2") && doc.includes("### Q3"), "batch consult recorded both questions");
check(doc.includes("### A2") && doc.includes("### A3"), "batch consult recorded both answers");
check(doc.includes("**Note:** Use the managed instance."), "an answer note reached the ledger");

// plan_propose
const propose = pi.tools.get("plan_propose");
let proposeError = null;
try {
	await propose.execute(
		"t4",
		{
			title: "Postgres job queue",
			goal: "Replace the in-memory job queue with Postgres while preserving the public API.",
			doneWhen: ["queue integration tests pass against Postgres"],
			steps: [
				{ title: "Add the Postgres adapter", files: "src/queue/postgres.ts", verify: "node --test test/queue.test.ts" },
				{ title: "Migrate callers", files: "src/jobs.ts", verify: "node --test test/jobs.test.ts" },
			],
			summary: "Two steps: adapter, then callers.",
		},
		undefined,
		undefined,
		ctx,
	);
} catch (error) {
	proposeError = error;
}
check(!proposeError, `plan_propose succeeded${proposeError ? `: ${proposeError.message}` : ""}`);
doc = await fs.readFile(planPath, "utf8");
check(doc.includes("| S1 | Add the Postgres adapter"), "plan body filled with steps");
check(doc.includes("### P1"), "proposal recorded as P1");

// plan_step(done) still rejected after propose, before approval
let rejected = false;
try {
	await pi.tools.get("plan_step").execute("t3", { id: "S1", status: "done", evidence: "tests pass" }, undefined, undefined, ctx);
} catch (error) {
	rejected = /draft/i.test(error.message);
}
check(rejected, "plan_step(done) rejected while the plan is a draft");

// Approve at agent_end (no fresh session in this context)
await pi.emit("agent_end", { type: "agent_end" }, ctx);
doc = await fs.readFile(planPath, "utf8");
check(ui.customComponents.some((entry) => entry.options?.overlay === true), "review screen opened as a framed panel");
check(/status: approved/.test(doc), "approval recorded in metadata");
check(doc.includes("handoff: here"), "handoff recorded in the ledger");
check(pi.sent.some((s) => s.message?.customType === "plan-ledger-execution"), "execution prompt injected");
check(pi.active.names.includes("edit"), "write tools restored after approval");
const approvedState = entries.filter((entry) => entry.customType === "plan-ledger").at(-1)?.data;
check(approvedState?.tasksHandoff === true, "approval records the Tasks handoff");
check(
	pi.calls.events.some((event) => event.name === "pi-egregore:interaction:v1" && event.payload?.id === "plan-ledger:review"),
	"review announces input ownership",
);

// plan_step after approval, with and without evidence
const stepTool = pi.tools.get("plan_step");
let evidenceRejected = false;
try {
	await stepTool.execute("t5", { id: "S1", status: "done" }, undefined, undefined, ctx);
} catch (error) {
	evidenceRejected = /evidence/i.test(error.message);
}
check(evidenceRejected, "plan_step(done) rejected without evidence");
await stepTool.execute("t6", { id: "S1", status: "done", evidence: "`node --test test/queue.test.ts` → 9 passed" }, undefined, undefined, ctx);
doc = await fs.readFile(planPath, "utf8");
check(doc.includes("S1 ✓"), "derived state marks S1 done");
check(doc.includes("### T1"), "transition recorded in the ledger");
check(/status: executing/.test(doc), "the first transition moves the plan to executing");

await stepTool.execute("t7", { id: "S2", status: "done", evidence: "`node --test test/jobs.test.ts` → 4 passed" }, undefined, undefined, ctx);
doc = await fs.readFile(planPath, "utf8");
check(doc.includes("2/2 verified"), "progress reaches 2/2 when every remaining step is done");
check(/status: done/.test(doc), "the last non-superseded done marks the plan done");

// Resume: state comes back from the session branch
const second = makeFakePi(entries);
second.commands = pi.commands;
second.tools = pi.tools;
mod.default(second);
await second.emit("session_start", { type: "session_start" }, makeCtx({ cwd, entries, ui: makeUi([]) }));
check(second.active.names.includes("plan_append") && second.active.names.includes("plan_read"), "resume keeps the spec tools active");
check(!second.active.names.includes("plan_step"), "live status is handed to Tasks, not plan_step");

// Fresh-session handoff through a command context
const thirdUi = makeUi([["\x1b"], ["h", "h", "\r"]]);
const third = makeFakePi(entries);
mod.default(third);
const thirdCtx = makeCtx({ cwd, entries, ui: thirdUi });
await third.emit("session_start", { type: "session_start" }, thirdCtx);
await third.commands.get("plan").handler("status", thirdCtx);
await third.commands.get("plan").handler("review", thirdCtx);
check(thirdCtx.newSessionCalled === true, "fresh-session handoff called newSession");
check(third.sent.some((s) => typeof s.user === "string" && s.user.includes("EXECUTING APPROVED PLAN")), "fresh session received the plan inline");


// Compact handoff: the execution prompt must be delivered *after* compaction,
// because AgentSession.compact() aborts the run and clears queued messages first.
const compactUi = makeUi([["h", "\r"]]);
const compactPi = makeFakePi(entries);
mod.default(compactPi);
const compactCtx = makeCtx({ cwd, entries, ui: compactUi });
await compactPi.emit("session_start", { type: "session_start" }, compactCtx);
await compactPi.commands.get("plan").handler("review", compactCtx);
check(
	compactPi.sent.every((s) => s.message?.customType !== "plan-ledger-execution"),
	"compact handoff queues nothing before compaction runs",
);
check(compactCtx.compactCalls?.length === 1, "compact handoff started compaction");
compactCtx.compactCalls[0].onComplete({});
check(
	compactPi.sent.some((s) => s.message?.customType === "plan-ledger-execution"),
	"execution prompt delivered from compaction onComplete",
);

// A failed compaction must still execute, not strand the approved plan.
const failUi = makeUi([["h", "\r"]]);
const failPi = makeFakePi(entries);
mod.default(failPi);
const failCtx = makeCtx({ cwd, entries, ui: failUi });
await failPi.emit("session_start", { type: "session_start" }, failCtx);
await failPi.commands.get("plan").handler("review", failCtx);
failCtx.compactCalls[0].onError(new Error("boom"));
check(
	failPi.sent.some((s) => s.message?.customType === "plan-ledger-execution"),
	"failed compaction still delivers the execution prompt",
);

// Approved-but-never-started recovery: session start offers to resume.
const ledger = await jiti.import(path.join(extensionDir, "ledger.ts"));
const resumeCwd = await fs.mkdtemp(path.join(os.tmpdir(), "plan-ledger-resume-"));
const resumeDir = path.join(resumeCwd, ".pi/plans");
await fs.mkdir(resumeDir, { recursive: true });
const seeded = ledger.setMeta(
	ledger.createDoc({
		title: "Seeded approved plan",
		goal: "A plan approved in a previous session whose execution prompt was lost.",
		doneWhen: ["x"],
		steps: [{ title: "s", files: "src/a.ts", verify: "node --test test/a.test.js" }],
		now: "2025-11-30T13:10:00.000Z",
	}),
	{ status: "approved", approved: "2025-11-30T13:20:00.000Z" },
);
const seededPath = path.join(resumeDir, "seeded-approved-plan.md");
await fs.writeFile(seededPath, seeded, "utf8");
const resumeEntries = [
	{
		type: "custom",
		customType: "plan-ledger",
		data: {
			enabled: false,
			slug: "seeded-approved-plan",
			path: seededPath,
			status: "approved",
			preModel: null,
			preThinking: null,
			planModel: null,
			implementModel: "openai/gpt-6.2-sol",
			startedAt: "2025-11-30T13:10:00.000Z",
			approvedEntries: 1,
		},
	},
];
const resumeUi = makeUi([["y"]]);
const resumePi = makeFakePi(resumeEntries);
mod.default(resumePi);
await resumePi.emit("session_start", { type: "session_start" }, makeCtx({ cwd: resumeCwd, entries: resumeEntries, ui: resumeUi }));
check(
	resumeUi.customComponents.length > 0,
	"resume asks through a framed confirm",
);
check(
	resumePi.sent.some((s) => s.message?.customType === "plan-ledger-execution"),
	"resume delivers the execution prompt",
);
await fs.rm(resumeCwd, { recursive: true, force: true });

// Slug change: the document moves instead of leaving an orphan behind
const slugCwd = await fs.mkdtemp(path.join(os.tmpdir(), "plan-ledger-slug-"));
const slugUi = makeUi([]);
const slugCtx = makeCtx({ cwd: slugCwd, entries: [], ui: slugUi });
const slugPi = makeFakePi([]);
mod.default(slugPi);
await slugPi.emit("session_start", { type: "session_start" }, slugCtx);
await slugPi.commands.get("plan").handler("Migrate the queue to Postgres without downtime", slugCtx);
const slugPlansDir = path.join(slugCwd, ".pi", "plans");
const beforeRename = await fs.readdir(slugPlansDir);
check(beforeRename.length === 1, "startPlan created exactly one document");
await slugPi.tools.get("plan_append").execute(
	"a1",
	{ kind: "finding", body: "The adapter lives in src/queue/postgres.ts.", verb: "finding" },
	undefined,
	undefined,
	slugCtx,
);
await slugPi.tools.get("plan_propose").execute(
	"a2",
	{
		title: "Migrate the queue to Postgres",
		slug: "renamed-queue-migration",
		goal: "Move the job queue onto Postgres so a restart no longer drops in-flight jobs.",
		doneWhen: ["the queue test suite passes against Postgres"],
		steps: [{ title: "Add the adapter", files: "src/queue/postgres.ts", verify: "node --test test/queue.test.ts" }],
	},
	undefined,
	undefined,
	slugCtx,
);
const afterRename = await fs.readdir(slugPlansDir);
check(afterRename.length === 1 && afterRename[0] === "renamed-queue-migration.md", "a slug change moves the document and leaves no orphan");
const moved = await fs.readFile(path.join(slugPlansDir, afterRename[0]), "utf8");
check(/slug: renamed-queue-migration/.test(moved), "the moved document carries the new slug");
check(/^### F1/m.test(moved), "the moved document keeps its ledger history");
await fs.rm(slugCwd, { recursive: true, force: true });

// Silent planning turns get nudged, twice at most, then the harness stops asking
const nudgeCwd = await fs.mkdtemp(path.join(os.tmpdir(), "plan-ledger-nudge-"));
const nudgeCtx = makeCtx({ cwd: nudgeCwd, entries: [], ui: makeUi([]) });
const nudgePi = makeFakePi([]);
mod.default(nudgePi);
await nudgePi.emit("session_start", { type: "session_start" }, nudgeCtx);
await nudgePi.commands.get("plan").handler("Investigate the retry budget", nudgeCtx);
const nudgeCount = () => nudgePi.sent.filter((s) => s.message?.customType === "plan-ledger-context").length;
await nudgePi.emit("agent_end", { type: "agent_end" }, nudgeCtx);
check(nudgeCount() === 1, "a silent planning turn gets one nudge");
await nudgePi.emit("agent_end", { type: "agent_end" }, nudgeCtx);
await nudgePi.emit("agent_end", { type: "agent_end" }, nudgeCtx);
check(nudgeCount() === 2, "nudges stop at two and there is no third");
await fs.rm(nudgeCwd, { recursive: true, force: true });

// Live plan surface: framed widget + themed status, cleared when the mode ends
const surfaceCwd = await fs.mkdtemp(path.join(os.tmpdir(), "plan-ledger-surface-"));
const surfaceUi = makeUi([]);
const surfaceCtx = makeCtx({ cwd: surfaceCwd, entries: [], ui: surfaceUi });
const surfacePi = makeFakePi([]);
mod.default(surfacePi);
await surfacePi.emit("session_start", { type: "session_start" }, surfaceCtx);
await surfacePi.commands.get("plan").handler("Migrate the job queue onto Postgres", surfaceCtx);
await surfacePi.tools.get("plan_propose").execute(
	"s1",
	{
		title: "Queue migration",
		goal: "Move the job queue onto Postgres so a restart no longer drops in-flight jobs.",
		doneWhen: ["the queue suite passes against Postgres"],
		steps: [
			{ title: "Add the adapter", files: "src/queue/postgres.ts", verify: "node --test test/queue.test.ts" },
			{ title: "Swap the driver", files: "src/queue/index.ts", verify: "node --test test/queue.test.ts" },
		],
	},
	undefined,
	undefined,
	surfaceCtx,
);
const widgetEntry = [...surfaceUi.widgets].reverse().find((entry) => entry.id === "plan-ledger" && typeof entry.widget === "function");
check(!!widgetEntry, "the live plan frame is mounted as a widget");
const theme = { fg: (_color, text) => text, bold: (text) => text };
const widgetRows = widgetEntry.widget({}, theme).render(80);
check(widgetRows.some((row) => row.includes("┏")) && widgetRows.some((row) => row.includes("┗")), "the widget draws a closed frame");
const statusEntry = [...surfaceUi.statuses].reverse().find((entry) => entry.id === "plan-ledger" && entry.text);
check(!!statusEntry && statusEntry.text.includes("◆"), "the footer status carries the plan glyph");
check(widgetRows.every((row) => visibleWidth(row) <= 80), "the widget rows never exceed the width");
await surfacePi.commands.get("plan").handler("off", surfaceCtx);
const clearedWidget = [...surfaceUi.widgets].reverse().find((entry) => entry.id === "plan-ledger");
check(!!clearedWidget && clearedWidget.widget === undefined, "leaving plan mode clears the frame");
check(
	surfaceUi.widgets.some((entry) => entry.id === "plan-ledger-status" && entry.widget === undefined),
	"the legacy widget id is cleared",
);
await fs.rm(surfaceCwd, { recursive: true, force: true });

await fs.rm(cwd, { recursive: true, force: true });

console.log("");
if (failures.length > 0) {
	console.log(`${failures.length} FAILURE(S):`);
	for (const failure of failures) console.log(` - ${failure}`);
	process.exit(1);
}
console.log("smoke test passed");
