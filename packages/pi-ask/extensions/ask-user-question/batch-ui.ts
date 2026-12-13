import { Key, type KeybindingsManager, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { AskAnswer, OtherAnswer, OptionAnswer, QuestionDef, TabAnswer, TabState } from "./domain.ts";
import { getOtherLabel } from "./domain.ts";
import type { MoreAction } from "./question-surface.ts";
import { addActionBar, addCallBlock, countSummary, renderDismissBanner, handleFileCompletion, addWrapped, addWrappedWithPrefix, constrainFrameHeight, createNoteEditor, createQuestionEditor, fitLineWindow, hintRowWidth, isAskAgentKey, isSubmitEnter, normalizeFocusCycleKey, renderOptionalNote, renderSheetWindow, sanitizeDisplayText, sanitizeEditorFrame, WrappedChoiceList, type ActionBarState, type ChoiceListLayout, type HintToken, type WrappedChoiceItem } from "./tui-primitives.ts";
import { CopyLines, appendCopyLines, isCopyLines } from "./copy.ts";

/** The longest top-level hint set for a free answer; it sets the action bar's
 * height for every control, so moving focus cannot change the panel's height. */
const CONTROL_HINTS: HintToken[] = ["Enter Continue", { label: "Tab Note", tone: "accent" }, "Ctrl+S Skip",
	"Ctrl+Enter Review", "Ctrl+←/→ Questions", { label: "Esc Close", tone: "error" }, "F2 More"];

/** What a pointer on one form row does: answer, page or open the note. */
type AskTap =
	| { kind: "choice"; item: number }
	| { kind: "more"; region: "prompt" | "options" | "sheet"; direction: -1 | 1 }
	| { kind: "note" };

export type BatchUIResult = TabAnswer[] | { action: "regenerate"; answers: TabAnswer[] } | { action: "clarification"; clarification: string; answers: TabAnswer[]; activeQuestionIndex: number } | null;

export interface QuestionDraft {
	answer: TabAnswer["answer"]; textBuffer: string; otherText: string; selected: [string, AskAnswer][];
	note: string; skipped: boolean; committed: boolean;
	clarificationText?: string; clarificationMode?: boolean;
}

/** Opt-in behavior for hosts other than consult's blocking form. Defaults keep consult unchanged. */
export interface TabbedQuestionsOptions {
	/** Choosing a single-select option also continues; a lone question sends without Review. */
	quick?: boolean;
	/** Submitting leaves unanswered, unskipped questions out (answer null, not skipped) instead of skipping them. */
	keepUnansweredOpen?: boolean;
	/** Question the form opens on. */
	initialTab?: number;
	/** Per-question drafts, by index. */
	drafts?: (QuestionDraft | undefined)[];
	/** Wording for the ask-back editor. The host decides whether the result pauses, clarifies or closes. */
	ask?: { label: string; prompt: string };
}

/** The sheet's one interaction mode. Exactly one owns the keyboard, so "note
 * focused" and "custom answer focused" cannot both be true. Asking for
 * clarification is a nested overlay, not a peer: it keeps the underlying mode and
 * its draft, and Escape returns the keyboard there. */
type SheetMode = "answer" | "note" | "custom" | "review";

export class TabbedQuestions {
	private questions: QuestionDef[];
	private tabs: TabState[];
	private activeTab: number;
	private done: (result: any) => void;
	private tui: any;
	private theme: any;
	private cachedWidth?: number;
	private cachedRows?: number;
	private cachedLines?: string[];
	private editor: any;
	private choiceList: WrappedChoiceList | null;
	private selected: Map<string, AskAnswer>;
	private otherText: string;
	private otherEditor: ReturnType<typeof createQuestionEditor>;
	private _focused: boolean;
	private noteEditor: ReturnType<typeof createNoteEditor>;
	/** The form's height before the note opened; the note scrolls inside it rather than moving the screen. */
	private noteBaseRows?: number;
	private noteBaseWidth = 0;
	private noteBaseTerminalRows = 0;
	private dismissConfirm: boolean;
	/** Posted questions close without submitting; an explicit close keeps the draft. */
	preserveDraftOnDismiss = false;
	private advanceListener?: () => void;
	private keybindings: KeybindingsManager;
	private tabChoiceLists: Map<number, WrappedChoiceList>;
	private partialReview: boolean;
	private reviewScroll: number;
	/** First visible question row; the prompt keeps its own counted window. */
	private promptScroll = 0;
	/** Rows the prompt can still reveal below its window; zero means Alt+↑/↓ do nothing. */
	private promptMaxScroll = 0;
	/** Content rows the mobile sheet showed last render; paging this count never skips a row. */
	private sheetVisible = 1;
	/** One-column mobile sheet: the whole question and its choices share one window. */
	private sheetScroll = 0;
	private sheetMaxScroll = 0;
	/** Follow the choice cursor until the person scrolls the sheet themselves. */
	private sheetFollow = false;
	/** Pointer target per rendered row, rebuilt with every render. */
	private taps = new Map<number, AskTap>();
	/** Rendered rows of the two desktop regions, so a wheel knows what it is over. */
	private promptRegion: [number, number] = [0, 0];
	private optionRegion: [number, number] = [0, 0];
	private reviewEditDigits: string;
	private feedback: string;
	private clarificationEditor: ReturnType<typeof createQuestionEditor>;
	/** The one interaction mode; `clarifying` overlays it without replacing it. */
	private mode: SheetMode = "answer";
	private clarifying = false;
	private get editMode(): boolean { return this.mode === "custom"; }
	private get noteFocused(): boolean { return this.mode === "note"; }
	private get reviewing(): boolean { return this.mode === "review"; }
	private get clarificationMode(): boolean { return this.clarifying; }
	private setMode(mode: SheetMode): void { this.mode = mode; }

	constructor(
		questions: QuestionDef[],
		tui: any,
		theme: any,
		keybindings: KeybindingsManager,
		done: (result: any) => void,
		cwd = process.cwd(),
		draft?: QuestionDraft,
		private readonly regenerationEnabled = true,
		private readonly options: TabbedQuestionsOptions = {},
	) {
		this.questions = questions;
		this.tui = tui;
		this.theme = theme;
		this.keybindings = keybindings;
		this.done = done;
		this.activeTab = 0;
		this._focused = false;
		this.selected = new Map();
		this.otherText = "";
		this.choiceList = null;
		this.tabChoiceLists = new Map();
		this.partialReview = false;
		this.reviewScroll = 0;
		this.reviewEditDigits = "";
		this.feedback = "";
		this.clarificationEditor = createQuestionEditor(tui, theme, undefined, cwd);
		if (draft?.clarificationText) this.clarificationEditor.setText(draft.clarificationText);
		this.clarifying = draft?.clarificationMode === true;

		this.otherEditor = createQuestionEditor(tui, theme, undefined, cwd);
		this.otherEditor.onSubmit = (value: string) => {
			const trimmed = value.trim();
			if (!trimmed) {
				this.feedback = "Custom answer required.";
				this.invalidate();
				tui.requestRender();
				return;
			}
			this.feedback = "";
			this.otherText = trimmed;
			const tab = this.getActiveTab();
			if (tab) tab.otherText = trimmed;
			this.tabChoiceLists.get(this.activeTab)?.resetOptionScroll();
			if (tab && tab.mode === "single-select") {
				const answer: AskAnswer = { type: "other" as const, label: trimmed, value: trimmed };
				tab.answer = answer;
				this.selected = new Map();
				this.selected.set("other", answer);
				tab.selected = new Map(this.selected);
				this.setMode("answer");
				this.otherEditor.focused = false;
				this.invalidate();
				tui.requestRender();
				if (this.options.quick) this.advance();
				return;
			}
			this.selected.set("other", { type: "other" as const, label: trimmed, value: trimmed });
			this.setMode("answer");
			this.otherEditor.focused = false;
			this.syncMultiSelectState();
			this.invalidate();
			tui.requestRender();
		};

		this.editor = createQuestionEditor(tui, theme, undefined, cwd);

		this.noteEditor = createNoteEditor(tui, theme, cwd);
		this.dismissConfirm = false;
		// The custom "Something else" editor is capped; the note's cap follows the room
		// the layout gives it, and the answer editor is never capped.
		this.otherEditor.maxContentLines = 3;

		// Initialize tabs
		const tabs: TabState[] = [];
		for (let i = 0; i < questions.length; i++) {
			const q = questions[i];

			tabs.push({
				skipped: false,
				committed: false,
				questionIndex: i,
				mode: q.mode,
				answer: null,
				textBuffer: "",
				otherText: "",
				selected: new Map(),
				note: "",
			});
		}
		this.tabs = tabs;
		if (draft && tabs.length === 1) Object.assign(tabs[0], structuredClone(draft), { selected: new Map(draft.selected) });
		options.drafts?.forEach((saved, index) => {
			if (!saved || !tabs[index]) return;
			const { clarificationText: _text, clarificationMode: _mode, ...rest } = structuredClone(saved);
			Object.assign(tabs[index], rest, { selected: new Map(saved.selected) });
		});
		const initial = options.initialTab ?? 0;
		if (initial > 0 && initial < tabs.length) this.activeTab = initial;
		const initialDraft = options.drafts?.[this.activeTab];
		if (initialDraft?.clarificationText) {
			this.clarificationEditor.setText(initialDraft.clarificationText);
			this.clarifying = initialDraft.clarificationMode === true;
		}

		// Prepare active tab
		this.prepareActiveTab();

		if (this.tabs.length > 0) {
			this.noteEditor.setText(this.tabs[this.activeTab].note || "");
		}
	}

	/** Every question's unsubmitted input, by index. Clarification text belongs to the active question. */
	captureDrafts(): QuestionDraft[] {
		const active = this.captureDraft();
		return this.tabs.map((tab, index) => index === this.activeTab ? active : structuredClone({
			answer: tab.answer, textBuffer: tab.textBuffer, otherText: tab.otherText, selected: [...tab.selected.entries()],
			note: tab.note, skipped: tab.skipped, committed: tab.committed,
		}));
	}

	/** Posted-question navigation preserves unsubmitted input; this is not an answer result. */
	captureDraft(): QuestionDraft {
		if (this.editMode) this.preserveOtherDraft();
		this.syncAnswerFromTab();
		const tab = this.getActiveTab();
		return structuredClone({ answer: tab.answer, textBuffer: tab.textBuffer, otherText: tab.otherText,
			selected: [...tab.selected.entries()], note: this.noteFocused ? this.noteEditor.getExpandedText() : tab.note,
			skipped: tab.skipped, committed: tab.committed,
			...(this.clarificationEditor.getExpandedText() ? { clarificationText: this.clarificationEditor.getExpandedText(), clarificationMode: this.clarificationMode } : {}) });
	}

	/** Posted overlays close only from the outer form; nested modes retain their own Escape contract. */
	backFromNestedMode(): boolean {
		if (!this.dismissConfirm && !this.clarificationMode && !this.reviewing && !this.editMode && !this.noteFocused) return false;
		this.handleInput("\x1b"); return true;
	}

	/** Read-only boundary/context updates never edit answers or the underlying question definition. */
	setContextDetails(details: string, index = 0): void {
		if (this.questions[index] && this.questions[index].details !== details) {
			this.questions[index] = { ...this.questions[index], details }; this.invalidate();
		}
	}

	get activeIndex(): number { return this.activeTab; }

	private snapshot(): TabAnswer[] {
		if (this.editMode) this.preserveOtherDraft();
		else this.syncAnswerFromTab();
		return this.tabs.map((tab, index) => ({
			questionIndex: index,
			answer: tab.skipped ? null : tab.answer,
			note: tab.skipped ? "" : tab.note,
			skipped: tab.skipped,
		}));
	}

	private clarificationSnapshot(): TabAnswer[] {
		if (!this.editMode) return this.snapshot();

		this.preserveOtherDraft();
		const customAnswer = this.otherText.trim();
		return this.tabs.map((tab, index) => {
			let answer = tab.answer;
			if (index === this.activeTab && tab.mode === "single-select") {
				answer = customAnswer
					? { type: "other", label: customAnswer, value: customAnswer }
					: null;
			} else if (index === this.activeTab && tab.mode === "multi-select") {
				const draftSelection = new Map(this.selected);
				if (customAnswer) draftSelection.set("other", { type: "other", label: customAnswer, value: customAnswer });
				else draftSelection.delete("other");
				const values = Array.from(draftSelection.values());
				answer = values.length > 0 ? values : null;
			}
			if (index === this.activeTab && tab.mode === "text" && !tab.skipped && tab.textBuffer.trim()) answer = tab.textBuffer;
			return { questionIndex: index, answer: tab.skipped ? null : answer, note: tab.skipped ? "" : tab.note, skipped: tab.skipped };
		});
	}

	private getActiveTab(): TabState {
		return this.tabs[this.activeTab];
	}

	private saveOtherDraft(): void {
		const tab = this.getActiveTab();
		this.preserveOtherDraft();
		const customAnswer = this.otherText.trim();
		if (customAnswer) {
			const answer: OtherAnswer = { type: "other", label: customAnswer, value: customAnswer };
			if (tab.mode === "single-select") {
				tab.answer = answer;
				this.selected = new Map([["other", answer]]);
			} else {
				this.selected.set("other", answer);
				tab.answer = Array.from(this.selected.values());
			}
		} else {
			this.selected.delete("other");
			if (tab.mode === "single-select") {
				if (tab.answer && typeof tab.answer === "object" && !Array.isArray(tab.answer) && tab.answer.type === "other") {
					tab.answer = null;
				}
			} else {
				const answers = Array.from(this.selected.values());
				tab.answer = answers.length > 0 ? answers : null;
			}
		}
		tab.selected = new Map(this.selected);
	}

	private preserveOtherDraft(): void {
		this.otherText = this.otherEditor.getExpandedText();
		this.getActiveTab().otherText = this.otherText;
	}

	private canRegenerate(): boolean {
		const answeredCount = this.tabs.filter((tab) => this.isAnswered(tab)).length;
		return this.regenerationEnabled && answeredCount < this.tabs.length;
	}

	/** One state: focusing the note opens it. The row the + Note action lived in becomes the field. */
	private openNote(): void {
		if (this.editMode) {
			this.saveOtherDraft();
			this.otherEditor.focused = false;
		} else {
			this.syncAnswerFromTab();
		}
		this.editor.focused = false;
		this.noteEditor.setText(this.getActiveTab().note);
		this.setMode("note");
		this.noteEditor.focused = this._focused;
		this.invalidate();
		this.tui.requestRender();
	}

	private leaveNoteFocus(): void {
		this.focusAnswer();
	}

	private discardNote(): void {
		this.noteEditor.setText(this.getActiveTab().note);
		this.focusAnswer();
		this.feedback = "Note changes discarded.";
		this.invalidate(); this.tui.requestRender();
	}

	private focusAnswer(): void {
		if (this.noteFocused) this.getActiveTab().note = this.noteEditor.getExpandedText();
		this.setMode("answer");
		this.noteEditor.focused = false;
		const tab = this.getActiveTab();
		if (tab.mode === "text") this.editor.focused = this._focused && !tab.skipped;
		this.invalidate();
		this.tui.requestRender();
}


	private syncAnswerFromTab(): void {
		const tab = this.getActiveTab();
		if (!tab) return;
		if (tab.mode === "text") {
			const val = this.editor?.getExpandedText?.() ?? "";
			tab.textBuffer = val;
			tab.answer = tab.committed && val.trim() ? val : null;
		} else if (tab.mode === "multi-select") {
			const vals = Array.from(this.selected.values());
			tab.answer = vals.length > 0 ? vals : null;
		}
		if (tab.mode !== "text") tab.otherText = this.otherText;
		if (!this.noteFocused) tab.note = this.noteEditor.getExpandedText();
	}

	private syncMultiSelectState(): void {
		const tab = this.getActiveTab();
		if (!tab || tab.mode !== "multi-select") return;
		tab.selected = new Map(this.selected);
		const vals = Array.from(this.selected.values());
		tab.answer = vals.length > 0 ? vals : null;
		this.invalidate();
		this.tui.requestRender();
	}

	private selectTab(index: number): void {
		if (index < 0 || index >= this.tabs.length || (!this.reviewing && index === this.activeTab)) return;
		if (this.noteFocused) this.leaveNoteFocus();
		this.feedback = "";
		this.reviewEditDigits = "";
		if (!this.reviewing) {
			if (this.editMode) this.preserveOtherDraft();
			this.syncAnswerFromTab();
		}
		this.partialReview = false;
		this.activeTab = index;
		this.promptScroll = 0;
		this.promptMaxScroll = 0;
		this.setMode("answer");
		this.otherEditor.focused = false;
		this.editor.focused = false;
		this.noteEditor.focused = false;
		this.prepareActiveTab();
		this.noteEditor.setText(this.tabs[index].note || "");
		this.invalidate();
		this.tui.requestRender();
	}

	private prepareActiveTab(): void {
		const tab = this.getActiveTab();
		if (!tab) return;
		this.tabChoiceLists.get(this.activeTab)?.resetOptionScroll();
		if (tab.mode === "text") {
			this.editor.setText(tab.textBuffer || "");
			this.editor.focused = this._focused && !tab.skipped;
		} else if (tab.mode === "single-select" || tab.mode === "multi-select") {
			this.selected = new Map(tab.selected || new Map());
			this.otherText = tab.otherText;
		}
		this.noteEditor.setText(tab.note || "");
	}

	private regenerate(): void {
		if (!this.regenerationEnabled) return;
		if (this.noteFocused) this.leaveNoteFocus();
		// Ctrl+R preserves, but does not commit, an unfinished custom draft.
		if (this.editMode) this.preserveOtherDraft();
		this.syncAnswerFromTab();
		const answers = this.snapshot().map((answer) => ({ ...answer, note: answer.note || "" }));
		const answeredCount = this.tabs.filter((tab) => this.isAnswered(tab)).length;
		if (answeredCount === this.tabs.length) {
			this.feedback = "All answered. Use Review.";
		} else {
			this.done({ action: "regenerate", answers });
			return;
		}
		this.invalidate();
		this.tui.requestRender();
	}

	private isAnswered(tab: TabState): boolean {
		if (tab.skipped) return false;
		if (typeof tab.answer === "string") return tab.answer.trim().length > 0;
		return tab.answer !== null && (!Array.isArray(tab.answer) || tab.answer.length > 0);
	}

	/** Any answer, staged selection, note, custom draft, skip or clarification is real work. */
	private hasWork(): boolean {
		if (this.noteFocused && this.noteEditor.getExpandedText().trim()) return true;
		if (this.editMode && this.otherEditor.getExpandedText().trim()) return true;
		if (this.clarificationEditor.getExpandedText().trim()) return true;
		return this.tabs.some((tab) => tab.skipped || this.isAnswered(tab)
			|| tab.textBuffer.trim().length > 0 || tab.note.trim().length > 0 || tab.otherText.trim().length > 0
			|| tab.selected.size > 0);
	}

	private dismissalCounts(): { answers: number; notes: number; custom: number; skipped: number; clarification: number } {
		const active = this.getActiveTab();
		const liveNote = this.noteFocused ? this.noteEditor.getExpandedText().trim() : "";
		const liveCustom = this.editMode ? this.otherEditor.getExpandedText().trim() : "";
		return {
			// A draft answer is exactly what the person would lose, so it counts here.
			answers: this.tabs.filter((tab) => this.isAnswered(tab) || tab.textBuffer.trim() || tab.selected.size > 0).length,
			notes: this.tabs.filter((tab) => tab.note.trim() || (tab === active && liveNote)).length,
			custom: this.tabs.filter((tab) => tab.mode !== "text" && !tab.selected.has("other")
				&& (tab.otherText.trim() || (tab === active && liveCustom))).length,
			skipped: this.tabs.filter((tab) => tab.skipped).length,
			clarification: this.clarificationEditor.getExpandedText().trim() ? 1 : 0,
		};
	}

	/** Named counts keep the close prompt concrete instead of a generic "unsaved work". */
	private dismissSummary(): string {
		const counts = this.dismissalCounts();
		return countSummary([
			{ count: counts.answers, one: "answer", many: "answers" },
			{ count: counts.notes, one: "note", many: "notes" },
			{ count: counts.custom, one: "custom answer", many: "custom answers" },
			{ count: counts.skipped, one: "skipped question", many: "skipped questions" },
			{ count: counts.clarification, one: "clarification draft", many: "clarification drafts" },
		]);
	}

	/** Close an empty form immediately; ask once before discarding real work. */
	requestDismiss(): void {
		if (!this.hasWork()) return this.done(null);
		this.dismissConfirm = true;
		this.feedback = "";
		this.invalidate();
		this.tui.requestRender();
	}

	isConfirmingDismiss(): boolean {
		return this.dismissConfirm;
	}

	/** Collapse-on-advance is the frame's decision; the form only reports the transition. */
	setAdvanceListener(listener: () => void): void {
		this.advanceListener = listener;
	}

	private toggleSkip(): void {
		const tab = this.getActiveTab();
		if (tab.skipped) {
			tab.skipped = false;
			this.feedback = "Draft restored. Use it or skip again.";
			this.focused = this._focused;
			this.tui.requestRender();
			return;
		}
		// Save custom drafts without losing their selection or optional note.
		if (this.editMode) this.saveOtherDraft();
		else this.syncAnswerFromTab();
		tab.note = this.noteEditor.getExpandedText();
		tab.skipped = true;
		this.setMode("answer");
		this.otherEditor.focused = false;
		this.noteEditor.focused = false;
		this.editor.focused = false;
		if (this.tabs.every((candidate) => candidate.skipped || this.isAnswered(candidate))) this.finishOrReview();
		else this.advance();
	}

	/** A quick lone question has nothing to review: its answer or skip is the decision. */
	private finishOrReview(): void {
		if (this.options.quick && this.tabs.length === 1) {
			this.syncAnswerFromTab();
			return this.done(this.snapshot());
		}
		this.openReview(this.options.keepUnansweredOpen === true);
	}

	private advance(): void {
		if (this.tabs.every((candidate) => candidate.skipped || this.isAnswered(candidate))) this.finishOrReview();
		else if (this.activeTab < this.tabs.length - 1) {
			// A sheet moves to the next question still needing an answer, not merely the next tab.
			const next = this.options.keepUnansweredOpen
				? this.tabs.findIndex((tab, index) => index > this.activeTab && !tab.skipped && !this.isAnswered(tab))
				: this.activeTab + 1;
			this.selectTab(next > this.activeTab ? next : this.activeTab + 1);
			this.advanceListener?.();
		} else if (this.options.keepUnansweredOpen) {
			const pending = this.tabs.findIndex((tab) => !tab.skipped && !this.isAnswered(tab));
			if (pending >= 0 && pending !== this.activeTab) { this.selectTab(pending); this.advanceListener?.(); }
			else this.openReview(true);
		} else this.openReview();
	}

	private openReview(allowSkipped = false): void {
		if (this.noteFocused) this.leaveNoteFocus();
		// Ctrl+Enter preserves unfinished drafts without treating them as answers.
		if (this.editMode) this.preserveOtherDraft();
		else this.syncAnswerFromTab();

		const answeredCount = this.tabs.filter((tab) => this.isAnswered(tab)).length;
		if (allowSkipped && answeredCount === 0 && !this.tabs.every((tab) => tab.skipped)) {
			this.feedback = "Answer a question or explicitly skip every question first.";
			this.invalidate();
			this.tui.requestRender();
			return;
		}
		if (!allowSkipped) {
			for (let i = 0; i < this.tabs.length; i++) {
				const tab = this.tabs[i];
				if (!this.isAnswered(tab) && !tab.skipped) {
					this.activeTab = i;
					this.setMode("answer");
					this.otherEditor.focused = false;
					this.noteEditor.focused = false;
					this.prepareActiveTab();
					this.feedback = `Answer or skip question ${i + 1} before Review.`;
					this.invalidate();
					this.tui.requestRender();
					return;
				}
			}
		}
		this.setMode("review");
		this.feedback = "";
		this.partialReview = this.tabs.some((tab) => !tab.skipped && !this.isAnswered(tab));
		this.reviewScroll = 0;
		this.reviewEditDigits = "";
		this.otherEditor.focused = false;
		this.noteEditor.focused = false;
		this.editor.focused = false;
		this.invalidate();
		this.tui.requestRender();
	}

	private submitAll(): void {
		if (!this.reviewing) return this.openReview();
		// "Submit without unanswered" is an explicit decision, unlike merely opening Review.
		// A sheet of waiting questions instead leaves the rest open for later.
		if (!this.options.keepUnansweredOpen) for (const tab of this.tabs) if (!tab.skipped && !this.isAnswered(tab)) tab.skipped = true;
		this.done(this.snapshot());
	}

	getHeaderLabel(): string {
		return this.reviewing ? "Review" : `${this.activeTab + 1} of ${this.tabs.length}`;
	}

	/** The collapsed summary names the question it is holding, not the editor's state. */
	getCollapsedSummary(): string {
		return this.reviewing ? "Review your answers" : this.questions[this.activeTab]?.question ?? "";
	}

	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedRows = undefined;
		this.cachedLines = undefined;
	}

	get focused(): boolean {
		return this._focused;
	}

	set focused(val: boolean) {
		this._focused = val;
		this.invalidate();
		// Focus belongs to exactly one field. Review has no editable field.
		this.editor.focused = false;
		this.otherEditor.focused = false;
		this.noteEditor.focused = false;
		this.clarificationEditor.focused = false;
		if (this.reviewing) return;
		if (this.clarificationMode) {
			this.clarificationEditor.focused = val;
		} else if (this.editMode) {
			this.otherEditor.focused = val;
		} else if (this.noteFocused) {
			this.noteEditor.focused = val;
		} else {
			const tab = this.getActiveTab();
			if (tab?.mode === "text") {
				this.editor.focused = val && !tab.skipped;
			}
		}
	}

	handleInput(data: string): void {
		// The confirmation owns the keyboard: no other key may reach an editor.
		if (this.dismissConfirm) {
			if (matchesKey(data, Key.enter) || matchesKey(data, Key.escape)) {
				this.dismissConfirm = false;
				this.done(null);
			} else if (data === "n" || data === "N") {
				this.dismissConfirm = false;
				this.invalidate();
				this.tui.requestRender();
			}
			return;
		}
		const activeEditor = this.clarificationMode ? this.clarificationEditor
			: this.reviewing ? undefined : this.editMode ? this.otherEditor
			: this.noteFocused ? this.noteEditor
			: this.getActiveTab()?.mode === "text" && !this.getActiveTab().skipped ? this.editor : undefined;
		if (handleFileCompletion(activeEditor, data)) {
			this.invalidate(); this.tui.requestRender(); return;
		}
		if (this.clarificationMode) {
			if (matchesKey(data, Key.escape)) {
				this.clarifying = false;
				this.clarificationEditor.focused = false;
				if (this.editMode) this.otherEditor.focused = this._focused;
				else if (this.noteFocused) this.noteEditor.focused = this._focused;
				else if (this.getActiveTab()?.mode === "text") this.editor.focused = this._focused && !this.getActiveTab().skipped;
				this.feedback = "";
			} else if (isSubmitEnter(data)) {
				const clarification = this.clarificationEditor.getExpandedText().trim();
				if (!clarification) this.feedback = "Question required.";
				else {
					// The question travels in the result; reopening must not restore a sent ask as a draft.
					this.clarifying = false;
					this.clarificationEditor.setText("");
					this.clarificationEditor.focused = false;
					return this.done({ action: "clarification", clarification, answers: this.clarificationSnapshot(), activeQuestionIndex: this.activeTab });
				}
			} else {
				this.clarificationEditor.handleInput(data);
				this.feedback = "";
			}
			this.invalidate(); this.tui.requestRender(); return;
		}
		if (isAskAgentKey(data) && !this.reviewing) {
			if (this.editMode) this.preserveOtherDraft();
			else this.syncAnswerFromTab();
			this.clarifying = true;
			this.otherEditor.focused = false;
			this.noteEditor.focused = false;
			this.editor.focused = false;
			this.clarificationEditor.focused = this._focused;
			this.feedback = "";
			this.invalidate(); this.tui.requestRender(); return;
		}
		data = normalizeFocusCycleKey(data);
		if (this.reviewing) {
			if (matchesKey(data, Key.ctrl("r"))) { this.regenerate(); return; }
			if (this.keybindings.matches(data, "tui.select.up")) {
				this.reviewScroll = Math.max(0, this.reviewScroll - 1);
				this.invalidate();
				this.tui.requestRender();
				return;
			}
			if (this.keybindings.matches(data, "tui.select.down")) {
				this.reviewScroll++;
				this.invalidate();
				this.tui.requestRender();
				return;
			}
			if (matchesKey(data, Key.enter)) {
				if (this.reviewEditDigits) return this.selectTab(Number(this.reviewEditDigits) - 1);
				return this.submitAll();
			}
			if (matchesKey(data, Key.escape) && this.reviewEditDigits) {
				this.reviewEditDigits = "";
				this.feedback = "";
				this.invalidate(); this.tui.requestRender(); return;
			}
			if (matchesKey(data, Key.escape) || matchesKey(data, Key.left) || data.toLowerCase() === "b") {
				const firstPending = this.tabs.findIndex((tab) => !tab.skipped && !this.isAnswered(tab));
				const firstSkipped = this.tabs.findIndex((tab) => tab.skipped);
				this.selectTab(firstPending >= 0 ? firstPending : firstSkipped >= 0 ? firstSkipped : this.tabs.length - 1);
				return;
			}
			if (/^[0-9]$/.test(data)) {
				if (this.questions.length <= 9) {
					if (data !== "0") this.selectTab(Number(data) - 1);
				} else {
					const next = `${this.reviewEditDigits}${data}`;
					if (Number(next) > 0 && Number(next) <= this.questions.length) {
						this.reviewEditDigits = next;
						this.feedback = "";
					} else {
						this.reviewEditDigits = "";
						this.feedback = "No question with that number.";
					}
					this.invalidate(); this.tui.requestRender();
				}
			}
			return;
		}
		if (matchesKey(data, Key.ctrl("r"))) {
			this.regenerate();
			return;
		}
		if (matchesKey(data, Key.ctrl("enter")) || matchesKey(data, Key.alt("enter"))) {
			this.openReview(true);
			return;
		}
		if (matchesKey(data, Key.ctrl("s"))) {
			this.toggleSkip();
			return;
		}
		if (this.editMode) {
			if (matchesKey(data, Key.ctrl("c"))) {
				this.otherEditor.setText("");
				this.otherText = "";
				const tab = this.getActiveTab();
				tab.otherText = "";
				this.selected.delete("other");
				if (tab.mode === "multi-select") this.syncMultiSelectState();
				else tab.answer = null;
				this.invalidate();
				this.tui.requestRender();
				return;
			}
			if (matchesKey(data, Key.tab)) {
				this.openNote();
				return;
			}
			// Alt+arrows move the visible option window; Ctrl+arrows and PageUp/Down stay native.
			if (matchesKey(data, Key.alt("up")) || matchesKey(data, Key.alt("down"))) {
				const scrolled = this.getOrCreateChoiceList(this.questions[this.activeTab]).scrollOptions(matchesKey(data, Key.alt("up")) ? -1 : 1);
				if (scrolled) {
					this.invalidate();
					this.tui.requestRender();
				}
				return;
			}
			if (matchesKey(data, Key.escape)) {
				this.preserveOtherDraft();
				this.setMode("answer");
				this.otherEditor.focused = false;
				this.tabChoiceLists.get(this.activeTab)?.resetOptionScroll();
				this.invalidate();
				this.tui.requestRender();
				return;
			}
			this.otherEditor.handleInput(data);
			this.invalidate();
			this.tui.requestRender();
			return;
		}

		// Note editor is focused
		if (this.noteFocused) {
			if (matchesKey(data, Key.tab) || isSubmitEnter(data)) {
				this.leaveNoteFocus();
				return;
			}
			if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c"))) {
				this.discardNote();
				return;
			}
			this.noteEditor.handleInput(data);
			this.invalidate();
			this.tui.requestRender();
			return;
		}

		// Page keys read the clipped question (or the whole mobile sheet); the phone's
		// key bar can send them, and the transcript behind the panel is out of view.
		if (matchesKey(data, Key.pageUp) || matchesKey(data, Key.pageDown)) {
			const step = (matchesKey(data, Key.pageUp) ? -1 : 1) * this.pageRows;
			if (this.mobileSheet) this.scrollSheet(step);
			else this.scrollPrompt(step);
			return;
		}

		// A clipped question is the only Alt+↑/↓ target outside the custom-answer editor:
		// the choices below keep their own cursor keys.
		if (this.promptMaxScroll > 0 && (matchesKey(data, Key.alt("up")) || matchesKey(data, Key.alt("down")))) {
			const next = Math.max(0, Math.min(this.promptMaxScroll, this.promptScroll + (matchesKey(data, Key.alt("up")) ? -1 : 1)));
			if (next !== this.promptScroll) {
				this.promptScroll = next;
				this.invalidate();
				this.tui.requestRender();
			}
			return;
		}

		const tab = this.getActiveTab();
		if (!tab) return;
		if (this.feedback && !matchesKey(data, Key.ctrl("enter")) && !matchesKey(data, Key.alt("enter"))) {
			this.feedback = "";
		}

		if (!tab.skipped && tab.mode === "text" && matchesKey(data, Key.ctrl("c"))) {
			this.editor.setText("");
			tab.textBuffer = "";
			tab.committed = false;
			tab.answer = null;
			this.invalidate();
			this.tui.requestRender();
			return;
		}

		// Unselecting is Ctrl+C, so Escape stays a single, predictable close gesture.
		if (!tab.skipped && tab.mode !== "text" && matchesKey(data, Key.ctrl("c"))) {
			this.selected = new Map();
			tab.selected = new Map();
			tab.answer = null;
			tab.otherText = "";
			this.otherText = "";
			this.invalidate();
			this.tui.requestRender();
			return;
		}

		// Plain arrows edit free text; Ctrl+arrows navigate questions instead.
		if (matchesKey(data, Key.ctrl("left")) || tab.mode !== "text" && matchesKey(data, Key.left)) {
			this.selectTab((this.activeTab - 1 + this.tabs.length) % this.tabs.length);
			return;
		}
		if (matchesKey(data, Key.ctrl("right")) || tab.mode !== "text" && matchesKey(data, Key.right)) {
			this.selectTab((this.activeTab + 1) % this.tabs.length);
			return;
		}

		// Tab goes straight into the note field; Esc leaves it.
		if (matchesKey(data, Key.tab)) {
			this.openNote();
			return;
		}

		if (matchesKey(data, Key.escape)) {
			// Escape is a close gesture only. Unselecting stays on Ctrl+C so a close
			// attempt never silently changes the staged answer.
			this.requestDismiss();
			return;
		}

		// A retained draft is read-only until the user explicitly restores it.
		if (tab.skipped) {
			if (isSubmitEnter(data)) this.toggleSkip();
			else {
				this.feedback = "Skipped. Use Enter or Ctrl+S to restore and edit.";
				this.invalidate();
				this.tui.requestRender();
			}
			return;
		}

		if (tab.mode !== "text" && data === "+") {
			this.openNote(); return;
		}

		// A draft is not an answer until the user chooses Continue.
		if (tab.mode === "text" && isSubmitEnter(data)) {
			this.syncAnswerFromTab();
			if (!tab.textBuffer.trim()) {
				this.feedback = "Write an answer or skip this question.";
				this.invalidate(); this.tui.requestRender(); return;
			}
			tab.committed = true;
			tab.answer = tab.textBuffer;
			this.advance();
			return;
		}

		// Delegate to tab type
		if (tab.mode === "text") {
			this.editor.handleInput(data);
			tab.textBuffer = this.editor.getExpandedText() || "";
			tab.committed = false;
			tab.answer = null;
			this.invalidate();
			this.tui.requestRender();
		} else if (tab.mode === "single-select") {
			this.handleSingleSelectInput(data, tab);
		} else if (tab.mode === "multi-select") {
			this.handleMultiSelectInput(data);
		}
	}

	private handleSingleSelectInput(data: string, tab: TabState): void {
		const question = this.questions[this.activeTab];
		const choiceList = this.getOrCreateChoiceList(question);

		if (/^[1-9]$/.test(data)) {
			const index = parseInt(data, 10) - 1;
			if (index < choiceList.length) {
				choiceList.setSelectedIndex(index);
				const item = choiceList.selectedItem;
				if (item.isOther) {
					if (tab.selected.has("other")) this.advance();
					else this.openOtherEditor();
				} else if (tab.selected.has(item.id)) this.advance();
				else this.chooseOption(tab, item);
				return;
			}
		}

		const action = choiceList.handleInput(data);
		if (action === "changed") {
			this.sheetFollow = true;
			this.invalidate();
			this.tui.requestRender();
			return;
		}
		if (action === "confirm") {
			const item = choiceList.selectedItem;
			if (item.isOther) {
				if (tab.selected.has("other")) this.advance();
				else this.openOtherEditor();
			} else if (tab.selected.has(item.id)) this.advance();
			else this.chooseOption(tab, item);
			return;
		}
		if (action === "cancel") {
			this.handleInput("\x1b");
		}
	}

	/** Consult stages a choice for a second Enter; a quick form treats the choice as the answer. */
	private chooseOption(tab: TabState, item: WrappedChoiceItem): void {
		this.selectOption(tab, item);
		if (this.options.quick) this.advance();
	}

	private selectOption(tab: TabState, item: WrappedChoiceItem): void {
		const answer: AskAnswer = {
			type: "option",
			label: item.option!.label,
			value: item.option!.value,
			index: item.index,
		} as OptionAnswer;
		tab.answer = answer;
		this.selected = new Map();
		this.selected.set(item.id, answer);
		tab.selected = new Map(this.selected);
		this.invalidate();
		this.tui.requestRender();
	}

	private openOtherEditor(): void {
		if (this.choiceList) {
			this.choiceList.selectOther();
			this.choiceList.resetOptionScroll();
		}
		const tab = this.getActiveTab();
		if (tab.mode === "single-select") {
			tab.answer = null;
			tab.selected = new Map();
			this.selected = new Map();
		}
		this.setMode("custom");
		this.otherEditor.setText(this.otherText);
		this.otherEditor.focused = this._focused;
		this.invalidate();
		this.tui.requestRender();
	}

	private handleMultiSelectInput(data: string): void {
		const question = this.questions[this.activeTab];
		const choiceList = this.getOrCreateChoiceList(question);

		if (/^[1-9]$/.test(data)) {
			const index = parseInt(data, 10) - 1;
			if (index < choiceList.length) {
				choiceList.setSelectedIndex(index);
				this.toggleMultiChoice(choiceList.selectedItem);
				return;
			}
		}

		if (matchesKey(data, Key.space)) {
			this.toggleMultiChoice(choiceList.selectedItem);
			return;
		}

		const action = choiceList.handleInput(data);
		if (action === "changed") {
			this.invalidate();
			this.tui.requestRender();
		} else if (action === "confirm") {
			if (choiceList.selectedItem.isOther) this.openOtherEditor();
			else this.toggleMultiChoice(choiceList.selectedItem);
		} else if (action === "cancel") {
			this.handleInput("\x1b");
		}
	}

	private toggleMultiChoice(item: WrappedChoiceItem): void {
		if (item.isOther) this.toggleOther();
		else {
			this.toggleOption(item);
			this.syncMultiSelectState();
		}
	}

	private toggleOption(item: WrappedChoiceItem): void {
		const option = item.option;
		if (!option) return;
		if (this.selected.has(item.id)) this.selected.delete(item.id);
		else this.selected.set(item.id, {
			type: "option", label: option.label, value: option.value, index: item.index,
		} as OptionAnswer);
	}

	private toggleOther(): void {
		if (this.selected.has("other")) {
			this.selected.delete("other");
			this.syncMultiSelectState();
			return;
		}
		const cached = this.otherText.trim();
		if (cached) {
			this.selected.set("other", { type: "other", label: cached, value: cached });
			this.syncMultiSelectState();
			return;
		}
		this.openOtherEditor();
	}

	getMoreActions() {
		if (this.clarificationMode) return [
			{ label: "Clear question", key: "\x03", hint: "Ctrl+C" },
			{ label: "Insert a new line", key: "\x1b[13;2u", hint: "Shift+Enter" },
		];
		if (this.reviewing) return [
			...(this.canRegenerate() ? [{ label: "Regenerate unanswered questions", key: "\x12", hint: "Ctrl+R" }] : []),
			...this.questions.map((q, index) => ({ label: `Edit ${index + 1}: ${sanitizeDisplayText(q.question)}`, run: () => this.selectTab(index) })),
			{ label: "Discard and close", danger: true, run: () => this.requestDismiss() },
		];
		const tab = this.getActiveTab();
		const actions: MoreAction[] = [
			{ label: this.noteFocused ? "Save note and return to answer" : "Add or edit note", run: () => this.noteFocused ? this.focusAnswer() : this.openNote() },
			{ label: tab.skipped ? "Restore question" : "Skip question (keep draft)", key: "\x13", hint: "Ctrl+S" },
			{ label: this.options.ask?.label ?? "Ask for clarification", key: "\x1b[47;5u", hint: "Ctrl+?" },
			{ label: "Review answers", key: "\x1b[13;5u", hint: "Ctrl/Alt+Enter" },
			{ label: "Previous question", run: () => this.selectTab(Math.max(0, this.activeTab - 1)) },
			{ label: "Next question", run: () => this.selectTab(Math.min(this.tabs.length - 1, this.activeTab + 1)) },
			{ label: "Discard and close", danger: true, run: () => this.requestDismiss() },
		];
		if (this.canRegenerate()) actions.push({ label: "Regenerate unanswered questions", key: "\x12", hint: "Ctrl+R" });
		if (this.noteFocused) actions.push({ label: "Discard note changes", danger: true, key: "\x03", hint: "Ctrl+C" });
		if (this.editMode || (tab.mode === "text" && !this.noteFocused)) {
			actions.push({ label: "Clear this field", key: "\x03", hint: "Ctrl+C" });
			actions.push({ label: "Insert a new line", key: "\x1b[13;2u", hint: "Shift+Enter" });
		}
		if (tab.mode !== "text" && !this.editMode && !this.noteFocused) {
			actions.push({ label: "Clear selection", key: "\x03", hint: "Ctrl+C" });
		}
		return actions;
	}

	private renderActionBar(width: number, singleRow = false): string[] {
		const lines = new CopyLines();
		// The confirmation replaces the hint row: one banner, one obvious pair of answers.
		if (this.dismissConfirm) {
			renderDismissBanner(lines, width, this.theme, this.dismissSummary(), this.preserveDraftOnDismiss);
			return lines;
		}
		const th = this.theme;
		// The bar's height belongs to the panel, not to the focused control: its
		// longest top-level state decides whether every state draws one row or two.
		// The mobile sheet keeps one hint row: its rows are the document's.
		const twoRows = !singleRow && hintRowWidth(CONTROL_HINTS) > width;
		let state: ActionBarState;
		if (this.clarificationMode) state = { primary: ["Enter Ask", "Esc Back"], secondary: ["F2 More"] };
		else if (this.reviewing) {
			const pending = this.tabs.filter((tab) => !tab.skipped && !this.isAnswered(tab)).length;
			const editHint = this.questions.length <= 9 ? `1–${this.questions.length} Edit` : `1–${this.questions.length} then Enter Edit`;
			state = this.reviewEditDigits
				? { primary: [`Enter Edit ${this.reviewEditDigits}`], secondary: ["Esc Clear number", "F2 More"] }
				: { primary: [pending ? this.options.keepUnansweredOpen ? `Enter Send · ${pending} stay open` : `Enter Submit without ${pending} unanswered` : "Enter Submit", editHint],
					secondary: ["Esc Back", "F2 More"] };
		} else {
			const tab = this.getActiveTab();
			const primary = this.noteFocused ? "Enter/Tab Save note" : this.editMode ? "Enter Save answer"
				: tab.skipped ? "Enter Restore" : this.primaryActionLabel(tab);
			const skip = tab.skipped ? "Ctrl+S Restore" : "Ctrl+S Skip";
			if (this.noteFocused) state = { primary: [primary], secondary: [{ label: "Esc Discard note", tone: "error" }, "F2 More"] };
			else if (this.editMode) state = { primary: [primary, "Ctrl+C Clear", "Alt+↑/↓ Options", "Tab Note"], secondary: ["Esc Back", skip, "F2 More"] };
			// Choice questions show their "+ Note" row beside the options; only free text needs the Tab hint.
			else state = { primary: [primary, ...(tab.mode === "text" ? [{ label: "Tab Note", tone: "accent" } as HintToken] : []), skip,
				...(this.tabs.some((candidate) => this.isAnswered(candidate)) || this.tabs.every((candidate) => candidate.skipped) ? ["Ctrl+Enter Review"] : []),
				...(this.tabs.length > 1 ? [tab.mode === "text" ? "Ctrl+←/→ Questions" : "←/→ Questions"] : [])],
				secondary: [{ label: "Esc Close", tone: "error" }, "F2 More"] };
		}
		addActionBar(lines, width, th, state, twoRows);
		return lines;
	}

	private primaryActionLabel(tab: TabState): string {
		const lone = this.options.quick && this.tabs.length === 1;
		if (tab.mode === "text") return tab.textBuffer.trim() ? lone ? "Enter Send" : "Enter Continue" : "Write answer";
		const item = this.getOrCreateChoiceList(this.questions[this.activeTab]).selectedItem;
		if (tab.mode === "single-select") {
			if (item?.isOther && !tab.selected.has(item.id)) return "Enter Edit";
			if (this.options.quick) return lone ? "Enter Send" : "Enter Choose";
			if (this.getOrCreateChoiceList(this.questions[this.activeTab]).selectedCall && !tab.selected.has(item.id)) return "Enter take my call";
			return tab.selected.has(item.id) ? "Enter Continue" : "Enter Select";
		}
		return item?.isOther ? "Enter Edit" : "Enter/Space Toggle";
	}

	render(width: number): string[] {
		// Completion results arrive asynchronously; render the live editor state.
		// Pointer targets and regions describe these rows only; a stale row must
		// never answer a choice after the layout moved.
		this.taps.clear();
		this.promptRegion = [0, 0];
		this.optionRegion = [0, 0];

		const lines = new CopyLines();
		const th = this.theme;
		const compactHeight = (this.tui.terminal?.rows ?? 40) < 20;
		const add = (text: string) => lines.push(truncateToWidth(text, width));
		const rule = (text: string) => { add(text); lines.mark(lines.length - 1, lines.length, "decoration"); };
		const blank = () => { lines.push(""); lines.mark(lines.length - 1, lines.length, "padding"); };

		rule(th.fg("borderMuted", "─".repeat(width)));

		// The frame shows the current position; Review carries the full overview.
		if (width < 10) add(th.fg("muted", `${this.reviewing ? "Review" : `${this.activeTab + 1} of ${this.tabs.length}`}`));

		if (this.reviewing) {
			// Review sits under the rail like a question: the frame owns the gap above it.
			const answeredCount = this.tabs.filter((candidate) => this.isAnswered(candidate)).length;
			const skippedCount = this.tabs.filter((tab) => tab.skipped).length;
			const pendingCount = this.tabs.length - answeredCount - skippedCount;
			const reviewTitle = `Review ${answeredCount} ${answeredCount === 1 ? "answer" : "answers"} · ${skippedCount} skipped${pendingCount ? ` · ${pendingCount} unanswered` : ""}`;
			add(th.fg("text", th.bold(reviewTitle)));
			if (this.feedback) add(th.fg("warning", ` ${this.feedback}`));
			blank();
			const summaryLines = new CopyLines();
			this.questions.forEach((question, index) => {
				const tab = this.tabs[index];
				const answers = Array.isArray(tab.answer) ? tab.answer : tab.answer ? [tab.answer] : [];
				const summary = this.isAnswered(tab)
					? `Answered — ${answers.map((answer) => typeof answer === "string" ? answer : answer.label).join(" · ")}`
					: tab.skipped ? "Skipped — answer and note won't be sent"
					: this.options.keepUnansweredOpen ? "Stays open — draft kept for later"
					: tab.textBuffer.trim() && tab.mode === "text" ? "Unanswered — draft not sent" : "Unanswered";
				const questionPrefix = `${index + 1}. `;
				addWrappedWithPrefix(
					summaryLines,
					th.fg("muted", questionPrefix),
					th.fg("muted", sanitizeDisplayText(question.question)),
					width,
					" ".repeat(visibleWidth(questionPrefix)),
				);
				addWrappedWithPrefix(summaryLines, "   ", th.fg("accent", sanitizeDisplayText(summary)), width, "   ");
				if (tab.note.trim()) addWrappedWithPrefix(summaryLines, "   ", th.fg("dim", `Note${tab.skipped ? " (not sent)" : !this.isAnswered(tab) ? " (not sent if skipped)" : ""}: ${sanitizeDisplayText(tab.note.trim())}`), width, "   ");
				summaryLines.push("");
				summaryLines.mark(summaryLines.length - 1, summaryLines.length, "padding");
			});
			const actionLines = this.renderActionBar(width);
			const budget = Math.max(0, (this.tui.terminal?.rows ?? 40) - lines.length - actionLines.length - 2);
			const window = fitLineWindow(summaryLines.length, budget, this.reviewScroll);
			this.reviewScroll = window.start;
			if (window.above) { add(th.fg("dim", ` ↑ ${window.start} more`)); lines.mark(lines.length - 1, lines.length, "decoration"); }
			appendCopyLines(lines, summaryLines.slice(window.start, window.start + window.count));
			if (window.below) { add(th.fg("dim", ` ↓ ${summaryLines.length - window.start - window.count} more`)); lines.mark(lines.length - 1, lines.length, "decoration"); }
			rule(th.fg("borderMuted", "─".repeat(width)));
			appendCopyLines(lines, actionLines);
			rule(th.fg("accent", "─".repeat(width)));
			constrainFrameHeight(lines, this.tui.terminal?.rows, actionLines.length + 2);
			this.cachedWidth = width;
			this.cachedRows = this.tui.terminal?.rows;
			this.cachedLines = lines;
			return lines;
		}

		const tab = this.getActiveTab();
		const q = this.questions[this.activeTab];

		if (this.clarificationMode) {
			// The ask-back prompt sits under the rail like a question: the frame owns the gap above it.
			addWrapped(lines, th.fg("text", th.bold(this.options.ask?.prompt ?? "What are you wondering about?")), width);
			blank();
			appendCopyLines(lines, this.clarificationEditor.render(Math.max(1, width - 2)), line => ` ${sanitizeEditorFrame(th, line, Math.max(1, width - 2))}`, 1);
			if (this.feedback) add(th.fg("warning", ` ${this.feedback}`));
			const actionLines = this.renderActionBar(width);
			rule(th.fg("borderMuted", "─".repeat(width)));
			appendCopyLines(lines, actionLines);
			rule(th.fg("accent", "─".repeat(width)));
			constrainFrameHeight(lines, this.tui.terminal?.rows, actionLines.length + 2);
			this.cachedWidth = width; this.cachedRows = this.tui.terminal?.rows; this.cachedLines = lines;
			return lines;
		}

		// The question is its own region: it never borrows the choices' rows, and the
		// host decides each region's height from the measured chrome once.
		const promptLines: string[] = [];
		addWrapped(promptLines, th.fg("text", th.askAppearance?.questionText === "normal" ? sanitizeDisplayText(q.question) : th.bold(sanitizeDisplayText(q.question))), width);
		// The grounds share the question's column: a wrapped paragraph inset by one space on its
		// first line only reads as a stray gap, not as hierarchy.
		if (q.details) addWrapped(promptLines, th.fg("muted", sanitizeDisplayText(q.details)), width);
		if (q.call) {
			promptLines.push("");
			addCallBlock(promptLines, width, th, q.call);
		}

		const statusLines = new CopyLines();
		if (tab.skipped) { addWrapped(statusLines, th.fg("warning", "Skipped · answer and note not sent. Ctrl+S restores."), width); statusLines.mark(statusLines.length - 1, statusLines.length, "decoration"); }
		if (this.feedback) statusLines.push(truncateToWidth(th.fg("warning", ` ${this.feedback}`), width));

		// A keyboard-shrunk phone cannot keep the question and the choices readable
		// side by side; below sixteen rows they share one scrolling column.
		const mobile = this.mobileSheet && tab.mode !== "text";
		const actionLines = this.renderActionBar(width, mobile);

		// Text answers hold a fixed editor region instead of a measured choice list.
		const choiceList = tab.mode === "text" ? null : this.getOrCreateChoiceList(q);
		const measured = choiceList?.measure(Math.max(1, tab.mode === "single-select" ? width - 1 : width), {
			selectedAnswers: tab.mode === "multi-select" ? this.selected : tab.selected,
			inlineOtherEditor: this.editMode ? this.otherEditor : undefined,
			showRadio: tab.mode === "single-select",
		});
		const headerRows = tab.mode === "multi-select" ? 2 : 0;
		// A text answer draws its editor at its natural height, so its measured height is
		// the budget, not a guess; a choice list reports its own full and compressed needs.
		const answerNeed = tab.mode === "text"
			? this.editor.render(Math.max(1, width - (width > 2 ? 2 : 0))).length : 0;
		const fullNeed = (measured ? measured.full + measured.tail : answerNeed) + headerRows;
		const compressedNeed = (measured ? measured.compressed + measured.tail : answerNeed) + headerRows;

		const terminalRows = this.tui.terminal?.rows ?? Number.POSITIVE_INFINITY;
		// Keep the frame at the height it had before the note opened, so the transcript
		// above it never moves while a question waits.
		const noteBase = this.noteFocused && this.noteBaseRows !== undefined
			&& this.noteBaseWidth === width && this.noteBaseTerminalRows === this.tui.terminal?.rows
			? this.noteBaseRows : undefined;
		const totalRows = noteBase ?? terminalRows;
		// The note draws itself once so the frame budgets the height it really takes: one
		// row as an action, three to five as a field.
		const noteIndent = tab.mode === "multi-select" ? 9 : tab.mode === "single-select" ? 10 : 2;
		const drawNote = (rows?: number): CopyLines => {
			if (rows !== undefined) this.noteEditor.maxContentLines = Math.max(1, Math.min(3, rows - 2));
			const drawn = new CopyLines();
			renderOptionalNote(drawn, width, th, this.noteEditor, this.noteFocused, noteIndent);
			return drawn;
		};
		this.noteEditor.maxContentLines = 3;
		let noteLines = drawNote();
		const noteNeed = noteLines.length;
		const noteFloor = this.noteFocused ? Math.min(noteNeed, 3) : noteNeed;
		// B separates the question from its choices, C separates an open note. The question
		// sits directly under the rail, as in the consult sheet: the frame owns the gap above
		// it. Chrome yields in that order: decoration, then separators, then nothing.
		const budget = (blanks: number) => Math.max(0, totalRows - (1 + (width < 10 ? 1 : 0)
			+ (compactHeight ? 0 : blanks)
			+ statusLines.length + 1 + actionLines.length + 1));
		// The question and the choice labels are never traded for the note: the note gives
		// up its extra rows first, then the descriptions, then the spacers. Only a frame
		// too small for the question itself falls back to scrolling it.
		const detailRows = [fullNeed, compressedNeed];
		const spacedBlanks = compactHeight ? 0 : this.noteFocused ? 2 : 1;
		const chromeOptions = [spacedBlanks, compactHeight ? 0 : 1, 0];
		let plan: { blanks: number; rows: number; note: number } | undefined;
		for (const blanks of chromeOptions)
			for (const rows of detailRows)
				for (const note of [noteNeed, noteFloor])
					if (!plan && promptLines.length + rows + note <= budget(blanks))
						plan = { blanks, rows, note };
		let blanks = spacedBlanks;
		let windowed = false;
		let optionRows = fullNeed;
		let promptRowsBudget = 0;
		if (plan) {
			blanks = plan.blanks;
			optionRows = plan.rows;
		} else {
			blanks = 0;
			windowed = true;
			// Both regions scroll, so split the tight budget instead of stranding the
			// question on two rows while the choices take everything else. An open
			// custom-answer editor is pinned chrome: the list must still afford it
			// plus one choice, or the options vanish behind their own editor.
			const tight = budget(0);
			// The note's floor stays reserved, so the split can only spend what is left.
			const room = Math.max(0, tight - noteFloor);
			// The question keeps its rows and the choices take what remains, in that
			// order: a two-row prompt floor is the last resort, never zero by accident.
			const promptFloor = Math.min(promptLines.length, 2);
			const optionFloor = Math.min(compressedNeed, Math.max(0, room - promptFloor));
			promptRowsBudget = Math.min(promptLines.length, Math.max(promptFloor, room - optionFloor));
			optionRows = Math.min(compressedNeed, Math.max(0, room - promptRowsBudget));
		}
		const promptRows = windowed ? promptRowsBudget : promptLines.length;
		// The separate answer region never pretends to rows the frame does not have.
		if (tab.mode === "text") this.editor.maxContentLines = Math.max(1, optionRows - 2);
		const noteRows = plan?.note ?? noteFloor;
		if (noteRows < noteNeed) noteLines = drawNote(noteRows);
		// A spare row is the note's own separator: the frame keeps the height it had, and
		// the field is not glued to the last choice when the budget allows the gap.
		const noteGap = !compactHeight && this.noteFocused && budget(blanks) - promptRows - optionRows - noteRows > 0;
		if (mobile) {
			const sheet = this.renderMobileSheet(width, promptLines, statusLines, noteLines, actionLines);
			this.cachedWidth = width;
			this.cachedRows = this.tui.terminal?.rows;
			this.cachedLines = sheet;
			return sheet;
		}

		const promptWindow = fitLineWindow(promptLines.length, promptRows, this.promptScroll);
		this.promptScroll = promptWindow.start;
		// No row to scroll into means no scroll: the keys stay inert rather than move
		// an offset nothing can show.
		this.promptMaxScroll = promptWindow.count === 0 ? 0 : Math.max(0, promptLines.length - promptWindow.count);
		const promptStart = lines.length;
		if (promptWindow.above) {
			add(th.fg("dim", `↑ ${promptWindow.start} more lines · Alt+↑`));
			lines.mark(lines.length - 1, lines.length, "decoration");
			this.taps.set(lines.length - 1, { kind: "more", region: "prompt", direction: -1 });
		}
		appendCopyLines(lines, promptLines.slice(promptWindow.start, promptWindow.start + promptWindow.count));
		if (promptWindow.below) {
			add(th.fg("dim", `↓ ${promptLines.length - promptWindow.start - promptWindow.count} more lines · Alt+↓`));
			lines.mark(lines.length - 1, lines.length, "decoration");
			this.taps.set(lines.length - 1, { kind: "more", region: "prompt", direction: 1 });
		}
		this.promptRegion = [promptStart, lines.length];

		if (blanks > 0 && !compactHeight) blank();

		if (tab.mode === "text") {
			this.renderTextTab(width, lines, add, th);
		} else if (tab.mode === "single-select") {
			this.renderSingleSelectTab(width, lines, add, th, tab, q, optionRows);
		} else if (tab.mode === "multi-select") {
			this.renderMultiSelectTab(width, lines, add, th, q, optionRows);
		}

		appendCopyLines(lines, statusLines);
		// The answer box closes itself: keep the note action attached to it. An
		// open note is a second box, so only then keep one separator.
		if (this.noteFocused && (blanks > 1 || noteGap) && !compactHeight) blank();
		appendCopyLines(lines, noteLines);

		// Decoration yields first: an open note's own bottom rail already closes the body,
		// so the rule under it is drawn only when the pinned frame can still afford it.
		if (!this.noteFocused || lines.length + actionLines.length + 2 <= totalRows) rule(th.fg("borderMuted", "─".repeat(width)));
		appendCopyLines(lines, actionLines);
		rule(th.fg("accent", "─".repeat(width)));
		constrainFrameHeight(lines, this.tui.terminal?.rows, actionLines.length + 2);
		if (!this.noteFocused) {
			this.noteBaseRows = lines.length;
			this.noteBaseWidth = width;
			this.noteBaseTerminalRows = this.tui.terminal?.rows;
		}

		this.cachedWidth = width;
		this.cachedRows = this.tui.terminal?.rows;
		this.cachedLines = lines;
		return lines;
	}

	/** The form's own rows; Pi's chrome and the frame border live outside it. */
	private get formRows(): number {
		return this.tui.terminal?.rows ?? Number.POSITIVE_INFINITY;
	}

	/** A phone keyboard leaves fewer than sixteen rows; one column beats two. */
	private get mobileSheet(): boolean {
		return this.formRows < 16;
	}

	/** Wheels and page keys move by a screenful, never more than the sheet shows. */
	private get pageRows(): number {
		const room = this.mobileSheet ? Math.min(this.sheetVisible, Math.floor(this.formRows / 2)) : Math.floor(this.formRows / 2);
		return Math.max(1, room);
	}

	/**
	 * One scrolling column: question, details, call and every choice. The note action
	 * and the hint row stay pinned, so a tap target and the way out are never scrolled
	 * away. The cursor follows only while the person uses the cursor keys; scrolling
	 * takes the wheel and leaves the reading where they put it.
	 */
	private renderMobileSheet(width: number, promptLines: string[], statusLines: CopyLines, noteLines: CopyLines, hintLines: string[]): string[] {
		const th = this.theme;
		const tab = this.getActiveTab();
		const list = this.getOrCreateChoiceList(this.questions[this.activeTab]);
		const choices = {
			selectedAnswers: tab.mode === "multi-select" ? this.selected : tab.selected,
			inlineOtherEditor: this.editMode ? this.otherEditor : undefined,
			showRadio: tab.mode === "single-select",
		};
		const choiceWidth = Math.max(1, tab.mode === "single-select" ? width - 1 : width);
		// The document scrolls, so render every choice whole: a list window would hide
		// rows the sheet itself can reveal.
		const layout = list.renderLayout(choiceWidth, { ...choices, availableLines: list.measure(choiceWidth, choices).full });

		const doc: Array<{ row: string; tap?: AskTap }> = [];
		for (const row of promptLines) doc.push({ row });
		if (tab.mode === "multi-select") {
			doc.push({ row: "" });
			doc.push({ row: this.selected.size > 0 ? th.fg("success", ` ✓ ${this.selected.size} selected`) : th.fg("dim", " ○ Select options below") });
		}
		doc.push({ row: "" });
		layout.hits.forEach((hit, offset) => {
			doc.push({
				row: tab.mode === "single-select" ? ` ${layout.lines[offset]}` : layout.lines[offset],
				tap: hit?.kind === "item" ? { kind: "choice", item: hit.item }
					: hit?.kind === "more" ? { kind: "more", region: "sheet", direction: hit.direction } : undefined,
			});
		});
		for (const row of statusLines) doc.push({ row });

		const pinned = noteLines.length + hintLines.length;
		const budget = Math.max(1, this.formRows - pinned);
		const markerLabel = (hidden: number, direction: -1 | 1) =>
			`${direction < 0 ? "↑" : "↓"} ${hidden} more · tap/${direction < 0 ? "PgUp" : "PgDn"}`;
		// The cursor follows only while the person uses the cursor keys; scrolling
		// takes the wheel and leaves the reading where they put it.
		if (this.sheetFollow) {
			const first = doc.findIndex(entry => entry.tap?.kind === "choice" && entry.tap.item === list.cursor);
			let last = -1;
			for (let index = doc.length - 1; index >= 0; index--) {
				const tap = doc[index].tap;
				if (tap?.kind === "choice" && tap.item === list.cursor) { last = index; break; }
			}
			if (first >= 0) {
				const window = fitLineWindow(doc.length, budget, this.sheetScroll);
				const wanted = first < window.start ? first
					: last >= window.start + window.count ? last - window.count + 1 : window.start;
				if (wanted !== window.start) this.sheetScroll = Math.max(0, wanted);
			}
		}
		const sheet = renderSheetWindow(
			doc.map(entry => ({ text: entry.row, tap: entry.tap })),
			budget,
			this.sheetScroll,
			th,
			width,
			markerLabel,
		);
		this.sheetScroll = sheet.start;
		this.sheetVisible = Math.max(1, sheet.count);
		this.sheetMaxScroll = sheet.maxScroll;
		for (const [line, tap] of sheet.taps) {
			this.taps.set(line, tap.kind === "more"
				? { kind: "more", region: "sheet", direction: tap.direction }
				: tap.tap as AskTap);
		}
		const out = new CopyLines();
		appendCopyLines(out, sheet.lines);
		// The + Note row is pinned below the reading, and tapping it opens the note.
		const noteStart = out.length;
		appendCopyLines(out, noteLines);
		if (!this.noteFocused) this.taps.set(noteStart, { kind: "note" });
		appendCopyLines(out, hintLines);
		return out;
	}

	private scrollSheet(lines: number): void {
		const next = Math.max(0, Math.min(this.sheetMaxScroll, this.sheetScroll + lines));
		this.sheetFollow = false;
		if (next === this.sheetScroll) return;
		this.sheetScroll = next;
		this.invalidate();
		this.tui.requestRender();
	}

	private scrollPrompt(lines: number): void {
		const next = Math.max(0, Math.min(this.promptMaxScroll, this.promptScroll + lines));
		if (next === this.promptScroll) return;
		this.promptScroll = next;
		this.invalidate();
		this.tui.requestRender();
	}

	/** A wheel or a marker over the choices moves the cursor; lists stay cursor-anchored. */
	private stepChoice(direction: -1 | 1): void {
		const tab = this.getActiveTab();
		if (!tab || tab.mode === "text") return;
		this.getOrCreateChoiceList(this.questions[this.activeTab]).stepSelection(direction);
		this.sheetFollow = true;
		this.invalidate();
		this.tui.requestRender();
	}

	/** A tap on a choice is choosing, exactly as Enter on that row is. */
	private tapChoice(item: number): void {
		const tab = this.getActiveTab();
		if (!tab || tab.mode === "text" || tab.skipped) return;
		const list = this.getOrCreateChoiceList(this.questions[this.activeTab]);
		list.setSelectedIndex(item);
		this.sheetFollow = true;
		if (tab.mode === "multi-select") {
			this.toggleMultiChoice(list.selectedItem);
			this.invalidate();
			this.tui.requestRender();
			return;
		}
		const choice = list.selectedItem;
		if (choice.isOther) {
			if (tab.selected.has("other")) this.advance();
			else this.openOtherEditor();
			return;
		}
		if (tab.selected.has(choice.id)) this.advance();
		else this.chooseOption(tab, choice);
	}

	/** Wheel scrolls the region under the pointer; a click acts on the row it lands. */
	handleMouse(event: any): any {
		if (event.type === "wheel") {
			const delta = Number(event.wheelDelta ?? 0);
			if (!delta) return undefined;
			const step = delta > 0 ? 1 : -1;
			if (this.mobileSheet && this.getActiveTab()?.mode !== "text") this.scrollSheet(step);
			else if (event.y >= this.optionRegion[0] && event.y < this.optionRegion[1]) this.stepChoice(step);
			else this.scrollPrompt(step);
			return { handled: true };
		}
		if (event.type !== "click" || event.button !== "left") return undefined;
		const tap = this.taps.get(event.y);
		if (!tap) return undefined;
		if (tap.kind === "note") {
			if (!this.noteFocused) this.openNote();
			return { handled: true, focus: true };
		}
		if (tap.kind === "more") {
			if (tap.region === "sheet") this.scrollSheet(tap.direction * this.pageRows);
			else if (tap.region === "options") this.stepChoice(tap.direction);
			else this.scrollPrompt(tap.direction * this.pageRows);
			return { handled: true, focus: true };
		}
		this.tapChoice(tap.item);
		return { handled: true, focus: true };
	}

	private renderTextTab(width: number, lines: string[], add: (text: string) => void, th: any): void {
		const editorPadding = width > 2 ? 1 : 0;
		const editorIndent = " ".repeat(editorPadding);
		const editorWidth = Math.max(1, width - editorPadding * 2);
		appendCopyLines(lines, this.editor.render(editorWidth), line => `${editorIndent}${sanitizeEditorFrame(th, line, editorWidth)}`, editorPadding);
	}

	private getOrCreateChoiceList(question: QuestionDef): WrappedChoiceList {
		const existing = this.tabChoiceLists.get(this.activeTab);
		if (existing) {
			this.choiceList = existing;
			return existing;
		}

		const choiceList = new WrappedChoiceList(
			question.options,
			getOtherLabel(question.options),
			Math.min(question.options.length + 1, 8, Math.max(1, Math.floor((this.tui.terminal?.rows ?? 24) / 4))),
			this.keybindings,
			this.theme,
			question.call,
		);
		this.choiceList = choiceList;
		this.tabChoiceLists.set(this.activeTab, choiceList);
		return choiceList;
	}

	private renderSingleSelectTab(width: number, lines: string[], add: (text: string) => void, _th: any, tab: TabState, q: QuestionDef, availableLines: number): void {
		const choiceList = this.getOrCreateChoiceList(q);
		const layout = choiceList.renderLayout(Math.max(1, width - 1), {
			selectedAnswers: tab.selected,
			inlineOtherEditor: this.editMode ? this.otherEditor : undefined,
			showRadio: true,
			availableLines,
		});
		this.appendChoiceLayout(lines, layout, " ");
	}

	/** Append rendered choices and remember which rows a pointer can act on. */
	private appendChoiceLayout(lines: string[], layout: ChoiceListLayout, prefix = ""): [number, number] {
		const start = lines.length;
		appendCopyLines(lines, layout.lines, line => `${prefix}${line}`, prefix ? 1 : 0);
		layout.hits.forEach((hit, offset) => {
			if (!hit) return;
			const line = start + offset;
			this.taps.set(line, hit.kind === "item"
				? { kind: "choice", item: hit.item }
				: { kind: "more", region: "options", direction: hit.direction });
		});
		return [start, lines.length];
	}

	private renderMultiSelectTab(width: number, lines: string[], add: (text: string) => void, th: any, q: QuestionDef, availableLines: number): void {
		const choiceList = this.getOrCreateChoiceList(q);
		const choiceBudget = Math.max(0, availableLines - 2);

		if (this.selected.size > 0) {
			add(th.fg("success", ` ✓ ${this.selected.size} selected`));
		} else {
			add(th.fg("dim", " ○ Select options below"));
		}
		lines.push("");
		if (isCopyLines(lines)) lines.mark(lines.length - 1, lines.length, "padding");
		const layout = choiceList.renderLayout(width, {
			selectedAnswers: this.selected,
			inlineOtherEditor: this.editMode ? this.otherEditor : undefined,
			availableLines: choiceBudget,
		});
		this.optionRegion = this.appendChoiceLayout(lines, layout);
	}
}
