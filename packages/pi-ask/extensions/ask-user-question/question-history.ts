import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { addWrappedWithPrefix, addCallBlock, sanitizeDisplayText } from "./tui-primitives.ts";
import { suggestionLabel } from "./domain.ts";
import { questionAccent, questionTheme } from "./question-surface.ts";
import { toolRows, placeWidth, railRows } from "./frame.ts";

/** One question/answer pair per card. Original choices are opt-in on expansion. */
export function questionHistory(args: any, result: any | undefined, sourceTheme: any, expanded = false) {
  const theme = questionTheme(sourceTheme);
  return {
    invalidate() {},
    render(width: number) {
      if (width <= 0) return [];
      // Draw inside the place: the rightmost column stays free for the host's scrollbar.
      const box = width;
      width = placeWidth(width);
      const framed = width >= 10, inner = Math.max(1, width - (framed ? 4 : 0));
      const output: string[] = [];
      const details = result?.details;
      const questions = details?.questions ?? args?.questions ?? [{ question: details?.question ?? args?.question, details: details?.context ?? args?.details, options: details?.options ?? args?.options }];
      if (result && !expanded && width >= 24 && sourceTheme?.style) return railRows(answerRows(questions, details, result, sourceTheme, width), box);
      for (let index = 0; index < questions.length; index++) {
        const rows: string[] = [], q = questions[index];
        const add = (text: unknown, tone = "text", prefix = "", bold = false) => {
          for (const line of String(text ?? "").split("\n")) {
            const safe = sanitizeDisplayText(line) || " ";
            addWrappedWithPrefix(rows, prefix, theme.fg(tone, bold ? theme.bold(safe) : safe), inner, " ".repeat(visibleWidth(prefix)));
          }
        };
        add(q?.question || "Question");
        if (result) {
          const batch = Array.isArray(details?.questions);
          const answer = batch ? details.answers?.find((a: any) => a.questionIndex === index) : undefined;
          const value = batch ? answer?.answer : details?.answers;
          const values = Array.isArray(value) ? value : value == null ? [] : [value];
          const labels = values.map((a: any) => typeof a === "string" ? a : a?.label ?? a?.value ?? "");
          rows.push("");
          const status = details?.skippedQuestionIndexes?.includes(index) || details?.status === "skipped" ? "Skipped"
            : details?.status === "cancelled" ? "Cancelled"
            : details?.status === "unavailable" ? "Unavailable" : "Not answered";
          const mode = batch ? q?.mode : details?.mode;
          const freeform = mode === "text" || (values.length > 0 && values.every((a: any) => typeof a === "string" || a?.type === "other" || a?.type === "text"));
          if (labels.length) {
            for (const label of labels) add(label, "accent", freeform ? "" : "✓ ", true);
          } else add(status, "muted");
          const note = batch ? answer?.note ?? details?.unansweredNotes?.find((n: any) => n.questionIndex === index)?.note : details?.note;
          if (note) { rows.push(""); add("Your note", "muted", "", true); add(note); }
          if (details?.clarification && (!batch || details.activeQuestionIndex === index)) {
            rows.push(""); add("Your question", "muted", "", true); add(details.clarification);
          }
        }
        if (!result || expanded) {
          if (q?.details) { rows.push(""); add(q.details, "muted"); }
          if (q?.call) { rows.push(""); addCallBlock(rows, inner, theme, q.call); }
          const options = q?.options ?? args?.options ?? [];
          if (options.length) { rows.push(""); add("Original choices", "muted", "", true); }
          for (const [optionIndex, option] of options.entries()) {
            add(String(option.label).replace(/\s*\(Recommended\)$/i, ""), "text", `${optionIndex + 1}. `);
            if (option.description) add(option.description, "muted", "   ");
            if (option.tradeoff) add(`Tradeoff: ${option.tradeoff}`, "muted", "   ");
            else if (option.suggestion?.basis?.trim()) {
              add(suggestionLabel(option.suggestion.kind), "muted", "   ");
              add(`Why: ${option.suggestion.basis.trim()}`, "muted", "   ");
              if (option.suggestion.caveat?.trim()) add(`Caveat: ${option.suggestion.caveat.trim()}`, "muted", "   ");
            }
          }
        }
        if (index === questions.length - 1) {
          if (details?.message) add(details.message, "muted");
          if (result && !details) for (const block of result.content ?? []) if (block.type === "text") add(block.text);
        }
        if (index) output.push("");
        if (!framed) { output.push(...rows); continue; }
        const title = questions.length > 1 ? truncateToWidth(` ${index + 1} `, width - 2, "") : "";
        const rail = (top: boolean) => theme.fg("borderAccent", (top ? "┏" : "┗") + (top ? title : "") + "━".repeat(Math.max(0, width - 2 - (top ? visibleWidth(title) : 0))) + (top ? "┓" : "┛"));
        output.push(rail(true), ...rows.map(row => theme.fg("borderAccent", "┃") + " " + row + " ".repeat(Math.max(0, inner - visibleWidth(row))) + " " + theme.fg("borderAccent", "┃")), rail(false));
      }
      return railRows(output, box);
    },
  };
}

/** The live form owns the prompt. The result owns the transcript summary.
 * Never duplicate the form in the host's separate call slot. */
export function questionCall(_args: any, _theme: any, _context: any) {
  return { invalidate() {}, render(_width: number) { return []; } };
}
export function questionResult(result: any, options: any, theme: any, context: any) {
  if (context?.state) context.state.hasQuestionResult = true;
  return questionHistory(context?.args ?? {}, result, theme, options.expanded);
}

/** Collapsed transcript: one row per question with the answer beneath it. */
function answerRows(questions: any[], details: any, result: any, theme: any, width: number): string[] {
  const accent = questionAccent(theme), rows: string[] = [];
  const batch = Array.isArray(details?.questions);
  // toolRows spends two cells on the rail and two more under the question
  // marker. Wrap an answer to that budget so it continues on the next row
  // instead of ending in fit()'s ellipsis: a spoken answer is not a label.
  const noteRoom = Math.max(1, width - 4);
  const wrapNote = (text: string, paint: (line: string) => string, prefix = "", continuation = " ".repeat(visibleWidth(prefix))): string[] => {
    const out: string[] = [];
    for (const source of sanitizeDisplayText(text).split("\n")) {
      const parts = wrapTextWithAnsi(source, Math.max(1, noteRoom - visibleWidth(prefix)));
      if (!parts.length) { out.push(out.length === 0 ? prefix : continuation); continue; }
      for (const part of parts) out.push((out.length === 0 ? prefix : continuation) + paint(part));
    }
    return out;
  };
  questions.forEach((q: any, index: number) => {
    const answer = batch ? details?.answers?.find((a: any) => a.questionIndex === index) : undefined;
    const value = batch ? answer?.answer : details?.answers;
    const values = Array.isArray(value) ? value : value == null ? [] : [value];
    const labels = values
      .map((a: any) => sanitizeDisplayText(typeof a === "string" ? a : a?.label ?? a?.value ?? "")).filter(Boolean);
    // A check marks a choice you picked. Words you wrote are an answer, not an option,
    // so they are shown as written rather than endorsed with a marker you never selected.
    const mode = batch ? q?.mode : details?.mode;
    const freeform = mode === "text" || (values.length > 0 && values.every((a: any) => typeof a === "string" || a?.type === "other" || a?.type === "text"));
    const choice = theme.style("✓ ", { fg: accent, bold: true });
    const skipped = details?.skippedQuestionIndexes?.includes(index) || details?.status === "skipped";
    const status = labels.length ? "" : skipped ? "skipped" : details?.status === "cancelled" ? "cancelled"
      : details?.status === "unavailable" ? "unavailable" : details?.status === "clarification_requested" ? "you asked back" : "not answered";
    const note = batch ? answer?.note : details?.note;
    const notes: string[] = [];
    for (const label of labels) {
      // A written answer has no marker cell, so its continuation stays flush with it;
      // a choice continues under its own text, past the check.
      notes.push(...wrapNote(label, line => theme.fg("text", line), freeform ? "" : choice));
    }
    if (note) notes.push(...wrapNote(`Note: ${note}`, line => theme.fg("muted", line)));
    if (details?.clarification && (!batch || details.activeQuestionIndex === index)) {
      notes.push(...wrapNote(`You asked: ${details.clarification}`, line => theme.fg("muted", line)));
    }
    rows.push(...toolRows({ theme, width, marker: "?", markerColor: accent, railColor: accent, name: theme.style("Asked", { fg: accent, bold: true }), nameWidth: 8, bold: false, wrapTarget: true,
      target: theme.fg("text", sanitizeDisplayText(q?.question || "Question").replace(/\s+/g, " ")),
      detail: status ? theme.fg("muted", status) : "", notes }));
  });
  return rows;
}
