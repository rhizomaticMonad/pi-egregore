import type { Color, OverlayOptions } from "@earendil-works/pi-tui";

export interface FrameTheme {
  style?(text: string, options: any): string;
  colors?: Record<string, any>;
  getColorMode?(): any;
}
export type BorderPainter = (glyph: string, x: number, y: number, width: number, height: number) => string;
export interface FrameCorners {
  topLeft?: string;
  topCenter?: string;
  topRight?: string;
  bottomLeft?: string;
  bottomCenter?: string;
  bottomRight?: string;
}
export interface FrameMotion {
  active: boolean;
  now: number;
  accent?: Color | string;
  startAt?: number;
  /** Pulse duration. Shimmer travels at `speed`, not per lap. */
  periodMs?: number;
  /** Shimmer pace in columns per second (a row counts as two). Defaults to FRAME_SWEEP_SPEED. */
  speed?: number;
  quiet?: boolean;
  /** Let the light pass through rail label text (titles, names, times). Body text never changes. */
  labels?: boolean;
  intensity?: number;
  direction?: "clockwise" | "counterclockwise";
  effect?: "shimmer" | "pulse";
}
export interface FrameOptions {
  theme?: FrameTheme;
  width: number;
  rows: string[];
  corners?: FrameCorners;
  color?: Color | string;
  textColor?: Color | string;
  inset?: number;
  minWidth?: number;
  surface?: (text: string, width: number) => string;
  motion?: FrameMotion;
  /** Heavy for a surface that wants attention now; light (default) for history. */
  weight?: FrameWeight;
  /** Optional per-cell border painter (e.g. Chronomancer energy gyre). Labels and body stay untouched. */
  paintBorder?: BorderPainter;
}
export type FrameWeight = "light" | "heavy";
export interface FrameGlyphs { topLeft: string; topRight: string; bottomLeft: string; bottomRight: string; horizontal: string; vertical: string }
export const FRAME_GLYPHS: Readonly<Record<FrameWeight, Readonly<FrameGlyphs>>>;
export function frameGlyphs(weight?: FrameWeight): Readonly<FrameGlyphs>;
export interface ToolRowOptions {
  theme?: FrameTheme;
  width: number;
  marker?: string;
  markerColor?: Color | string;
  rail?: string;
  railColor?: Color | string;
  name?: string;
  nameWidth?: number;
  target?: string;
  detail?: string;
  notes?: string[];
  indent?: number;
  bold?: boolean;
  /** Treat target as prose that wraps over the lines it needs instead of a one-row label. */
  wrapTarget?: boolean;
  surface?: (text: string, width: number) => string;
}
/** One collapsed tool call as a rail row plus optional indented note rows. */
export function toolRows(options: ToolRowOptions): string[];
export type FrameStatus = "preparing" | "running" | "returned" | "failed" | "cancelled" | "observed";
export interface StatusPresetOptions {
  state: FrameStatus;
  appearance?: "dark" | "light";
  attention?: boolean;
  markers?: Partial<Record<"failed" | "cancelled" | "attention" | "returned" | "running" | "quiet", string>>;
  colors?: Partial<Record<"failed" | "attention" | "returned" | "running" | "quiet", Color | string>>;
  labels?: Partial<Record<FrameStatus, string>>;
}
/** Pure visual mapping. Caller classifies its own state and requests rerenders. */
export function statusPreset(options: StatusPresetOptions): { marker: string; color: Color | string; label: string };
export function frameRail(options: Omit<FrameOptions, "rows" | "corners" | "motion"> & { left?: string; center?: string; right?: string; side?: "top" | "bottom"; row?: number; height?: number }): string;
export function frameRows(options: FrameOptions): string[];
/** Shared shimmer pace, in columns per second; a row counts as two columns. */
export const FRAME_SWEEP_SPEED: number;
/** Truncate a styled label to terminal cells, keeping the ellipsis in the style where it was cut. */
export function fitLabel(value: string, width: number): string;
export function paintFramePerimeter(rows: string[], options: Omit<FrameOptions, "rows" | "corners" | "inset" | "minWidth" | "textColor"> & FrameMotion & { bottom?: number }): string[];

/**
 * The blank column kept at each side of a place. The right column belongs to the host's
 * scrollbar: Pi's fullscreen transcript paints its transient bar in the last column of the
 * scroll view, so a frame drawn to the full width loses its right rule while a hand scrolls.
 * The left column mirrors it so frames sit between equal margins. Draw inside `placeWidth`
 * and leave both rails blank: the bar then has its own column and nothing moves when it
 * appears.
 */
export const RAIL: number;
/** The place's drawing width: the host's width less both rails. */
export function placeWidth(width: number): number;
/** Pad rows out to the width of the place they are painted in, so both rails are blank. */
export function railRows(rows: string[], width: number): string[];

export type FramePlacementKind = "input" | "panel" | "dock" | "transcript";
export interface FramePlacement {
  weight: FrameWeight;
  /** Share of the terminal height the surface may use. */
  share: number;
  /** Options for Pi's ctx.ui.custom: an overlay for panels, in place for the others. */
  custom: { overlay?: boolean; overlayOptions?: OverlayOptions };
}
export const FRAME_PLACEMENTS: Readonly<Record<FramePlacementKind, Readonly<FramePlacement>>>;
/** A placement with its content-row budget for the current terminal height. */
export function framePlacement(kind: FramePlacementKind): FramePlacement & { rows(terminalRows?: number): number };

export type ViewportMode = "phone" | "compact" | "wide";
export function viewportMode(width: number, rows?: number): ViewportMode;
export function isPhoneWidth(width: number, rows?: number): boolean;
export function placeFrame(options: FrameOptions): string[];
export type HintItem = string | { key?: string; label: string; priority?: number; pin?: boolean };
export function hintBar(items: readonly HintItem[], width: number, options?: { separator?: string }): string;
export interface ScrollWindow {
  start: number;
  end: number;
  offset: number;
  above: number;
  below: number;
  position: string;
}
export function scrollWindow(total: number, cursor: number, height: number, currentOffset?: number): ScrollWindow;
export function frameDivider(width: number, theme?: FrameTheme, color?: Color | string): string;
export function sectionHeader(title: string, width: number, theme?: FrameTheme, color?: Color | string, ruleColor?: Color | string): string;
export function inheritSurface(theme: FrameTheme | undefined, text: string, width: number): string;
