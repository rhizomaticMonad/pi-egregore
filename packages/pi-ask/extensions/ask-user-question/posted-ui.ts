import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { matchesKey, Text, wrapTextWithAnsi, truncateToWidth } from '@earendil-works/pi-tui';
import { frameRows, framePlacement, placeWidth, railRows } from './frame.ts';
import { questionAccent } from './question-surface.ts';
import { TabbedQuestions, type BatchUIResult, type QuestionDraft } from './batch-ui.ts';
import { questionHeight, questionTheme, questionViewport, frameQuestion } from './question-surface.ts';
import { savedAskAppearance } from './appearance.ts';
import { sanitizeDisplayText } from './tui-primitives.ts';
import { formatCall } from './domain.ts';
import { questionStatus } from 'pi-agent-contracts/posted';
import type { PostedQuestion } from './posted-state.ts';
import { CopyLines, appendCopyLines, forgetCopyProjection, projectCopyRows, rememberCopyProjection } from './copy.ts';

/** Ask's posted surfaces are something the person answers or steps through, so they take the
 * composer's place — Frame's `input` placement, exactly as the consult sheet does. They are not
 * overlays: an overlay covers the transcript with a painted fill and leaves the editor hidden
 * underneath, which is neither an answer surface nor the place the person was already working. */
const PLACEMENT = framePlacement('input');

/** What is waiting on the person, in the words they would use. One fact per section,
 * so no row has to repeat a status; answered questions are not listed at all — each
 * already has its own card in the transcript, and a list that keeps growing stops being
 * readable. `Not sent yet` appears only when a saved answer has not reached the agent. */
export function inboxSections(questions: PostedQuestion[]): { title: string; questions: PostedQuestion[] }[] {
  const asked = (q: PostedQuestion) => Number(q.id.replace(/\D/g, '')) || 0;
  const group = (title: string, pick: (q: PostedQuestion) => boolean) =>
    ({ title, questions: questions.filter(pick).sort((a, b) => asked(a) - asked(b)) });
  return [
    group('Waiting on you', (q) => q.state === 'awaiting' && q.urgency === 'blocking'),
    group('Can wait', (q) => q.state === 'awaiting' && q.urgency === 'deferred'),
    group('Not sent yet', (q) => q.state === 'submitted'),
  ].filter((section) => section.questions.length > 0);
}

/** One quiet line under the question the cursor is on: what it is for, or what is stuck. */
export function inboxContext(q: PostedQuestion, links: string[]): string | undefined {
  if (q.state === 'submitted') return 'Your answer is saved but has not reached the agent · Enter to retry';
  const work = links.find((line) => line.startsWith('Linked work: '))?.slice('Linked work: '.length).replace(/ · t\d+$/, '');
  const plan = links.find((line) => line.startsWith('Linked plan: '))?.slice('Linked plan: '.length);
  return work ? `For ${work}${plan ? ` · ${plan}` : ''}` : plan ? `For ${plan}` : undefined;
}

type InboxRow = { text: string; question?: PostedQuestion; section?: string; heading?: number };

/** The host keeps the close handle for the surface it currently shows. An offer says so, because
 * an explicit open for a question may take over from it while the sheet may not. */
export type BindClose = (close?: () => void, kind?: { offer?: boolean }) => void;

/** The inbox: every question waiting on you as plain sections, the question first and
 * wrapped rather than cut, the cursor's own row carrying what that question is for. */
export async function postedInboxUI(ctx: ExtensionContext, questions: () => PostedQuestion[],
  context: (q: PostedQuestion) => string | undefined, bindClose: BindClose): Promise<string | undefined> {
  return ctx.ui.custom<string | undefined>((tui, theme, _kb, done) => {
    const palette = questionTheme(theme, savedAskAppearance());
    let chosen = '', top = 0;
    const sections = () => inboxSections(questions());
    const flat = () => sections().flatMap((section) => section.questions);
    /** A question can be answered, replaced or withdrawn while the list is open. */
    const settle = () => {
      const list = flat();
      if (!list.some((q) => q.id === chosen)) chosen = list[0]?.id ?? '';
      return list;
    };
    const move = (delta: number) => {
      const list = settle(), at = list.findIndex((q) => q.id === chosen);
      const next = Math.max(0, Math.min(list.length - 1, at + delta));
      if (next !== at) chosen = list[next]!.id;
      tui.requestRender?.();
    };
    /** Every rendered row, in order, with the heading each question sits under. */
    const rowsFor = (width: number): InboxRow[] => {
      const out: InboxRow[] = [];
      const room = Math.max(8, width - 4);
      sections().forEach((section, index) => {
        if (index) out.push({ text: '' });
        const heading = out.length;
        out.push({ text: palette.fg('dim', section.questions.length > 1 ? `${section.title} · ${section.questions.length}` : section.title), section: section.title });
        for (const q of section.questions) {
          const marker = q.id === chosen ? palette.fg('accent', '→ ') : '  ';
          const text = sanitizeDisplayText(q.definition.question).replace(/\s+/g, ' ').trim();
          wrapTextWithAnsi(palette.fg('text', text), room)
            .forEach((line, lineIndex) => out.push({ text: (lineIndex ? '  ' : marker) + line, question: q, heading }));
          const note = q.id === chosen ? context(q) : undefined;
          if (note) for (const line of wrapTextWithAnsi(palette.fg('muted', note), room)) out.push({ text: `  ${line}`, question: q, heading });
        }
      });
      return out;
    };
    /** The section the cursor is in leads the window, so a long list always says what kind
     * of question you are looking at. A section taller than the screen follows the cursor
     * instead and lets its heading scroll away. */
    const windowRows = (all: InboxRow[], budget: number): InboxRow[] => {
      const start = all.findIndex((row) => row.question?.id === chosen);
      if (start < 0) { top = 0; return all.slice(0, budget); }
      const height = all.filter((row) => row.question?.id === chosen).length;
      const heading = all[start]?.heading ?? start;
      top = start + height - heading <= budget ? heading : Math.max(0, start + height - budget);
      return all.slice(top, top + budget);
    };
    bindClose(() => done(undefined));
    const component = {
      render(width: number) {
        settle();
        const budget = Math.max(1, questionViewport(tui).terminal.rows - 1);
        const all = rowsFor(width), shown = windowRows(all, budget);
        const lines = new CopyLines();
        for (const row of shown) {
          lines.push(truncateToWidth(row.text, width));
          // Headings, blank separators and scroll hints are chrome; a question and its
          // context line are what copying this list is for.
          if (!row.question) lines.mark(lines.length - 1, lines.length, 'decoration');
        }
        // A scroll position is only worth a row when something is off screen.
        lines.push(truncateToWidth(palette.fg('muted', '↑↓ choose · Enter open · Esc close'), width));
        lines.mark(lines.length - 1, lines.length, 'decoration');
        return lines;
      },
      handleInput(data: string) {
        if (matchesKey(data, 'up')) return move(-1);
        if (matchesKey(data, 'down')) return move(1);
        if (matchesKey(data, 'return')) { if (chosen) done(chosen); return; }
        if (matchesKey(data, 'escape')) { done(undefined); return; }
      },
      handleMouse(event: any) {
        if (event.button !== 'left') return undefined;
        const row = rowsFor(event.width ?? 80)[top + event.y];
        if (!row?.question) return undefined;
        if (event.type === 'press' || event.type === 'wheel') { chosen = row.question.id; tui.requestRender?.(); return { handled: true }; }
        if (event.type === 'click') { done(row.question.id); return { handled: true }; }
        return undefined;
      },
      invalidate() {},
      getHeaderLabel() { const list = settle(); return list.length === 1 ? '1 waiting' : `${list.length} waiting`; },
      getCollapsedSummary() { const list = settle(); return list.length ? `${list[0]!.definition.question}` : ''; },
      getMoreActions() { return [{ label: 'Close inbox', run: () => done(undefined) }]; },
    };
    return frameQuestion(component, palette, tui);
  }, { ...PLACEMENT.custom }).finally(() => bindClose(undefined));
}

export interface SheetQuestion {
  question: PostedQuestion;
  /** Linked plan/task titles, resolved by the caller from the Tasks catalogue. */
  links: () => string[];
}

/** One quiet line under the question: what it is for and what waits. Full detail is one F2 away. */
export function compactContext(q: PostedQuestion, links: string[]): string {
  const work = links.find(line => line.startsWith('Linked work: '))?.slice('Linked work: '.length).replace(/ · t\d+$/, '');
  const plan = links.find(line => line.startsWith('Linked plan: '))?.slice('Linked plan: '.length);
  const subject = work ? `For ${work}${plan ? ` · ${plan}` : ''}` : plan ? `For ${plan}` : '';
  const waits = q.urgency === 'blocking' ? q.boundary : 'Can wait';
  return [subject, waits].filter(Boolean).join(' — ');
}

export function fullContext(q: PostedQuestion, links: string[]): string {
  return [...links, `Why: ${q.why}`, q.boundary, ...(q.neededNow ? [`Needed now: ${q.neededNow}`] : []),
    q.urgency === 'blocking' ? 'Only the stated boundary waits. Independent authorized work may continue.' : 'Can wait until this boundary needs the answer.'].filter(Boolean).join('\n\n');
}

/** The collapsed posted-question summary: one framed row in the composer's place. Enter, a click
 * or F2 opens the sheet with every draft intact; Escape closes without submitting. */
async function postedRailUI(ctx: ExtensionContext, sheet: SheetQuestion[], bindClose: BindClose, activeIndex: number): Promise<boolean> {
  const q = sheet[activeIndex]?.question;
  const urgency = q?.urgency === 'blocking' ? q.taskIds.length ? 'Blocks linked work' : 'Blocks stated boundary' : 'Can wait';
  const header = sheet.length > 1 ? `${urgency} · ${activeIndex + 1} of ${sheet.length}` : urgency;
  const rail = {
    focused: false,
    invalidate() {},
    render() { return []; },
    handleInput() {},
    getHeaderLabel: () => header,
    getCollapsedSummary: () => sanitizeDisplayText(q?.definition.question ?? ''),
  };
  return ctx.ui.custom<boolean>((tui, theme, _kb, done) => {
    bindClose(() => done(false), { offer: true });
    return frameQuestion(rail, questionTheme(theme, savedAskAppearance()), tui, {
      startCollapsed: true, onExpand: () => done(true), onDismiss: () => done(false),
    });
  }, { ...PLACEMENT.custom }).finally(() => bindClose(undefined));
}

type SheetEvent = { kind: 'done'; result: BatchUIResult } | { kind: 'collapsed' };
type SheetOutcome = SheetEvent & { drafts: QuestionDraft[]; activeIndex: number };

/** One live answer sheet over the retained transcript. Collapsing closes it with the drafts and
 * active question captured; the caller shows the rail and reopens the same sheet from there. */
async function postedSheetOnce(ctx: ExtensionContext, sheet: SheetQuestion[], current: (index: number) => boolean,
  bindClose: BindClose, initialTab: number, initialDrafts: (QuestionDraft | undefined)[],
  expanded: Set<number>, details: (index: number) => string, expandOnMount = false): Promise<SheetOutcome> {
  let drafts = initialDrafts, activeIndex = initialTab;
  const outcome = await ctx.ui.custom<SheetOutcome>((tui, theme, kb, done) => {
    let settled = false;
    const settle = (event: SheetEvent) => {
      if (settled) return;
      settled = true;
      drafts = form.captureDrafts(); activeIndex = form.activeIndex;
      done({ ...event, drafts, activeIndex } as SheetOutcome);
    };
    const finish = (result: BatchUIResult) => settle({ kind: 'done', result });
    const palette = questionTheme(theme, savedAskAppearance());
    const form = new TabbedQuestions(sheet.map((item, index) => ({ ...item.question.definition, details: details(index) })),
      questionViewport(tui), palette, kb, finish, ctx.cwd, undefined, true,
      { quick: true, keepUnansweredOpen: true, initialTab, drafts: initialDrafts,
        ask: { label: 'Pause and ask first', prompt: 'What do you want to ask before answering?' } });
    // Closing a sheet is not a submission: every question keeps its draft.
    form.preserveDraftOnDismiss = true;
    bindClose(() => finish(null));
    const refresh = () => sheet.forEach((_, index) => { if (current(index)) form.setContextDetails(details(index), index); });
    const urgency = () => {
      const q = sheet[form.activeIndex]?.question;
      return !q ? '' : q.urgency === 'blocking' ? q.taskIds.length ? 'Blocks linked work' : 'Blocks stated boundary' : 'Can wait';
    };
    const component = {
      get focused() { return form.focused; }, set focused(v: boolean) { form.focused = v; },
      invalidate() { form.invalidate(); }, render(width: number) { refresh(); return form.render(width); },
      handleInput(data: string) {
        if (!sheet.some((_, index) => current(index))) { finish(null); return; }
        refresh();
        // Nested modes and a pending confirmation resolve their own Escape; otherwise
        // the form's own top-level close decides, so a draft asks before closing.
        if (!matchesKey(data, 'escape') || !form.backFromNestedMode()) form.handleInput(data);
      },
      isConfirmingDismiss() { return form.isConfirmingDismiss(); },
      setAdvanceListener(listener: () => void) { form.setAdvanceListener(listener); },
      getHeaderLabel() { return sheet.length > 1 ? `${urgency()} · ${form.getHeaderLabel()}` : urgency(); },
      // The rail and this sheet draw the same summary, so a collapse lands on the frame the
      // host is about to show and the surface never jumps between its open and closed states.
      getCollapsedSummary() { return form.getCollapsedSummary(); },
      getMoreActions() {
        const index = form.activeIndex;
        return [
          { label: expanded.has(index) ? 'Hide why this is asked' : 'Why this is asked', run: () => {
            if (expanded.has(index)) expanded.delete(index); else expanded.add(index);
            form.setContextDetails(details(index), index); tui.requestRender();
          } },
          { label: 'Close and keep drafts', run: () => finish(null) }, ...form.getMoreActions(),
        ];
      },
    };
    // The host hands the surface over folded when the rail expands it: grow it back from the
    // summary it just left. The frame owns that transition, so placement stays the composer's.
    return frameQuestion(component, palette, tui, { expandOnMount, onCollapse: () => settle({ kind: 'collapsed' }) });
  }, { ...PLACEMENT.custom }).finally(() => bindClose(undefined));
  return outcome;
}

/** Every waiting question in one sheet. Choosing an option continues; a lone question sends at once;
 * submitting leaves unanswered questions open with their drafts. Reuses Ask's editors and Review.
 * `startCollapsed` shows the full-width summary first (the automatic offer after a response), and
 * collapsing the sheet returns to it with drafts and the active question kept. */
export async function postedSheetUI(ctx: ExtensionContext, sheet: SheetQuestion[], current: (index: number) => boolean,
  bindClose: BindClose, initialTab = 0, startCollapsed = false): Promise<{ result: BatchUIResult; drafts: (QuestionDraft | undefined)[]; activeIndex: number }> {
  let drafts: (QuestionDraft | undefined)[] = sheet.map(item => item.question.draft);
  let activeIndex = initialTab;
  const expanded = new Set<number>();
  // The rail hands the surface over: the sheet opens on the summary it left and grows from there.
  let expandOnMount = false;
  const details = (index: number) => {
    const { question: q, links } = sheet[index]!;
    const own = q.definition.details?.trim();
    const context = expanded.has(index) ? fullContext(q, links()) : compactContext(q, links());
    return [own, context].filter(Boolean).join('\n\n');
  };
  for (;;) {
    if (startCollapsed) {
      const expand = await postedRailUI(ctx, sheet, bindClose, activeIndex);
      if (!expand) return { result: null, drafts, activeIndex };
      startCollapsed = false;
      expandOnMount = true;
    }
    const outcome = await postedSheetOnce(ctx, sheet, current, bindClose, activeIndex, drafts, expanded, details, expandOnMount);
    expandOnMount = false;
    if (outcome.kind === 'done') return { result: outcome.result, drafts: outcome.drafts, activeIndex: outcome.activeIndex };
    drafts = outcome.drafts; activeIndex = outcome.activeIndex; startCollapsed = true;
  }
}
export async function postedOutcomeUI(ctx: ExtensionContext, q: PostedQuestion, bindClose: BindClose) {
  await ctx.ui.custom<void>((tui, theme, _kb, done) => {
    bindClose(done);
    const palette = questionTheme(theme, savedAskAppearance());
    let scroll = 0;
    const values = q.response?.answers.flatMap(a => Array.isArray(a.answer) ? a.answer : a.answer == null ? [] : [a.answer]) ?? [];
    const body = [q.definition.question, '', questionStatus(q), q.boundary,
      ...values.map(a => typeof a === 'string' ? a : a.label),
      ...q.response?.answers.filter(a => a.note).flatMap(a => ['', 'Your note', a.note!]) ?? [],
      ...(q.response?.clarification ? ['', 'Your clarification', q.response.clarification] : []),
      ...(q.consequence ? ['', 'Reported consequence', q.consequence] : []),
      ...(q.replacementId ? [`Replacement: ${q.replacementId}`] : []),
      '', q.state === 'submitted' ? 'Submitted is not delivered. Use /questions retry <id> only if delivery is interrupted.' :
        q.state === 'delivered' ? 'Received by the model context; not yet reported applied.' :
        q.state === 'applied' ? 'Agent report, not independent verification. Tasks have not been changed automatically.' : 'Withdrawal or replacement is not approval.',
      'To correct this response, tell the agent what changed and request a provenance-preserving replacement. Delivered context and completed external effects are not undone.', ''];
    const component = {
      handleInput(data: string) { if (matchesKey(data, 'escape') || matchesKey(data, 'return') || matchesKey(data, 'ctrl+c')) return done();
        if (matchesKey(data, 'up') || matchesKey(data, 'down')) scroll = Math.max(0, scroll + (matchesKey(data, 'up') ? -1 : 1)); tui.requestRender(); },
      render(width: number) {
        const lines = new CopyLines(...body.flatMap(s => s.split('\n').flatMap(line => wrapTextWithAnsi(palette.fg('text', sanitizeDisplayText(line)), Math.max(1, width)))));
        const room = Math.max(1, questionHeight(tui) - 4); scroll = Math.min(scroll, Math.max(0, lines.length - room));
        const visible = new CopyLines(...lines.slice(scroll, scroll + room).map(line => truncateToWidth(line, Math.max(0, width), '')));
        visible.push(truncateToWidth(palette.fg('muted', '↑↓ scroll · Esc back'), Math.max(0, width), ''));
        visible.mark(visible.length - 1, visible.length, 'decoration');
        return visible;
      }, getHeaderLabel() { return questionStatus(q); }, invalidate() {},
    };
    return frameQuestion(component, palette, tui);
  }, { ...PLACEMENT.custom }).finally(() => bindClose(undefined));
}
export function questionEventCard(details: any, theme: any, expanded = false) {
  let revision = 0;
  const card = { invalidate() {}, render(width: number) {
    // Draw inside the place: the rightmost column stays free for the host's scrollbar.
    // `box` stays the card's own width, which the copy projection keys on.
    const box = width;
    width = placeWidth(width);
    const q = details?.question as PostedQuestion | undefined;
    const status = q ? questionStatus(q) : '';
    const rows = [details?.label ?? 'Question event', q?.definition.question ?? '', status,
      ...(q?.neededNow ? [q.neededNow] : []),
      ...(q?.state === 'awaiting' ? [q.urgency === 'blocking' ? q.taskIds.length ? 'Blocks linked work' : 'Blocks stated boundary' : 'Can wait', q.boundary] : []),
      ...(q?.response?.answers ?? []).flatMap(a => [...(Array.isArray(a.answer) ? a.answer : a.answer == null ? [] : [a.answer]).map(v => typeof v === 'string' ? v : v.label), ...(a.note ? ['Your note', a.note] : [])]),
      ...(q?.response?.clarification ? ['Your clarification', q.response.clarification] : []),
      ...(q?.consequence ? [q.consequence] : []), ...(expanded && q ? [`Why: ${q.why}`, q.boundary, ...(q.definition.call ? [`My call: ${formatCall(q.definition.call)}`] : []), `Reference ${q.id} · revision ${q.revision}`, ...(q.taskIds.length ? [`Linked work: ${q.planId} / ${q.taskIds.join(', ')}`] : []),
        ...(q.definition.options.length ? ['Original choices', ...q.definition.options.flatMap(o => [o.label, o.description ?? '', ...(o.tradeoff ? [`Tradeoff: ${o.tradeoff}`] : o.suggestion ? [`Why: ${o.suggestion.basis}`, o.suggestion.caveat ?? ''] : [])])] : [])] : [])];
    if (width <= 0) { forgetCopyProjection(card); return []; }
    const framed = width >= 10;
    // An answered question's "Answer" label is accent purple; the status after it stays text.
    const prefix = q?.response?.status === 'answered' ? 'Answer' : undefined;
    const content = new Text(rows.filter(Boolean).flatMap((r, i) => String(r).split('\n').map(line => {
      const text = sanitizeDisplayText(line);
      if (i === 0) return theme.fg(details?.error ? 'error' : 'accent', text);
      if (prefix && r === status && text.startsWith(prefix)) return theme.fg('accent', prefix) + theme.fg('text', text.slice(prefix.length));
      return theme.fg('text', text);
    })).join('\n'), 0, 0)
      .render(Math.max(1, width - (framed ? 4 : 0))).map(line => truncateToWidth(line, Math.max(1, width - (framed ? 4 : 0)), ''));
    if (!framed) { forgetCopyProjection(card); return railRows(content, box); }
    const rendered = frameRows({ theme, width, rows: content, inset: 1, color: questionAccent(theme) });
    const regions = [];
    // The renderer label is chrome; the question, status, answers and notes are content.
    for (let row = details?.label ? 2 : 1; row < rendered.length - 1; row++) regions.push({ row, start: 3, end: width - 1 });
    const painted = railRows(rendered, box);
    return rememberCopyProjection(card, box, painted, projectCopyRows("pi-ask:event-card", box, painted, ++revision, regions));
  } };
  return card;
}

/** Questions carried by an answer message: a sheet's batch, or one question from older sessions. */
export function answeredQuestions(details: any): PostedQuestion[] {
  return Array.isArray(details?.questions) ? details.questions : details?.question ? [details.question] : [];
}

/** A pause or rework request: the person's question, and the set that stayed waiting. */
export function pauseCard(details: any, theme: any, expanded = false) {
  let revision = 0;
  const card = { invalidate() {}, render(width: number) {
    if (width <= 0) { forgetCopyProjection(card); return []; }
    const box = width;
    width = placeWidth(width);
    const questions: PostedQuestion[] = Array.isArray(details?.questions) ? details.questions : [];
    const inner = Math.max(1, width - (width >= 10 ? 4 : 0));
    const out: string[] = [];
    const wrap = (text: string, paint: (line: string) => string) => {
      for (const line of sanitizeDisplayText(text).split('\n')) out.push(...wrapTextWithAnsi(paint(line), inner));
    };
    const asked = details?.kind === 'ask';
    out.push(theme.fg('accent', asked ? 'You asked before answering' : 'You asked to rework the waiting questions'));
    if (asked && details?.question) {
      out.push('');
      wrap('You asked', line => theme.fg('accent', line));
      wrap(details.question, line => theme.fg('text', line));
    }
    out.push('');
    const kept = questions.filter(q => q.draft).length;
    wrap(`${questions.length} question${questions.length === 1 ? '' : 's'} still waiting${kept ? ` · ${kept} draft${kept === 1 ? '' : 's'} kept` : ''}`, line => theme.fg('muted', line));
    for (const q of questions.slice(0, 6)) wrap(`${q.id} · ${q.definition.question}`, line => theme.fg('muted', line));
    if (questions.length > 6) wrap(`+ ${questions.length - 6} more · /questions`, line => theme.fg('dim', line));
    if (expanded) {
      out.push('');
      wrap(asked
        ? 'Nothing was answered, skipped or withdrawn. The agent was asked to answer your question, then replace or withdraw only what changed.'
        : 'Nothing was answered, skipped or withdrawn. The agent was asked to rework the waiting questions, then replace or withdraw only what changed.', line => theme.fg('dim', line));
      for (const q of questions) if (q.draft) wrap(`Draft on ${q.id} kept for later.`, line => theme.fg('dim', line));
    }
    const content = out.map(line => truncateToWidth(line, inner, ''));
    if (width < 10) { forgetCopyProjection(card); return railRows(content, box); }
    const rendered = frameRows({ theme, width, rows: content, inset: 1, color: questionAccent(theme) });
    const regions = [];
    for (let row = 2; row < rendered.length - 1; row++) regions.push({ row, start: 3, end: width - 1 });
    const painted = railRows(rendered, box);
    return rememberCopyProjection(card, box, painted, projectCopyRows('pi-ask:pause-card', box, painted, ++revision, regions));
  } };
  return card;
}

/** The transcript record of what you sent: each question, then a purple "Answer" label and your answer.
 * Delivery state lives in /questions, so the card never goes stale saying "submitted". */
export function answerCard(details: any, theme: any, expanded = false) {
  let revision = 0;
  const card = { invalidate() {}, render(width: number) {
    if (width <= 0) { forgetCopyProjection(card); return []; }
    // Draw inside the place: the rightmost column stays free for the host's scrollbar.
    // `box` stays the card's own width, which the copy projection keys on.
    const box = width;
    width = placeWidth(width);
    const questions = answeredQuestions(details);
    const inner = Math.max(1, width - (width >= 10 ? 4 : 0));
    const out: string[] = [];
    const wrap = (text: string, paint: (line: string) => string) => {
      for (const line of sanitizeDisplayText(text).split('\n')) out.push(...wrapTextWithAnsi(paint(line), inner));
    };
    const labelled = (label: string, role: string, value: string) => {
      const lines = sanitizeDisplayText(value).split('\n');
      out.push(...wrapTextWithAnsi(`${theme.fg(role, label)}  ${theme.fg('text', lines[0] ?? '')}`, inner));
      for (const rest of lines.slice(1)) out.push(...wrapTextWithAnsi(theme.fg('text', rest), inner));
    };
    out.push(theme.fg('accent', questions.length > 1 ? `Your answers · ${questions.length}` : 'Your answer'));
    questions.forEach((q, index) => {
      if (index > 0) out.push('');
      wrap(q.definition.question, line => theme.fg('muted', line));
      const response = q.response;
      const values = (response?.answers ?? []).flatMap(a => Array.isArray(a.answer) ? a.answer : a.answer == null ? [] : [a.answer])
        .map(v => typeof v === 'string' ? v : v.label);
      if (response?.status === 'answered') labelled('Answer', 'accent', values.join(' · '));
      else if (response?.status === 'skipped') out.push(theme.fg('muted', 'Skipped · not approval'));
      if (response?.clarification) labelled('You asked', 'accent', response.clarification);
      for (const a of response?.answers ?? []) if (a.note) labelled('Note', 'muted', a.note);
      if (expanded) {
        wrap(`Why: ${q.why}`, line => theme.fg('dim', line));
        wrap(q.boundary, line => theme.fg('dim', line));
        wrap(`Reference ${q.id} · revision ${q.revision}${q.taskIds.length ? ` · ${q.planId} / ${q.taskIds.join(', ')}` : ''}`, line => theme.fg('dim', line));
      }
    });
    const content = out.map(line => truncateToWidth(line, inner, ''));
    if (width < 10) { forgetCopyProjection(card); return railRows(content, box); }
    const rendered = frameRows({ theme, width, rows: content, inset: 1, color: questionAccent(theme) });
    // The title row is chrome; questions, answers and notes are content.
    const regions = [];
    for (let row = 2; row < rendered.length - 1; row++) regions.push({ row, start: 3, end: width - 1 });
    const painted = railRows(rendered, box);
    return rememberCopyProjection(card, box, painted, projectCopyRows('pi-ask:answer-card', box, painted, ++revision, regions));
  } };
  return card;
}
