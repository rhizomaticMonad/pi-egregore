import type { Theme } from "@earendil-works/pi-coding-agent";
import { mixColors, type Color } from "@earendil-works/pi-tui";
import type { FooterPrefs } from "./footer-state.ts";

/** Local calendar date, never an inferred send timestamp. */
export function calendarDay(value: number): string {
  const date = new Date(value), two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
/** One display vocabulary for sourced Sent metadata; callers own the timestamp and slot. */
export function sentTime(timestamp: number | undefined, prefs: Pick<FooterPrefs, "timestamps"> | undefined, now: number, fullDate = false): string {
  if (!Number.isFinite(timestamp) || timestamp! < 0) return "";
  const date = new Date(timestamp!);
  // Hour and minute only: a message time is a moment, not a stopwatch.
  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: prefs?.timestamps === "12h" });
  if (fullDate) return `${calendarDay(timestamp!)} ${time}`;
  return date.toDateString() === new Date(now).toDateString() ? time
    : `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${time}`;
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
