import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
	checkBash,
	checkToolCall,
	isInside,
	isPlanDirPath,
	planModeTools,
	splitSegments,
	type GuardConfig,
} from "../guard.ts";

const PLAN_DIR = "/repo/.pi/plans";
const PLAN_PATH = `${PLAN_DIR}/auth.md`;
const CWD = "/repo";

function config(mode: GuardConfig["mode"] = "plan", extra: Partial<GuardConfig> = {}): GuardConfig {
	return { mode, planPath: PLAN_PATH, planDir: PLAN_DIR, cwd: CWD, ...extra };
}

const allow = (command: string) => assert.equal(checkBash(command).allowed, true, `expected allowed: ${command}`);
const deny = (command: string) => assert.equal(checkBash(command).allowed, false, `expected blocked: ${command}`);

describe("checkBash allowlist", () => {
	test("allows read-only commands", () => {
		allow("rg 'plan mode' src");
		allow("fd -e ts provider");
		allow("cat package.json");
		allow("sed -n '1,40p' src/index.ts");
		allow("jq '.scripts' package.json");
		allow("git status");
		allow("git log --oneline -5");
		allow("git diff HEAD -- src");
		allow("git branch");
		allow("git branch -a");
		allow("git remote -v");
		allow("git config --get user.name");
		allow("git stash list");
		allow("node --version");
		allow("npm ls --depth=0");
		allow("ls -la | head -20");
		allow("git log | grep fix");
		allow('rg "a|b" src');
	});

	test("blocks mutations", () => {
		deny("rm -rf node_modules");
		deny("mv a b");
		deny("cp a b");
		deny("mkdir x");
		deny("touch x");
		deny("echo hi > file.txt");
		deny("cat x >> file.txt");
		deny("echo hi | tee file.txt");
		deny("sed -i 's/a/b/' src/x.ts");
		deny("find . -name '*.ts' -delete");
		deny("find . -exec rm {} \\;");
		deny("ls | xargs rm");
		deny("sudo ls");
		deny("git add .");
		deny("git commit -m x");
		deny("git push");
		deny("git checkout main");
		deny("git branch -D feat");
		deny("git tag v1");
		deny("git remote add origin x");
		deny("git config user.name x");
		deny("git stash");
		deny("git stash push");
		deny("npm install");
		deny("npm i");
		deny("bun add zod");
		deny("pip install requests");
		deny("vim src/x.ts");
		deny("curl -o out.json https://x");
		deny("wget -O out.html https://x");
		deny("node -e 'require(\"fs\").writeFileSync(\"x\",\"y\")'");
		deny("python3 -c 'open(\"x\",\"w\")'");
		deny("make build");
		deny("cargo build");
		deny("sort -o out.txt in.txt");
		deny("chmod +x run.sh");
		deny("$(echo rm) -rf x");
		deny("echo `whoami`");
	});

	test("blocks unknown commands", () => {
		deny("ffmpeg -i in.mp4 out.mp4");
		deny("rsync -a src/ dst/");
		deny("docker compose up");
	});

	test("respects quotes when splitting", () => {
		assert.deepEqual(splitSegments('rg "a|b" src'), ['rg "a|b" src']);
		assert.deepEqual(splitSegments("git log | head -5"), ["git log", "head -5"]);
		assert.deepEqual(splitSegments("ls; pwd"), ["ls", "pwd"]);
		assert.deepEqual(splitSegments("ls && pwd || true"), ["ls", "pwd", "true"]);
		assert.deepEqual(splitSegments("find . -exec rm {} \\;"), ["find . -exec rm {} \\;"]);
	});

	// Regression: the fence used to match deny regexes against the raw string, so a
	// directory named `code` read as a text editor and `grep rm` as a deletion.
	test("allows paths and arguments that merely look like commands", () => {
		allow("ls code/pi-egregore");
		allow("cat code/pi-egregore/README.md");
		allow("grep rm src/index.ts");
		allow("rg 'mkdir' .");
		allow("rg 'dd' src");
		allow('rg "a > b" src');
		allow("git branch --list feat");
		allow("env RUST_LOG=debug npm ls");
		allow("find . -name '*.ts' -newer package.json");
	});

	test("looks through wrappers to the real command", () => {
		deny("env npm test");
		deny("env bun run build");
		deny("timeout 30 npm test");
		deny("nice -n 10 git branch feat");
		deny("env env env env rm -rf x");
	});

	test("blocks the subcommands that write", () => {
		deny("git branch feat");
		deny("npm audit fix");
		deny("sed -n -i 's/a/b/' src/x.ts");
		deny("find . -fprint0 out.txt");
	});
});

describe("checkToolCall", () => {
	test("plan mode blocks write and edit with a useful reason", () => {
		for (const tool of ["write", "edit", "multiedit", "apply_patch"]) {
			const decision = checkToolCall(tool, { path: "/repo/src/a.ts" }, config());
			assert.equal(decision.block, true);
			assert.match(decision.reason ?? "", /read-only/i);
		}
	});

	test("plan mode allows reads", () => {
		for (const tool of ["read", "grep", "find", "ls", "plan_append"]) {
			assert.equal(checkToolCall(tool, {}, config()).block, false);
		}
	});

	test("plan mode blocks bash mutations", () => {
		assert.equal(checkToolCall("bash", { command: "rm -rf src" }, config()).block, true);
		assert.equal(checkToolCall("bash", { command: "rg todo src" }, config()).block, false);
	});

	test("the plan document is write-protected in every mode", () => {
		for (const mode of ["plan", "execute", "off"] as const) {
			for (const tool of ["write", "edit"]) {
				const decision = checkToolCall(tool, { path: PLAN_PATH }, config(mode));
				assert.equal(decision.block, true, `${tool} in ${mode}`);
				assert.match(decision.reason ?? "", /append-only/);
			}
		}
	});

	test("execute mode restores normal tools", () => {
		assert.equal(checkToolCall("write", { path: "/repo/src/a.ts" }, config("execute")).block, false);
		assert.equal(checkToolCall("bash", { command: "rm -rf src" }, config("execute")).block, false);
	});

	test("unknown tools pass unless strict", () => {
		assert.equal(checkToolCall("mcp_github_create_pr", {}, config()).block, false);
		assert.equal(checkToolCall("mcp_github_create_pr", {}, config("plan", { strictTools: true })).block, true);
	});
});

describe("paths", () => {
	test("isInside handles traversal and siblings", () => {
		assert.equal(isInside("/repo/.pi/plans", "/repo/.pi/plans/a.md"), true);
		assert.equal(isInside("/repo/.pi/plans", "/repo/.pi/plans-old/a.md"), false);
		assert.equal(isInside("/repo/.pi/plans", "/repo/.pi/plans/../src/a.ts"), false);
	});

	test("isPlanDirPath resolves relative targets against cwd", () => {
		assert.equal(isPlanDirPath({ planDir: PLAN_DIR, cwd: CWD }, ".pi/plans/x.md"), true);
		assert.equal(isPlanDirPath({ planDir: PLAN_DIR, cwd: CWD }, "src/x.ts"), false);
	});
});

describe("work-state ownership in plan mode", () => {
	test("asks through consult, not posted questions", () => {
		assert.equal(checkToolCall("question_queue", { op: "post" }, config()).block, true);
	});

	test("reads Tasks but does not create or update it", () => {
		assert.equal(checkToolCall("tasks", { op: "list" }, config()).block, false);
		assert.equal(checkToolCall("tasks", { op: "plans" }, config()).block, false);
		for (const op of ["create", "add", "update", "select", "rename", "archive"]) {
			assert.equal(checkToolCall("tasks", { op }, config()).block, true, op);
		}
	});
});

describe("planModeTools", () => {
	test("drops mutating tools and adds the plan tools", () => {
		const active = ["read", "bash", "edit", "write", "grep"];
		const known = ["read", "bash", "edit", "write", "grep", "plan_append", "plan_step"];
		const result = planModeTools(active, known);
		assert.deepEqual(result.sort(), ["bash", "grep", "plan_append", "plan_step", "read"]);
	});

	test("strict mode keeps only the safe set", () => {
		const result = planModeTools(["read", "bash", "mcp_x"], ["read", "plan_append"], true);
		assert.deepEqual(result.sort(), ["bash", "plan_append", "read"]);
	});
});
