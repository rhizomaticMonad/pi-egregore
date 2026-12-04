/**
 * /portal — a waiting-first roster of Pi agents in the current Rex session.
 *
 * The command is the only entry point. It reads Rex live, focuses one block,
 * and keeps no state. Outside Rex it says so instead of opening an empty
 * surface; a failed query keeps the surface open with a retry.
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { parseColor } from "@earendil-works/pi-tui";
import { buildPortalSnapshot } from "./model.ts";
import { defaultRexRunner, focusBlock, loadPortal, RexError } from "./rex.ts";
import { PortalSurface, type PortalResult } from "./surface.ts";
import { sanitizeDisplayText } from "./text.ts";
import { energyAt, sharedGyre } from "./energy.ts";

const SESSION_ID = /^session:[0-9a-z-]+$/i;

function rgbHex([r, g, b]: [number, number, number]): string {
	return `#${[r, g, b].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function messageFor(error: unknown): string {
	if (error instanceof RexError) return error.message;
	return sanitizeDisplayText(error instanceof Error ? error.message : String(error)) || "Rex could not focus that pane.";
}

export default function portal(pi: ExtensionAPI) {
	pi.registerCommand("portal", {
		description: "Jump to another Pi agent in this Rex session",
		handler: async (_args, ctx: ExtensionCommandContext) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("/portal needs the interactive terminal.", "info");
				return;
			}
			const sessionId = process.env.REX_SESSION?.trim();
			if (!sessionId || !SESSION_ID.test(sessionId)) {
				ctx.ui.notify("/portal needs Rex (REX_SESSION is not set).", "info");
				return;
			}
			const currentBlockId = process.env.REX_BLOCK?.trim() || undefined;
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
			let surface: PortalSurface | undefined;
			const result = await ctx.ui.custom<PortalResult>(
				(tui, theme, keybindings, done) => {
					surface = new PortalSurface({
						theme,
						height: () => tui.terminal.rows,
						requestRender: () => tui.requestRender(),
						load: async (signal) =>
							buildPortalSnapshot(await loadPortal(sessionId, currentBlockId, defaultRexRunner, signal), currentBlockId),
						focus: async (target, signal) => {
							try {
								await focusBlock(sessionId, target.blockId, defaultRexRunner, signal);
								return { ok: true };
							} catch (error) {
								return { ok: false, message: messageFor(error) };
							}
						},
						close: done,
						keys: {
							up: (data) => keybindings.matches(data, "tui.select.up"),
							down: (data) => keybindings.matches(data, "tui.select.down"),
							pageUp: (data) => keybindings.matches(data, "tui.select.pageUp"),
							pageDown: (data) => keybindings.matches(data, "tui.select.pageDown"),
							confirm: (data) => keybindings.matches(data, "tui.select.confirm"),
							cancel: (data) => keybindings.matches(data, "tui.select.cancel"),
						},
						paintBorder: (text, x, y, width, height) => {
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
			surface?.dispose();
			if (result?.action === "stay") ctx.ui.notify("You’re already here.", "info");
		},
	});
}
