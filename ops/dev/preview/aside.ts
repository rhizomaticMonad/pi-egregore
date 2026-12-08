/** Live preview of the Aside panel from this checkout.
 *
 * Run it in a Rex pane beside the work:
 *   ops/dev/pi -e ops/dev/preview/aside.ts
 *
 * It mounts the real AsidePanel with sample threads: a named one whose first question is long
 * enough to be cut in the middle of the title, a second aside so the `‹ 1 of 2 ›` counter shows,
 * and a third still answering so the corner's state word can be seen. Asking a question appends
 * a canned exchange instead of calling a model, and nothing is recorded: this is the screen
 * itself, so a person can judge the header before it ships. `/aside-preview` reopens it.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { AsidePanel, type AsideModelChoice, type Exchange, type Thread } from "../../../extensions/pi-egregore/aside.ts";

const now = Date.now();
const LONG = "Keep the release handoff local, or send it to the studio once the notes are written?";

function samples(): { threads: Thread[]; running: Set<Exchange> } {
	const answered: Exchange = { id: "e1", question: LONG, at: now - 60_000,
		answer: "Local, until the notes are written. The studio run is the one that leaves the machine, and the notes are what a reviewer reads first.\n\nNothing needs to move yet: the handoff is local, the record is local, and the boundary you chose is the one this release is about.",
		model: "gpt-5.1" };
	const follow: Exchange = { id: "e2", question: "What does the reviewer read first?", at: now - 30_000,
		answer: "The claim, then the grounds under it. Everything else in the notes is there to keep those two current.", model: "gpt-5.1" };
	const other: Exchange = { id: "e3", question: "Which frame weight marks live work?", at: now - 20_000,
		answer: "Heavy: the Composer, a waiting question, a running call.", model: "gpt-5.1" };
	const busy: Exchange = { id: "e4", question: "Is the dev server still holding port 3000?", at: now };
	return {
		threads: [
			// Unnamed on purpose: the title is its first question, which is long enough to be cut in
			// the middle, so both ends of the rail can be judged at once.
			{ id: "a", exchanges: [answered, follow], model: { provider: "openai", id: "gpt-5.1" } },
			{ id: "b", name: "Frame weight", exchanges: [other] },
			{ id: "c", exchanges: [busy] },
		],
		running: new Set([busy]),
	};
}

const choices = (): AsideModelChoice[] => [
	{ provider: "", id: "", name: "Session model", label: "Session model · follow this session" },
	{ provider: "openai", id: "gpt-5.1", name: "GPT-5.1", label: "GPT-5.1 · openai" },
	{ provider: "anthropic", id: "claude", name: "Claude", label: "Claude · anthropic" },
];

async function open(ctx: any): Promise<void> {
	if (ctx.mode !== "tui") return;
	const { threads, running } = samples();
	const index = { value: 0 };
	await ctx.ui.custom((tui: any, theme: any, _keys: any, done: (value: unknown) => void) => {
		const pending = (thread: Thread) => thread.exchanges.some(exchange => running.has(exchange));
		const panel = new AsidePanel(tui, theme, () => threads, index, pending,
			// The preview answers on its own: no model turn runs, nothing is saved.
			question => {
				const thread = threads[index.value];
				thread.exchanges.push({ id: `local-${thread.exchanges.length}`, question, at: Date.now(),
					answer: "This pane answers on its own. The real aside asks a model and records the answer on the session branch." });
				tui.requestRender();
			},
			choices, {
				copy: async () => "Copied",
				send: () => "Sent to the chat",
				fork: () => done(undefined),
				stop: thread => {
					const active = thread.exchanges.filter(exchange => running.has(exchange));
					active.forEach(exchange => running.delete(exchange));
					return active.length > 0;
				},
				retry: () => {},
				chooseModel: choice => { threads[index.value].model = { provider: choice.provider, id: choice.id }; },
				rename: name => { threads[index.value].name = name || undefined; },
				create: () => { threads.push({ id: `new-${threads.length}`, exchanges: [] }); index.value = threads.length - 1; },
				close: () => done(undefined),
			});
		return panel;
	}, { overlay: false });
}

export default function asidePreview(pi: ExtensionAPI) {
	pi.registerCommand("aside-preview", {
		description: "Open the Aside panel preview",
		handler: async (_args: string, ctx: any) => { await open(ctx); },
	});
	// A pane opened for the preview should already show the preview; `/aside-preview` reopens it.
	pi.on("session_start", (_event: any, ctx: any) => { setTimeout(() => { void open(ctx); }, 0); });
}
