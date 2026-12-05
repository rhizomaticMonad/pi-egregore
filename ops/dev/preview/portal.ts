/** Live preview of the /portal roster from this checkout.
 *
 * Run it in a Rex pane beside the work:
 *   ops/dev/pi -e ops/dev/preview/portal.ts
 *
 * It mounts the real PortalSurface with sample agents, including a seen result
 * and an unread one, on the live host theme. /portal-preview reopens it. It
 * makes no Rex call and writes no visit: this is the screen itself, so the
 * person can try the read-state split before it ships.
 */
import { parseColor } from "@earendil-works/pi-tui";
import { buildPortalSnapshot, type PortalSnapshot } from "../../../personal/portal/model.ts";
import type { PortalData, RexBlock, RexBlockFacts, RexProgramRecord } from "../../../personal/portal/rex.ts";
import { PortalSurface, type PortalResult } from "../../../personal/portal/surface.ts";
import { energyAt, sharedGyre } from "../../../personal/portal/energy.ts";
import type { Visit } from "../../../personal/portal/visits.ts";

const NOW = Date.now();

function block(id: string, tab: number, window: string): RexBlock {
	return { blockId: `block:${id}`, label: "shell", windowId: `window:${window}`, windowLabel: "Window 04900f90", tabLabel: `tab ${tab}`, tab };
}

function record(state: string, msg: string | undefined, extra: Partial<RexProgramRecord> = {}): RexProgramRecord {
	const at = NOW - 120_000;
	return { state, app: "pi", effective_app: "pi", ...(msg ? { msg } : {}), updated_at: new Date(at).toISOString(), ...extra };
}

const blocks = [block("wait-1", 1, "w1"), block("wait-2", 2, "w1"), block("work", 3, "w2"), block("unread", 4, "w2"), block("read", 5, "w3"), block("idle", 6, "w3")];

const facts: Record<string, RexBlockFacts> = {
	"block:wait-1": {
		record: record("blocked", "Allow `npm test` in the release worktree?", { kind: "permission", updated_at: new Date(NOW - 480_000).toISOString() }),
		title: "π - api-migration - repo",
		process: { foreground: { cwd: "/code/repo", argv0: "pi" } },
	},
	"block:wait-2": {
		record: record("blocked", "Which database should the migration use?", { kind: "question", updated_at: new Date(NOW - 120_000).toISOString() }),
		title: "π - fix-login-redirect - repo",
		process: { foreground: { cwd: "/code/repo", argv0: "pi" } },
	},
	"block:work": { record: record("working", "docs-pass") },
	"block:unread": { record: record("done", "release-notes", { updated_at: new Date(NOW - 360_000).toISOString() }) },
	"block:read": {
		record: record("done", "fix-login-redirect", { updated_at: new Date(NOW - 720_000).toISOString() }),
		title: "π - fix-login-redirect - repo",
		process: { foreground: { cwd: "/code/repo", argv0: "pi" } },
	},
	"block:idle": {
		record: record("idle", undefined),
		process: { foreground: { cwd: "/home/jordan", argv0: "pi" } },
		title: "π - spike-cache - pi-egregore",
	},
};

const seenAt = Date.parse(facts["block:read"].record?.updated_at ?? "") || NOW - 720_000;
const visits = new Map<string, Visit>([
	[
		"block:read",
		{
			version: 1,
			sessionId: "session:preview",
			blockId: "block:read",
			seenAt,
			seenStatus: facts["block:read"].record?.updated_at ?? "",
			visitedAt: NOW - 600_000,
		},
	],
]);

const data: PortalData = {
	session: { sessionId: "session:preview", label: "preview · sample", blocks },
	facts,
	now: NOW,
};

const SAMPLE = buildPortalSnapshot(data, "block:work", visits);

function rgbHex([r, g, b]: [number, number, number]): string {
	return `#${[r, g, b].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

async function open(ctx: any): Promise<void> {
	if (ctx.mode !== "tui") return;
	const gyre = sharedGyre();
	let turn = 0;
	let turnAt = 0;
	const currentTurn = () => {
		const now = Date.now();
		if (now - turnAt > 50) {
			turn = gyre.turn(now);
			turnAt = now;
		}
		return turn;
	};
	await ctx.ui.custom<PortalResult>(
		(tui: any, theme: any, keybindings: any, done: (value?: PortalResult) => void) => {
			const surface = new PortalSurface({
				theme,
				height: () => tui.terminal.rows,
				requestRender: () => tui.requestRender(),
				load: async () => SAMPLE,
				focus: async () => ({ ok: true }),
				close: done,
				keys: {
					up: (input: string) => keybindings.matches(input, "tui.select.up"),
					down: (input: string) => keybindings.matches(input, "tui.select.down"),
					pageUp: (input: string) => keybindings.matches(input, "tui.select.pageUp"),
					pageDown: (input: string) => keybindings.matches(input, "tui.select.pageDown"),
					confirm: (input: string) => keybindings.matches(input, "tui.select.confirm"),
					cancel: (input: string) => keybindings.matches(input, "tui.select.cancel"),
				},
				paintBorder: (text: string, x: number, y: number, width: number, height: number) => {
					const at = currentTurn();
					let out = "";
					let column = x;
					for (const glyph of [...text]) {
						out += theme.style(glyph, { fg: parseColor(rgbHex(energyAt(column, y, width, height, at))) });
						column += 1;
					}
					return out;
				},
				animate: () => gyre.moving(Date.now()),
			});
			surface.start();
			return surface;
		},
		{},
	);
}

export default function portalPreview(pi: any) {
	pi.registerCommand("portal-preview", {
		description: "Open the /portal roster preview with sample agents",
		handler: async (_args: string, ctx: any) => {
			await open(ctx);
		},
	});
	pi.on("session_start", (_event: any, ctx: any) => {
		setTimeout(() => {
			void open(ctx);
		}, 0);
	});
}
