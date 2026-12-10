import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  matchesKey,
  rgbColor,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Color,
  type Component,
  type KeybindingsManager,
  type TUI,
} from "@earendil-works/pi-tui";
import { rememberFrameCopy } from "pi-agent-contracts/copy";
import { categoryPalette, MeterState, meterWhite, type MeterPalette } from "./meter.ts";
import type { ContextCategory, ContextSnapshot } from "./model.ts";

const frameDir = dirname(createRequire(import.meta.url).resolve("pi-embeddable-frame"));
const { framePlacement, frameRows, hintBar, placeWidth, railRows } = await import(
  pathToFileURL(join(frameDir, "primitives.js")).href
) as typeof import("pi-embeddable-frame/primitives");
const PANEL = framePlacement("panel");

type Page = "context" | "sources" | "session" | "compaction";
const PAGES: Page[] = ["context", "sources", "session", "compaction"];
const PAGE_LABELS: Record<Page, string> = { context: "Context", sources: "Sources", session: "Session", compaction: "Compaction" };

/** Smooth settling cadence while bar widths or focus move; stops cleanly once settled (Law 9). */
const MOTION_MS = 33;

export function formatTokens(value: number): string {
  const amount = Math.max(0, Math.round(value));
  if (amount < 1_000) return String(amount);
  if (amount < 10_000) return `${(amount / 1_000).toFixed(1)}k`;
  if (amount < 1_000_000) return `${Math.round(amount / 1_000)}k`;
  if (amount < 10_000_000) return `${(amount / 1_000_000).toFixed(1)}M`;
  return `${Math.round(amount / 1_000_000)}M`;
}

function formatCost(value: number): string {
  if (value <= 0) return "$0";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

function oneLine(value: unknown): string {
  return String(value ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
}

function padded(text: string, width: number): string {
  const clipped = truncateToWidth(text, Math.max(0, width), "…");
  return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

/** Overlay height within Frame's panel budget (phone and desktop safe). */
export function dashboardHeight(terminalRows: number): number {
  return Math.max(10, Math.min(42, PANEL.rows(terminalRows) + 2));
}

export class ContextDashboard implements Component {
  private page: Page = "context";
  private selected = 0;
  /** Focus is shown in the meter only after the user navigates the source list. */
  private focused = false;
  private scroll = 0;
  private snapshot: ContextSnapshot;
  private readonly meter = new MeterState();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private last = Date.now();
  private disposed = false;
  private copyRevision = 0;
  private colors = new Map<string, Color>();
  private palette: MeterPalette;

  constructor(
    private readonly collect: () => ContextSnapshot,
    private readonly tui: Pick<TUI, "terminal" | "requestRender">,
    private readonly theme: Theme,
    private readonly keys: KeybindingsManager,
    private readonly done: () => void,
  ) {
    const light = (theme as { appearance?: string }).appearance === "light";
    const colors = (theme as { colors?: Partial<Record<string, Color>> }).colors;
    this.palette = {
      background: light ? rgbColor(250, 250, 250) : rgbColor(14, 14, 18),
      free: colors?.text ?? (light ? rgbColor(30, 30, 30) : rgbColor(220, 220, 220)),
      reserve: colors?.warning ?? rgbColor(230, 160, 60),
      white: light ? rgbColor(20, 20, 28) : meterWhite,
    };
    this.accent = colors?.accent ?? rgbColor(170, 130, 255);
    this.light = light;
    this.snapshot = collect();
    this.applySnapshot();
    this.schedule();
  }

  private readonly accent: Color;
  private readonly light: boolean;

  private applySnapshot(): void {
    const ids = this.snapshot.categories.map(c => c.id);
    this.colors = categoryPalette(ids, this.accent, this.light);
    const window = Math.max(1, this.snapshot.model.contextWindow || this.snapshot.usedTokens || 1);
    const used = Math.min(window, this.snapshot.usedTokens);
    const total = Math.max(1, this.snapshot.categories.reduce((sum, c) => sum + c.tokens, 0));
    this.selected = Math.max(0, Math.min(this.categories.length - 1, this.selected));
    this.meter.model = {
      segments: this.categories.map(c => ({ id: c.id, fraction: c.tokens / total * used / window, color: this.colors.get(c.id)! })),
      reserveFrom: this.snapshot.compaction.enabled ? Math.max(0, Math.min(1, (window - this.snapshot.reserveRemainingTokens) / window)) : undefined,
      focus: null,
    };
    this.syncFocus();
  }

  /** Empty categories stay in the model but are not worth a row or a seam. */
  private get categories(): ContextCategory[] {
    return this.snapshot.categories.filter(c => c.tokens > 0);
  }

  private syncFocus(): void {
    this.meter.model.focus = this.page === "context" && this.focused ? this.categories[this.selected]?.id ?? null : null;
  }

  /** Work-driven motion while bar widths or focus settle; stops once still (no idle loop). */
  private schedule(): void {
    if (this.disposed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const now = Date.now();
    const moving = this.meter.step((now - this.last) / 1000);
    this.last = now;
    this.tui.requestRender();
    if (!moving) return;
    this.timer = setTimeout(() => this.schedule(), MOTION_MS);
    (this.timer as { unref?: () => void }).unref?.();
  }

  invalidate(): void {}

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private close(): void { this.dispose(); this.done(); }

  handleInput(data: string): void {
    const up = this.keys.matches(data, "tui.select.up") || matchesKey(data, "up");
    const down = this.keys.matches(data, "tui.select.down") || matchesKey(data, "down");
    if (this.keys.matches(data, "tui.select.cancel") || matchesKey(data, "escape") || data === "q" || matchesKey(data, "ctrl+c")) return this.close();
    if (data === "r" || data === "R") { this.snapshot = this.collect(); this.applySnapshot(); }
    else if (/^[1-4]$/.test(data)) { this.page = PAGES[Number(data) - 1]!; this.scroll = 0; }
    else if (matchesKey(data, "left") || matchesKey(data, "shift+tab")) { this.page = PAGES[(PAGES.indexOf(this.page) + PAGES.length - 1) % PAGES.length]!; this.scroll = 0; }
    else if (matchesKey(data, "right") || matchesKey(data, "tab")) { this.page = PAGES[(PAGES.indexOf(this.page) + 1) % PAGES.length]!; this.scroll = 0; }
    else if (this.page === "context" && (up || down)) {
      if (this.focused) this.selected = Math.max(0, Math.min(this.categories.length - 1, this.selected + (up ? -1 : 1)));
      this.focused = true;
    }
    else if (up) this.scroll = Math.max(0, this.scroll - 1);
    else if (down) this.scroll++;
    else if (matchesKey(data, "pageUp")) this.scroll = Math.max(0, this.scroll - 8);
    else if (matchesKey(data, "pageDown") || data === " ") this.scroll += 8;
    else if (matchesKey(data, "home")) this.scroll = 0;
    else return;
    this.syncFocus();
    this.last = Date.now();
    this.schedule();
  }

  render(width: number): string[] {
    const box = Math.max(0, Math.floor(width));
    const cells = placeWidth(box);
    const height = dashboardHeight(this.tui.terminal.rows);
    const framed = cells >= 24;
    const inset = cells >= 32 ? 1 : 0;
    const inner = Math.max(1, framed ? cells - 2 - 2 * inset : cells);
    const bodyHeight = Math.max(1, framed ? height - 2 : height);
    const body = this.body(inner, bodyHeight).slice(0, bodyHeight).map(line => padded(line, inner));
    while (body.length < bodyHeight) body.push(" ".repeat(inner));
    if (!framed) return railRows(body, box);
    const t = this.theme;
    const model = `${this.snapshot.model.id}${this.snapshot.model.thinkingLevel ? ` · ${this.snapshot.model.thinkingLevel}` : ""}`;
    const session = this.snapshot.sessionName || "";
    const rightHint = cells >= 60 ? hintBar([
      { key: "↑↓", label: this.page === "context" ? "source" : "scroll", priority: 2 },
      { key: "←→", label: "page", priority: 1 },
      { key: "r", label: "refresh", priority: 3 },
      { key: "q", label: "close", pin: true },
    ], Math.max(10, Math.floor(cells * 0.48))) : "";
    const rendered = railRows(frameRows({
      theme: t,
      width: cells,
      rows: body,
      inset,
      weight: "heavy",
      color: this.accent,
      corners: {
        topLeft: t.fg("accent", t.bold("Context")),
        ...(session && cells >= 70 ? { topCenter: t.fg("muted", truncateToWidth(oneLine(session), Math.max(8, Math.floor(cells / 4)), "…")) } : {}),
        topRight: t.fg("muted", truncateToWidth(oneLine(model), Math.max(8, Math.floor(cells / 3)), "…")),
        bottomLeft: this.tabs(cells),
        ...(rightHint ? { bottomRight: t.fg("dim", rightHint) } : {}),
      },
    }), box);
    return rememberFrameCopy(this, "context:dashboard", box, rendered, ++this.copyRevision, { inset, rail: 1 });
  }

  private tabs(width: number): string {
    return PAGES.map((page, index) => {
      const label = width < 64 ? `${index + 1}` : `${index + 1} ${PAGE_LABELS[page]}`;
      return page === this.page ? this.theme.fg("accent", this.theme.bold(label)) : this.theme.fg("dim", label);
    }).join(this.theme.fg("dim", width < 64 ? " " : "  "));
  }

  private body(width: number, height: number): string[] {
    if (this.page === "context") return this.contextPage(width, height);
    if (this.page === "sources") return this.sourcesPage(width, height);
    if (this.page === "session") return this.sessionPage(width, height);
    return this.compactionPage(width, height);
  }

  private paint = (text: string, fg: Color, bg?: Color) => this.theme.style(text, bg ? { fg, bg } : { fg });

  private swatch(category: ContextCategory): string {
    const color = this.colors.get(category.id);
    return color ? this.paint("●", color) : "●";
  }

  private contextPage(width: number, height: number): string[] {
    const t = this.theme;
    const s = this.snapshot;
    const meterRows = height >= 22 ? 7 : height >= 16 ? 5 : 3;
    const stat = (value: string, label: string) => `${t.bold(value)} ${t.fg("muted", label)}`;
    const sep = t.fg("dim", " · ");
    const headline = [
      stat(formatTokens(s.usedTokens), `used of ${formatTokens(s.model.contextWindow)}`),
      stat(formatTokens(s.usableFreeTokens), "free"),
      ...(width >= 70 && s.compaction.enabled ? [stat(formatTokens(s.reserveRemainingTokens), "reserve")] : []),
      stat(`${Math.round(s.percent)}%`, "full"),
    ].join(sep);
    const status = s.compaction.overThreshold > 0
      ? t.fg("warning", `${formatTokens(s.compaction.overThreshold)} over compaction threshold`)
      : t.fg("dim", s.usageBasis === "pi estimate" ? "Pi estimate · attribution estimated" : "local estimate");
    const top = visibleWidth(headline) + visibleWidth(status) + 4 <= width ? this.twoSides(headline, status, width) : truncateToWidth(headline, width, "…");
    const intro = ["", top, "", ...this.meter.render(width, meterRows, this.palette, this.paint, id => this.colors.get(id)), ""];
    const room = Math.max(1, height - intro.length);
    const selected = this.categories[this.selected];
    if (!selected) return [...intro, t.fg("dim", "Nothing in context yet.")];
    const content = width >= 84 ? this.contextSplit(width, room, selected) : this.contextStacked(width, room, selected);
    return [...intro, ...content].slice(0, height);
  }

  private contextSplit(width: number, height: number, selected: ContextCategory): string[] {
    const leftWidth = Math.min(40, Math.floor(width * 0.4));
    const rightWidth = Math.max(1, width - leftWidth - 3);
    const left = this.categoryLines(leftWidth, height);
    const right = this.detailLines(selected, rightWidth, height);
    return Array.from({ length: height }, (_, i) => padded(left[i] ?? "", leftWidth) + this.theme.fg("borderMuted", " │ ") + padded(right[i] ?? "", rightWidth));
  }

  private contextStacked(width: number, height: number, selected: ContextCategory): string[] {
    const listHeight = Math.min(this.categories.length, Math.max(3, Math.floor(height * 0.55)));
    const left = this.categoryLines(width, listHeight);
    const right = this.detailLines(selected, width, Math.max(1, height - left.length - 1));
    return [...left, "", ...right].slice(0, height);
  }

  private categoryLines(width: number, height: number): string[] {
    const t = this.theme;
    const categories = this.categories;
    // Keep the selected row in view when the list is taller than its slot.
    const start = Math.max(0, Math.min(this.selected - height + 1, categories.length - height));
    const lines: string[] = [];
    for (const [index, category] of categories.entries()) {
      if (index < start) continue;
      if (lines.length >= height) break;
      const active = index === this.selected;
      const value = formatTokens(category.tokens).padStart(6);
      const percent = this.snapshot.usedTokens > 0 ? `${Math.round(category.tokens / this.snapshot.usedTokens * 100)}%`.padStart(4) : "  0%";
      const labelWidth = Math.max(4, width - 16);
      const marker = active && this.focused ? t.fg("accent", "›") : " ";
      const label = active ? t.bold(padded(category.label, labelWidth)) : t.fg(this.focused ? "muted" : "text", padded(category.label, labelWidth));
      lines.push(`${marker}${this.swatch(category)} ${label} ${t.fg(active ? "text" : "muted", value)}${t.fg("dim", percent)}`);
    }
    return lines;
  }

  private detailLines(category: ContextCategory, width: number, height: number): string[] {
    const t = this.theme;
    const color = this.colors.get(category.id);
    const title = color ? this.paint(category.label, color) : category.label;
    const lines = [
      this.twoSides(t.bold(title), t.bold(formatTokens(category.tokens)), width),
      ...wrapTextWithAnsi(t.fg("dim", category.description), width).slice(0, 2),
      "",
    ];
    if (category.contributors.length === 0) return [...lines, t.fg("dim", "No individually attributable content.")].slice(0, height);
    const room = Math.max(1, height - lines.length);
    const shown = category.contributors.slice(0, category.contributors.length > room ? room - 1 : room);
    for (const c of shown) {
      const detail = c.detail ? t.fg("dim", ` ${oneLine(c.detail)}`) : "";
      lines.push(this.twoSides(`${t.fg("text", oneLine(c.label))}${detail}`, t.fg("muted", formatTokens(c.tokens)), width));
    }
    if (category.contributors.length > shown.length) lines.push(t.fg("dim", `+${category.contributors.length - shown.length} more · 2 Sources`));
    return lines.slice(0, height);
  }

  private sourcesPage(width: number, height: number): string[] {
    const t = this.theme;
    const all = this.snapshot.categories.flatMap(category => category.contributors.map(contributor => ({ category, contributor })))
      .sort((a, b) => b.contributor.tokens - a.contributor.tokens || a.contributor.label.localeCompare(b.contributor.label));
    const rows = ["", this.twoSides(t.fg("accent", t.bold("Largest contributors")), t.fg("dim", `${all.length} items · labels only`), width), ""];
    for (const { category, contributor } of all) {
      const share = this.snapshot.usedTokens > 0 ? contributor.tokens / this.snapshot.usedTokens * 100 : 0;
      const detail = contributor.detail ? t.fg("dim", ` · ${oneLine(contributor.detail)}`) : "";
      rows.push(this.twoSides(`${this.swatch(category)} ${t.fg("text", oneLine(contributor.label))}${detail}`,
        `${t.fg("text", formatTokens(contributor.tokens).padStart(6))} ${t.fg("dim", `${share.toFixed(1).padStart(5)}%`)}`, width));
    }
    if (!all.length) rows.push(t.fg("dim", "No attributable items yet."));
    return this.scrolled(rows, height, width);
  }

  private sessionPage(width: number, height: number): string[] {
    const t = this.theme;
    const session = this.snapshot.session, totals = session.totals;
    const rows = [
      "",
      this.twoSides(t.fg("accent", t.bold("Recorded session usage")), t.fg("dim", "all branches · provider-reported"), width),
      "",
      this.statRow("Input · output", `${formatTokens(totals.input)} · ${formatTokens(totals.output)}`, width),
      this.statRow("Cache read · write", `${formatTokens(totals.cacheRead)} · ${formatTokens(totals.cacheWrite)}`, width),
      this.statRow("Reasoning", formatTokens(totals.reasoning), width),
      this.statRow("Cost", totals.costKnown ? formatCost(totals.cost) : "unknown", width),
      this.statRow("Messages · user · assistant", `${session.projectedMessages} · ${session.userMessages} · ${session.assistantMessages}`, width),
      this.statRow("Tool calls · errors", `${session.toolCalls} · ${session.toolErrors}`, width),
      this.statRow("Context edits", `${session.contextEdits} · ${session.omittedEntries} omitted · ${session.replacedEntries} replaced`, width),
      "",
      t.fg("accent", t.bold("Models")),
    ];
    if (!session.models.length) rows.push(t.fg("dim", "No model usage recorded yet."));
    for (const m of session.models) {
      rows.push(this.twoSides(t.fg("text", m.key), t.fg("muted", `${m.requests} req · ${formatTokens(m.totalTokens)} · ${m.costKnown ? formatCost(m.cost) : "cost unknown"}`), width));
    }
    rows.push("", t.fg("accent", t.bold("Tools")));
    if (!session.tools.length) rows.push(t.fg("dim", "No tool calls recorded yet."));
    for (const tool of session.tools) {
      rows.push(this.twoSides(t.fg("text", tool.name), t.fg("muted", `${tool.calls} calls · ${tool.errors} errors · ${formatTokens(tool.resultTokens)} out`), width));
    }
    return this.scrolled(rows, height, width);
  }

  private compactionPage(width: number, height: number): string[] {
    const t = this.theme, value = this.snapshot.compaction;
    const status = !value.enabled ? t.fg("muted", "manual only") : value.overThreshold > 0 ? t.fg("warning", "threshold crossed") : t.fg("success", "ready");
    const rows = [
      "",
      this.twoSides(t.fg("accent", t.bold("Compaction")), status, width),
      t.fg("dim", "The reserve decides when Pi compacts; it is not content sent to the model."),
      "",
      this.statRow("Threshold", `${formatTokens(value.thresholdTokens)} of ${formatTokens(this.snapshot.model.contextWindow)}`, width),
      this.statRow(value.overThreshold > 0 ? "Over threshold" : "Until threshold", formatTokens(value.overThreshold || value.beforeThreshold), width),
      this.statRow("Reserve · keep recent", `${formatTokens(value.reserveTokens)} · ${formatTokens(value.keepRecentTokens)}`, width),
      this.statRow("Compactions active · total", `${value.activeCompactions} · ${value.totalCompactions}`, width),
      this.statRow("Branch summaries active · total", `${value.activeBranchSummaries} · ${value.totalBranchSummaries}`, width),
      this.statRow("Hidden custom messages", String(this.snapshot.session.hiddenCustomMessages), width),
      "",
    ];
    if (value.latest) {
      rows.push(t.fg("accent", t.bold("Latest")),
        this.statRow("When", new Date(value.latest.timestamp).toLocaleString(), width),
        this.statRow("Tokens before · summary", `${formatTokens(value.latest.tokensBefore)} · ${formatTokens(value.latest.summaryTokens)}`, width),
        this.statRow("Summarizer", value.latest.fromExtension ? "extension" : "Pi default", width));
    } else rows.push(t.fg("dim", "No compaction recorded in this session."));
    rows.push("", t.fg("dim", "/compact summarizes now · r refreshes here afterwards"));
    return this.scrolled(rows, height, width);
  }

  private statRow(label: string, value: string, width: number): string {
    return this.twoSides(this.theme.fg("muted", label), this.theme.fg("text", value), width);
  }

  private scrolled(lines: string[], height: number, width: number): string[] {
    const max = Math.max(0, lines.length - height);
    this.scroll = Math.max(0, Math.min(this.scroll, max));
    const visible = lines.slice(this.scroll, this.scroll + height);
    if (max > 0 && visible.length) {
      const position = this.theme.fg("dim", `${this.scroll + 1}–${Math.min(lines.length, this.scroll + height)} of ${lines.length}`);
      visible[visible.length - 1] = this.twoSides(visible.at(-1)!, position, width);
    }
    return visible;
  }

  private twoSides(left: string, right: string, width: number): string {
    const rightWidth = visibleWidth(right);
    if (!right) return truncateToWidth(left, width, "…");
    if (rightWidth >= width / 2) return truncateToWidth(`${left}  ${right}`, width, "…");
    return padded(left, Math.max(0, width - rightWidth - 1)) + " " + right;
  }
}
