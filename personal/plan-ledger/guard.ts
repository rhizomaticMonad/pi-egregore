/**
 * The fence. Plan mode is read-only because of this file, not because a prompt
 * asked nicely.
 *
 * Three mechanisms, in order of strength:
 *   1. Plan-doc writes are blocked in every mode (the ledger is append-only by
 *      construction — the model only gets `plan_append`).
 *   2. In plan mode, mutating built-in tools are blocked outright.
 *   3. In plan mode, `bash` is lexed into segments and words with quote
 *      provenance, wrapper commands are resolved, and each segment's real head
 *      must be on a read-only allowlist.
 *
 * The lexer is the important part. An earlier version tested regular
 * expressions against the raw command string, which made a directory named
 * `code` look like a text editor and `grep rm src` look like a deletion. Now a
 * deny is a property of a *word* (unquoted, in command position), not of a
 * substring.
 *
 * This is a heuristic fence, not a sandbox: a determined model can still find a
 * writing command that slips the allowlist. `planMode.strictTools` narrows the
 * tool surface further, and the OS-level sandbox is the real boundary.
 */

import * as path from "node:path";

export type LedgerMode = "off" | "plan" | "execute";

export interface GuardConfig {
	mode: LedgerMode;
	/** Absolute path of the active plan document. */
	planPath: string;
	/** Absolute path of the plans directory. */
	planDir: string;
	cwd: string;
	/** Allow only known read-only tools (blocks unknown extension/MCP tools too). */
	strictTools?: boolean;
}

export interface GuardDecision {
	block: boolean;
	reason?: string;
}

const ALLOW: GuardDecision = { block: false };

/** Built-in and common mutating tools blocked while planning. */
export const MUTATING_TOOLS = new Set([
	"write",
	"edit",
	"multiedit",
	"apply_patch",
	"patch",
	"str_replace",
	"str_replace_editor",
	"notebook",
	"notebook_edit",
	"delete",
	"move",
	"rename",
	"mkdir",
	"touch",
	"git_commit",
	"git_push",
]);

/** Tools always usable while planning. */
export const PLAN_SAFE_TOOLS = new Set([
	"read",
	"grep",
	"find",
	"ls",
	"bash",
	"questionnaire",
	"web_search",
	"fetch_content",
	"source_check",
	"get_search_content",
	"consult",
	"tasks",
	"codemode",
	"plan_read",
	"plan_append",
	"plan_propose",
	"plan_step",
	"plan_status",
]);

/**
 * Commands whose first token is allowed in plan mode. Everything else is
 * rejected before its arguments are even considered.
 */
const ALLOWED_COMMANDS = new Set([
	"cat",
	"head",
	"tail",
	"less",
	"more",
	"grep",
	"rg",
	"ag",
	"ack",
	"find",
	"fd",
	"fdfind",
	"ls",
	"eza",
	"exa",
	"tree",
	"pwd",
	"echo",
	"printf",
	"wc",
	"sort",
	"uniq",
	"cut",
	"tr",
	"column",
	"diff",
	"comm",
	"file",
	"stat",
	"du",
	"df",
	"which",
	"whereis",
	"type",
	"env",
	"printenv",
	"uname",
	"whoami",
	"id",
	"date",
	"cal",
	"uptime",
	"ps",
	"top",
	"htop",
	"free",
	"jq",
	"yq",
	"bat",
	"batcat",
	"nl",
	"tac",
	"realpath",
	"basename",
	"dirname",
	"readlink",
	"sha256sum",
	"shasum",
	"md5sum",
	"git",
	"npm",
	"bun",
	"node",
	"python",
	"python3",
	"cargo",
	"go",
	"rustc",
	"tsc",
	"sed",
	"awk",
	"gawk",
]);

/** Read-only subcommands for tools that can also write. */
const READ_ONLY_SUBCOMMANDS: Record<string, Set<string>> = {
	git: new Set([
		"status",
		"log",
		"diff",
		"show",
		"ls-files",
		"ls-tree",
		"rev-parse",
		"describe",
		"blame",
		"shortlog",
		"grep",
		"cat-file",
		"name-rev",
		"merge-base",
		"branch",
		"tag",
		"remote",
		"config",
		"stash",
	]),
	npm: new Set(["ls", "list", "view", "info", "search", "outdated", "audit", "explain", "why", "--version", "-v"]),
	bun: new Set(["pm", "--version", "-v"]),
	cargo: new Set(["tree", "metadata", "search", "info", "--version", "-V"]),
	go: new Set(["list", "env", "version", "doc", "vet"]),
	node: new Set(["--version", "-v", "--check"]),
	python: new Set(["--version", "-V"]),
	python3: new Set(["--version", "-V"]),
	rustc: new Set(["--version", "-V", "--print"]),
	tsc: new Set(["--version", "-v", "--noEmit"]),
	awk: new Set([]),
	gawk: new Set([]),
};

/** Commands that run another command; the wrapper is dropped so the real head is judged. */
const WRAPPERS = new Set(["env", "command", "nice", "timeout", "nohup", "stdbuf"]);

/** Split a shell command into segments on `&&`, `||`, `;`, `|`, and newlines, respecting quotes and escapes. */
export function splitSegments(command: string): string[] {
	const segments: string[] = [];
	let current = "";
	let quote: '"' | "'" | null = null;
	for (let i = 0; i < command.length; i++) {
		const ch = command[i];
		if (quote) {
			current += ch;
			if (ch === quote && command[i - 1] !== "\\") quote = null;
			continue;
		}
		if (ch === "\\" && command[i + 1] !== undefined) {
			current += ch + command[i + 1];
			i++;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			current += ch;
			continue;
		}
		if (ch === "&" && command[i + 1] === "&") {
			segments.push(current);
			current = "";
			i++;
			continue;
		}
		if (ch === "|" && command[i + 1] === "|") {
			segments.push(current);
			current = "";
			i++;
			continue;
		}
		if (ch === "|" || ch === ";" || ch === "\n") {
			segments.push(current);
			current = "";
			continue;
		}
		current += ch;
	}
	segments.push(current);
	return segments.map((s) => s.trim()).filter((s) => s.length > 0);
}

interface Lexed {
	words: string[];
	denied?: string;
}

/**
 * Lex one segment. Everything inside quotes is data: `rg "a|b"` has no pipe,
 * `rg 'x > y'` has no redirect, and `printf '`'` has no substitution.
 */
function lexSegment(segment: string): Lexed {
	const words: string[] = [];
	let current = "";
	let started = false;
	let quote: '"' | "'" | null = null;
	const flush = () => {
		if (started) words.push(current);
		current = "";
		started = false;
	};
	for (let i = 0; i < segment.length; i++) {
		const ch = segment[i];
		if (quote) {
			if (ch === quote) {
				quote = null;
				continue;
			}
			current += ch;
			started = true;
			continue;
		}
		if (ch === "\\" && segment[i + 1] !== undefined) {
			current += segment[i + 1];
			started = true;
			i++;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			started = true;
			continue;
		}
		if (ch === "`") return { words, denied: "command substitution" };
		if (ch === "$" && segment[i + 1] === "(") return { words, denied: "command substitution" };
		if (ch === "$" && segment[i + 1] === "{") return { words, denied: "shell expansion" };
		if (ch === ">") return { words, denied: "output redirection" };
		if (ch === "<") return { words, denied: "input redirection" };
		if (/\s/.test(ch)) {
			flush();
			continue;
		}
		current += ch;
		started = true;
	}
	flush();
	return { words };
}

/** Strip a leading `FOO=bar` environment assignment from a token list. */
function stripAssignments(tokens: string[]): string[] {
	let i = 0;
	while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i++;
	return tokens.slice(i);
}

/**
 * Drop wrapper commands and their own options so `env npm test` is judged as
 * `npm test`, not as `env`. Depth-capped so `env env env env rm` cannot hide.
 */
function resolveWrappers(tokens: string[]): string[] {
	let words = tokens.slice();
	for (let depth = 0; depth < 3 && words.length > 0; depth++) {
		const head = words[0];
		if (!WRAPPERS.has(head)) break;
		words = words.slice(1);
		if (head === "env") {
			for (;;) {
				const token = words[0];
				if (token === undefined) break;
				if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
					words = words.slice(1);
					continue;
				}
				if (token === "-i" || token === "--ignore-environment") {
					words = words.slice(1);
					continue;
				}
				if (token === "-u" || token === "--unset") {
					words = words.slice(2);
					continue;
				}
				if (token.startsWith("-u") && token.length > 2) {
					words = words.slice(1);
					continue;
				}
				if (token.startsWith("-")) {
					words = words.slice(1);
					continue;
				}
				break;
			}
		} else if (head === "nice") {
			while (words[0] === "-n" || words[0] === "--adjustment") words = words.slice(2);
			if (words[0] && /^-\d+$/.test(words[0])) words = words.slice(1);
		} else if (head === "timeout") {
			while (words[0]?.startsWith("-")) {
				const flag = words[0];
				words = flag === "-s" || flag === "--signal" || flag === "-k" || flag === "--kill-after" ? words.slice(2) : words.slice(1);
			}
			words = words.slice(1); // the duration
		} else {
			while (words[0]?.startsWith("-")) words = words.slice(1);
		}
	}
	return words;
}

export interface BashCheck {
	allowed: boolean;
	reason?: string;
}

const BRANCH_FLAGS = new Set([
	"-l",
	"--list",
	"-a",
	"--all",
	"-r",
	"--remotes",
	"-v",
	"-vv",
	"--show-current",
	"--merged",
	"--no-merged",
	"--contains",
	"--no-contains",
	"--points-at",
	"--sort",
	"--format",
	"--column",
	"--no-column",
]);

function gitArgsAllowed(tokens: string[]): string | null {
	const sub = tokens[1];
	const rest = tokens.slice(2);
	const hasFlag = (...flags: string[]): boolean => rest.some((t) => flags.includes(t));
	const onlyFlags = (...allowed: string[]): boolean => rest.every((t) => allowed.includes(t) || !t.startsWith("-"));
	switch (sub) {
		case "branch": {
			// Listing only. A bare word is a *pattern* to `--list`, but a new branch
			// name to plain `git branch`.
			const listing = rest.includes("-l") || rest.includes("--list") || rest.some((t) => t.startsWith("--list="));
			const bad = rest.find((t) => {
				if (!t.startsWith("-")) return false;
				const base = t.split("=")[0];
				return !BRANCH_FLAGS.has(t) && !BRANCH_FLAGS.has(base);
			});
			if (bad) return `\`git branch ${bad}\` can create or delete branches`;
			const names = rest.filter((t) => !t.startsWith("-"));
			if (!listing && names.length > 0) return "`git branch <name>` creates a branch (use --list to filter)";
			return null;
		}
		case "tag":
			return rest.length === 0 || hasFlag("-l", "--list") || rest.some((t) => t.startsWith("--list="))
				? null
				: "git tag can create or delete tags";
		case "remote":
			return rest.length === 0 || hasFlag("-v", "--verbose") ? null : "git remote can add or remove remotes";
		case "config":
			return hasFlag("--get", "--get-all", "--get-regexp", "--list", "-l") &&
				onlyFlags("--get", "--get-all", "--get-regexp", "--list", "-l", "--global", "--local", "--show-origin")
				? null
				: "git config can write configuration";
		case "stash":
			return rest.length === 0
				? "bare `git stash` pushes a stash"
				: hasFlag("list", "show") || rest[0] === "list" || rest[0] === "show"
					? null
					: "git stash can modify the stash";
		default:
			return null;
	}
}

const FIND_EXEC_FLAGS = /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/;
const SED_IN_PLACE = /^-[a-zA-Z]*i[a-zA-Z]*$/;

/** Decide whether a bash command is read-only enough for plan mode. */
export function checkBash(command: string): BashCheck {
	const trimmed = command.trim();
	if (!trimmed) return { allowed: false, reason: "Empty command." };

	const segments = splitSegments(trimmed);
	if (segments.length === 0) return { allowed: false, reason: "Empty command." };

	for (const segment of segments) {
		const lexed = lexSegment(segment);
		if (lexed.denied) {
			return { allowed: false, reason: `Blocked in plan mode (${lexed.denied}): \`${trimmed}\`` };
		}
		const tokens = resolveWrappers(stripAssignments(lexed.words));
		if (tokens.length === 0) continue;
		const head = tokens[0];

		// A wrapper still in command position means the nesting exceeded the
		// resolution depth; refuse rather than judge the wrapper itself.
		if (WRAPPERS.has(head)) {
			return { allowed: false, reason: `Blocked in plan mode: wrapper commands are nested too deeply to inspect (\`${trimmed}\`).` };
		}

		if (!ALLOWED_COMMANDS.has(head)) {
			return { allowed: false, reason: `Blocked in plan mode: \`${head}\` is not a read-only command.` };
		}

		const subcommands = READ_ONLY_SUBCOMMANDS[head];
		if (subcommands) {
			const second = tokens[1];
			if (second && !subcommands.has(second) && !second.startsWith("-")) {
				return { allowed: false, reason: `Blocked in plan mode: \`${head} ${second}\` is not read-only.` };
			}
			if (second && second.startsWith("-") && !subcommands.has(second)) {
				return { allowed: false, reason: `Blocked in plan mode: \`${head} ${second}\` flag is not read-only.` };
			}
		}

		if (head === "git") {
			const gitReason = gitArgsAllowed(tokens);
			if (gitReason) return { allowed: false, reason: `Blocked in plan mode: ${gitReason}.` };
		}

		// `npm audit` is a read-only report; `npm audit fix` rewrites the lockfile.
		if (head === "npm" || head === "pnpm" || head === "yarn") {
			const sub = tokens[1];
			if ((sub === "audit" || sub === "audit-ci") && tokens.slice(2).some((t) => t === "fix" || t === "--fix" || t === "fixup")) {
				return { allowed: false, reason: `Blocked in plan mode: \`${head} audit fix\` rewrites dependencies.` };
			}
		}

		if (head === "find" || head === "fd" || head === "fdfind") {
			const bad = tokens.find((t) => FIND_EXEC_FLAGS.test(t));
			if (bad) return { allowed: false, reason: `Blocked in plan mode: \`${head} ${bad}\` can execute or delete.` };
		}

		if (head === "sed" && tokens.some((t) => t === "-i" || t.startsWith("--in-place") || SED_IN_PLACE.test(t))) {
			return { allowed: false, reason: "Blocked in plan mode: `sed -i` edits files in place." };
		}

		if (head === "sort" && tokens.some((t) => t === "-o" || t.startsWith("--output"))) {
			return { allowed: false, reason: "Blocked in plan mode: `sort -o` writes a file." };
		}

		// `node --check foo.ts` parses without executing; `node foo.ts` runs code.
		if ((head === "node" || head === "python" || head === "python3") && tokens.some((t) => t === "-e" || t === "--eval" || t === "-c" || t === "--command")) {
			return { allowed: false, reason: `Blocked in plan mode: \`${head}\` with an inline program evaluates arbitrary code.` };
		}
	}
	return { allowed: true };
}

export function resolveTarget(cwd: string, target: string): string {
	return path.resolve(cwd, target);
}

export function isInside(dir: string, target: string): boolean {
	const rel = path.relative(path.resolve(dir), path.resolve(target));
	return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function toolPath(input: Record<string, unknown>): string | undefined {
	const value = input.path ?? input.file_path ?? input.filePath ?? input.target;
	return typeof value === "string" ? value : undefined;
}

/** Is this path the plan document (or anywhere in the plans dir)? */
export function isPlanDirPath(config: Pick<GuardConfig, "planDir" | "cwd">, target: string): boolean {
	return isInside(config.planDir, resolveTarget(config.cwd, target));
}

/** The main decision function wired into `tool_call`. */
export function checkToolCall(toolName: string, input: Record<string, unknown>, config: GuardConfig): GuardDecision {
	const target = toolPath(input);

	// 1. The plan document is append-only in every mode — for tools that can write.
	// Reads of the plan file are legitimate (and cheaper than plan_read in some flows).
	if (target && MUTATING_TOOLS.has(toolName) && isPlanDirPath(config, target)) {
		return {
			block: true,
			reason:
				`The plan document is append-only and cannot be written directly with \`${toolName}\`. ` +
				`Use plan_append (findings, decisions, notes), plan_step (progress), or /plan review (user edits).`,
		};
	}

	if (config.mode !== "plan") return ALLOW;

	// Plan mode asks through consult. Posted questions belong to execution, and
	// the Tasks checklist is read-only until the plan is approved; otherwise the
	// agent can create two competing work states.
	if (toolName === "question_queue") {
		return {
			block: true,
			reason: "Plan mode asks through consult. Posted questions belong to execution; use consult for a question that changes the plan.",
		};
	}
	if (toolName === "tasks" && !["list", "plans"].includes(typeof input.op === "string" ? input.op : "list")) {
		return {
			block: true,
			reason: "Plan mode owns the shaping state. Read Tasks with list/plans if you need context, but do not create or update a checklist until the plan is approved.",
		};
	}

	// 2. Mutating tools are blocked while planning.
	if (MUTATING_TOOLS.has(toolName)) {
		return {
			block: true,
			reason:
				`Plan mode is read-only: \`${toolName}\` is disabled. Explore with read/grep/find/ls, ` +
				`record what you learn with plan_append, and submit the plan with plan_propose.`,
		};
	}
	if (toolName === "bash") {
		const command = typeof input.command === "string" ? input.command : "";
		const check = checkBash(command);
		return check.allowed ? ALLOW : { block: true, reason: check.reason ?? "Blocked in plan mode." };
	}

	// 3. Optional strict mode: unknown tools are blocked, not allowed.
	if (config.strictTools && !PLAN_SAFE_TOOLS.has(toolName) && !toolName.startsWith("plan_")) {
		return {
			block: true,
			reason: `Plan mode (strict): tool \`${toolName}\` is not on the read-only allowlist.`,
		};
	}

	return ALLOW;
}

/** Tools to activate in plan mode, given the currently active set. */
export function planModeTools(active: string[], allKnown: string[], strictTools?: boolean): string[] {
	const keep = strictTools
		? active.filter((name) => PLAN_SAFE_TOOLS.has(name) || name.startsWith("plan_"))
		: active.filter((name) => !MUTATING_TOOLS.has(name));
	const planTools = allKnown.filter((name) => name.startsWith("plan_"));
	return [...new Set([...keep, ...planTools])];
}
