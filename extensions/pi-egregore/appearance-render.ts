import type { Theme } from "@earendil-works/pi-coding-agent";
import { mixColors, parseColor, sliceByColumn, truncateToWidth, visibleWidth, type Color } from "@earendil-works/pi-tui";
import { frameRail, fitLabel } from "../../lib/frame.ts";
import { COMPOSER_WEIGHT } from "./composer-style.ts";
import { basename } from "node:path";
import { ELEMENTS, IDENTITY, STATE_TEXT, type ElementId, type Position, type AppearanceState, type AppearanceColor, type AppearanceHit } from "./appearance.ts";
import { clean, duration, gitLabel, homePath, FOOTER_DEFAULTS } from "./footer-state.ts";
import { calendarDay, sentTime } from "./sent-metadata.ts";
import { contextText, decorateFooterPart } from "./footer-view.ts";
import { COMPOSER_ICONS } from "./composer-icons.ts";
import type { EgregoreState } from "./state.ts";
import { selectionHighlight } from "./footer-selection.ts";
import { emberStatus, statusWithTools } from "./composer-ember.ts";
import { sessionBadge } from "./composer-title.ts";
import { attentionSummary } from "pi-agent-contracts/attention";
import { hue, identityColor, isHue } from "./theme-hues.ts";

export function currentAppearanceState(egregore: EgregoreState): AppearanceState {
  if (egregore.footerPickerOpen && egregore.appearancePreview?.state) return egregore.appearancePreview.state;
  return egregore.railStatus?.().state ?? (egregore.compacting ? "compacting" : egregore.clock.active ? (egregore.blockingPromptDepth ?? egregore.promptDepth) && !egregore.footerPickerOpen ? "waiting" : egregore.tools.size ? "tools" : egregore.phase
    : egregore.clock.interrupted ? "interrupted" : egregore.clock.timing?.outcome === "error" ? "error" : egregore.clock.timing?.outcome === "stopped" ? "stopped" : egregore.clock.timing?.outcome === "done" ? "done" : "idle");
}
export function appearanceColor(theme: Theme, value: AppearanceColor | undefined, frame: Color = theme.colors.accent, automatic = frame): Color {
  if (!value || value === "auto") return automatic;
  if (value === "frame") return frame;
  if (value === "quiet") return mixColors(frame, theme.colors.muted, .45);
  if (value.startsWith("#")) return parseColor(value);
  if (isHue(value)) return hue(theme, value);
  return theme.colors[value as "accent" | "text" | "muted" | "warning"] ?? frame;
}
/** The Composer frame is the user's color, always. Chronomancer marks its mode in red (a state signal,
 *  like an error, not a preference); the /egregore live preview shows the normal frame. */
export function appearanceBorder(theme: Theme, egregore: EgregoreState): Color {
  if (egregore.chronomancerDay && !egregore.footerPickerOpen) return hue(theme, "red");
  return identityColor(theme, "user");
}
interface Piece { id: ElementId; text: string; priority: number; color: Color; bold: boolean }
export function appearanceValues(egregore: EgregoreState, width: number, now: number): Record<ElementId, string> {
  const p = egregore.layout ?? FOOTER_DEFAULTS, data = egregore.appearanceData?.();
  const state = currentAppearanceState(egregore), simulated = egregore.footerPickerOpen && !!egregore.appearancePreview?.state;
  let status = simulated ? STATE_TEXT[state] : egregore.railStatus?.().text ?? STATE_TEXT[state];
  status = p.appearance?.states[state]?.text ?? status;
  if (!simulated && egregore.clock.active && !egregore.promptDepth && state !== "waiting" && p.run !== "off" && p.timing !== "hidden") {
    status += ` ${duration(egregore.railRunElapsed?.(now) ?? egregore.clock.elapsed(now))}`;
  }
  if (!simulated && state === "tools") status = statusWithTools(status, egregore);
  const sent = egregore.lastUserSentAt?.();
  const lastSendTime = sentTime(sent, p, now, !!egregore.chronomancerDay && egregore.chronomancerDay !== calendarDay(now));
  const attention = egregore.attention ? attentionSummary(egregore.attention) : undefined;
  return {
    status: !simulated && egregore.chronomancerDay ? "" : status, // The path marker leads, so a long title truncates before it.
    attention: attention?.text ?? "",
    session: (egregore.pathLabel?.() ? `⑂ ${egregore.pathLabel()} · ` : "") + (data?.session || "Untitled session"), sentTime: lastSendTime,
    directory: p.directory === "folder" ? basename(data?.cwd ?? "") : homePath(data?.cwd ?? ""),
    vim: egregore.appearanceMode ?? "", model: data?.model ?? "", thinking: egregore.thinkingLevel?.() ?? data?.thinking ?? "",
    context: contextText(p, data?.usage, width), git: data?.git ? gitLabel(data.git, p, width < 75) : data?.gitUnavailable ? "—" : "",
    branch: data?.git && !data.git.detached ? data.git.branch : "",
    hint: !egregore.clock.active && !lastSendTime ? clean(egregore.nextHint?.() ?? "") : "",
  };
}
/** Same layout and hit rectangles serve normal rendering and the editing egregore. */
export function appearanceRow(theme: Theme, width: number, egregore: EgregoreState, row: "top" | "bottom" | "footer1" | "footer2", now: number,
  nativeHint = ""): string {
  const design = egregore.layout?.appearance;
  if (!design || width <= 0) return "";
  const border = appearanceBorder(theme, egregore), framed = row === "top" || row === "bottom";
  const inner = Math.max(0, width - (framed ? 2 : 0));
  const values = appearanceValues(egregore, width, now), state = currentAppearanceState(egregore);
  const data = egregore.appearanceData?.(), stateStyle = design.states[state];
  const attentionTone = egregore.attention ? attentionSummary(egregore.attention)?.tone : undefined;
  const positions = ["Left", "Center", "Right"].map(side => `${row}${side}` as Position);
  egregore.appearanceHits = (egregore.appearanceHits ?? []).filter(hit => !positions.includes(hit.position));
  const pieces = (position: Position): Piece[] => (Object.keys(ELEMENTS) as ElementId[])
    .filter(id => design.elements[id].visible && design.elements[id].position === position && values[id])
    .sort((a, b) => design.elements[a].order - design.elements[b].order)
    .map((id, index) => {
      const e = design.elements[id];
      const automatic = id === "status" ? theme.colors[state === "error" ? "error" : ["waiting", "stopped", "interrupted"].includes(state) ? "warning" : state === "done" ? "success" : "accent"]
        : id === "attention" ? theme.colors[attentionTone === "warning" ? "warning" : attentionTone === "error" ? "error" : attentionTone === "success" ? "success" : "muted"]
        : id === "context" && (data?.usage?.percent ?? 0) >= 75 ? theme.colors[(data?.usage?.percent ?? 0) >= 90 ? "error" : "warning"]
        : id === "git" ? theme.colors[data?.git?.conflicts ? "error" : data?.git && data.git.staged + data.git.changed + data.git.untracked ? "warning" : "success"] : border;
      const owner = IDENTITY[id];
      const color = owner ? identityColor(theme, owner) : appearanceColor(theme, id === "status" ? stateStyle?.color ?? e.color : e.color, border, automatic);
      const p = egregore.layout!;
      // Existing saved defaults still say "Sent {value}". Hide only that stock
      // word in Nerd mode; leave deliberate custom templates intact.
      const template = id === "sentTime" && p.icons === "nerd" && e.text === "Sent {value}" ? "{value}" : e.text;
      let text = template.replaceAll("{value}", clean(values[id]));
      if (id === "session" && text) text = ` ${text} `;
      const icon = p.icons === "nerd" ? (COMPOSER_ICONS as Record<string, string>)[id === "branch" ? "git" : id]
        : id === "branch" ? "⑂" : !framed ? ({ directory: "dir", git: "git", session: "session", context: "ctx" } as Record<string, string>)[id] : "";
      // A sent time is a fact, not an action: it carries no send glyph.
      if (icon && (id === "directory" || id === "branch" || !framed)) text = `${icon} ${text}`;
      if (!framed) {
        const tone = id === "git" && data?.git?.conflicts || id === "context" && (data?.usage?.percent ?? 0) >= 90 ? "error"
          : id === "context" && (data?.usage?.percent ?? 0) >= 75 ? "warning" : undefined;
        text = decorateFooterPart(theme, p, { id, text, tone }, index, data?.frame, e.color === "auto" && !owner ? undefined : color);
      }
      return { id, text, priority: e.priority === "high" ? 3 : e.priority === "low" ? 1 : 2, color,
        bold: id === "status" ? stateStyle?.bold ?? e.bold : e.bold };
    });
  const groups = positions.map(pieces);
  if (nativeHint) groups[2] = []; // Native scroll hints always win, regardless of user placement.
  const separator = design.separator;
  const natural = (parts: Piece[]) => parts.length ? parts.reduce((n, part) => n + visibleWidth(part.text), 2) + (parts.length - 1) * visibleWidth(separator) : 0;
  const size = groups.map(natural);
  if (nativeHint) size[2] = visibleWidth(nativeHint) + 2;
  const reserve = Math.max(Math.min(size[0], 22), Math.min(size[2], nativeHint ? size[2] : 16));
  const centerBudget = Math.max(0, Math.min(size[1], inner - 2 * (reserve + 1)));
  const c = centerBudget >= 5 ? centerBudget : 0;
  const side = Math.max(0, Math.floor((inner - c) / 2) - (c ? 1 : 0));
  const rightBudget = c ? side : Math.min(size[2], Math.max(0, inner - Math.min(size[0], 18)));
  const budgets = [c ? side : Math.max(0, inner - rightBudget), c, rightBudget];
  const renderGroup = (parts: Piece[], budget: number) => {
    const sizes = parts.map(part => visibleWidth(part.text) + (part.id === "status" ? 6 : 0));
    const overhead = () => 2 + Math.max(0, sizes.filter(Boolean).length - 1) * visibleWidth(separator);
    let total = sizes.reduce((a, b) => a + b, 0) + overhead();
    while (total > budget && sizes.some(Boolean)) {
      const candidates = sizes.map((size, i) => ({ size, i, priority: parts[i].priority })).filter(x => x.size > 0)
        .sort((a, b) => a.priority - b.priority || b.size - a.size);
      sizes[candidates[0].i]--; total = sizes.reduce((a, b) => a + b, 0) + overhead();
    }
    const hits: Array<{ id: ElementId; x: number; width: number }> = [];
    let content = "", x = 1, previous: ElementId | undefined;
    for (let i = 0; i < parts.length; i++) {
      if (!sizes[i]) continue;
      // Between two parts that speak for the same identity (model · thinking), the separator is theirs too.
      const owner = previous && IDENTITY[previous] && IDENTITY[previous] === IDENTITY[parts[i].id] ? IDENTITY[previous] : undefined;
      if (content) { content += theme.style(separator, { fg: owner ? identityColor(theme, owner) : border }); x += visibleWidth(separator); }
      previous = parts[i].id;
      const part = parts[i];
      const selected = egregore.footerPickerOpen && egregore.appearancePreview?.selected === part.id;
      const styled = part.id === "status"
        ? emberStatus(theme, part.text, state, egregore, now, sizes[i], part.color, part.bold)
        : part.id === "session" ? sessionBadge(theme, fitLabel(part.text, sizes[i]), part.color, part.bold)
        : theme.style(fitLabel(part.text, sizes[i]), { fg: part.color, bold: part.bold });
      const text = styled;
      content += selected ? selectionHighlight(theme, styled, { underline: true, foreground: part.color, phase: egregore.appearancePreview?.shimmer }) : styled;
      hits.push({ id: part.id, x, width: visibleWidth(text) }); x += visibleWidth(text);
    }
    return { text: content && budget >= 3 ? ` ${content} ` : "", hits };
  };
  const rendered = groups.map((parts, i) => renderGroup(parts, budgets[i]));
  if (nativeHint) rendered[2] = { text: fitLabel(` ${nativeHint} `, rightBudget), hits: [] };
  const [left, center, right] = rendered.map(group => group.text);
  const starts = [0, Math.floor((inner - visibleWidth(center)) / 2), inner - visibleWidth(right)];
  for (let i = 0; i < rendered.length; i++) if (rendered[i].text) {
    egregore.appearanceHits.push(...rendered[i].hits.map(hit => ({ ...hit, x: hit.x + starts[i] + (framed ? 1 : 0), position: positions[i] } as AppearanceHit)));
  }
  if (framed) {
    const rail = frameRail({ theme, width, left, center, right, color: border, side: row, weight: COMPOSER_WEIGHT });
    if (!egregore.footerPickerOpen || egregore.appearancePreview?.selected !== "frame") return rail;
    // Highlight the border, not unrelated labels whose custom colors may differ.
    let painted = "", x = 0;
    const gaps = (start: number, size: number) => selectionHighlight(theme, sliceByColumn(rail, start, size), { foreground: border, phase: egregore.appearancePreview?.shimmer });
    for (const hit of egregore.appearanceHits.filter(hit => hit.position.startsWith(row)).sort((a, b) => a.x - b.x)) {
      painted += gaps(x, Math.max(0, hit.x - x)) + sliceByColumn(rail, hit.x, hit.width);
      x = hit.x + hit.width;
    }
    return painted + gaps(x, Math.max(0, visibleWidth(rail) - x));
  }
  if (!left && !center && !right) return "";
  let line = "";
  for (const [i, text] of [left, center, right].entries()) if (text) {
    line += " ".repeat(Math.max(0, starts[i] - visibleWidth(line))) + text;
  }
  return truncateToWidth(line, width, "");
}
