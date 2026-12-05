import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { foregroundAnsi, type TerminalColorMode } from "@earendil-works/pi-tui";

/**
 * **Energy**: Chronomancer's depth palette turning round a frame, shared with the Composer so the
 * two move at one speed and in step wherever they are drawn. Its turning, **the gyre**, is the
 * wall clock's: `unix seconds ÷ lap`, in laps. The lap is kept in the energy file Chronomancer's
 * `:settings` writes (`$ENERGY_FILE`, else `energy.json` in `$XDG_CONFIG_HOME` or `~/.config`):
 * `{ "version": 1, "speed": "flow", "lap": 7 }`, `lap` 0 holding still. This mirrors
 * `crates/chronomancer/src/tui/energy.rs` and `veil.rs` (`along`, `held_phase`) in rune-weaver;
 * change them together.
 */

/** The six anchors of the depth palette (`grimoire_core::color::ANCHORS`): red to purple. */
export const ENERGY_ANCHORS = ["#ef4444", "#f97316", "#eab308", "#22c55e", "#3b82f6", "#a855f7"] as const;
/** Columns one lap spans along a frame's held edge (`GYRE_CELLS`). */
export const GYRE_CELLS = 48;
/** Seconds a lap takes when no energy file says otherwise (`GYRE_LAP`, "flow"). */
export const GYRE_LAP = 7;
/** A row counts as two columns of the way round a frame (`GYRE_ROW`). */
const GYRE_ROW = 2;
/** Seconds a change of speed takes to ease into step. */
const EASE = 0.9;
/** Turns are told modulo whole laps, so a wrap never shows. */
const LAPS = 1024;
/** How often the energy file is asked whether it changed. */
const FILE_EVERY = 1000;

type Lab = [number, number, number];

function oklab(hex: string): Lab {
  const lin = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(hex.slice(i, i + 2), 16)));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

function fromOklab([L, a, b]: Lab): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const gamma = (c: number) => {
    c = Math.min(1, Math.max(0, c));
    return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
  };
  return [gamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    gamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    gamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)];
}

const ANCHOR_LAB = ENERGY_ANCHORS.map(oklab);

/** The colour `position` stops round the closed palette, joined by Catmull-Rom through OKLab (`veil::along`). */
export function along(position: number, stops: readonly Lab[] = ANCHOR_LAB): [number, number, number] {
  const n = stops.length;
  const p = ((position % n) + n) % n;
  const at = Math.floor(p) % n, t = p - Math.floor(p), t2 = t * t, t3 = t2 * t;
  const [p0, p1, p2, p3] = [n - 1, 0, 1, 2].map(k => stops[(at + k) % n]);
  const curve = (i: number) => 0.5 * (2 * p1[i] + (p2[i] - p0[i]) * t
    + (2 * p0[i] - 5 * p1[i] + 4 * p2[i] - p3[i]) * t2 + (3 * p1[i] - p0[i] - 3 * p2[i] + p3[i]) * t3);
  return fromOklab([curve(0), curve(1), curve(2)]);
}

/** How far the gyre has turned at `unixSeconds`, in laps: the same in every window. Still stands at zero. */
export function wallTurn(lap: number, unixSeconds: number): number {
  if (!Number.isFinite(lap) || lap <= 0) return 0;
  const laps = unixSeconds / lap;
  return ((laps % LAPS) + LAPS) % LAPS;
}

/** The gyre: the seconds a lap takes, and what is left of the ease from the last change of speed. */
export class Gyre {
  private ease?: { by: number; at: number };
  constructor(public lap = GYRE_LAP) {}
  /** The turn at `nowMs` on the wall clock. */
  turn(nowMs: number): number {
    let lag = 0;
    if (this.ease) {
      const t = Math.min(1, Math.max(0, (nowMs - this.ease.at) / 1000 / EASE));
      lag = this.ease.by * (1 - t * t * (3 - 2 * t));
      if (t >= 1) this.ease = undefined;
    }
    return wallTurn(this.lap, nowMs / 1000) + lag;
  }
  /** A new speed: the colours carry on from where they stand and ease the shorter way into step. */
  setLap(lap: number, nowMs: number): void {
    if (lap === this.lap) return;
    const before = this.turn(nowMs);
    this.lap = lap;
    const gap = before - wallTurn(lap, nowMs / 1000);
    this.ease = { by: gap - Math.round(gap), at: nowMs };
  }
}

/** Where the energy file lives, by the same rule Chronomancer follows. */
export function energyPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.ENERGY_FILE) return env.ENERGY_FILE;
  return join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "energy.json");
}

/** The lap the file keeps; undefined when there is no readable version-1 file. 0 or less holds still. */
export function readEnergyLap(path: string): number | undefined {
  try {
    const kept = JSON.parse(readFileSync(path, "utf8")) as { version?: number; lap?: unknown };
    if ((kept.version ?? 1) !== 1 || typeof kept.lap !== "number" || !Number.isFinite(kept.lap)) return undefined;
    return kept.lap > 0 ? kept.lap : Infinity;
  } catch { return undefined; }
}

/** The one gyre this process turns on, following the energy file as it changes. */
export class SharedGyre {
  private readonly gyre = new Gyre();
  private checked = -Infinity;
  private seen = -1;
  constructor(private readonly path = energyPath(), private readonly every = FILE_EVERY) {}
  private follow(nowMs: number): void {
    if (nowMs - this.checked < this.every) return;
    this.checked = nowMs;
    let changed = 0;
    try { changed = statSync(this.path).mtimeMs; } catch { changed = 0; }
    if (changed === this.seen) return;
    const first = this.seen < 0;
    this.seen = changed;
    const lap = readEnergyLap(this.path) ?? GYRE_LAP;
    if (first) this.gyre.lap = lap; else this.gyre.setLap(lap, nowMs);
  }
  turn(nowMs: number): number { this.follow(nowMs); return this.gyre.turn(nowMs); }
  /** Whether the energy is turning at all: a still lap needs no redraws. */
  moving(nowMs: number): boolean { this.follow(nowMs); return Number.isFinite(this.gyre.lap) && this.gyre.lap > 0; }
}

let shared: SharedGyre | undefined;
export function sharedGyre(): SharedGyre { return shared ??= new SharedGyre(); }
/** Tests turn the Composer on a gyre of their own; undefined goes back to the energy file's. */
export function useSharedGyre(gyre?: SharedGyre): void { shared = gyre; }

/**
 * The energy's phase, in laps, at cell (x, y) of a frame `width` × `height` turning sunwise
 * (`veil::held_phase`): its top edge is phased by column alone, so it shows the same colour in
 * the same column as every held edge in Chronomancer; the rest of the way round closes the loop
 * in whole laps, so the turn never shows a seam.
 */
export function heldPhase(x: number, y: number, width: number, height: number): number {
  if (width < 2 || height < 2) return x / GYRE_CELLS;
  const right = width - 1, bottom = height - 1;
  if (y === 0 || (x !== 0 && x !== right && y !== bottom)) return x / GYRE_CELLS;
  const rows = bottom * GYRE_ROW, span = right;
  const beyond = x === right && y !== bottom ? y * GYRE_ROW
    : y === bottom ? rows + (right - x)
    : rows + span + (rows - y * GYRE_ROW);
  const alongHeld = span / GYRE_CELLS, rest = 2 * rows + span;
  const laps = Math.max(Math.round(alongHeld + rest / GYRE_CELLS), Math.floor(alongHeld) + 1);
  return right / GYRE_CELLS + beyond * (laps - alongHeld) / rest;
}

/** The energy's colour at a cell of the frame, the gyre at `turn`. */
export function energyAt(x: number, y: number, width: number, height: number, turn: number): [number, number, number] {
  return along(ENERGY_ANCHORS.length * (heldPhase(x, y, width, height) - turn));
}

const RULES = new Set([..."─━│┃┌┐└┘┏┓┗┛╭╮╰╯┍┑┕┙┎┒┖┚"]);
// eslint-disable-next-line no-control-regex
const TOKEN = /\x1b(?:\[[0-?]*[ -/]*[@-~]|[\]_P^][\s\S]*?(?:\x07|\x1b\\)|[\s\S])|[\s\S]/gu;
// eslint-disable-next-line no-control-regex
const SGR = /^\x1b\[([0-9;:]*)m$/;

/** The same handful of SGR parameter strings recur on every cell of every frame. */
const foregroundSgr = new Map<string, boolean>();
function setsForeground(params: string): boolean {
  const kept = foregroundSgr.get(params);
  if (kept !== undefined) return kept;
  const sets = params === "" || params.split(";").some(p => p === "0" || p === "39" || p.startsWith("38") || /^(3[0-7]|9[0-7])$/.test(p));
  if (foregroundSgr.size >= 64) foregroundSgr.clear();
  foregroundSgr.set(params, sets);
  return sets;
}

/**
 * Recolours the frame's rules in the energy, cell by cell; labels and words keep their own ink.
 * Row `y` of a frame `width` × `height`; ANSI and cursor markers pass through untouched.
 */
export function energizeRow(line: string, y: number, width: number, height: number, turn: number,
  mode: TerminalColorMode, cellWidth: (text: string) => number): string {
  let x = 0, out = "", ink = "\x1b[39m";
  for (const [token] of line.matchAll(TOKEN)) {
    if (token.startsWith("\x1b")) {
      const sgr = SGR.exec(token);
      if (sgr && setsForeground(sgr[1])) ink = token;
      out += token;
      continue;
    }
    if (RULES.has(token) && x < width) {
      const [r, g, b] = energyAt(x, y, width, height, turn);
      out += foregroundAnsi({ kind: "rgb", r, g, b }, mode) + token + ink;
    } else out += token;
    x += cellWidth(token);
  }
  return out;
}
