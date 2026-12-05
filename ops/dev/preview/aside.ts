/** Live preview of the real `/btw` aside panel from this checkout.
 *
 * Run it in a Rex pane beside the work:
 *   ops/dev/pi -e ops/dev/preview/aside.ts
 *
 * It mounts the actual AsidePanel with sample threads when the session starts, and
 * /aside-preview opens it again. No model turn, no tool call and no recorded entry: the
 * follow-up answer is scripted locally so the reading/streaming state can be tried. The
 * saved appearance and the live host theme are whatever Pi gives the panel.
 */
import { AsidePanel } from "../../../extensions/pi-egregore/aside.ts";
import { framePlacement } from "../../../lib/frame.ts";

const PLACEMENT = framePlacement("input");
const CANNED = "This is a scripted preview answer. No model is called and nothing is recorded.";
const MODEL = { provider: "preview", id: "m", name: "Preview model", label: "Preview model · preview" };

function samples(): any[] {
  const now = Date.now();
  return [
    { id: "frame", name: "Frame weights", model: { provider: "preview", id: "m" }, exchanges: [
      { id: "f1", question: "Where does the frame weight become a rail?", at: now - 60_000,
        answer: "`frameRows` turns the weight into `━` top and bottom rules; `railRows` pads the body to the place width. The left and right columns stay blank for Pi's scrollbar.",
        sources: ["lib/frame.ts", "grep “frameRows” in lib"] },
      { id: "f2", question: "What did the last commit change?", at: now - 30_000,
        answer: "It replaced the fixed rail width with `placeWidth(width)` and made the host scrollbar its own column.",
        sources: ["$ git log --oneline -n 5"] },
    ] },
    { id: "web", name: "Web read", exchanges: [
      { id: "w1", question: "What does the fetched changelog say?", at: now - 20_000, answer: "",
        note: "The model returned no text (stop: stop). Press t to try again.", sources: ["https://example.com/changelog"] },
    ] },
    { id: "stopped", name: "Stopped early", exchanges: [
      { id: "s1", question: "Summarize the whole plan.", at: now - 10_000,
        answer: "The plan has three steps; the first", stopped: true, sources: ["PLAN.md"] },
    ] },
    { id: "error", name: "Rate limited", exchanges: [
      { id: "e1", question: "Compare the two options.", at: now - 5_000, answer: "", error: "429 Too Many Requests" },
    ] },
  ];
}

export default function asidePreview(pi: any) {
  async function open(ctx: any): Promise<void> {
    if (ctx.mode !== "tui") return;
    const threads = samples(), index = { value: 0 }, timers = new Map<any, ReturnType<typeof setInterval>>();
    let refresh = () => {};
    const pending = (thread: any) => thread.exchanges.some((e: any) => timers.has(e));
    const stop = (thread: any) => {
      const hit = thread.exchanges.filter((e: any) => timers.has(e));
      for (const exchange of hit) { clearInterval(timers.get(exchange)!); timers.delete(exchange); exchange.activity = undefined; }
      refresh();
      return hit.length > 0;
    };
    /** A local, visible answer: the same streaming fields the real loop writes, no model. */
    const simulate = (exchange: any) => {
      const words = CANNED.split(" ");
      let at = 0;
      exchange.answer = ""; exchange.error = undefined; exchange.note = undefined; exchange.sources = undefined; exchange.stopped = undefined;
      const timer = setInterval(() => {
        exchange.answer += (at ? " " : "") + words[at++];
        exchange.activity = at === 1 ? "read extensions/pi-egregore/aside.ts" : at === 4 ? "search “frameRows” in lib" : undefined;
        refresh();
        if (at >= words.length) {
          clearInterval(timer); timers.delete(exchange);
          exchange.activity = undefined; exchange.sources = ["extensions/pi-egregore/aside.ts"];
          refresh();
        }
      }, 120);
      timer.unref?.();
      timers.set(exchange, timer);
    };
    await ctx.ui.custom((tui: any, theme: any, _kb: any, done: (value: unknown) => void) => {
      const panel: any = new AsidePanel(tui, theme, () => threads, index, pending,
        () => { const thread = threads[index.value]; return thread?.model ? MODEL.name : "Session model"; },
        (question: string) => {
          const thread = threads[index.value];
          if (!thread) return;
          const exchange = { id: `p${Date.now()}`, question, answer: "", at: Date.now() };
          thread.exchanges.push(exchange); simulate(exchange);
        },
        () => [{ provider: "", id: "", name: "Session model", label: "Session model · follow this session" }, MODEL],
        {
          copy: async () => "Copied (preview)",
          send: (_thread: any, exchanges: any[]) => `Would insert ${exchanges.length} exchange${exchanges.length === 1 ? "" : "s"} (preview)`,
          fork: () => { panel.dispose(); done({ action: "fork" }); },
          close: () => { panel.dispose(); done({ action: "close" }); },
          stop,
          retry: (exchange: any) => { if (!timers.has(exchange)) simulate(exchange); },
          chooseModel: (choice: any) => { threads[index.value].model = choice ? { provider: choice.provider, id: choice.id } : undefined; refresh(); },
          rename: (name: string) => { threads[index.value].name = name || undefined; },
          create: () => {
            const current = threads[index.value];
            if (current && !current.exchanges.length && !current.name) return;
            threads.push({ id: `t${Date.now()}`, exchanges: [] }); index.value = threads.length - 1;
          },
        });
      refresh = () => tui.requestRender();
      return panel;
    }, PLACEMENT.custom);
    for (const timer of timers.values()) clearInterval(timer);
    timers.clear();
  }

  pi.registerCommand("aside-preview", {
    description: "Open the /btw aside preview",
    handler: async (_args: string, ctx: any) => { await open(ctx); },
  });
  // A pane opened for the preview should already show it; defer one turn so the UI mounts.
  pi.on("session_start", (_event: any, ctx: any) => { setTimeout(() => { void open(ctx); }, 0); });
}
