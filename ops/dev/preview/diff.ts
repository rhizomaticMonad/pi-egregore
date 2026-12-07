/** Live preview of the /diff review overlay from this checkout.
 *
 * Run it in a Rex pane beside the work:
 *   ops/dev/pi -e ops/dev/preview/diff.ts
 *
 * It mounts the real workbench with a synthetic repository when the session starts,
 * and /diff-preview reopens it. The files are synthetic; nothing is read or
 * written, no model turn starts, and sending feedback only notifies. This is
 * the screen itself, so the person can try the diff grammar before it ships.
 */
import { computeFileDiff } from "../../../personal/pi-diff/diff.ts";
import {
	runWorkbench,
	type RepoView,
	type ViewerFile,
	type WorkbenchData,
} from "../../../personal/pi-diff/viewer.ts";

function file(displayPath: string, baseline: string | null, current: string | null): ViewerFile {
	return {
		path: displayPath,
		displayPath,
		baseline,
		current,
		diff: computeFileDiff(baseline, current, displayPath),
	};
}

const COMPOSER_BEFORE = `// Composer chrome: frame, status line and the energy lap.
import { frameRows } from "pi-embeddable-frame";

export function drawComposer(width: number, rows: string[]): string[] {
	const energy = loadEnergy();
	return frameRows({ width, rows, color: energy.color });
}

export function statusLine(model: string): string {
	return \`◆ \${model}\`;
}
`;

const COMPOSER_AFTER = `// Composer chrome: frame, status line and the energy lap.
import { frameRows } from "pi-embeddable-frame";

export function drawComposer(width: number, rows: string[], motion: boolean): string[] {
	const energy = motion ? loadEnergy() : stillEnergy();
	return frameRows({ width, rows, color: energy.color });
}

export function statusLine(model: string): string {
	return \`◆ \${model} · ready\`;
}
`;

const YIELD_BEFORE = `export function lap(now: number): number {
	return Math.floor(now / 1000) % 60;
}
`;

const YIELD_AFTER = `export function lap(now: number): number {
	return Math.floor(now / 1500) % 60;
}

export function stillLap(now: number): number {
	return Math.floor(now / 1000) % 60;
}
`;

const FILES: ViewerFile[] = [
	file("extensions/pi-egregore/composer.ts", COMPOSER_BEFORE, COMPOSER_AFTER),
	file("extensions/pi-egregore/energy.ts", YIELD_BEFORE, YIELD_AFTER),
	file("docs/DIFF-NOTES.md", null, "# Diff notes\n\nOne right-aligned number, four context lines.\n"),
	file("docs/retired.md", "# Retired\n\nThis note moved.\n", null),
	file("personal/pi-diff/frame.ts", "export const inset = 1;\n", "export const inset = 1;\n"),
];

const PREVIEW_REPO: RepoView = {
	branch: "workbench",
	head: "abc1234",
	upstream: "origin/workbench",
	ahead: 1,
	behind: 2,
	changes: [
		{ path: FILES[0]!.path, displayPath: FILES[0]!.displayPath, letters: " M", untracked: false, unmerged: false },
		{ path: FILES[1]!.path, displayPath: FILES[1]!.displayPath, letters: "MM", untracked: false, unmerged: false },
		{ path: FILES[2]!.path, displayPath: FILES[2]!.displayPath, letters: "??", untracked: true, unmerged: false },
		{ path: FILES[3]!.path, displayPath: FILES[3]!.displayPath, letters: " D", untracked: false, unmerged: false },
		{ path: FILES[4]!.path, displayPath: FILES[4]!.displayPath, letters: " M", untracked: false, unmerged: false },
	],
	branches: [
		{ name: "workbench", current: true, upstream: "origin/workbench", subject: "preview the workbench" },
		{ name: "main", current: false, upstream: "origin/main", subject: "steady" },
		{ name: "feature/review", current: false, upstream: "", subject: "notes" },
	],
	commits: [
		{ hash: "abc1234def", short: "abc1234", author: "Jordan", relative: "2 hours ago", subject: "Grow /diff into a workbench" },
		{ hash: "def5678abc", short: "def5678", author: "Jordan", relative: "yesterday", subject: "Draw the diff in Pi's grammar" },
		{ hash: "0123456fed", short: "0123456", author: "Jordan", relative: "2 days ago", subject: "Start pi-diff" },
	],
	stashes: [{ ref: "stash@{0}", subject: "WIP on workbench: pane experiment" }],
};

function byPath(path: string): ViewerFile | undefined {
	return FILES.find((entry) => entry.path === path);
}

function previewOk(command: string) {
	return { ok: true, command, stdout: "", stderr: "", code: 0 };
}

function previewData(): WorkbenchData {
	return {
		repo: PREVIEW_REPO,
		sessionFiles: FILES,
		confirm: async () => true,
		ops: {
			async stageFile(change) { return previewOk(`git add -- ${change.path}`); },
			async unstageFile(change) { return previewOk(`git restore --staged -- ${change.path}`); },
			async stageHunk(file, line) { return previewOk(`git apply --cached -- ${file}:${line}`); },
			async unstageHunk(file, line) { return previewOk(`git apply --cached -R -- ${file}:${line}`); },
			async commit(message) { return previewOk(`git commit -m ${JSON.stringify(message)}`); },
			async stashCreate(message) { return previewOk(`git stash push -m ${JSON.stringify(message)}`); },
			async stashApply(stash, pop) { return previewOk(`git stash ${pop ? "pop" : "apply"} ${stash.ref}`); },
			async stashDrop(stash) { return previewOk(`git stash drop ${stash.ref}`); },
			async discard(change) { return previewOk(`git restore -- ${change.path}`); },
			async checkout(branch) { return previewOk(`git switch ${branch.name}`); },
			async createBranch(name) { return previewOk(`git switch -c ${name}`); },
			async deleteBranch(branch) { return previewOk(`git branch -d ${branch.name}`); },
			async undoCommit() { return previewOk("git reset --soft HEAD^"); },
		},
		async loadChange(change) {
			const found = byPath(change.path);
			if (!found) throw new Error(`preview has no ${change.displayPath}`);
			return found;
		},
		async loadCommit() {
			return FILES.slice(0, 2);
		},
		async loadStash() {
			return FILES.slice(0, 1);
		},
		async loadBranch() {
			return { commits: PREVIEW_REPO.commits, files: FILES.slice(0, 2) };
		},
		async refresh() {
			return PREVIEW_REPO;
		},
	};
}

async function open(ctx: any): Promise<void> {
	if (ctx.mode !== "tui") return;
	const result = await runWorkbench(ctx.ui, previewData(), () => {
		ctx.ui.notify("Preview: feedback stays in this pane", "info");
	});
	if (result === "sent") ctx.ui.notify("Preview: feedback stays in this pane", "info");
}

export default function diffPreview(pi: any) {
	pi.registerCommand("diff-preview", {
		description: "Open the /diff workbench preview",
		handler: async (_args: string, ctx: any) => { await open(ctx); },
	});
	// A pane opened for the preview should already show it; /diff-preview
	// reopens it after a close. Deferring one turn lets the UI mount.
	pi.on("session_start", (_event: any, ctx: any) => { setTimeout(() => { void open(ctx); }, 0); });
}
