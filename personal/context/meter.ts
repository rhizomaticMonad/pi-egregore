import { colorToOkhsl, mixColors, okhslColor, rgbColor, type Color } from "@earendil-works/pi-tui";

/**
 * Terminal-cell port of fix-storage's BarCanvas (MIT, the fix-storage authors):
 * a dot matrix where each category owns a block of columns sized by its share
 * of the context window. Shares ease toward their targets, focus brightens one
 * block while the rest recede, and a stable per-dot hash gives each cell its
 * brightness class and twinkle phase so the texture shimmers without shifting.
 */

export interface MeterSegment { id: string; fraction: number; color: Color }
export interface MeterModel {
  segments: MeterSegment[];
  /** Window fraction where the compaction reserve begins; undefined when compaction is off. */
  reserveFrom?: number;
  focus: string | null;
}
export interface MeterPalette { background: Color; free: Color; reserve: Color; white: Color }
export type Paint = (text: string, fg: Color, bg?: Color) => string;

const WHITE = rgbColor(255, 255, 255);
const DOT = "●";

/** Stable pseudo-random number in [0, 1) for a grid position (same hash as fix-storage). */
export function hash(a: number, b: number): number {
  let h = Math.imul(a + 374761393, 668265263) ^ Math.imul(b + 1274126177, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 3266489917);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Alpha-composite `color` over the background; alpha above 1 lifts toward white. */
function over(palette: MeterPalette, color: Color, alpha: number): Color {
  if (alpha <= 1) return mixColors(palette.background, color, Math.max(0, alpha), "srgb");
  return mixColors(color, palette.white, Math.min(1, alpha - 1), "srgb");
}

export class MeterState {
  private shown = new Map<string, number>();
  private level = new Map<string, number>();
  private edge = 1;
  private time = 0;
  model: MeterModel = { segments: [], focus: null };

  /** Advance by dt seconds. Returns true while widths, focus or the leading edge are still moving. */
  step(dt: number): boolean {
    dt = Math.min(Math.max(0, dt), 0.1);
    this.time += dt;
    const ease = Math.min(1, dt * 9), fade = Math.min(1, dt * 12);
    let moving = false, growing = false;
    for (const segment of this.model.segments) {
      const from = this.shown.get(segment.id) ?? 0;
      let to = from + (segment.fraction - from) * ease;
      if (Math.abs(segment.fraction - to) < 0.00005) to = segment.fraction; else moving = growing = true;
      this.shown.set(segment.id, to);
      const wanted = this.model.focus === null ? 1 : this.model.focus === segment.id ? 1.15 : 0.4;
      const current = this.level.get(segment.id) ?? 1;
      let next = current + (wanted - current) * fade;
      if (Math.abs(wanted - next) < 0.01) next = wanted; else moving = true;
      this.level.set(segment.id, next);
    }
    // Segments that left the model shrink away instead of vanishing.
    const live = new Set(this.model.segments.map(s => s.id));
    for (const [id, value] of this.shown) {
      if (live.has(id)) continue;
      const to = value * (1 - ease);
      if (to < 0.00005) this.shown.delete(id); else { this.shown.set(id, to); moving = growing = true; }
    }
    // Only width changes light the leading edge; focus changes just fade.
    const edgeWanted = growing ? 1 : 0;
    this.edge += (edgeWanted - this.edge) * Math.min(1, dt * 6);
    if (Math.abs(edgeWanted - this.edge) > 0.01) moving = true; else this.edge = edgeWanted;
    return moving;
  }

  render(columns: number, rows: number, palette: MeterPalette, paint: Paint, colorOf: (id: string) => Color | undefined): string[] {
    columns = Math.max(1, Math.floor(columns));
    const placed: Array<{ id: string; x0: number; x1: number; color: Color; level: number }> = [];
    let x = 0;
    const ids = [...this.model.segments.map(s => s.id), ...[...this.shown.keys()].filter(id => !this.model.segments.some(s => s.id === id))];
    for (const id of ids) {
      const w = (this.shown.get(id) ?? 0) * columns, color = colorOf(id);
      if (color && w >= 0.5) placed.push({ id, x0: x, x1: x + w, color, level: this.level.get(id) ?? 1 });
      x += w;
    }
    const filled = x;
    const reserveAt = this.model.reserveFrom === undefined ? Infinity : this.model.reserveFrom * columns;
    const lines: string[] = [];
    for (let row = 0; row < rows; row++) {
      let line = "", index = 0;
      for (let column = 0; column < columns; column++) {
        const cx = column + 0.5;
        while (index < placed.length && cx >= placed[index]!.x1) index++;
        const segment = placed[index];
        const inside = segment !== undefined && cx >= segment.x0 && cx < segment.x1;
        // A half-cell inset leaves a visible seam between adjacent blocks.
        const within = inside && cx >= segment.x0 + 0.5 && cx <= segment.x1 - 0.5 || inside && segment.x1 - segment.x0 < 1.5;
        if (!within) {
          if (inside) { line += paint(" ", palette.background, over(palette, segment.color, 0.07 * segment.level)); continue; }
          const reserve = cx >= reserveAt;
          line += paint(DOT, over(palette, reserve ? palette.reserve : palette.free, reserve ? 0.16 : 0.07));
          continue;
        }
        const wash = over(palette, segment.color, 0.07 * segment.level);
        const kind = hash(column, row), phase = hash(row + 101, column + 17);
        const twinkle = 0.72 + 0.28 * Math.sin(this.time * (0.8 + phase * 2.6) + phase * 40);
        // Columns near the growing edge burn white while the bar fills.
        const hot = this.edge > 0 ? Math.max(0, 1 - (filled - cx) / 3) * this.edge : 0;
        let fg: Color;
        if (hot > 0 && kind < 0.35 + hot * 0.65) fg = over(palette, palette.white, Math.min(1, 0.6 + hot * 0.4));
        else if (kind < 0.5) fg = over(palette, segment.color, 0.45 * twinkle * segment.level);
        else if (kind < 0.86) fg = over(palette, segment.color, 0.95 * twinkle * segment.level);
        else fg = over(palette, palette.white, Math.min(1, 0.95 * twinkle * Math.min(1, segment.level)));
        line += paint(DOT, fg, wash);
      }
      lines.push(line);
    }
    return lines;
  }
}

/** One coherent family anchored on the theme accent: hues fan out around it at
 * equal OKHSL lightness, with neutral grays for unattributed/overhead slices. */
export function categoryPalette(ids: readonly string[], accent: Color, light: boolean): Map<string, Color> {
  const base = colorToOkhsl(accent).h;
  const neutral = new Set(["extensions", "other"]);
  const offsets = [0, -38, 38, -76, 76, -114, 114];
  const palette = new Map<string, Color>();
  let i = 0;
  for (const id of ids) {
    if (neutral.has(id)) { palette.set(id, okhslColor(base, 0.06, light ? 0.5 + (id === "other" ? 0.12 : 0) : 0.6 - (id === "other" ? 0.14 : 0))); continue; }
    palette.set(id, okhslColor((base + offsets[i % offsets.length]! + 360) % 360, light ? 0.8 : 0.72, light ? 0.48 : 0.68));
    i++;
  }
  return palette;
}

export const meterWhite = WHITE;
