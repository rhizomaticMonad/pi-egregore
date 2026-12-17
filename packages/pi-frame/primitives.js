import { foregroundAnsi, mixColors, parseColor, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

const toColor = value => typeof value === "string" && value.startsWith("#") ? parseColor(value) : value;
const SGR = /\x1b\[[0-9;:]*m/g;
const CUT = "\x1b[0m…\x1b[0m";
const ALL_ANSI = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))/g;
/** Truncate a label to terminal cells. pi-tui resets every style before its ellipsis, which
 * would draw it in the terminal's default color; the ellipsis keeps the style in effect where
 * the label was cut, so a shortened title stays in its own color. */
export function fitLabel(value, width) {
  const out = truncateToWidth(value, Math.max(0, width), "…");
  if (!out.endsWith(CUT)) return out;
  const kept = out.slice(0, -CUT.length);
  // Unstyled text needs no reset, so a caller's surrounding style also colors the ellipsis.
  if (!kept.includes("\x1b")) return kept + "…";
  const codes = kept.match(SGR) ?? [];
  const live = codes.slice(codes.findLastIndex(code => code === "\x1b[0m" || code === "\x1b[m") + 1);
  return kept + "\x1b[0m" + live.join("") + "…\x1b[0m";
}
const fit = fitLabel;
// Every rail asks to fit labels that usually already fit. Cutting one walks its
// graphemes with an ellipsis to discover there is nothing to cut, so say so first.
const trim = (value, width) => visibleWidth(value) <= width ? value : fit(value, Math.max(0, width));
const ink = (theme, glyph, color, bold = false) => color && theme?.style ? theme.style(glyph, { fg: toColor(color), bold }) : glyph;
// Everything a CSI sequence can be, so a label can be measured as the person sees it.
const CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
/** A rail label never touches the rule or the corner: the frame owns one blank cell
 * beside each label, so no caller has to remember to pad one. Padding is idempotent —
 * a styled label that already carries its own space keeps it, and an empty label
 * takes no room at all. */
const room = text => {
  if (!text) return "";
  const plain = text.replace(ALL_ANSI, "");
  if (!plain.trim()) return "";
  return (plain.startsWith(" ") ? "" : " ") + text + (plain.endsWith(" ") ? "" : " ");
};
// Row content may leave text attributes open (Pi's thinking text pads in italics); the frame owns its
// edge, so close bold/dim, italic, underline, inverse and strikethrough before drawing it. Colors stay.
const ATTRIBUTES_OFF = "\x1b[22;23;24;27;29m";
const edge = (theme, glyph, color) => ATTRIBUTES_OFF + ink(theme, glyph, color);
const cover = (row, width, surface) => surface ? surface(row, width) : row + " ".repeat(Math.max(0, width - visibleWidth(row)));
// Bounded drawing metadata, not application state. Ambiguous identical rails keep
// only cells owned by both layouts; unknown rails fall back to physical edges.
const railMasks = new Map();
const rememberRail = (row, width, columns) => {
  const previous = railMasks.get(row);
  const mask = previous?.width === width ? new Set([...columns].filter(x => previous.columns.has(x))) : columns;
  railMasks.set(row, { width, columns: mask });
  if (railMasks.size > 256) railMasks.delete(railMasks.keys().next().value);
  return row;
};

/** Box glyphs by line weight. Every frame is drawn with the heavy rule, the same
 * weight a terminal card is drawn with, so a border reads as a drawn line rather
 * than a hairline. `weight` stays part of the contract: "heavy" marks a surface
 * that wants attention now (an input, a question, live work); light marks history,
 * and both carry that emphasis in color and bold labels. */
// Rounded corners exist only in the thin weight, so a rounded heavy frame paired
// heavy edges with thin corners. One weight all the way round keeps every frame
// honest, and it is the weight the rest of the terminal's rules use.
const HEAVY = Object.freeze({ topLeft: "┏", topRight: "┓", bottomLeft: "┗", bottomRight: "┛", horizontal: "━", vertical: "┃" });
export const FRAME_GLYPHS = Object.freeze({ light: HEAVY, heavy: HEAVY });
export const frameGlyphs = weight => FRAME_GLYPHS[weight === "heavy" ? "heavy" : "light"];

/** Optional, Pi-independent presentation preset. The caller owns state detection and rerenders. */
export function statusPreset({ state = "observed", appearance = "dark", attention = false, markers = {}, colors = {}, labels = {} }) {
  const tone = state === "failed" ? "failed" : state === "cancelled" || attention ? "attention"
    : state === "returned" ? "returned" : state === "running" ? "running" : "quiet";
  const symbol = state === "failed" ? "failed" : state === "cancelled" ? "cancelled"
    : attention ? "attention" : state === "returned" ? "returned" : state === "running" ? "running" : "quiet";
  const palette = appearance === "light"
    ? { failed: "#b4233b", attention: "#895600", returned: "#187444", running: "#096caf", quiet: "#636975" }
    : { failed: "#ff879b", attention: "#efc16c", returned: "#8ed6a7", running: "#80caff", quiet: "#a2a9b5" };
  const defaults = { failed: "×", cancelled: "■", attention: "!", returned: "✓", running: "◉", quiet: "·" };
  return { marker: markers[symbol] ?? defaults[symbol], color: colors[tone] ?? palette[tone], label: labels[state] ?? state };
}

/** Draw a single rail. Labels may contain ANSI styling; every position is optional. */
export function frameRail({ theme, width, left = "", center = "", right = "", side = "top", color, textColor, surface, weight, paintBorder, row = 0, height = 1 }) {
  const g = frameGlyphs(weight);
  width = Math.max(0, Math.floor(width));
  left = room(left);
  center = room(center);
  right = room(right);
  if (width < 4) return cover(trim(left, width), width, surface);
  const inner = width - 2;
  const label = text => textColor ? ink(theme, text, textColor) : text;
  const columns = new Set([0, width - 1]);
  const paintCells = (glyph, count, start) => {
    if (count <= 0) return "";
    if (!paintBorder) return ATTRIBUTES_OFF + ink(theme, glyph.repeat(count), color);
    let out = ATTRIBUTES_OFF;
    for (let i = 0; i < count; i++) out += paintBorder(glyph, start + i, row, width, height);
    return out;
  };
  const paintCorner = (glyph, x) => paintBorder ? ATTRIBUTES_OFF + paintBorder(glyph, x, row, width, height) : ink(theme, glyph, color);
  const rule = (count, start) => {
    for (let x = start; x < start + count; x++) columns.add(x);
    return paintCells(g.horizontal, count, start);
  };
  let content;
  if (center) {
    // Center stays centered in terminal cells, even when the two side labels differ.
    // Side labels yield first; a caller can omit low-priority hints at small widths.
    center = trim(center, inner);
    const start = Math.floor((inner - visibleWidth(center)) / 2);
    const end = start + visibleWidth(center);
    left = trim(left, Math.max(0, start - (start > 0 ? 1 : 0)));
    right = trim(right, Math.max(0, inner - end - (end < inner ? 1 : 0)));
    content = label(left) + rule(start - visibleWidth(left), 1 + visibleWidth(left)) + label(center)
      + rule(inner - end - visibleWidth(right), 1 + end) + label(right);
  } else {
    right = trim(right, Math.max(0, inner - 2));
    left = trim(left, inner - visibleWidth(right));
    content = label(left) + rule(Math.max(0, inner - visibleWidth(left) - visibleWidth(right)), 1 + visibleWidth(left)) + label(right);
  }
  return rememberRail(cover(paintCorner(side === "top" ? g.topLeft : g.bottomLeft, 0) + content
    + (paintBorder ? paintCorner(side === "top" ? g.topRight : g.bottomRight, width - 1) : edge(theme, side === "top" ? g.topRight : g.bottomRight, color)), width, surface), width, columns);
}

/** Frame pre-rendered content without taking over its input, mouse, or focus. */
export function frameRows({ theme, width, rows, corners = {}, color, textColor, inset = 0, minWidth = 4, surface, motion, weight, paintBorder }) {
  const g = frameGlyphs(weight);
  width = Math.max(0, Math.floor(width));
  if (width < minWidth || width < 4) return rows.map(row => cover(fit(row, width), width, surface));
  inset = Math.max(0, Math.min(Math.floor(inset), Math.floor((width - 4) / 2)));
  const inner = width - 2 - 2 * inset;
  const totalHeight = rows.length + 2;
  const content = rows.map((row, index) => {
    const y = index + 1;
    const leftEdge = paintBorder ? paintBorder(g.vertical, 0, y, width, totalHeight) : ink(theme, g.vertical, color);
    const rightEdge = paintBorder ? ATTRIBUTES_OFF + paintBorder(g.vertical, width - 1, y, width, totalHeight) : edge(theme, g.vertical, color);
    return cover(leftEdge + " ".repeat(inset) + cover(fit(row, inner), inner, surface) + " ".repeat(inset) + rightEdge, width, surface);
  });
  const result = [frameRail({ theme, width, left: corners.topLeft, center: corners.topCenter, right: corners.topRight, color, textColor, surface, weight, paintBorder, row: 0, height: totalHeight }),
    ...content, frameRail({ theme, width, left: corners.bottomLeft, center: corners.bottomCenter, right: corners.bottomRight, side: "bottom", color, textColor, surface, weight, paintBorder, row: totalHeight - 1, height: totalHeight })];
  return motion?.active ? paintFramePerimeter(result, { theme, width, bottom: result.length - 1, color, ...motion, surface }) : result;
}

/** Travel pace of every moving frame, in columns per second. A row counts as two columns
 * because terminal cells are about twice as tall as wide, so the light keeps one visual
 * speed around corners and frames of any size move alike. `periodMs` times only pulses. */
export const FRAME_SWEEP_SPEED = 60;
const ROW_COLUMNS = 2;
// Below this the light is invisible; such cells keep their bytes, so a tick rewrites only
// the rows the light actually crosses.
const FAINT = .05;
const ESCAPE = /(\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\)))/;
const BORDER = /^[╭╮╰╯─┏┓┗┛━│┃]$/;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** Foreground (when it is a 24-bit color) and weight in effect after a run of SGR codes. */
function sgrState(codes) {
  let fg, bold = false;
  for (const code of codes) {
    const params = code.slice(2, -1).split(/[;:]/);
    for (let i = 0; i < params.length; i++) {
      const p = params[i];
      if (p === "" || p === "0") { fg = undefined; bold = false; }
      else if (p === "1") bold = true;
      else if (p === "22") bold = false;
      else if (p === "39" || /^(3[0-7]|9[0-7])$/.test(p)) fg = undefined;
      else if (p === "38" || p === "48") {
        const rgb = params[i + 1] === "2", end = i + (rgb ? 4 : 2);
        if (p === "38") fg = rgb ? "#" + params.slice(i + 2, i + 5).map(v => Number(v).toString(16).padStart(2, "0")).join("") : undefined;
        i = end;
      }
    }
  }
  return { fg, bold };
}
/** Recolor the perimeter of an existing frame: its rails and the side edge of each body row.
 * With `labels`, the light also passes through rail label text, which then returns to its own
 * color. Does not move or edit content, and leaves every cell the light does not reach byte-identical. */
export function paintFramePerimeter(rows, { theme, width, bottom = rows.length - 1, color, accent, active = false, now = 0, startAt = 0, periodMs = 3000, speed = FRAME_SWEEP_SPEED, quiet = false, intensity = 1, direction = "clockwise", effect = "shimmer", labels = false, surface } = {}) {
  if (!active || width < 4 || bottom < 1 || !accent) return rows;
  periodMs = Number.isFinite(periodMs) && periodMs > 0 ? periodMs : 3000;
  speed = Number.isFinite(speed) && speed > 0 ? speed : FRAME_SWEEP_SPEED;
  intensity = Number.isFinite(intensity) ? Math.max(0, Math.min(1, intensity)) : 1;
  if (!Number.isFinite(now) || !Number.isFinite(startAt)) return rows;
  const across = width - 1, down = bottom * ROW_COLUMNS, perimeter = 2 * (across + down);
  const elapsed = now - startAt, scale = (quiet ? .4 : 1) * intensity;
  const pulse = (.5 - .5 * Math.cos(((elapsed % periodMs) + periodMs) % periodMs / periodMs * 2 * Math.PI)) * scale;
  const travelled = ((elapsed / 1000 * speed) % perimeter + perimeter) % perimeter;
  const sign = direction === "counterclockwise" ? -1 : 1;
  const head = sign < 0 ? perimeter - travelled : travelled;
  const strength = (x, y) => {
    if (effect === "pulse") return pulse;
    const position = y === 0 ? x : x === width - 1 ? across + y * ROW_COLUMNS : y === bottom ? 2 * across + down - x : perimeter - y * ROW_COLUMNS;
    const behind = (sign * (head - position) + perimeter) % perimeter;
    const ahead = (sign * (position - head) + perimeter) % perimeter;
    return Math.max(Math.exp(-behind / 12), Math.exp(-ahead * ahead / 5)) * scale;
  };
  // Theme style accepts concrete color values. Guard token strings that cannot be mixed.
  const mixable = c => c && typeof c === "object";
  const accentColor = toColor(accent);
  if (!mixable(accentColor)) return rows;
  const baseColor = color ? toColor(color) : undefined;
  const glow = (base, value) => {
    const resolved = base ? toColor(base) : undefined;
    return mixable(resolved) ? mixColors(resolved, accentColor, value) : accentColor;
  };
  const paint = (glyph, value) => ink(theme, glyph, glow(baseColor, value), !quiet && value > .7);
  // Label text the light crosses brightens from its own color and keeps its weight.
  const tint = (glyph, value, codes) => { const { fg, bold } = sgrState(codes); return ink(theme, glyph, glow(fg ?? color, value), bold); };
  const repaint = (row, y, owns, throughLabels) => {
    let out = "", prefix = "", x = 0, changed = false;
    for (const part of row.split(ESCAPE)) {
      if (!part) continue;
      if (part.startsWith("\x1b")) { out += part; prefix += part; continue; }
      for (const { segment } of graphemes.segment(part)) {
        const border = BORDER.test(segment) && owns(x), label = !border && throughLabels && segment.trim() !== "";
        const value = border || label ? strength(x, y) : 0;
        if (value >= FAINT) {
          const codes = prefix.match(SGR) ?? [];
          // Restore foreground, weight and background after each painted cell.
          out += (border ? paint(segment, value) : tint(segment, value, codes)) + "\x1b[0m" + codes.join("");
          changed = true;
        } else out += segment;
        prefix += segment; x += visibleWidth(segment);
      }
    }
    return changed ? cover(out, width, surface) : row;
  };
  return rows.map((row, y) => {
    if (y > bottom) return row;
    if (y === 0 || y === bottom) {
      const mask = railMasks.get(row);
      return repaint(row, y, x => mask?.width === width ? mask.columns.has(x) : x === 0 || x === width - 1, labels);
    }
    // A body row changes only while the light is on one of its edges; its text never does.
    if (strength(0, y) < FAINT && strength(width - 1, y) < FAINT) return row;
    return repaint(row, y, x => x === 0 || x === width - 1, false);
  });
}

/** One collapsed tool call: rail, status marker, name, target and a quiet detail
 * at the right edge, plus optional indented note rows (an error, a child call).
 * Labels may carry ANSI styling; the caller owns colors and state. Consecutive
 * rows share the rail, so a turn's calls read as one block without boxes.
 *
 * `target` is a label by default, shortened to fit one row. A caller whose target
 * is prose the person must read sets `wrapTarget`: the target then takes the lines
 * its own words need, aligned under the target column, and the detail keeps its
 * right edge or follows right-aligned instead of disappearing. Notes always wrap
 * inside the note column, so an error or an answer is never cut mid-sentence. */
export function toolRows({ theme, width, marker = "", markerColor, rail = HEAVY.vertical, railColor, name = "", nameWidth = 8, target = "", detail = "", notes = [], indent = 0, bold = true, wrapTarget = false, surface }) {
  width = Math.max(0, Math.floor(width));
  const railW = visibleWidth(rail);
  const lead = ink(theme, rail, railColor) + " " + " ".repeat(Math.max(0, indent));
  const leadWidth = railW + 1 + Math.max(0, indent);
  if (width < leadWidth + 6) return [cover(fit(lead + name, width), width, surface)];
  const markerW = marker ? visibleWidth(marker) + 1 : 0;
  const head = (marker ? ink(theme, marker, markerColor, true) + " " : "")
    + (bold && theme?.style ? theme.style(name, { bold: true }) : name);
  const headWidth = visibleWidth(head);
  const pad = Math.max(1, markerW + nameWidth - headWidth + 1);
  const room = width - leadWidth - headWidth - pad;
  const detailW = visibleWidth(detail);
  const rows = [];
  if (wrapTarget && room > 0) {
    const lines = wrapTextWithAnsi(String(target ?? ""), room);
    if (detail) {
      const last = lines.length - 1, lastW = visibleWidth(lines[last]);
      if (lastW + 2 + detailW <= room) lines[last] += " ".repeat(room - lastW - detailW) + detail;
      else for (const line of wrapTextWithAnsi(detail, room)) lines.push(" ".repeat(Math.max(0, room - visibleWidth(line))) + line);
    }
    const tail = lead + " ".repeat(headWidth + pad), start = lead + head + " ".repeat(pad);
    lines.forEach((line, index) => rows.push(cover((index ? tail : start) + line, width, surface)));
  } else {
    detail = detailW > Math.floor(room / 2) ? "" : detail;
    const targetRoom = Math.max(0, room - (detail ? detailW + 2 : 0));
    const shown = fit(target, targetRoom);
    const gap = Math.max(detail ? 2 : 0, room - visibleWidth(shown) - visibleWidth(detail));
    rows.push(cover(fit(lead + head + " ".repeat(pad) + shown + (detail ? " ".repeat(gap) + detail : ""), width), width, surface));
  }
  const noteLead = lead + " ".repeat(markerW);
  const noteRoom = Math.max(0, width - leadWidth - markerW);
  for (const note of notes) {
    if (noteRoom <= 0) { rows.push(cover(noteLead, width, surface)); continue; }
    for (const line of wrapTextWithAnsi(String(note ?? ""), noteRoom)) rows.push(cover(noteLead + line, width, surface));
  }
  return rows;
}

/** The rail: the blank column kept at each side of a place.
 *
 * The right column belongs to the host's scrollbar. Pi's fullscreen transcript paints its
 * transient bar in the last column of the scroll view (pi-tui: `getScrollbarGeometry`
 * column = box.x + box.width - 1, `paintScrollbar` replaces that cell). A frame drawn to the
 * full width therefore loses its right rule and corners for as long as a hand is scrolling.
 * The left column mirrors it, so a frame sits between equal margins instead of hugging the
 * left edge while the scrollbar has a column of its own.
 *
 * Every surface draws inside the place area — one column narrower at each side — and leaves
 * both rails blank, so the bar has its own column and no frame moves when it appears or
 * hides. The rails belong to the place, not to each frame, so callers narrow once where the
 * host hands them a width, and pass that width to whatever they draw. */
export const RAIL = 1;
/** The place's drawing width: the host's width less both rails. A width of zero stays
 * zero: there is nothing to draw and no rail to keep. */
export function placeWidth(width) {
  const cells = Math.floor(Number(width));
  if (!Number.isFinite(cells) || cells <= 0) return 0;
  return Math.max(1, cells - 2 * RAIL);
}

/** Pad rows out to the width of the place they are painted in, so both rails are blank
 * in the row itself. The left rail is written as a leading cell; the right rail is the
 * padding Pi's scrollbar may replace. Pi trims or pads rows differently for content and
 * overlays; painting the blank cells keeps row text, copy projections and native selection
 * equal to what the screen shows, and the host's scrollbar then owns its column outright. */
export function railRows(rows, width) {
  const cells = Math.max(0, Math.floor(Number(width)));
  const lead = " ".repeat(RAIL);
  return rows.map(row => {
    const rowWidth = visibleWidth(row);
    // A row that already fills the place (an image, a full-width host row) keeps its
    // bytes: adding a leading cell would push it past the host's width.
    if (rowWidth >= cells) return row;
    const pad = cells - RAIL - rowWidth;
    return lead + row + (pad > 0 ? " ".repeat(pad) : "");
  });
}

/** Where a surface goes, so every component lands in a place users already know.
 * - input: takes the composer's place while you answer or type (questions, side questions)
 * - panel: a centered panel over the transcript for browsing (plans, paths, settings)
 * - dock: live status just above the composer (the current plan)
 * - transcript: history in the scrollback (messages, tool rows)
 * `custom` is the option object for Pi's ctx.ui.custom; `rows(terminalRows)` is the height
 * budget for the surface's own content. Frame only describes placement; the caller owns
 * mounting, focus and input. */
export const FRAME_PLACEMENTS = Object.freeze({
  input: Object.freeze({ weight: "heavy", share: .55, custom: Object.freeze({}) }),
  panel: Object.freeze({ weight: "heavy", share: .85, custom: Object.freeze({ overlay: true, overlayOptions: Object.freeze({ anchor: "bottom-center", width: "100%", maxHeight: "85%" }) }) }),
  dock: Object.freeze({ weight: "heavy", share: .25, custom: Object.freeze({}) }),
  transcript: Object.freeze({ weight: "light", share: 1, custom: Object.freeze({}) }),
});
export function framePlacement(kind) {
  const placement = FRAME_PLACEMENTS[kind] ?? FRAME_PLACEMENTS.panel;
  // Two rows of frame plus one of breathing room; never fewer than four content rows.
  return { ...placement, rows: terminalRows => Math.max(4, Math.floor((Number.isFinite(terminalRows) ? terminalRows : 30) * placement.share) - 3) };
}

/** Responsive viewport tier for desktop, split/landscape phone, and portrait phone terminals. */
export function viewportMode(width, rows) {
  const w = Math.floor(Number(width) || 0);
  if (w < 56 || (Number.isFinite(rows) && rows < 20)) return "phone";
  if (w < 96) return "compact";
  return "wide";
}

/** True when the terminal is portrait-phone or very narrow split sized. */
export function isPhoneWidth(width, rows) {
  return viewportMode(width, rows) === "phone";
}

/** One-call placed frame: narrows once with `placeWidth`, adapts inset for narrow/phone screens,
 * draws `frameRows`, and restores both blank place rails via `railRows`. */
export function placeFrame(options) {
  const box = Math.max(0, Math.floor(Number(options.width) || 0));
  if (box <= 0) return [];
  const cells = placeWidth(box);
  const inset = options.inset ?? (cells >= 32 ? 1 : 0);
  return railRows(frameRows({ ...options, width: cells, inset }), box);
}

/** Priority-ordered key-hint bar following the suite vocabulary (` · ` separator).
 * Items may be plain strings or `{ key, label, priority?, pin? }`. Lowest `priority`
 * numbers (and `pin: true`) survive when a phone or narrow pane trims the bar. */
export function hintBar(items, width, options = {}) {
  const roomCells = Math.max(0, Math.floor(Number(width) || 0));
  if (roomCells <= 0 || !Array.isArray(items) || !items.length) return "";
  const separator = options.separator ?? " · ";
  const sepW = visibleWidth(separator);
  const normalized = items.map((item, index) => {
    if (typeof item === "string") return { text: item, priority: index, pin: false, index };
    const text = item.key ? `${item.key} ${item.label}`.trim() : String(item.label ?? "");
    return { text, priority: item.priority ?? index, pin: item.pin === true, index };
  }).filter(item => item.text.length > 0);
  if (!normalized.length) return "";
  const ranked = [...normalized].sort((a, b) => Number(b.pin) - Number(a.pin) || a.priority - b.priority || a.index - b.index);
  const chosen = [];
  let used = 0;
  for (const item of ranked) {
    const w = visibleWidth(item.text);
    const extra = chosen.length ? sepW + w : w;
    if (used + extra <= roomCells) {
      chosen.push(item);
      used += extra;
    }
  }
  if (!chosen.length) return fit(ranked[0].text, roomCells);
  chosen.sort((a, b) => a.index - b.index);
  return chosen.map(item => item.text).join(separator);
}

/** Keep a cursor visible inside a bounded vertical viewport. Returns slice bounds and
 * a compact `"3/18"` position string (empty when everything fits without scrolling). */
export function scrollWindow(total, cursor, height, currentOffset = 0) {
  const count = Math.max(0, Math.floor(Number(total) || 0));
  const visible = Math.max(1, Math.floor(Number(height) || 1));
  if (count === 0) return { start: 0, end: 0, offset: 0, above: 0, below: 0, position: "" };
  const clamped = Math.max(0, Math.min(count - 1, Math.floor(Number(cursor) || 0)));
  const maxOffset = Math.max(0, count - visible);
  let start = Math.max(0, Math.min(maxOffset, Math.floor(Number(currentOffset) || 0)));
  if (clamped < start) start = clamped;
  else if (clamped >= start + visible) start = clamped - visible + 1;
  start = Math.max(0, Math.min(maxOffset, start));
  const end = Math.min(count, start + visible);
  return {
    start,
    end,
    offset: start,
    above: start,
    below: Math.max(0, count - end),
    position: count > visible ? `${clamped + 1}/${count}` : "",
  };
}

/** Quiet horizontal section divider for inside a frame body. */
export function frameDivider(width, theme, color) {
  const w = Math.max(0, Math.floor(Number(width) || 0));
  if (w <= 0) return "";
  return ink(theme, "─".repeat(w), color);
}

/** Section heading row with an optional trailing rule on wider screens. */
export function sectionHeader(title, width, theme, color, ruleColor) {
  const w = Math.max(0, Math.floor(Number(width) || 0));
  if (w <= 0) return "";
  const label = fit(ink(theme, title, color, true), w);
  const rest = w - visibleWidth(label);
  if (rest < 3) return label + " ".repeat(Math.max(0, rest));
  return label + " " + ink(theme, "─".repeat(rest - 1), ruleColor ?? color);
}

/** Pad a line to `width` cells using the terminal's own background (SGR 49) while keeping
 * nested SGR resets from dropping the default foreground/background. */
export function inheritSurface(theme, text, width) {
  const w = Math.max(0, Math.floor(Number(width) || 0));
  const safe = visibleWidth(text) <= w ? text : truncateToWidth(text, w, "");
  const pad = " ".repeat(Math.max(0, w - visibleWidth(safe)));
  if (!theme?.colors?.text || typeof theme?.getColorMode !== "function") return safe + pad;
  const fg = foregroundAnsi(theme.colors.text, theme.getColorMode());
  const bg = "\x1b[49m";
  const restored = safe.replace(/\x1b\[([0-9;]*)m/g, (match, params) => {
    if (params === "" || params === "0") return match + fg + bg;
    const parts = params.split(";");
    let suffix = "";
    if (parts.includes("0") || parts.includes("")) suffix += fg + bg;
    else {
      if (parts.includes("39")) suffix += fg;
      if (parts.includes("49")) suffix += bg;
    }
    return match + suffix;
  });
  return fg + bg + restored + pad + "\x1b[49m\x1b[39m";
}
