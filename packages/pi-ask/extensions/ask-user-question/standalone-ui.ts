import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Key, type KeybindingsManager, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import type { AskAnswer, AskOption, AnswerWithNote, ClarificationRequest, QuestionCall, RegenerateRequest, SkipRequest } from "./domain.ts";
import { frameQuestion, questionViewport, questionTheme } from "./question-surface.ts";
import { savedAskAppearance } from "./appearance.ts";
import { answerSelectionKey, getOtherLabel, sortAnswers } from "./domain.ts";
import { handleFileCompletion, addActionHints, addCallBlock, countSummary, renderDismissBanner, addWrapped, constrainFrameHeight, createNoteEditor, createQuestionEditor, fitLineWindow, isAskAgentKey, isSubmitEnter, normalizeFocusCycleKey, renderOptionalNote, renderSheetWindow, sanitizeDisplayText, sanitizeEditorFrame, WrappedChoiceList, type ChoiceListLayout, type ChoiceListRenderOptions, type HintToken, type SheetRow, type WrappedChoiceItem } from "./tui-primitives.ts";
import { CopyLines, appendCopyLines } from "./copy.ts";

function semanticForm(width: number) {
	const lines = new CopyLines();
	const add = (text: string) => lines.push(truncateToWidth(text, width));
	const rule = (text: string) => { add(text); lines.mark(lines.length - 1, lines.length, "decoration"); };
	const blank = () => { lines.push(""); lines.mark(lines.length - 1, lines.length, "padding"); };
	return { lines, add, rule, blank };
}

/** What a pointer on one consult-sheet row does. */
type SheetTap =
	| { kind: "choice"; item: number }
	| { kind: "more"; direction: -1 | 1 }
	| { kind: "note" };

/** Scroll offsets that belong to the sheet, not to any one answer. */
interface SheetState {
	/** Whole-sheet offset on a short terminal. */
	scroll: number;
	/** Content rows the sheet showed last render; paging this count never skips a row. */
	visible: number;
	maxScroll: number;
	/** Follow the choice cursor until the person scrolls the sheet themselves. */
	follow: boolean;
	/** Question-only window on a roomy terminal. */
	promptScroll: number;
	promptMaxScroll: number;
}

const newSheetState = (): SheetState => ({ scroll: 0, visible: 1, maxScroll: 0, follow: false, promptScroll: 0, promptMaxScroll: 0 });

const sheetRows = (tui: any) => tui.terminal?.rows ?? Number.POSITIVE_INFINITY;

/** A phone keyboard leaves fewer than sixteen rows; one column beats two. */
const mobileSheet = (tui: any) => sheetRows(tui) < 16;

const pageRows = (tui: any) => Math.max(1, Math.floor((sheetRows(tui) === Number.POSITIVE_INFINITY ? 24 : sheetRows(tui)) / 2));

const sheetMarker = (hidden: number, direction: -1 | 1) =>
	`${direction < 0 ? "↑" : "↓"} ${hidden} more · tap/${direction < 0 ? "PgUp" : "PgDn"}`;

function scrollSheet(state: SheetState, lines: number, tui: any): void {
	const next = Math.max(0, Math.min(state.maxScroll, state.scroll + lines));
	state.follow = false;
	if (next === state.scroll) return;
	state.scroll = next;
	tui.requestRender();
}

function scrollPrompt(state: SheetState, lines: number, tui: any): void {
	const next = Math.max(0, Math.min(state.promptMaxScroll, state.promptScroll + lines));
	if (next === state.promptScroll) return;
	state.promptScroll = next;
	tui.requestRender();
}

/** Page keys read the clipped question; Alt+arrows stay the one-line gesture. */
function sheetKey(state: SheetState, tui: any, data: string): boolean {
	const mobile = mobileSheet(tui);
	if (matchesKey(data, Key.pageUp) || matchesKey(data, Key.pageDown)) {
		const page = Math.max(1, Math.min(state.visible, pageRows(tui)));
		const step = (matchesKey(data, Key.pageUp) ? -1 : 1) * page;
		if (mobile) scrollSheet(state, step, tui);
		else scrollPrompt(state, step, tui);
		return true;
	}
	if ((state.promptMaxScroll > 0 || state.maxScroll > 0) && (matchesKey(data, Key.alt("up")) || matchesKey(data, Key.alt("down")))) {
		const step = matchesKey(data, Key.alt("up")) ? -1 : 1;
		if (mobile) scrollSheet(state, step, tui);
		else scrollPrompt(state, step, tui);
		return true;
	}
	return false;
}

/**
 * Lay out a consult question and its choices in one component. A roomy terminal
 * keeps the question as its own window above the choices; a keyboard-shrunk phone
 * folds both into one scrolling column so neither is stranded in two rows. Each
 * row's pointer target is returned beside the rows, never guessed from text.
 */
function renderQuestionSheet(options: {
	width: number;
	tui: any;
	theme: any;
	prompt: string[];
	header?: string[];
	list: WrappedChoiceList;
	choices: ChoiceListRenderOptions;
	state: SheetState;
	tail: CopyLines;
	/** Index in `tail` of the + Note row, or -1 when it is not a target. */
	noteIndex: number;
}): { lines: CopyLines; taps: Map<number, SheetTap> } {
	const { width, tui, theme, prompt, header = [], list, choices, state, tail, noteIndex } = options;
	const lines = new CopyLines();
	const taps = new Map<number, SheetTap>();
	const register = (layout: ChoiceListLayout, offset: number) => {
		layout.hits.forEach((hit, index) => {
			if (hit?.kind === "item") taps.set(offset + index, { kind: "choice", item: hit.item });
		});
	};
	const marker = (hidden: number, direction: -1 | 1) => {
		lines.push(truncateToWidth(theme.fg("dim", sheetMarker(hidden, direction)), width));
		lines.mark(lines.length - 1, lines.length, "decoration");
		taps.set(lines.length - 1, { kind: "more", direction });
	};
	const tailStart = () => {
		const at = lines.length;
		appendCopyLines(lines, tail);
		if (noteIndex >= 0) taps.set(at + noteIndex, { kind: "note" });
	};

	if (mobileSheet(tui)) {
		const doc: SheetRow<SheetTap>[] = prompt.map(text => ({ text }));
		for (const text of header) doc.push({ text });
		doc.push({ text: "" });
		const measured = list.measure(width, choices);
		const layout = list.renderLayout(width, { ...choices, availableLines: measured.full });
		layout.hits.forEach((hit, index) => doc.push({
			text: layout.lines[index],
			tap: hit?.kind === "item" ? { kind: "choice", item: hit.item } : undefined,
		}));
		const budget = Math.max(1, sheetRows(tui) - tail.length);
		if (state.follow) {
			const first = doc.findIndex(entry => entry.tap?.kind === "choice" && entry.tap.item === list.cursor);
			let last = -1;
			for (let index = doc.length - 1; index >= 0; index--) {
				const tap = doc[index].tap;
				if (tap?.kind === "choice" && tap.item === list.cursor) { last = index; break; }
			}
			if (first >= 0) {
				const window = fitLineWindow(doc.length, budget, state.scroll);
				const wanted = first < window.start ? first
					: last >= window.start + window.count ? last - window.count + 1 : window.start;
				if (wanted !== window.start) state.scroll = Math.max(0, wanted);
			}
		}
		const sheet = renderSheetWindow(doc, budget, state.scroll, theme, width, sheetMarker);
		state.scroll = sheet.start;
		state.visible = Math.max(1, sheet.count);
		state.maxScroll = sheet.maxScroll;
		for (const [line, tap] of sheet.taps) {
			taps.set(line, tap.kind === "more" ? { kind: "more", direction: tap.direction } : tap.tap as SheetTap);
		}
		appendCopyLines(lines, sheet.lines);
		tailStart();
		return { lines, taps };
	}

	// Roomy: the question keeps its own window, and the choices keep a share even
	// when the question is long. Both scroll; neither is squeezed to fit.
	const measured = list.measure(width, choices);
	const fullNeed = measured.full + measured.tail;
	const compressedNeed = measured.compressed + measured.tail;
	const content = Math.max(0, sheetRows(tui) - tail.length - header.length);
	let promptRows = prompt.length;
	let optionRows = fullNeed;
	if (prompt.length + fullNeed > content) {
		if (prompt.length + compressedNeed <= content) optionRows = compressedNeed;
		else {
			// An open custom-answer editor is pinned chrome: the list must still afford
			// it plus one choice, or the options vanish behind their own editor.
			const pinnedOptions = (measured.tail ?? 0) + 2;
			const share = Math.min(prompt.length, Math.max(Math.min(prompt.length, 2), Math.floor(content * 0.45)));
			optionRows = Math.min(compressedNeed, Math.max(Math.min(pinnedOptions, content), content - share));
			promptRows = Math.max(0, content - optionRows);
		}
	}
	const window = fitLineWindow(prompt.length, promptRows, state.promptScroll);
	state.promptScroll = window.start;
	state.promptMaxScroll = window.count === 0 ? 0 : Math.max(0, prompt.length - window.count);
	if (window.above) marker(window.start, -1);
	appendCopyLines(lines, prompt.slice(window.start, window.start + window.count));
	if (window.below) marker(prompt.length - window.start - window.count, 1);
	for (const text of header) lines.push(truncateToWidth(text, width));
	const layout = list.renderLayout(width, { ...choices, availableLines: Math.max(0, optionRows - header.length) });
	register(layout, lines.length);
	appendCopyLines(lines, layout.lines);
	tailStart();
	return { lines, taps };
}

/**
 * Assemble the pinned chrome under a consult sheet. A phone keeps one hint row and
 * no decorative blanks or rule: those rows belong to the question, not the frame.
 */
function buildSheetTail(options: {
	width: number;
	theme: any;
	mobile: boolean;
	feedback: string;
	noteIsTarget: boolean;
	note: (tail: CopyLines) => void;
	hints: (tail: CopyLines) => void;
}): { tail: CopyLines; noteIndex: number } {
	const { width, theme, mobile, feedback, noteIsTarget, note, hints } = options;
	const tail = new CopyLines();
	if (feedback) tail.push(theme.fg("warning", ` ${feedback}`));
	if (!mobile) { tail.push(""); tail.mark(tail.length - 1, tail.length, "padding"); }
	const noteIndex = noteIsTarget ? tail.length : -1;
	note(tail);
	if (!mobile) { tail.push(""); tail.mark(tail.length - 1, tail.length, "padding"); }
	hints(tail);
	if (!mobile) {
		tail.push(truncateToWidth(theme.fg("accent", "─".repeat(width)), width));
		tail.mark(tail.length - 1, tail.length, "decoration");
	}
	return { tail, noteIndex };
}

/** The consult bridge registers the active form's finish function here. */
type FinishSink = (finish: (value: any) => void) => void;
let finishSink: FinishSink | undefined;
export function setFinishSink(sink?: FinishSink): void { finishSink = sink; }

/** The blocking reason Pi reports to the terminal (OSC 7501) while an Ask sheet waits. */
export type QuestionBlocked = { kind: "question"; message: string };
/**
 * A consult sheet blocks the agent on the person, so the terminal is told. Pi reports blocked status only
 * for a dialog that declares it, and a message is limited to what the terminal may show: no question text.
 */
export const WAITING_QUESTION: QuestionBlocked = { kind: "question", message: "Waiting for your answer" };
/** A batch says how many questions wait; one sheet keeps the plain message. */
export function waitingQuestions(count: number): QuestionBlocked {
	return count > 1 ? { kind: "question", message: `${count} questions waiting` } : WAITING_QUESTION;
}

export function customWithAbort<T>(ctx: ExtensionContext, signal: AbortSignal | undefined, factory: (tui: any, theme: any, keybindings: KeybindingsManager, done: (value: T) => void) => any, blocked: QuestionBlocked | undefined = WAITING_QUESTION): Promise<T> {
	let removeAbort = () => {};
	// The host that runs Ask declares `blocked`; the pinned dev host (1.3.0) predates the field and ignores it.
	const options: { overlay?: boolean; blocked?: QuestionBlocked } = { overlay: false, blocked };
	return ctx.ui.custom<T>((tui: any, theme: any, keybindings: KeybindingsManager, done) => {
		let settled = false;
		const finish = (value: T) => {
			if (settled) return;
			settled = true;
			removeAbort();
			done(value);
		};
		finishSink?.(finish);
		const abort = () => finish(null as T);
		removeAbort = () => signal?.removeEventListener("abort", abort);
		signal?.addEventListener("abort", abort, { once: true });
		const palette = questionTheme(theme, savedAskAppearance());
		const component = factory(questionViewport(tui), palette, keybindings, finish);
		if (signal?.aborted) abort();
		return frameQuestion(component, palette, tui);
	}, options).finally(() => removeAbort());
}

function createClarificationEditor(tui: any, theme: any, done: (result: ClarificationRequest) => void, setUnderlyingFocus: (focused: boolean) => void, cwd: string) {
	const editor = createQuestionEditor(tui, theme, undefined, cwd);
	let active = false;
	let feedback = "";
	return {
		get active() { return active; },
		/** Text typed and then left with Escape; it reappears on reopen, so closing may lose it. */
		text() { return editor.getExpandedText().trim(); },
		setFocused(focused: boolean) { editor.focused = focused && active; },
		open() { active = true; feedback = ""; setUnderlyingFocus(false); editor.focused = true; tui.requestRender(); },
		render(width: number) {
			const lines = new CopyLines();
			addWrapped(lines, theme.fg("text", "What are you wondering about?"), width, " ");
			appendCopyLines(lines, editor.render(Math.max(1, width - 2)), line => truncateToWidth(` ${sanitizeEditorFrame(theme, line, Math.max(1, width - 2))}`, width), 1);
			if (feedback) lines.push(truncateToWidth(theme.fg("warning", ` ${feedback}`), width));
			lines.push(truncateToWidth(theme.fg("dim", " Enter ask • Esc back"), width));
			lines.mark(lines.length - 1, lines.length, "decoration");
			return lines;
		},
		handle(data: string) {
			if (handleFileCompletion(editor, data)) { tui.requestRender(); return; }
			if (matchesKey(data, Key.escape)) { active = false; editor.focused = false; feedback = ""; setUnderlyingFocus(true); tui.requestRender(); return; }
			if (isSubmitEnter(data)) {
				const value = editor.getExpandedText().trim();
				if (!value) { feedback = "Question required."; tui.requestRender(); return; }
				done({ action: "clarification", clarification: value }); return;
			}
			editor.handleInput(data); feedback = ""; tui.requestRender();
		},
	};
}

export function askText(
	ctx: ExtensionContext,
	question: string,
	context: string | undefined,
	signal?: AbortSignal,
): Promise<AnswerWithNote<string> | ClarificationRequest | RegenerateRequest | SkipRequest | null> {
	return customWithAbort<AnswerWithNote<string> | ClarificationRequest | RegenerateRequest | SkipRequest | null>(ctx, signal, (tui: any, theme: any, _keybindings: KeybindingsManager, done) => {
		let cachedWidth: number | undefined;
		let cachedRows: number | undefined;
		let cachedLines: string[] | undefined;
		let noteFocused = false;
		let noteActionFocused = false;
		let savedNote = "";
		let feedback = "";
		let dismissConfirm = false;
		let _focused = false;
		const answerEditor = createQuestionEditor(tui, theme, undefined, ctx.cwd);
		const noteEditor = createNoteEditor(tui, theme, ctx.cwd);
		const clarification = createClarificationEditor(tui, theme, done, (focused) => {
			answerEditor.focused = focused && _focused && !noteFocused;
			noteEditor.focused = focused && _focused && noteFocused;
		}, ctx.cwd);

		function invalidate(): void {
			cachedLines = undefined;
		}

		/** Nothing typed means nothing to lose: that close is immediate. */
		function hasWork(): boolean {
			return Boolean(answerEditor.getExpandedText().trim() || noteEditor.getExpandedText().trim() || clarification.text());
		}

		function requestDismiss(): void {
			if (!hasWork()) return done(null);
			dismissConfirm = true;
			feedback = "";
			invalidate();
			tui.requestRender();
		}

		function finish(): void {
			if (!answerEditor.getExpandedText().trim()) {
				feedback = "Answer required.";
				invalidate();
				tui.requestRender();
				return;
			}
			done({ answer: answerEditor.getExpandedText(), note: noteEditor.getExpandedText() });
		}

		function focusNote(): void {
			noteFocused = false;
			noteActionFocused = true;
			answerEditor.focused = false;
			noteEditor.focused = false;
			invalidate();
			tui.requestRender();
		}

		function openNote(): void {
			savedNote = noteEditor.getExpandedText();
			noteActionFocused = false;
			noteFocused = true;
			noteEditor.focused = _focused;
			invalidate(); tui.requestRender();
		}

		function focusPrimary(): void {
			noteFocused = false;
			noteActionFocused = false;
			noteEditor.focused = false;
			answerEditor.focused = _focused;
			invalidate();
			tui.requestRender();
		}
		function discardNote(): void {
			noteEditor.setText(savedNote);
			focusPrimary();
		}

		return {
			render(width: number): string[] {
				// Completion results arrive asynchronously; render the live editor state.
				const lines = new CopyLines();
				const add = (text: string) => lines.push(truncateToWidth(text, width));
				const rule = (text: string) => { add(text); lines.mark(lines.length - 1, lines.length, "decoration"); };
				const blank = () => { lines.push(""); lines.mark(lines.length - 1, lines.length, "padding"); };
				rule(theme.fg("accent", "─".repeat(width)));
				addWrapped(lines, theme.fg("text", theme.askAppearance?.questionText === "normal" ? sanitizeDisplayText(question) : theme.bold(sanitizeDisplayText(question))), width, " ");
				if (context) {
					blank();
					addWrapped(lines, theme.fg("muted", sanitizeDisplayText(context)), width, " ");
				}
				blank();
				const editorPadding = width > 2 ? 1 : 0;
				const editorIndent = " ".repeat(editorPadding);
				appendCopyLines(lines, answerEditor.render(Math.max(1, width - editorPadding * 2)), line => `${editorIndent}${sanitizeEditorFrame(theme, line, Math.max(1, width - editorPadding * 2))}`, editorPadding);
				if (feedback) add(theme.fg("warning", ` ${feedback}`));
				blank();
				renderOptionalNote(lines, width, theme, noteEditor, noteFocused, 2, noteActionFocused);
				blank();
				if (clarification.active) {
					appendCopyLines(lines, clarification.render(width));
				} else if (dismissConfirm) {
					renderDismissBanner(lines, width, theme, countSummary([
						{ count: answerEditor.getExpandedText().trim() ? 1 : 0, one: "answer", many: "answers" },
						{ count: noteEditor.getExpandedText().trim() ? 1 : 0, one: "note", many: "notes" },
						{ count: clarification.text() ? 1 : 0, one: "clarification draft", many: "clarification drafts" },
					]));
				} else {
					const tokens: HintToken[] = noteFocused
						? ["Enter/Tab Save note", { label: "Esc Discard note", tone: "error" }, "F2 More"]
						: noteActionFocused
							? ["Enter/+ Edit note", "Tab/Esc Back", "F2 More"]
							: [answerEditor.getExpandedText().trim() ? "Enter Submit" : "Write answer",
								{ label: "Tab Note", tone: "accent" }, "Ctrl+S Skip",
								{ label: "Esc Close", tone: "error" }, "F2 More"];
					addActionHints(lines, width, theme, tokens);
				}
				rule(theme.fg("accent", "─".repeat(width)));
				constrainFrameHeight(lines, tui.terminal?.rows, 3);
				cachedWidth = width;
				cachedRows = tui.terminal?.rows;
				cachedLines = lines;
				return lines;
			},
			invalidate,
			handleInput(data: string): void {
				// The confirmation owns the keyboard: no other key may reach an editor.
				if (dismissConfirm) {
					if (matchesKey(data, Key.enter) || matchesKey(data, Key.escape)) return done(null);
					if (data === "n" || data === "N") { dismissConfirm = false; invalidate(); tui.requestRender(); }
					return;
				}
				if (clarification.active) { clarification.handle(data); invalidate(); return; }
				if (matchesKey(data, Key.ctrl("r"))) return done({ action: "regenerate", note: noteEditor.getExpandedText() });
				if (matchesKey(data, Key.ctrl("s"))) return done({ action: "skip" });
				if (handleFileCompletion(noteFocused ? noteEditor : noteActionFocused ? undefined : answerEditor, data)) { invalidate(); tui.requestRender(); return; }
				if (isAskAgentKey(data)) { feedback = ""; clarification.open(); invalidate(); return; }
				data = normalizeFocusCycleKey(data);
				if (!matchesKey(data, Key.escape)) feedback = "";
				if (noteActionFocused) {
					if (isSubmitEnter(data) || matchesKey(data, Key.space) || data === "+") return openNote();
					if (matchesKey(data, Key.tab) || matchesKey(data, Key.escape)) return focusPrimary();
					return;
				}
				if (noteFocused) {
					if (matchesKey(data, Key.ctrl("enter")) || matchesKey(data, Key.alt("enter"))) return finish();
					if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c"))) return discardNote();
					if (matchesKey(data, Key.tab) || isSubmitEnter(data)) return focusPrimary();
					noteEditor.handleInput(data);
				} else {
					if (matchesKey(data, Key.tab)) return focusNote();
					if (matchesKey(data, Key.ctrl("c"))) answerEditor.setText("");
					else if (matchesKey(data, Key.ctrl("enter")) || matchesKey(data, Key.alt("enter")) || isSubmitEnter(data)) return finish();
					else if (matchesKey(data, Key.escape)) return requestDismiss();
					else answerEditor.handleInput(data);
				}
				invalidate();
				tui.requestRender();
			},
			get focused(): boolean { return _focused; },
			set focused(value: boolean) {
				_focused = value;
				invalidate();
				clarification.setFocused(value);
				if (clarification.active) { answerEditor.focused = false; noteEditor.focused = false; return; }
				answerEditor.focused = value && !noteFocused && !noteActionFocused;
				noteEditor.focused = value && noteFocused;
			},
			isConfirmingDismiss() { return dismissConfirm; },
			getMoreActions() { return [
				{ label: "Add or edit note", run: () => { focusNote(); openNote(); } },
				{ label: "Regenerate question", key: "\x12", hint: "Ctrl+R" },
				{ label: "Skip question", key: "\x13", hint: "Ctrl+S" },
				{ label: "Ask for clarification", key: "\x1b[47;5u", hint: "Ctrl+?" },
				{ label: "Clear this field", key: "\x03", hint: "Ctrl+C" },
				{ label: "Discard and close", danger: true, run: () => requestDismiss() },
			]; },
		};
	});
}

/** Single-choice question with inline Other and an optional inline note. */
export function askSingleChoice(
	ctx: ExtensionContext,
	question: string,
	context: string | undefined,
	options: AskOption[],
	signal?: AbortSignal,
	call?: QuestionCall,
): Promise<AnswerWithNote<AskAnswer> | ClarificationRequest | RegenerateRequest | SkipRequest | null> {
	const otherLabel = getOtherLabel(options);
	return customWithAbort<AnswerWithNote<AskAnswer> | ClarificationRequest | RegenerateRequest | SkipRequest | null>(ctx, signal, (tui: any, theme: any, keybindings: KeybindingsManager, done) => {
		let editMode = false;
		let noteFocused = false;
		let noteActionFocused = false;
		let cachedWidth: number | undefined;
		let cachedRows: number | undefined;
		let cachedLines: string[] | undefined;
		let otherEditorValue = "";
		let savedNote = "";
		let feedback = "";
		let dismissConfirm = false;
		let stagedAnswer: AskAnswer | null = null;
		let _focused = false;
		const sheet = newSheetState();
		let taps = new Map<number, SheetTap>();
		const editor = createQuestionEditor(tui, theme, undefined, ctx.cwd);
		// The custom answer is capped so the choices above it stay visible.
		editor.maxContentLines = 3;
		const noteEditor = createNoteEditor(tui, theme, ctx.cwd);
		const clarification = createClarificationEditor(tui, theme, done, (focused) => {
			editor.focused = focused && _focused && editMode;
			noteEditor.focused = focused && _focused && noteFocused;
		}, ctx.cwd);
		const choiceList = new WrappedChoiceList(
			options,
			otherLabel,
			Math.min(options.length + 1, 10, Math.max(1, Math.floor((tui.terminal?.rows ?? 24) / 4))),
			keybindings,
			theme,
			call,
		);

		function invalidate(): void { cachedLines = undefined; }
		function finish(answer: AskAnswer): void { done({ answer, note: noteEditor.getExpandedText() }); }
		/** Any staged choice, custom draft, note or clarification is real work worth confirming. */
		function hasWork(): boolean {
			return Boolean(stagedAnswer || otherEditorValue.trim() || editor.getExpandedText().trim() || noteEditor.getExpandedText().trim() || clarification.text());
		}
		function requestDismiss(): void {
			if (!hasWork()) return done(null);
			dismissConfirm = true;
			feedback = "";
			invalidate();
			tui.requestRender();
		}
		/** Unselecting is Ctrl+C, so Escape stays a single, predictable close gesture. */
		function clearSelection(): void {
			stagedAnswer = null;
			otherEditorValue = "";
			editor.setText("");
			invalidate();
			tui.requestRender();
		}
		function dismissSummary(): string {
			const custom = otherEditorValue.trim() || editor.getExpandedText().trim();
			return countSummary([
				{ count: stagedAnswer ? 1 : 0, one: "answer", many: "answers" },
				{ count: custom ? 1 : 0, one: "custom answer", many: "custom answers" },
				{ count: noteEditor.getExpandedText().trim() ? 1 : 0, one: "note", many: "notes" },
				{ count: clarification.text() ? 1 : 0, one: "clarification draft", many: "clarification drafts" },
			]);
		}
		function focusNote(): void {
			if (editMode) {
				otherEditorValue = editor.getText();
				const customAnswer = otherEditorValue.trim();
				if (customAnswer) stagedAnswer = { type: "other", label: customAnswer, value: customAnswer };
			}
			editMode = false;
			editor.focused = false;
			noteFocused = false;
			noteActionFocused = true;
			noteEditor.focused = false;
			invalidate();
			tui.requestRender();
		}
		function openNote(): void {
			savedNote = noteEditor.getExpandedText();
			noteActionFocused = false;
			noteFocused = true;
			noteEditor.focused = _focused;
			invalidate(); tui.requestRender();
		}
		function focusPrimary(): void {
			noteFocused = false;
			noteActionFocused = false;
			noteEditor.focused = false;
			invalidate();
			tui.requestRender();
		}
		function discardNote(): void { noteEditor.setText(savedNote); focusPrimary(); }
		function openOtherEditor(): void {
			stagedAnswer = null;
			choiceList.selectOther();
			noteFocused = false;
			noteEditor.focused = false;
			editMode = true;
			editor.setText(otherEditorValue);
			editor.focused = _focused;
			invalidate();
			tui.requestRender();
		}
		function answerForItem(item: WrappedChoiceItem): AskAnswer {
			const option = item.option!;
			return { type: "option", label: option.label, value: option.value, index: item.index };
		}
		/** One Enter answers a single-choice question; "Something else" opens its editor first. */
		function stageOrConfirm(item: WrappedChoiceItem): void {
			if (item.isOther) {
				if (stagedAnswer?.type === "other") return finish(stagedAnswer);
				return openOtherEditor();
			}
			return finish(answerForItem(item));
		}
		editor.onSubmit = (value) => {
			const trimmed = value.trim();
			if (!trimmed) {
				feedback = "Custom answer required.";
				invalidate();
				tui.requestRender();
				return;
			}
			otherEditorValue = value;
			stagedAnswer = { type: "other", label: trimmed, value: trimmed };
			editMode = false;
			editor.focused = false;
			return finish(stagedAnswer);
		};

		/** A tap on a choice is choosing, exactly as Enter on that row is. */
		function tapChoice(item: number): void {
			choiceList.setSelectedIndex(item);
			sheet.follow = true;
			invalidate();
			stageOrConfirm(choiceList.selectedItem);
		}

		return {
			render(width: number): string[] {
				// Completion results arrive asynchronously; render the live editor state.
				const prompt: string[] = [];
				addWrapped(prompt, theme.fg("text", theme.askAppearance?.questionText === "normal" ? sanitizeDisplayText(question) : theme.bold(sanitizeDisplayText(question))), width, " ");
				if (context) { prompt.push(""); addWrapped(prompt, theme.fg("muted", sanitizeDisplayText(context)), width, " "); }
				if (call) { prompt.push(""); addCallBlock(prompt, width, theme, call); }
				prompt.push("");
				const tokens: HintToken[] = noteFocused
					? ["Enter/Tab Save note", { label: "Esc Discard note", tone: "error" }, "F2 More"]
					: noteActionFocused
						? ["Enter/+ Edit note", "Tab/Esc Back", "F2 More"]
						: editMode
							? ["Enter Save answer", "Ctrl+C Clear", "Alt+↑/↓ Options", "Tab Note", "Esc Back", "Ctrl+S Skip", "F2 More"]
							: [choiceList.selectedCall ? "Enter take my call" : "Enter Answer",
								"Ctrl+S Skip", { label: "Esc Close", tone: "error" }, "F2 More"];
				const mobile = mobileSheet(tui);
				const { tail, noteIndex } = buildSheetTail({
					width, theme, mobile, feedback, noteIsTarget: !noteFocused,
					note: target => renderOptionalNote(target, width, theme, noteEditor, noteFocused, 9, noteActionFocused),
					hints: target => {
						if (clarification.active) appendCopyLines(target, clarification.render(width));
						else if (dismissConfirm) renderDismissBanner(target, width, theme, dismissSummary());
						else addActionHints(target, width, theme, tokens, { maxRows: mobile ? 1 : Number.POSITIVE_INFINITY });
					},
				});
				const view = renderQuestionSheet({
					width, tui, theme, prompt, list: choiceList, state: sheet,
					choices: {
						selectedAnswers: stagedAnswer && answerSelectionKey(stagedAnswer)
							? new Map([[answerSelectionKey(stagedAnswer)!, stagedAnswer]])
							: new Map(),
						showRadio: true,
						inlineOtherEditor: editMode ? editor : undefined,
					},
					tail, noteIndex,
				});
				taps = view.taps;
				const lines = view.lines;
				constrainFrameHeight(lines, tui.terminal?.rows, 3);
				cachedWidth = width;
				cachedRows = tui.terminal?.rows;
				cachedLines = lines;
				return lines;
			},
			invalidate,
			handleInput(data: string): void {
				// The confirmation owns the keyboard: no other key may reach an editor.
				if (dismissConfirm) {
					if (matchesKey(data, Key.enter) || matchesKey(data, Key.escape)) return done(null);
					if (data === "n" || data === "N") { dismissConfirm = false; invalidate(); tui.requestRender(); }
					return;
				}
				if (clarification.active) { clarification.handle(data); invalidate(); return; }
				if (matchesKey(data, Key.ctrl("r"))) return done({ action: "regenerate", note: noteEditor.getExpandedText() });
				if (matchesKey(data, Key.ctrl("s"))) return done({ action: "skip" });
				if (handleFileCompletion(noteFocused ? noteEditor : editMode ? editor : undefined, data)) { invalidate(); tui.requestRender(); return; }
				if (isAskAgentKey(data)) { feedback = ""; clarification.open(); invalidate(); return; }
				data = normalizeFocusCycleKey(data);
				if (!matchesKey(data, Key.escape)) feedback = "";
				if (noteActionFocused) {
					if (isSubmitEnter(data) || matchesKey(data, Key.space) || data === "+") return openNote();
					if (matchesKey(data, Key.tab) || matchesKey(data, Key.escape)) return focusPrimary();
					return;
				}
				if (noteFocused) {
					if (isSubmitEnter(data)) return focusPrimary();
					if (matchesKey(data, Key.ctrl("enter")) || matchesKey(data, Key.alt("enter"))) {
						const item = choiceList.selectedItem;
						if (stagedAnswer) return finish(stagedAnswer);
						if (item.isOther) return openOtherEditor();
						return finish(answerForItem(item));
					}
					if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c"))) return discardNote();
					if (matchesKey(data, Key.tab)) return focusPrimary();
					noteEditor.handleInput(data);
				} else if (editMode) {
					if (matchesKey(data, Key.ctrl("c"))) {
						clearSelection();
					} else if (matchesKey(data, Key.tab)) return focusNote();
					else if (matchesKey(data, Key.alt("up")) || matchesKey(data, Key.alt("down"))) {
						choiceList.scrollOptions(matchesKey(data, Key.alt("up")) ? -1 : 1);
					} else if (matchesKey(data, Key.escape)) {
						editMode = false;
						otherEditorValue = editor.getText();
						editor.focused = false;
						choiceList.resetOptionScroll();
					} else editor.handleInput(data);
				} else {
					if (matchesKey(data, Key.tab)) return focusNote();
					if (data === "+") { focusNote(); openNote(); return; }
					if (matchesKey(data, Key.ctrl("c")) && stagedAnswer) { clearSelection(); return; }
					if (sheetKey(sheet, tui, data)) return;
					if (/^[1-9]$/.test(data)) {
						const index = parseInt(data, 10) - 1;
						if (index < choiceList.length) { choiceList.setSelectedIndex(index); sheet.follow = true; return stageOrConfirm(choiceList.selectedItem); }
					}
					const action = choiceList.handleInput(data);
					if (action === "changed") sheet.follow = true;
					if (action === "confirm") return stageOrConfirm(choiceList.selectedItem);
					// Escape is a close gesture only; Ctrl+C is the way to unselect.
					if (action === "cancel") return requestDismiss();
				}
				invalidate();
				tui.requestRender();
			},
			handleMouse(event: any): any {
				if (event.type === "wheel") {
					const delta = Number(event.wheelDelta ?? 0);
					if (!delta) return undefined;
					const step = delta > 0 ? 1 : -1;
					if (mobileSheet(tui)) scrollSheet(sheet, step, tui); else scrollPrompt(sheet, step, tui);
					return { handled: true };
				}
				if (event.type !== "click" || event.button !== "left") return undefined;
				const tap = taps.get(event.y);
				if (!tap) return undefined;
				if (tap.kind === "note") {
					if (!noteFocused) { focusNote(); openNote(); }
					return { handled: true, focus: true };
				}
				if (tap.kind === "more") {
					const page = Math.max(1, Math.min(sheet.visible, pageRows(tui)));
					const step = tap.direction * (mobileSheet(tui) ? page : pageRows(tui));
					if (mobileSheet(tui)) scrollSheet(sheet, step, tui); else scrollPrompt(sheet, step, tui);
					return { handled: true, focus: true };
				}
				tapChoice(tap.item);
				return { handled: true, focus: true };
			},
			get focused(): boolean { return _focused; },
			set focused(value: boolean) {
				_focused = value;
				invalidate();
				clarification.setFocused(value);
				if (clarification.active) { editor.focused = false; noteEditor.focused = false; return; }
				editor.focused = value && editMode;
				noteEditor.focused = value && noteFocused;
			},
			isConfirmingDismiss() { return dismissConfirm; },
			getMoreActions() { return [
				{ label: "Add or edit note", run: () => { focusNote(); openNote(); } },
				{ label: "Regenerate question", key: "\x12", hint: "Ctrl+R" },
				{ label: "Skip question", key: "\x13", hint: "Ctrl+S" },
				{ label: "Ask for clarification", key: "\x1b[47;5u", hint: "Ctrl+?" },
				{ label: "Clear selection", key: "\x03", hint: "Ctrl+C" },
				{ label: "Discard and close", danger: true, run: () => requestDismiss() },
			]; },
		};
	});
}

/** Multi-choice question with inline Other and an optional inline note. */
export function askMultiChoice(
	ctx: ExtensionContext,
	question: string,
	context: string | undefined,
	options: AskOption[],
	signal?: AbortSignal,
	call?: QuestionCall,
): Promise<AnswerWithNote<AskAnswer[]> | ClarificationRequest | RegenerateRequest | SkipRequest | null> {
	const otherLabel = getOtherLabel(options);
	return customWithAbort<AnswerWithNote<AskAnswer[]> | ClarificationRequest | RegenerateRequest | SkipRequest | null>(ctx, signal, (tui: any, theme: any, keybindings: KeybindingsManager, done) => {
		let editMode = false;
		let noteFocused = false;
		let noteActionFocused = false;
		let cachedWidth: number | undefined;
		let cachedRows: number | undefined;
		let cachedLines: string[] | undefined;
		let _focused = false;
		let otherPending = false;
		let savedNote = "";
		let feedback = "";
		let dismissConfirm = false;
		const sheet = newSheetState();
		let taps = new Map<number, SheetTap>();
		const selected = new Map<string, AskAnswer>();
		const otherEditor = createQuestionEditor(tui, theme, undefined, ctx.cwd);
		// The custom answer is capped so the choices above it stay visible.
		otherEditor.maxContentLines = 3;
		const noteEditor = createNoteEditor(tui, theme, ctx.cwd);
		const clarification = createClarificationEditor(tui, theme, done, (focused) => {
			otherEditor.focused = focused && _focused && editMode;
			noteEditor.focused = focused && _focused && noteFocused;
		}, ctx.cwd);
		const choiceList = new WrappedChoiceList(
			options,
			otherLabel,
			Math.min(options.length + 1, 12, Math.max(1, Math.floor((tui.terminal?.rows ?? 24) / 4))),
			keybindings,
			theme,
			call,
		);
		let otherText = "";

		function invalidate(): void { cachedLines = undefined; }
		function finish(): void {
			if (selected.size === 0) {
				feedback = "Select an answer.";
				invalidate();
				tui.requestRender();
				return;
			}
			done({ answer: sortAnswers(Array.from(selected.values())), note: noteEditor.getExpandedText() });
		}
		/** Any checked choice, custom draft, note or clarification is real work worth confirming. */
		function hasWork(): boolean {
			return selected.size > 0 || Boolean(otherText.trim() || otherEditor.getExpandedText().trim() || noteEditor.getExpandedText().trim() || clarification.text());
		}
		function requestDismiss(): void {
			if (!hasWork()) return done(null);
			dismissConfirm = true;
			feedback = "";
			invalidate();
			tui.requestRender();
		}
		/** Unselecting is Ctrl+C, so Escape stays a single, predictable close gesture. */
		function clearSelection(): void {
			selected.clear();
			otherText = "";
			otherPending = false;
			otherEditor.setText("");
			invalidate();
			tui.requestRender();
		}
		function dismissSummary(): string {
			const custom = otherText.trim() || otherEditor.getExpandedText().trim();
			return countSummary([
				{ count: selected.has("other") ? selected.size - 1 : selected.size, one: "answer", many: "answers" },
				{ count: custom ? 1 : 0, one: "custom answer", many: "custom answers" },
				{ count: noteEditor.getExpandedText().trim() ? 1 : 0, one: "note", many: "notes" },
				{ count: clarification.text() ? 1 : 0, one: "clarification draft", many: "clarification drafts" },
			]);
		}
		function focusNote(): void {
			if (editMode) {
				otherText = otherEditor.getText();
				const customAnswer = otherText.trim();
				if (customAnswer) {
					selected.set("other", { type: "other", label: customAnswer, value: customAnswer });
					otherPending = false;
				} else {
					selected.delete("other");
				}
			}
			editMode = false;
			otherEditor.focused = false;
			noteFocused = false;
			noteActionFocused = true;
			noteEditor.focused = false;
			invalidate();
			tui.requestRender();
		}
		function openNote(): void {
			savedNote = noteEditor.getExpandedText();
			noteActionFocused = false;
			noteFocused = true;
			noteEditor.focused = _focused;
			invalidate(); tui.requestRender();
		}
		function focusPrimary(): void {
			noteFocused = false;
			noteActionFocused = false;
			noteEditor.focused = false;
			invalidate();
			tui.requestRender();
		}
		function discardNote(): void { noteEditor.setText(savedNote); focusPrimary(); }
		function toggleOption(item: WrappedChoiceItem): void {
			const option = item.option;
			if (!option) return;
			if (selected.has(item.id)) selected.delete(item.id);
			else selected.set(item.id, { type: "option", label: option.label, value: option.value, index: item.index });
		}
		function openOtherEditor(): void {
			choiceList.selectOther();
			otherPending = true;
			editMode = true;
			otherEditor.setText(otherText);
			otherEditor.focused = _focused;
			invalidate();
			tui.requestRender();
		}
		function toggleOther(): void {
			if (selected.has("other")) {
				selected.delete("other");
				otherPending = false;
				return;
			}
			const cached = otherText.trim();
			if (cached) {
				selected.set("other", { type: "other", label: cached, value: cached });
				otherPending = false;
				return;
			}
			openOtherEditor();
		}
		otherEditor.onSubmit = (value: string) => {
			const trimmed = value.trim();
			if (!trimmed) {
				feedback = "Custom answer required.";
				invalidate();
				tui.requestRender();
				return;
			}
			otherText = trimmed;
			selected.set("other", { type: "other", label: trimmed, value: trimmed });
			otherPending = false;
			editMode = false;
			otherEditor.focused = false;
			invalidate();
			tui.requestRender();
		};

		/** A tap toggles the choice it lands on, exactly as Space does. */
		function tapChoice(item: number): void {
			choiceList.setSelectedIndex(item);
			sheet.follow = true;
			invalidate();
			if (choiceList.selectedItem.isOther) toggleOther();
			else toggleOption(choiceList.selectedItem);
		}

		return {
			render(width: number): string[] {
				// Completion results arrive asynchronously; render the live editor state.
				const prompt: string[] = [];
				addWrapped(prompt, theme.fg("text", theme.askAppearance?.questionText === "normal" ? sanitizeDisplayText(question) : theme.bold(sanitizeDisplayText(question))), width, " ");
				if (context) { prompt.push(""); addWrapped(prompt, theme.fg("muted", sanitizeDisplayText(context)), width, " "); }
				if (call) { prompt.push(""); addCallBlock(prompt, width, theme, call); }
				prompt.push("");
				const header = [selected.size > 0 ? theme.fg("success", ` ✓ ${selected.size} selected`) : theme.fg("dim", " ○ Select options below"), ""];
				const tokens: HintToken[] = noteFocused
					? ["Enter/Tab Save note", { label: "Esc Discard note", tone: "error" }, "F2 More"]
					: noteActionFocused
						? ["Enter/+ Edit note", "Tab/Esc Back", "F2 More"]
						: editMode
							? ["Enter Save answer", "Ctrl+C Clear", "Alt+↑/↓ Options", "Tab Note", "Esc Back", "Ctrl+S Skip", "F2 More"]
							: [choiceList.selectedItem.isOther ? "Enter Edit" : selected.size ? "Enter Submit" : "Space Select",
								"Ctrl+S Skip", { label: "Esc Close", tone: "error" }, "F2 More"];
				const mobile = mobileSheet(tui);
				const { tail, noteIndex } = buildSheetTail({
					width, theme, mobile, feedback, noteIsTarget: !noteFocused,
					note: target => renderOptionalNote(target, width, theme, noteEditor, noteFocused, 9, noteActionFocused),
					hints: target => {
						if (clarification.active) appendCopyLines(target, clarification.render(width));
						else if (dismissConfirm) renderDismissBanner(target, width, theme, dismissSummary());
						else addActionHints(target, width, theme, tokens, { maxRows: mobile ? 1 : Number.POSITIVE_INFINITY });
					},
				});
				const view = renderQuestionSheet({
					width, tui, theme, prompt, header, list: choiceList, state: sheet,
					choices: { selectedAnswers: selected, inlineOtherEditor: editMode ? otherEditor : undefined },
					tail, noteIndex,
				});
				taps = view.taps;
				const lines = view.lines;
				constrainFrameHeight(lines, tui.terminal?.rows, 3);
				cachedWidth = width;
				cachedRows = tui.terminal?.rows;
				cachedLines = lines;
				return lines;
			},
			invalidate,
			handleInput(data: string): void {
				// The confirmation owns the keyboard: no other key may reach an editor.
				if (dismissConfirm) {
					if (matchesKey(data, Key.enter) || matchesKey(data, Key.escape)) return done(null);
					if (data === "n" || data === "N") { dismissConfirm = false; invalidate(); tui.requestRender(); }
					return;
				}
				if (clarification.active) { clarification.handle(data); invalidate(); return; }
				if (matchesKey(data, Key.ctrl("r"))) return done({ action: "regenerate", note: noteEditor.getExpandedText() });
				if (matchesKey(data, Key.ctrl("s"))) return done({ action: "skip" });
				if (handleFileCompletion(noteFocused ? noteEditor : editMode ? otherEditor : undefined, data)) { invalidate(); tui.requestRender(); return; }
				if (isAskAgentKey(data)) { feedback = ""; clarification.open(); invalidate(); return; }
				data = normalizeFocusCycleKey(data);
				if (!matchesKey(data, Key.escape)) feedback = "";
				if (noteActionFocused) {
					if (isSubmitEnter(data) || matchesKey(data, Key.space) || data === "+") return openNote();
					if (matchesKey(data, Key.tab) || matchesKey(data, Key.escape)) return focusPrimary();
					return;
				}
				if (noteFocused) {
					if (isSubmitEnter(data)) return focusPrimary();
					if (matchesKey(data, Key.ctrl("enter")) || matchesKey(data, Key.alt("enter"))) {
						if (otherPending && !selected.has("other")) {
							noteFocused = false;
							noteEditor.focused = false;
							editMode = true;
							otherEditor.focused = _focused;
							invalidate();
							tui.requestRender();
							return;
						}
						return finish();
					}
					if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c"))) return discardNote();
					if (matchesKey(data, Key.tab)) return focusPrimary();
					noteEditor.handleInput(data);
				} else if (editMode) {
					if (matchesKey(data, Key.ctrl("c"))) {
						otherEditor.setText("");
						otherText = "";
						selected.delete("other");
						otherPending = true;
					} else if (matchesKey(data, Key.ctrl("enter")) || matchesKey(data, Key.alt("enter"))) {
						const trimmed = otherEditor.getText().trim();
						if (!trimmed) return;
						otherText = trimmed;
						selected.set("other", { type: "other", label: trimmed, value: trimmed });
						otherPending = false;
						return finish();
					}
					if (matchesKey(data, Key.tab)) return focusNote();
					if (matchesKey(data, Key.alt("up")) || matchesKey(data, Key.alt("down"))) {
						choiceList.scrollOptions(matchesKey(data, Key.alt("up")) ? -1 : 1);
					} else if (matchesKey(data, Key.escape)) {
						editMode = false;
						otherPending = false;
						otherText = otherEditor.getText();
						if (!otherText.trim()) selected.delete("other");
						otherEditor.focused = false;
						choiceList.resetOptionScroll();
					} else otherEditor.handleInput(data);
				} else {
					if (matchesKey(data, Key.tab)) return focusNote();
					if (data === "+") { focusNote(); openNote(); return; }
					if (matchesKey(data, Key.ctrl("enter")) || matchesKey(data, Key.alt("enter"))) {
						return finish();
					}
					if (matchesKey(data, Key.ctrl("c")) && selected.size > 0) { clearSelection(); return; }
					if (/^[1-9]$/.test(data)) {
						const index = parseInt(data, 10) - 1;
						if (index < choiceList.length) {
							choiceList.setSelectedIndex(index);
							if (choiceList.selectedItem.isOther) toggleOther(); else toggleOption(choiceList.selectedItem);
							invalidate(); tui.requestRender(); return;
						}
					}
					if (sheetKey(sheet, tui, data)) return;
					if (/^[1-9]$/.test(data)) sheet.follow = true;
					if (matchesKey(data, Key.space)) {
						if (choiceList.selectedItem.isOther) toggleOther(); else toggleOption(choiceList.selectedItem);
					} else {
						const action = choiceList.handleInput(data);
						if (action === "changed") sheet.follow = true;
						if (action === "confirm") {
							if (choiceList.selectedItem.isOther) return openOtherEditor();
							if (selected.size > 0) return finish();
							toggleOption(choiceList.selectedItem);
						} else if (action === "cancel") {
							// Escape is a close gesture only; Ctrl+C is the way to unselect.
							return requestDismiss();
						}
					}
				}
				invalidate();
				tui.requestRender();
			},
			handleMouse(event: any): any {
				if (event.type === "wheel") {
					const delta = Number(event.wheelDelta ?? 0);
					if (!delta) return undefined;
					const step = delta > 0 ? 1 : -1;
					if (mobileSheet(tui)) scrollSheet(sheet, step, tui); else scrollPrompt(sheet, step, tui);
					return { handled: true };
				}
				if (event.type !== "click" || event.button !== "left") return undefined;
				const tap = taps.get(event.y);
				if (!tap) return undefined;
				if (tap.kind === "note") {
					if (!noteFocused) { focusNote(); openNote(); }
					return { handled: true, focus: true };
				}
				if (tap.kind === "more") {
					const page = Math.max(1, Math.min(sheet.visible, pageRows(tui)));
					const step = tap.direction * (mobileSheet(tui) ? page : pageRows(tui));
					if (mobileSheet(tui)) scrollSheet(sheet, step, tui); else scrollPrompt(sheet, step, tui);
					return { handled: true, focus: true };
				}
				tapChoice(tap.item);
				return { handled: true, focus: true };
			},
			get focused(): boolean { return _focused; },
			set focused(value: boolean) {
				_focused = value;
				invalidate();
				clarification.setFocused(value);
				if (clarification.active) { otherEditor.focused = false; noteEditor.focused = false; return; }
				otherEditor.focused = value && editMode;
				noteEditor.focused = value && noteFocused;
			},
			isConfirmingDismiss() { return dismissConfirm; },
			getMoreActions() { return [
				{ label: "Add or edit note", run: () => { focusNote(); openNote(); } },
				{ label: "Regenerate question", key: "\x12", hint: "Ctrl+R" },
				{ label: "Skip question", key: "\x13", hint: "Ctrl+S" },
				{ label: "Ask for clarification", key: "\x1b[47;5u", hint: "Ctrl+?" },
				{ label: "Clear selection", key: "\x03", hint: "Ctrl+C" },
				{ label: "Discard and close", danger: true, run: () => requestDismiss() },
			]; },
		};
	});
}
