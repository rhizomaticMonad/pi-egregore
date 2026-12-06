/** Live preview of the /diff review overlay from this checkout.
 *
 * Run it in a Rex pane beside the work:
 *   ops/dev/pi -e ops/dev/preview/diff.ts
 *
 * It mounts the real DiffViewer with sample baselines when the session starts,
 * and /diff-preview reopens it. The files are synthetic; nothing is read or
 * written, no model turn starts, and sending feedback only notifies. This is
 * the screen itself, so the person can try the diff grammar before it ships.
 */
import { computeFileDiff } from "../../../personal/pi-diff/diff.ts";
import { runDiffViewer, type ViewerFile } from "../../../personal/pi-diff/viewer.ts";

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

async function open(ctx: any): Promise<void> {
	if (ctx.mode !== "tui") return;
	const result = await runDiffViewer(ctx.ui, FILES, () => {
		ctx.ui.notify("Preview: feedback stays in this pane", "info");
	});
	if (result === "sent") ctx.ui.notify("Preview: feedback stays in this pane", "info");
}

export default function diffPreview(pi: any) {
	pi.registerCommand("diff-preview", {
		description: "Open the /diff review overlay preview",
		handler: async (_args: string, ctx: any) => { await open(ctx); },
	});
	// A pane opened for the preview should already show it; /diff-preview
	// reopens it after a close. Deferring one turn lets the UI mount.
	pi.on("session_start", (_event: any, ctx: any) => { setTimeout(() => { void open(ctx); }, 0); });
}
