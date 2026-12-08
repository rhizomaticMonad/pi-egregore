import { stripVTControlCharacters } from "node:util";
import { AssistantMessageComponent, UserMessageComponent, type Theme } from "@earendil-works/pi-coding-agent";
import { frameRows, fitLabel, placeWidth, railRows, RAIL } from "../../lib/frame.ts";
import { mixColors, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { assistantFrameColor, composerSurface, userFrameColor } from "./composer-style.ts";
import { clean, type FooterPrefs } from "./footer-state.ts";
import { calendarDay, sentTime, styledSentLabel } from "./sent-metadata.ts";
import { activeTranscript, assistantIdentity } from "./transcript-presentation.ts";
import { nativeMessageFacts, type NativeMessageNode as MessageComponent } from "./native-message-adapter.ts";
import { messageBodyRows } from "./message-spacing.ts";
import { forgetCopyProjection, projectFrameCopy, rememberCopyProjection } from "./native/copy-projection.ts";

/** Remove background paint without consuming foreground payloads, OSC links or zones. */
export function terminalBackground(text: string): string {
  return text.replace(/\x1b\[([0-9;:]*)m/g, (escape, params: string) => {
    const parts = params.split(";"), out: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      const code = Number(parts[i].split(":")[0]);
      if (code === 38 || code === 48 || code === 58) {
        const count = parts[i].includes(":") ? 0 : parts[i + 1] === "2" ? 4 : parts[i + 1] === "5" ? 2 : 0;
        if (code === 48) out.push("49"); else out.push(...parts.slice(i, i + count + 1));
        i += count;
      } else out.push(code >= 40 && code <= 47 || code >= 100 && code <= 107 ? "49" : parts[i]);
    }
    return out.length ? `\x1b[${out.join(";")}m` : escape;
  });
}

/** Whether two rendered row lists are identical. Native rows arrive as fresh arrays whose
 * strings are shared with the Markdown cache, so this is a scan of references, not content. */
function sameRows(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Instance-only decoration of Pi's exported native user/assistant message components.
 * No message rewriting, duplicate transcript entries, core edits or global patch.
 */
export class SentMessageFrames {
  private mounted = new Map<MessageComponent, () => void>();
  private timestamps = new Map<MessageComponent, number>();
  /** Time since your previous message, when it is long enough to orient by. */
  private gaps = new Map<MessageComponent, number>();
  private presentation?: { prefs?: FooterPrefs; users?: { text: string; timestamp: number }[]; replies?: Map<number, number>; chronomancerDay?: string };
  sync(root: Component & { children?: Component[] }, theme: () => Theme,
    thinkingMotion?: () => { active: boolean; now: number; startAt: number },
    presentation?: () => { prefs?: FooterPrefs; users?: { text: string; timestamp: number }[]; replies?: Map<number, number>; chronomancerDay?: string }): boolean {
    const found = new Set<MessageComponent>(), visited = new Set<Component>();
    const visit = (node: Component, depth: number) => {
      if (visited.has(node) || depth > 16) return;
      visited.add(node);
      if (node instanceof UserMessageComponent || node instanceof AssistantMessageComponent) { found.add(node); return; }
      const children = (node as Component & { children?: Component[] }).children;
      if (Array.isArray(children)) for (const child of children) visit(child, depth + 1);
    };
    visit(root, 0);
    let changed = false;
    for (const [node, dispose] of this.mounted) if (!found.has(node) || !nativeMessageFacts(node)) { dispose(); this.mounted.delete(node); this.timestamps.delete(node); changed = true; }
    // Associate user components with session messages in transcript order. Repeated
    // identical texts consume distinct entries; synthetic skill blocks have no match.
    this.presentation = presentation?.();
    const users = this.presentation?.users ?? [];
    const taken = new Set<number>();
    for (const node of found) if (node instanceof UserMessageComponent) {
      const facts = nativeMessageFacts(node);
      const index = facts?.kind === "user" ? users.findIndex((entry, i) => !taken.has(i) && entry.text === facts.text) : -1;
      if (index >= 0) {
        taken.add(index); this.timestamps.set(node, users[index].timestamp);
        const gap = index > 0 ? users[index].timestamp - users[index - 1].timestamp : 0;
        if (gap >= GAP_MS) this.gaps.set(node, gap); else this.gaps.delete(node);
      } else { this.timestamps.delete(node); this.gaps.delete(node); }
    }
    for (const node of found) {
      if (this.mounted.has(node) || !nativeMessageFacts(node)) continue;
      const original = node.render, hadOwn = Object.hasOwn(node, "render");
      const originalMouse = node.handleMouse, hadMouse = Object.hasOwn(node, "handleMouse");
      let active = true, framedWidth = -1, removedTop = 0, removedBottom = 0, padding = 0, copyRevision = 0;
      const mouse: typeof node.handleMouse = event => {
        // Frames are painted inside the place; the rail column is not part of the message.
        const painted = placeWidth(event.width);
        if (!active || framedWidth !== painted) return originalMouse.call(node, event);
        // The place's left rail and the frame's two edge columns are not message cells.
        if (event.x <= 1 || event.x >= painted || event.y <= padding || event.y >= event.height - 1 - padding) return undefined;
        return originalMouse.call(node, { ...event, x: event.x - 2, y: event.y - 1 - padding + removedTop,
          width: painted - 2, height: event.height - 2 - 2 * padding + removedTop + removedBottom });
      };
      // An unchanged message is not re-framed. Pi's Container walks every child on every
      // animated tick, so without this the decoration cost grows with the transcript forever
      // (measured: 0.8 ms per message pair, linear, ~200 ms/frame at 240 messages). A hit
      // skips the frame paint AND the copy projection; it is validated against the native
      // rows it was drawn from, so any host content change — including the thinking-block
      // toggle, which repaints without invalidating — is caught.
      let cache: {
        box: number; theme: Theme; density: string; assistantLabel: string; showSent: boolean;
        sentPosition: string; label: string; timestamp: number | undefined; day: string;
        fullDate: boolean; gap: number | undefined; native: readonly string[];
        rows: string[]; framedWidth: number; removedTop: number; removedBottom: number; padding: number;
      } | undefined;
      const render = (width: number) => {
        // Draw inside the place: the rightmost column stays free for the host's scrollbar.
        // `box` stays the message's own width: framing thresholds and the copy projection
        // key on it, while drawing narrows by the rail.
        const box = width;
        width = placeWidth(width);
        framedWidth = -1;
        removedTop = 0; removedBottom = 0; padding = 0;
        const facts = nativeMessageFacts(node);
        if (!active || box < 12 || !facts) { forgetCopyProjection(node); return railRows(original.call(node, width), box); }
        const nativeLines = original.call(node, width - 2);
        if (!nativeLines.length) { forgetCopyProjection(node); return nativeLines; }
        const density = this.presentation?.prefs?.density ?? "spaced";
        const streaming = facts.kind === "assistant" && facts.streaming;
        const t = theme(), assistant = node instanceof AssistantMessageComponent;
        const options = this.presentation, style = activeTranscript(options?.prefs);
        // The corner names the speaker, not the model: the Composer's footer owns which model
        // runs, and repeating it on every reply read as noise. The recorded model stays with the
        // session entry, where the turn's own facts live.
        const label = fitLabel(assistant ? "Assistant" : clean(options?.prefs?.displayName ?? "jordan") || "jordan", box - 6);
        // A reply's time is when it finished (its recorded session entry), never its start; none while streaming.
        const timestamp = facts.kind === "assistant"
          ? facts.streaming || facts.timestamp === undefined ? undefined : options?.replies?.get(facts.timestamp)
          : this.timestamps.get(node);
        const now = Date.now();
        // The sent label is the only part of a still frame that moves on its own, and
        // formatting it costs ~150 us. `sentTime` uses the clock only to decide whether a
        // moment is today (time alone) or another day (date and time), so the calendar day
        // is the exact input — not the minute, which would repaint every still frame 60
        // times an hour for an unchanged label.
        const day = calendarDay(now);
        const fullDate = !!options?.chronomancerDay && options.chronomancerDay !== day;
        const gap = this.gaps.get(node);
        // A streaming reply carries the moving sweep and must never be reused.
        if (!streaming && cache && cache.box === box && cache.theme === t && cache.density === density
          && cache.assistantLabel === style.chat.assistantLabel && cache.showSent === style.chat.showSent
          && cache.sentPosition === style.chat.sentPosition && cache.label === label
          && cache.timestamp === timestamp && cache.day === day && cache.fullDate === fullDate
          && cache.gap === gap && sameRows(cache.native, nativeLines)) {
          framedWidth = cache.framedWidth;
          removedTop = cache.removedTop; removedBottom = cache.removedBottom; padding = cache.padding;
          return cache.rows;
        }
        const lines = [...nativeLines];
        // Pi anchors prompt zones to the first and last row of a message and strips
        // them only at column 0. Keep that contract when trimming: a marker left in
        // the middle of a content row is not a prompt start, so a terminal that acts
        // on semantic prompts can wipe that row, and Pi's own prompt jump never
        // matches it.
        const zoneStart: string[] = [], zoneEnd: string[] = [];
        // Remove only the host-owned edge rows, then apply one symmetric Egregore
        // padding contract. Keep internal Markdown/thinking gaps and OSC zones.
        if (lines.length > 1 && !stripVTControlCharacters(lines[0]).trim()) {
          zoneStart.push(...(lines[0].match(/\x1b]133;A\x07/g) ?? [])); lines.shift(); removedTop++;
        }
        // Native user messages alone append a blank interior row.
        if (node instanceof UserMessageComponent && lines.length > 1 && !stripVTControlCharacters(lines.at(-1)!).trim()) {
          zoneEnd.push(...(lines.pop()!.match(/\x1b]133;[A-Z]\x07/g) ?? []));
          removedBottom++;
        }
        // Image placement is protocol-specific: never prefix graphics payloads.
        if (lines.some(line => /\x1b(?:_G|\]1337;File=|P)/.test(line)) || lines.some(line => visibleWidth(line) > width - 2)) {
          forgetCopyProjection(node);
          return railRows(original.call(node, width), box);
        }
        framedWidth = width;
        padding = density === "compact" ? 0 : 1;
        // Streaming motion sweeps a soft shadow along the plain frame (a text-toward-text shimmer would be invisible).
        const color = assistant ? assistantFrameColor(t) : userFrameColor(t);
        const time = style.chat.showSent ? sentTime(timestamp, options?.prefs, now, fullDate) : "";
        const motion = facts.kind === "assistant" && facts.streaming
          ? thinkingMotion?.() : undefined;
        const framed = frameRows({ theme: t, width, rows: messageBodyRows(lines.map(terminalBackground), density), color,
          corners: { topLeft: assistant ? assistantIdentity(t, ` ${label} `, color, style) : t.style(` ${label} `, { fg: color, bold: true }),
            ...(!assistant && gap !== undefined && box >= 40 ? { topCenter: t.fg("dim", ` ${gapLabel(gap)} `) } : {}),
            [style.chat.sentPosition]: styledSentLabel(t, time, color, assistant ? "matched" : "user") },
          surface: (text, cells) => composerSurface(t, text, cells),
          motion: motion ? { ...motion, accent: mixColors(color, t.colors.dim, .6), labels: true } : undefined });
        // The frame's own corner rows replace the removed host padding rows, so they
        // become the message's start and end line. The place's left rail is part of
        // the painted row, so prepend the zone markers after it: the host finds every
        // prompt marker at column 0, while the rail stays the first visible cell.
        const painted = railRows(framed, box);
        if (zoneStart.length) painted[0] = zoneStart.join("") + painted[0];
        if (zoneEnd.length) painted[painted.length - 1] = zoneEnd.join("") + painted[painted.length - 1];
        const rows = rememberCopyProjection(node, box, painted,
          projectFrameCopy("pi-egregore:chat", box, painted, ++copyRevision, { padding, rail: RAIL }));
        // Only a still frame is reusable; it is keyed on every input the paint read.
        if (!streaming) cache = { box, theme: t, density, assistantLabel: style.chat.assistantLabel,
          showSent: style.chat.showSent, sentPosition: style.chat.sentPosition, label, timestamp, day,
          fullDate, gap, native: nativeLines, rows, framedWidth, removedTop, removedBottom, padding };
        return rows;
      };
      node.render = render; node.handleMouse = mouse; node.invalidate();
      this.mounted.set(node, () => {
        active = false; forgetCopyProjection(node);
        if (node.render === render) {
          if (hadOwn) node.render = original;
          else delete (node as unknown as { render?: unknown }).render;
        }
        if (node.handleMouse === mouse) {
          if (hadMouse) node.handleMouse = originalMouse;
          else delete (node as unknown as { handleMouse?: unknown }).handleMouse;
        }
        node.invalidate();
      });
      changed = true;
    }
    return changed;
  }
  dispose(): void { for (const dispose of this.mounted.values()) dispose(); this.mounted.clear(); this.timestamps.clear(); this.gaps.clear(); this.presentation = undefined; }
}

/** A pause between your messages worth marking: half an hour or more. */
export const GAP_MS = 30 * 60_000;
/** "45 min later", "2 h later", "3 days later". */
export function gapLabel(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min later`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h later`;
  const days = Math.round(hours / 24);
  return days === 1 ? "a day later" : `${days} days later`;
}
