import type { Theme } from "@earendil-works/pi-coding-agent";
import { mixColors, type Color } from "@earendil-works/pi-tui";
import type { FooterPrefs } from "./footer-state.ts";

/** Local calendar date, never an inferred send timestamp. */
export function calendarDay(value: number): string {
  const date = new Date(value), two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
/** One display vocabulary for sourced Sent metadata; callers own the timestamp and slot.
 *  A rendered row asks for the same moment on every frame, so the formatted strings are
 *  kept: Intl formatting is the most expensive thing a rail does, and it never varies for
 *  one timestamp, hour convention and day. Cleared wholesale rather than grown without bound. */
const sentTimes = new Map<string, string>();
export function sentTime(timestamp: number | undefined, prefs: Pick<FooterPrefs, "timestamps"> | undefined, now: number, fullDate = false): string {
  if (!Number.isFinite(timestamp) || timestamp! < 0) return "";
  const hour12 = prefs?.timestamps === "12h";
  const key = `${timestamp}|${hour12 ? 12 : 24}|${fullDate ? 1 : 0}|${calendarDay(now)}`;
  const kept = sentTimes.get(key);
  if (kept !== undefined) return kept;
  const date = new Date(timestamp!);
  // Hour and minute only: a message time is a moment, not a stopwatch.
  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12 });
  const value = fullDate ? `${calendarDay(timestamp!)} ${time}`
    : date.toDateString() === new Date(now).toDateString() ? time
      : `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${time}`;
  if (sentTimes.size >= 512) sentTimes.clear();
  sentTimes.set(key, value);
  return value;
}

/** Just the time: a send glyph beside it drew attention without adding a fact. */
export function sentLabel(time: string): string {
  return time ? ` ${time} ` : "";
}

/** User-send metadata keeps user red; matched assistant metadata uses the Tasks/frame accent exactly. */
export function styledSentLabel(theme: Theme, time: string, color: Color, tone: "user" | "matched" | "quiet"): string {
  const label = sentLabel(time);
  return label ? theme.style(label, { fg: tone === "quiet" ? mixColors(color, theme.colors.muted, .55) : color, bold: true }) : "";
}
