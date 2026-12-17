import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getKeybindings, visibleWidth, parseColor, CURSOR_MARKER } from '@earendil-works/pi-tui';
import { emptyPostedBook, postQuestion, changeQuestion, restorePostedBook, POSTED_ENTRY, ANSWER_MESSAGE, PAUSE_MESSAGE, QUESTION_EVENT, postedContext, type PostedInput } from '../extensions/ask-user-question/posted-state.ts';
import { registerPostedQuestions } from '../extensions/ask-user-question/posted.ts';
import { TabbedQuestions } from '../extensions/ask-user-question/batch-ui.ts';
import { POSTED, isTaskCatalogue } from 'pi-agent-contracts/posted';
import { QUESTION_ATTENTION } from 'pi-agent-contracts/attention';
import { questionEventCard, answerCard, pauseCard } from '../extensions/ask-user-question/posted-ui.ts';
import { sanitizeDisplayText } from '../extensions/ask-user-question/tui-primitives.ts';
import { stripVTControlCharacters } from 'node:util';

const input: PostedInput = { question: 'Keep this local?', urgency: 'blocking', why: 'Release scope belongs to you.', boundary: 'Publishing waits. Local checks can continue.' };
// The frame reads its motion preference once, when it mounts. These tests drive collapse and
// expand through rendered frames, so they pin a still surface instead of the person's own file.
const agent = mkdtempSync(join(tmpdir(), 'pi-ask-posted-'));
writeFileSync(join(agent, 'pi-egregore.json'), JSON.stringify({ version: 1, motion: 'off' }));
process.env.PI_CODING_AGENT_DIR = agent;
const call = (option: string) => ({ option, why: 'It matches the stated need.', buys: 'A shorter later path.', reversible: true, confidence: 'high' as const, revisit: 'the need changes' });
const response = { status: 'answered' as const, answers: [{ questionIndex: 0, answer: 'Keep it local', note: 'No public upload.' }] };
const change = (b: any, op: any) => changeQuestion(b, 'q1', b.questions[0].revision, op);
const plainTheme: any = { appearance: 'dark', fg: (_: string, t: string) => t, bg: (_: string, t: string) => t, bold: (t: string) => t };

test('catalogue guards optional context and attention fields while retaining legacy snapshots', () => {
  const legacy = { version: 1, sessionId: 'fixture', available: true, plans: [{ id: 'p1', taskIds: ['t1'] }] };
  assert.equal(isTaskCatalogue(legacy), true);
  assert.equal(isTaskCatalogue({ ...legacy, attentionHosted: false, plans: [{ ...legacy.plans[0], title: 'Release', tasks: [{ id: 't1', title: 'Prepare' }] }] }), true);
  for (const value of [null, { ...legacy, version: 2 }, { ...legacy, attentionHosted: 'yes' },
    { ...legacy, plans: [{ ...legacy.plans[0], tasks: [{ id: 't2', title: 'Wrong link' }] }] },
    { ...legacy, plans: [{ ...legacy.plans[0], title: {} }] }]) assert.equal(isTaskCatalogue(value), false);
});
test('posted questions persist distinct states; notes and boundary survive application without Task mutation', () => {
  let b = postQuestion(emptyPostedBook(), input), initial = structuredClone(b);
  assert.equal(b.questions[0].state, 'awaiting');
  assert.throws(() => change(b, { op: 'apply', reason: 'Pretend approval' }), /delivered answer/);
  b = change(b, { op: 'submit', response }); assert.equal(b.questions[0].state, 'submitted');
  assert.doesNotMatch(postedContext(b), /No public upload/);
  b = change(b, { op: 'deliver' }); assert.equal(b.questions[0].state, 'delivered');
  assert.doesNotMatch(postedContext(b), /No public upload/, 'a delivered answer arrives once as a message, not in every turn');
  assert.match(postedContext(b), /waiting on the user: 0/);
  b = change(b, { op: 'apply', reason: 'Publishing is excluded; prepare a local handoff.' });
  assert.equal(b.questions[0].state, 'applied'); assert.equal(b.questions[0].response!.answers[0].note, 'No public upload.');
  assert.deepEqual(restorePostedBook(b), b); assert.equal(initial.questions[0].state, 'awaiting');
  assert.throws(() => change(b, { op: 'apply', reason: 'Duplicate' }), /delivered answer/);
});
test('the public question_queue schema exposes every documented transition, including apply', async () => {
  const h = harness(); await h.emit('session_start');
  const ops = h.tools.get('question_queue').parameters.properties.op.anyOf;
  for (const op of ['post', 'list', 'apply', 'withdraw', 'replace']) assert.ok(ops.some((entry: any) => entry.const === op), `schema exposes ${op}`);
});

test('a recorded answer cannot be withdrawn or replaced before it is delivered', () => {
  let b = postQuestion(emptyPostedBook(), { ...input, urgency: 'deferred' });
  b = change(b, { op: 'submit', response });
  assert.throws(() => change(b, { op: 'withdraw', reason: 'Scope changed' }), /already recorded/);
  assert.throws(() => change(b, { op: 'replace', reason: 'Scope changed', input: { ...input, question: 'New wording?' } }), /already recorded/);
  assert.equal(b.questions[0].state, 'submitted');
  assert.equal(b.questions[0].response!.answers[0].answer, 'Keep it local', 'the recorded answer is preserved');
  b = change(b, { op: 'needed', reason: 'The linked boundary is now blocking' });
  assert.equal(b.questions[0].urgency, 'blocking', 'an answer can still become needed now; that is not a withdrawal');
  assert.deepEqual(restorePostedBook(b), b);
});

test('needed-now escalation keeps the original submission identity and preserves the answer', () => {
  let b = postQuestion(emptyPostedBook(), { ...input, urgency: 'deferred', planId: 'p1', taskIds: ['t1'] });
  b = change(b, { op: 'submit', response }); const submitted = structuredClone(b.questions[0]);
  b = change(b, { op: 'needed', reason: 'The linked handoff is needed now.' });
  assert.equal(b.questions[0].urgency, 'blocking'); assert.equal(b.questions[0].submissionRevision, submitted.revision);
  assert.notEqual(b.questions[0].revision, submitted.revision); assert.deepEqual(b.questions[0].response, submitted.response);
  b = change(b, { op: 'deliver' }); assert.deepEqual(restorePostedBook(b), b);
  assert.equal(b.questions[0].state, 'delivered'); assert.equal(b.questions[0].neededNow, 'The linked handoff is needed now.');
});

test('skips and clarification can be delivered but never become reported approval', () => {
  for (const response of [
    { status: 'skipped', answers: [{ questionIndex: 0, answer: null, skipped: true }] },
    { status: 'clarification_requested', answers: [{ questionIndex: 0, answer: null }], clarification: 'What is publishing?' },
  ]) {
    let b = postQuestion(emptyPostedBook(), input); b = change(b, { op: 'submit', response }); b = change(b, { op: 'deliver' });
    assert.throws(() => change(b, { op: 'apply', reason: 'Approved' }), /not consent/);
    assert.deepEqual(restorePostedBook(b), b);
  }
});
test('replacement preserves the original and rejects stale revisions and duplicate submission', () => {
  let b = postQuestion(emptyPostedBook(), input), revision = b.questions[0].revision;
  b = change(b, { op: 'replace', reason: 'Scope is now local only.', input: { ...input, question: 'Which handoff format?', urgency: 'deferred' } });
  assert.equal(b.questions[0].state, 'replaced'); assert.equal(b.questions[0].replacementId, 'q2');
  assert.equal(b.questions[0].definition.question, input.question);
  assert.throws(() => changeQuestion(b, 'q1', revision, { op: 'submit', response }), /Question changed/);
  assert.deepEqual(restorePostedBook(b), b);
});
test('future/malformed history and invalid links, choices, answers, or drafts fail closed', () => {
  const b = postQuestion(emptyPostedBook(), input);
  assert.throws(() => restorePostedBook({ ...b, version: 2 }), /Unsupported/);
  assert.throws(() => restorePostedBook({ ...b, questions: [...b.questions, ...b.questions] }), /Invalid question/);
  assert.throws(() => postQuestion(b, { ...input, taskIds: ['t1'] }), /Task links/);
  assert.throws(() => postQuestion(b, { ...input, options: [] }), /choices/);
  assert.throws(() => postQuestion(b, { ...input, options: [{ label: ' ' }] }), /nonblank/);
  assert.throws(() => change(b, { op: 'draft', draft: { selected: [null] } }), /draft/);
  assert.throws(() => change(b, { op: 'submit', response: { status: 'answered', answers: [{ questionIndex: 0, answer: { type: 'option', label: 'Fake', value: 'fake', index: 0 } }] } }), /original choice/);
  assert.throws(() => change(b, { op: 'submit', response: { ...response, answers: [{ questionIndex: 0, answer: 'a'.repeat(140000) }] } }), /oversized/);
});
test('withdrawing or replacing a question drops its editable draft so its own history still restores', () => {
  const draft = { textBuffer: 'half typed', otherText: '', note: 'note', selected: [], answer: null, committed: false, skipped: false };
  for (const action of [
    { op: 'withdraw' as const, reason: 'No longer applies' },
    { op: 'replace' as const, reason: 'Reworked wording', input: { ...input, question: 'Which handoff?' } },
  ]) {
    let b = postQuestion(emptyPostedBook(), input);
    b = changeQuestion(b, 'q1', b.questions[0].revision, { op: 'draft', draft });
    b = change(b, action);
    assert.equal(b.questions[0].state, action.op === 'withdraw' ? 'withdrawn' : 'replaced');
    assert.equal(b.questions[0].draft, undefined, `${action.op}: a final question cannot retain an editable draft`);
    assert.deepEqual(restorePostedBook(b), b, `${action.op}: persisted history remains readable`);
  }
});
test('durable drafts restore unsubmitted text, custom selections and note input', () => {
  const tui: any = { terminal: { rows: 40 }, requestRender() {} };
  const q = { question: 'Why?', mode: 'text' as const, options: [] };
  const a = new TabbedQuestions([q], tui, plainTheme, getKeybindings(), () => {});
  a.handleInput('An unfinished answer');
  const draft = a.captureDraft(); assert.equal(draft.committed, false);
  let b = postQuestion(emptyPostedBook(), { ...input, question: q.question }); b = change(b, { op: 'draft', draft });
  const saved = restorePostedBook(b).questions[0].draft;
  const reopened = new TabbedQuestions([q], tui, plainTheme, getKeybindings(), () => {}, process.cwd(), saved);
  assert.match(sanitizeDisplayText(reopened.render(80).join('\n')), /An unfinished answer/);
  assert.equal(b.questions[0].state, 'awaiting'); assert.equal(b.questions[0].response, undefined);
});

function harness(mode = 'tui') {
  const shortcuts = new Map<string, any>(); let editorText = '';
  const hooks = new Map<string, any[]>(), commands = new Map<string, any>(), tools = new Map<string, any>(), subs = new Map<string, any[]>();
  const entries: any[] = [], messages: any[] = [], notices: string[] = [], widgets = new Map(); let branch = entries, fail = false;
  const forms: any[] = [];
  const colors = Object.fromEntries(['text', 'accent', 'muted', 'customMessageBg'].map(k => [k, parseColor(k === 'customMessageBg' ? '#171925' : k === 'accent' ? '#bbadff' : '#dcdcee')]));
  const theme = { ...plainTheme, colors, getColorMode: () => 'truecolor', style: (t: string) => t };
  const ctx: any = { mode, hasUI: mode === 'tui', cwd: process.cwd(), sessionManager: { getSessionId: () => 'posted-test', getBranch: () => branch },
    ui: { theme, getEditorText: () => editorText, notify: (s: string) => notices.push(s), setWidget: (k: string, v: any) => v ? widgets.set(k, v) : widgets.delete(k), confirm: async () => false,
      custom: (factory: any, options: any) => new Promise(resolve => { const component = factory({ terminal: { rows: 40 }, requestRender() {} }, theme, getKeybindings(), resolve); component.focused = true; forms.push({ component, options }); }), select: async () => undefined } };
  const pi: any = { events: { on(k: string, fn: any) { if (!subs.has(k)) subs.set(k, []); subs.get(k)!.push(fn); }, emit(k: string, d: any) { for (const fn of subs.get(k) ?? []) fn(d); } },
    on(k: string, fn: any) { if (!hooks.has(k)) hooks.set(k, []); hooks.get(k)!.push(fn); }, registerTool: (t: any) => tools.set(t.name, t), registerCommand: (k: string, c: any) => commands.set(k, c), registerShortcut: (k: string, o: any) => shortcuts.set(k, o),
    registerEntryRenderer() {}, registerMessageRenderer() {}, appendEntry(customType: string, data: any) { if (fail) throw new Error('Storage failed'); entries.push({ type: 'custom', customType, data: structuredClone(data) }); }, sendMessage: (m: any, opts: any) => messages.push({ ...structuredClone(m), role: 'custom', opts }) };
  registerPostedQuestions(pi, fn => fn());
  const emit = async (k: string, d: any = {}) => { let result: any; for (const fn of hooks.get(k) ?? []) result = await fn(d, ctx) ?? result; return result; };
  /** A posted question now opens itself; a test that is about something else closes it the way
   * the person does — Esc — and the offer is still recorded for the tests that are about it. */
  const settle = async (since: number) => {
    const opened = forms.splice(since);
    for (const form of opened) form.component.handleInput('\x1b');
    if (opened.length) await tick();
    return opened;
  };
  const call = async (p: any) => {
    const since = forms.length;
    const result = await tools.get('question_queue').execute('test', p, undefined, undefined, ctx);
    const offered = await settle(since);
    return Object.assign(result, { offered });
  };
  /** Post without closing the offer: for the tests that are about the offer itself. */
  const callRaw = (p: any) => tools.get('question_queue').execute('test', p, undefined, undefined, ctx);
  return { pi, ctx, entries, messages, forms, notices, widgets, tools, emit, call, callRaw, commands, shortcuts, settle, type(text: string) { editorText = text; }, branch(b: any[]) { branch = b; }, fail() { fail = true; } };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
/** The frame reads its motion preference once, when it mounts. Pin a still surface here rather
 * than inheriting whatever another test file last left in the agent directory. */
async function withStillAgent<T>(run: () => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'pi-ask-posted-still-')), previous = process.env.PI_CODING_AGENT_DIR;
  writeFileSync(join(dir, 'pi-egregore.json'), JSON.stringify({ version: 1, motion: 'off' }));
  process.env.PI_CODING_AGENT_DIR = dir;
  try { return await run(); }
  finally { if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous; }
}
test('inbox to sheet: a note goes in first, then choosing the option sends at once with one-based choices',async()=>{
  const h=harness();await h.emit('session_start');
  await h.call({op:'post',question:{...input,options:[{label:'Local'},{label:'Hosted'}],call:call('Hosted')}});
  const opening=h.commands.get('questions').handler('',h.ctx);await tick();
  const inbox=h.forms.at(-1).component;
  assert.match(sanitizeDisplayText(inbox.render(90).join('\n')),/Waiting on you/);
  inbox.handleInput('\r');await tick();
  const form=h.forms.at(-1).component;assert.notEqual(form,inbox);
  form.handleInput('+');form.handleInput('Only after review');form.handleInput('\r');
  assert.match(sanitizeDisplayText(form.render(90).join('\n')),/↵ Send/,'a lone question sends on choice, without Review');
  form.handleInput('\r');await opening;
  assert.deepEqual(h.notices,[]);assert.equal(h.messages.length,1);
  const q=h.entries.filter(e=>e.customType===POSTED_ENTRY).at(-1).data.questions[0];
  assert.equal(q.state,'submitted');assert.equal(q.response.answers[0].answer.index,2);assert.equal(q.response.answers[0].answer.label,'Hosted');
  assert.equal(q.response.answers[0].note,'Only after review');
  assert.equal(restorePostedBook(h.entries.filter(e=>e.customType===POSTED_ENTRY).at(-1).data).questions[0].state,'submitted');
});

test('posted choice validation uses the normal Ask one-based choice identity',()=>{
  const b=postQuestion(emptyPostedBook(),{...input,options:[{label:'First'},{label:'Second'}],call:call('First')});
  for(const index of [1,2]) {
    const option=b.questions[0].definition.options[index-1];
    const submitted=change(b,{op:'submit',response:{status:'answered',answers:[{questionIndex:0,answer:{type:'option',label:option.label,value:option.value,index}}]}});
    assert.equal(restorePostedBook(submitted).questions[0].response!.answers[0].questionIndex,0);
  }
  assert.throws(()=>change(b,{op:'submit',response:{status:'answered',answers:[{questionIndex:0,answer:{type:'option',label:'First',value:'First',index:0}}]}}),/original choice/);
});

test('urgency-only changes preserve open text/notes, refresh linked context and retain stale-session protection', async () => {
  const h = harness(); await h.emit('session_start');
  h.pi.events.emit(POSTED.catalogue, { version: 1, sessionId: 'posted-test', available: true, attentionHosted: false,
    plans: [{ id: 'p1', title: 'Release boundary', taskIds: ['t1'], tasks: [{ id: 't1', title: 'Prepare local handoff' }] }] });
  await h.call({ op: 'post', question: { ...input, urgency: 'deferred', planId: 'p1', taskIds: ['t1'] } });
  assert.ok(h.widgets.has('pi-ask:posted'), 'hidden Tasks still permits Ask attention');
  const opening = h.commands.get('questions').handler('q1', h.ctx); await tick();
  const f = h.forms.at(-1).component;
  f.handleInput('Typed before escalation');
  h.pi.events.emit(POSTED.needed, { version: 1, sessionId: 'posted-test', id: 'q1', revision: 1, planId: 'p1', taskId: 't1' });
  f.handleInput(' and after'); f.render(100);
  assert.match(sanitizeDisplayText(f.render(100).join('\n')), /Prepare local handoff/);
  f.handleInput('\x1b'); f.handleInput('\x1b'); await opening;
  const q = h.entries.filter(e => e.customType === POSTED_ENTRY).at(-1).data.questions[0];
  assert.equal(q.urgency, 'blocking'); assert.equal(q.draft.textBuffer, 'Typed before escalation and after'); assert.equal(h.messages.length, 0);
});

test('posted Escape respects note mode and clarification survives leaving/reopening', async () => {
  const h = harness(); await h.emit('session_start'); await h.call({ op: 'post', question: input });
  let opening = h.commands.get('questions').handler('q1', h.ctx); await tick(); let f = h.forms.at(-1).component;
  f.handleInput('Answer'); f.handleInput('\t'); f.handleInput('Discard this note');
  f.handleInput('\x1b'); assert.doesNotMatch(sanitizeDisplayText(f.render(90).join('\n')), /Discard this note/);
  f.handleInput('\x1b[47;5u'); f.handleInput('Clarify the scope'); f.handleInput('\x1b');
  f.handleInput('\x1b');
  assert.match(sanitizeDisplayText(f.render(90).join('\n')), /Close this question and keep your draft\?/);
  f.handleInput('\x1b'); await opening;
  const q = h.entries.filter(e => e.customType === POSTED_ENTRY).at(-1).data.questions[0];
  assert.equal(q.draft.clarificationText, 'Clarify the scope'); assert.equal(q.draft.note, '');
  opening = h.commands.get('questions').handler('q1', h.ctx); await tick(); f = h.forms.at(-1).component;
  f.handleInput('\x1b[47;5u'); assert.match(sanitizeDisplayText(f.render(90).join('\n')), /Clarify the scope/);
  f.handleInput('\x1b'); f.handleInput('\x1b'); f.handleInput('\x1b'); await opening;
  assert.equal(h.messages.length, 0);
});

test('pause and ask keeps every posted question awaiting, saves drafts and steers one ask-first message', async () => {
  const h = harness(); await h.emit('session_start');
  await h.call({ op: 'post', question: { ...input, question: 'First boundary?' } });
  await h.call({ op: 'post', question: { ...input, question: 'Second boundary?', urgency: 'deferred' } });
  const opening = h.commands.get('questions').handler('q1', h.ctx); await tick();
  const f = h.forms.at(-1).component;
  f.handleInput('A draft before asking');
  f.handleInput('\x1b[47;5u');
  f.handleInput('Which boundary changed?');
  f.handleInput('\r');
  await opening;
  const book = h.entries.filter(e => e.customType === POSTED_ENTRY).at(-1).data;
  assert.deepEqual(book.questions.map((q: any) => q.state), ['awaiting', 'awaiting']);
  assert.equal(book.questions[0].draft.textBuffer, 'A draft before asking');
  assert.equal(book.questions[0].draft.clarificationText, undefined, 'a sent ask is not restored as a draft');
  assert.equal(book.questions[0].response, undefined);
  assert.equal(h.messages.length, 1);
  assert.equal(h.messages[0].customType, PAUSE_MESSAGE);
  assert.equal(h.messages[0].details.kind, 'ask');
  assert.equal(h.messages[0].details.activeId, 'q1');
  assert.match(h.messages[0].content, /Which boundary changed\?/);
  assert.match(h.messages[0].content, /Never answer a question for the user/);
  assert.equal(h.messages[0].opts.triggerTurn, true);
  assert.deepEqual(h.notices, []);
});

test('rework asks the agent to revise the waiting set without submitting anything', async () => {
  const h = harness(); await h.emit('session_start');
  await h.call({ op: 'post', question: input });
  const opening = h.commands.get('questions').handler('q1', h.ctx); await tick();
  const f = h.forms.at(-1).component;
  f.handleInput('A draft to keep');
  f.handleInput('\x12');
  await opening;
  const book = h.entries.filter(e => e.customType === POSTED_ENTRY).at(-1).data;
  assert.equal(book.questions[0].state, 'awaiting');
  assert.equal(book.questions[0].draft.textBuffer, 'A draft to keep');
  assert.equal(h.messages.length, 1);
  assert.equal(h.messages[0].customType, PAUSE_MESSAGE);
  assert.equal(h.messages[0].details.kind, 'rework');
  assert.match(h.messages[0].content, /Rework the unanswered waiting questions/);
  assert.equal(h.messages[0].details.question, undefined);
});

test('a pause excludes questions that changed while open and says so', async () => {
  const h = harness(); await h.emit('session_start');
  await h.call({ op: 'post', question: { ...input, question: 'First?' } });
  await h.call({ op: 'post', question: { ...input, question: 'Second?', urgency: 'deferred' } });
  const opening = h.commands.get('questions').handler('q1', h.ctx); await tick();
  const f = h.forms.at(-1).component;
  await h.call({ op: 'withdraw', id: 'q1', revision: 1, reason: 'No longer needs your answer.' });
  f.handleInput('\x1b[47;5u');
  f.handleInput('Ask about the second');
  f.handleInput('\r');
  await opening;
  assert.ok(h.notices.some(n => /1 question changed while open/.test(n)));
  assert.equal(h.messages.length, 1);
  assert.deepEqual(h.messages[0].details.questions.map((q: any) => q.id), ['q2']);
  assert.equal(h.messages[0].details.activeId, undefined);
});

test('pause card shows the question and the set that stayed waiting', () => {
  const b = postQuestion(emptyPostedBook(), input);
  const view = sanitizeDisplayText(pauseCard({ version: 1, kind: 'ask', question: 'What changed?', questions: [b.questions[0]] }, plainTheme).render(80).join('\n'));
  assert.match(view, /You asked before answering/);
  assert.match(view, /What changed\?/);
  assert.match(view, /1 question still waiting/);
  assert.match(view, /Keep this local\?/);
});

test('answered/skipped/clarification labels preserve response kind without granting approval', () => {
  for (const [status, label, answer, clarification] of [
    ['answered', 'Answer', 'Local', undefined], ['skipped', 'Skipped', null, undefined],
    ['clarification_requested', 'Clarification requested', null, 'What scope?'],
  ] as const) {
    let b = postQuestion(emptyPostedBook(), input);
    b = change(b, { op: 'submit', response: { status, answers: [{ questionIndex: 0, answer, skipped: status === 'skipped' }], clarification } });
    const rows = questionEventCard({ question: b.questions[0] }, plainTheme).render(100).join('\n');
    assert.match(rows, new RegExp(label)); assert.match(rows, /Response submitted/);
  }
});

test('native standalone posting returns immediately; the composer keeps the draft; explicit submission steers; context receipts deliver', async () => {
  const h = harness(); await h.emit('session_start'); await h.call({ op: 'post', question: input });
  assert.equal(h.forms.length, 0); assert.equal(h.messages.length, 0); assert.ok(h.widgets.has('pi-ask:posted'));
  let opening = h.commands.get('questions').handler('q1', h.ctx); await tick();
  let f = h.forms.at(-1); assert.equal(f.options.overlay ?? false, false, 'a question takes the composer\'s place, not an overlay');
  assert.equal(f.options.overlayOptions, undefined, 'no overlay geometry: the sheet is the composer');
  assert.match(sanitizeDisplayText(f.component.render(100).join('\n')), /Standalone question|stated boundary/);
  f.component.handleInput('Keep it local'); f.component.handleInput('\x1b');
  assert.match(sanitizeDisplayText(f.component.render(100).join('\n')), /Close this question and keep your draft\?/,
    'a draft asks before the overlay closes');
  f.component.handleInput('\x1b'); await opening;
  assert.equal(h.entries.at(-1).data.questions[0].draft.textBuffer, 'Keep it local');
  opening = h.commands.get('questions').handler('q1', h.ctx); await tick(); f = h.forms.at(-1);
  for (const width of [12, 24, 80, 120]) assert.ok(f.component.render(width).every((r: string) => visibleWidth(r) <= width));
  assert.match(sanitizeDisplayText(f.component.render(80).join('\n')), /Keep it local/);
  assert.ok(f.component.render(80).join('\n').includes(CURSOR_MARKER));
  f.component.handleInput('\r'); f.component.handleInput('\r'); await opening;
  assert.equal(h.messages.length, 1); assert.equal(h.messages[0].opts.deliverAs, 'steer');
  assert.equal(h.entries.at(-1).data.questions[0].state, 'submitted');
  const submitted = structuredClone(h.messages[0]);
  const context = await h.emit('context', { messages: h.messages });
  assert.equal(h.entries.filter(e => e.customType === POSTED_ENTRY).at(-1).data.questions[0].state, 'delivered');
  assert.equal(h.entries.filter(e => e.customType === QUESTION_EVENT).length, 0,
    'delivery is a state change; the visible submitted-response card is the only transcript record');
  assert.match(submitted.content, /Keep it local/, 'the answer reaches the agent as one message');
  assert.doesNotMatch(context.messages.at(-1).content, /Keep it local/, 'and is not repeated in every turn');
  const outcome = h.commands.get('questions').handler('q1', h.ctx); await tick();
  assert.match(sanitizeDisplayText(h.forms.at(-1).component.render(120).join('\n')), /provenance-preserving replacement/);
  h.forms.at(-1).component.handleInput('\x1b'); await outcome;
  const listed = JSON.parse((await h.call({ op: 'list' })).content[0].text);
  await h.call({ op: 'apply', id: 'q1', revision: listed.questions[0].revision, reason: 'Keep the release local.' });
  assert.equal(JSON.parse((await h.call({ op: 'list' })).content[0].text).questions[0].state, 'applied');
  assert.deepEqual(h.messages[0], submitted, 'historical submission must not rewrite to applied');
  assert.equal(h.entries.filter(e => e.customType === QUESTION_EVENT).length, 0, 'the submitted card marks the answer; tool results own their events');
});
test('branch/reload closes old input and rejects stale responses; submitted responses are never automatically resent', async () => {
  const h = harness(); await h.emit('session_start'); await h.call({ op: 'post', question: input });
  const opening = h.commands.get('questions').handler('q1', h.ctx); await tick();
  h.forms.at(-1).component.handleInput('Stale draft');
  h.branch([]); await h.emit('session_tree'); await opening;
  assert.equal(h.messages.length, 0); assert.match(h.notices.join('\n'), /stale response/);
  h.branch(h.entries); await h.emit('session_start');
  await h.emit('session_compact'); assert.equal(h.messages.length, 0);
});
test('malformed storage and failed persistence cannot overwrite or publish success', async () => {
  const h = harness(); h.entries.push({ type: 'custom', customType: POSTED_ENTRY, data: { version: 99 } }); await h.emit('session_start');
  await assert.rejects(() => h.call({ op: 'post', question: input }), /unreadable/); assert.equal(h.entries.length, 1);
  const failed = harness(); await failed.emit('session_start'); failed.fail();
  await assert.rejects(() => failed.call({ op: 'post', question: input }), /Storage failed/);
  assert.equal(failed.entries.length, 0); assert.equal(failed.messages.length, 0);
});
test('non-TUI posting remains functional and linked questions require a current catalogue', async () => {
  const h = harness('print'); await h.emit('session_start');
  await assert.rejects(() => h.call({ op: 'post', question: { ...input, planId: 'p1', taskIds: ['t1'] } }), /unavailable/);
  h.pi.events.emit(POSTED.catalogue, { version: 1, sessionId: 'posted-test', available: true, plans: [{ id: 'p1', taskIds: ['t1'] }] });
  await h.call({ op: 'post', question: { ...input, planId: 'p1', taskIds: ['t1'] } });
  await h.commands.get('questions').handler('q1', h.ctx); assert.equal(h.forms.length, 0); assert.match(h.notices.join('\n'), /interactive TUI/);
});
test('chat preserves exact answers/notes, sanitizes terminal controls, and fits small widths', () => {
  let b = postQuestion(emptyPostedBook(), input); b = change(b, { op: 'submit', response: { status: 'answered', answers: [{ questionIndex: 0, answer: 'Local 界面', note: 'Line 1\nLine 2\x1b[31m' }] } });
  const card = questionEventCard({ label: 'You submitted a response', question: b.questions[0] }, plainTheme);
  for (const width of [1, 8, 24, 80]) assert.ok(card.render(width).every((s: string) => visibleWidth(s) <= width));
  assert.match(card.render(80).join('\n'), /Line 1.*\n.*Line 2/); assert.doesNotMatch(card.render(80).join('\n'), /\x1b\[31m/);
});

test('answered cards show the Answer label in accent and the chosen answer as text', () => {
  let b = postQuestion(emptyPostedBook(), input);
  b = changeQuestion(b, b.questions[0].id, b.questions[0].revision, { op: 'submit', response: { status: 'answered', answers: [{ questionIndex: 0, answer: 'Keep it local' }] as any } });
  const painted: [string, string][] = [];
  const theme = { fg: (role: string, text: string) => { painted.push([role, text]); return text; }, style: (t: string) => t };
  questionEventCard({ label: 'You submitted a response', question: b.questions[0] }, theme).render(80);
  assert.deepEqual(painted.find(([, text]) => text === 'Answer'), ['accent', 'Answer']);
  assert.ok(painted.some(([role, text]) => role === 'text' && text.startsWith(' · ')), 'the stage after the label stays text');
  assert.deepEqual(painted.find(([, text]) => text === 'Keep it local'), ['text', 'Keep it local']);
});

const book = (h: any) => h.entries.filter((e: any) => e.customType === POSTED_ENTRY).at(-1).data;
test('Alt+A opens every waiting question as one sheet, blocking first; one submit sends one message; the rest stay open', async () => {
  const h = harness(); await h.emit('session_start');
  await h.call({ op: 'post', question: { ...input, question: 'Deferred choice?', urgency: 'deferred', options: [{ label: 'A' }, { label: 'B' }], call: call('B') } });
  await h.call({ op: 'post', question: { ...input, question: 'Blocking choice?', options: [{ label: 'X' }, { label: 'Y' }], call: call('X') } });
  await h.call({ op: 'post', question: { ...input, question: 'Deferred text?', urgency: 'deferred' } });
  const opening = h.shortcuts.get('alt+a').handler(h.ctx); await tick();
  assert.equal(h.forms.length, 1);
  const f = h.forms.at(-1).component;
  const screen = () => sanitizeDisplayText(f.render(100).join('\n'));
  assert.match(screen(), /Blocking choice\?/, 'blocking questions lead');
  assert.match(screen(), /Blocks stated boundary · 1 of 3/);
  f.handleInput('\r');
  assert.match(screen(), /Deferred choice\?/, 'choosing an option moves to the next waiting question');
  f.handleInput('2');
  assert.match(screen(), /Deferred text\?/);
  f.handleInput('Not sure yet');
  f.handleInput('\x1b[13;5u');
  assert.match(screen(), /Review 2 answers/); assert.match(screen(), /Stays open/); assert.match(screen(), /Send · 1 stay open/);
  f.handleInput('\r'); await opening; await tick(); await tick();
  assert.deepEqual(h.notices, []); assert.equal(h.messages.length, 1, 'one message for the whole sheet');
  assert.deepEqual(h.messages[0].details.submissions.map((s: any) => s.id), ['q2', 'q1']);
  assert.equal(h.messages[0].opts.deliverAs, 'steer');
  const after = book(h).questions;
  assert.deepEqual(after.map((q: any) => q.state), ['submitted', 'submitted', 'awaiting']);
  assert.equal(after[2].draft.textBuffer, 'Not sure yet', 'an unanswered question keeps its draft');
  assert.equal(after[1].response.answers[0].answer.label, 'X');
  assert.equal(after[0].response.answers[0].answer.label, 'B');
  await h.emit('context', { messages: h.messages });
  assert.deepEqual(book(h).questions.map((q: any) => q.state), ['delivered', 'delivered', 'awaiting']);
  assert.equal(h.entries.filter((e: any) => e.customType === QUESTION_EVENT).length, 0);
});

test('/questions <id> opens the sheet on that question; closing keeps every draft and sends nothing', async () => {
  const h = harness(); await h.emit('session_start');
  await h.call({ op: 'post', question: { ...input, question: 'First?' } });
  await h.call({ op: 'post', question: { ...input, question: 'Second?', urgency: 'deferred' } });
  const opening = h.commands.get('questions').handler('q2', h.ctx); await tick();
  const f = h.forms.at(-1).component;
  assert.match(sanitizeDisplayText(f.render(100).join('\n')), /Second\?/);
  f.handleInput('Draft two'); f.handleInput('\x1b'); f.handleInput('\x1b'); await opening;
  assert.equal(h.messages.length, 0);
  assert.equal(book(h).questions[1].draft.textBuffer, 'Draft two');
  assert.equal(book(h).questions[0].draft, undefined, 'an untouched question gets no empty draft');
});

test('a posted question opens itself as soon as it is posted, blocking or not, but never over a draft', async () => {
  // A question the agent can work around still waits on the person: waiting for /questions is not a plan.
  const posted = harness(); await posted.emit('session_start');
  await posted.callRaw({ op: 'post', question: { ...input, urgency: 'deferred' } });
  assert.equal(posted.forms.length, 1, 'a deferred question comes to the person on its own');
  assert.match(sanitizeDisplayText(posted.forms[0].component.render(100).join('\n')), /Can wait/, 'the summary says it can wait');
  posted.forms[0].component.handleInput('\x1b'); await tick();
  await posted.emit('agent_end'); await tick();
  assert.equal(posted.forms.length, 1, 'closing it is respected: no re-pop on the next turn');

  // A typed draft is never interrupted; the question waits for the next moment the person is free.
  const typing = harness(); await typing.emit('session_start');
  typing.type('half a thought');
  await typing.callRaw({ op: 'post', question: input });
  assert.equal(typing.forms.length, 0, 'a draft in the editor is never interrupted');
  assert.match(typing.notices.join('\n'), /needs your answer · Alt\+A/);
  await typing.emit('agent_end'); await tick();
  assert.match(typing.notices.join('\n'), /needs your answer · Alt\+A/, 'still typing: one notice, not a second one');
  typing.type('');
  await typing.emit('agent_end'); await tick();
  assert.equal(typing.forms.length, 1, 'once the draft is gone the question opens');

  // Another surface owning the screen is not covered either.
  const busy = harness(); await busy.emit('session_start');
  busy.pi.events.emit(POSTED.interaction, { version: 1, sessionId: 'posted-test', id: 'pi-tasks:browser', active: true });
  await busy.callRaw({ op: 'post', question: input });
  assert.equal(busy.forms.length, 0, 'another open panel is not covered');
  assert.match(busy.notices.join('\n'), /needs your answer/);

  // A draft kept in the answer sheet is not lost by closing the offer.
  const drafted = harness(); await drafted.emit('session_start');
  await drafted.callRaw({ op: 'post', question: input });
  await tick();
  drafted.forms[0].component.handleInput('\r'); await tick();
  drafted.forms[1].component.handleInput('A draft I am keeping');
  drafted.forms[1].component.handleInput('\x1b'); drafted.forms[1].component.handleInput('\x1b');
  await tick(); await tick();
  await drafted.emit('agent_end'); await tick();
  assert.equal(drafted.forms.length, 2, 'closing with a saved draft is still respected: no re-pop on the next turn');
});

test('reworking a drafted question keeps the question history readable across a compact', async () => {
  const h = harness(); await h.emit('session_start'); await h.call({ op: 'post', question: input });
  const opening = h.commands.get('questions').handler('q1', h.ctx); await tick();
  const f = h.forms.at(-1).component;
  f.handleInput('A draft before rework'); f.handleInput('\x1b'); f.handleInput('\x1b'); await opening;
  const current = h.entries.filter(e => e.customType === POSTED_ENTRY).at(-1).data.questions[0];
  assert.equal(current.draft.textBuffer, 'A draft before rework');
  await h.call({ op: 'replace', id: 'q1', revision: current.revision, reason: 'Rework the wording', question: { ...input, question: 'Which handoff?' } });
  await h.emit('session_compact');
  assert.deepEqual(h.notices, [], 'the record written by replace must pass its own validator');
  assert.equal(h.entries.filter(e => e.customType === POSTED_ENTRY).at(-1).data.questions[1].state, 'awaiting');
});

test('the answer card groups a sheet and labels each answer in accent, without delivery wording', () => {
  let b = postQuestion(emptyPostedBook(), { ...input, question: 'One?' });
  b = postQuestion(b, { ...input, question: 'Two?' });
  b = changeQuestion(b, 'q1', b.questions[0].revision, { op: 'submit', response: { status: 'answered', answers: [{ questionIndex: 0, answer: 'Local' }] } as any });
  b = changeQuestion(b, 'q2', b.questions[1].revision, { op: 'submit', response: { status: 'skipped', answers: [{ questionIndex: 0, answer: null, skipped: true }] } as any });
  const painted: [string, string][] = [];
  const theme = { fg: (role: string, text: string) => { painted.push([role, text]); return text; }, style: (t: string) => t };
  const text = answerCard({ version: 2, questions: b.questions }, theme).render(80).join('\n');
  assert.match(text, /Your answers · 2/); assert.match(text, /One\?/); assert.match(text, /Answer {2}Local/); assert.match(text, /Skipped · not approval/);
  assert.doesNotMatch(text, /submitted|Delivered/i);
  assert.deepEqual(painted.find(([, t]) => t === 'Answer'), ['accent', 'Answer']);
  // An older single-question message still renders.
  assert.match(answerCard({ label: 'You submitted a response', question: b.questions[0] }, theme).render(80).join('\n'), /Your answer\b/);
});

test('every waiting posted question is announced to transports, blocking or not, and closed when answered', async () => {
  const h = harness(); await h.emit('session_start');
  const seen: any[] = [];
  h.pi.events.on(QUESTION_ATTENTION.update, (value: any) => seen.push(value));
  await h.call({ op: 'post', question: { ...input, urgency: 'deferred' } });
  const open = seen.filter(v => v.status === 'open');
  assert.equal(open.length, 1, 'a question the agent can work around still announces itself');
  assert.equal(open[0].source, 'posted');
  assert.equal(open[0].question.urgency, 'deferred');
  assert.equal(open[0].question.question, input.question);

  // A rework or a new revision announces itself again; a draft does not.
  await h.call({ op: 'draft', id: 'q1', revision: 1, draft: undefined as any }).catch(() => undefined);
  await h.call({ op: 'replace', id: 'q1', revision: 1, reason: 'Reworded', question: { ...input, question: 'Keep this local, or send it?' } });
  assert.equal(seen.filter(v => v.status === 'open').length, 2, 'the wording the person saw changed');

  await h.call({ op: 'withdraw', id: 'q2', revision: 1, reason: 'No longer applies' });
  const closed = seen.filter(v => v.status === 'closed');
  assert.ok(closed.length >= 1, 'a withdrawn question stops being announced');
  assert.equal(closed[0].reason, 'cancelled');
});

test('the automatic offer starts on the summary in the composer place and collapse returns to it with the draft', async () => {
  await withStillAgent(async () => {
  const h = harness(); await h.emit('session_start');
  await h.callRaw({ op: 'post', question: input });
  await tick();
  assert.equal(h.forms.length, 1, 'the offer starts on one summary frame, as soon as the question is posted');
  assert.equal(h.forms[0].options.overlay ?? false, false, 'the summary is the composer, not an overlay over it');
  const rail = sanitizeDisplayText(h.forms[0].component.render(90).join('\n'));
  assert.match(rail, /Keep this local\?/);
  assert.match(rail, /Blocks stated boundary/);
  assert.match(rail, /Enter expand/);

  h.forms[0].component.handleInput('\r');
  await tick();
  assert.equal(h.forms.length, 2, 'Enter opens the answer sheet');
  assert.equal(h.forms[1].options.overlayOptions, undefined, 'the sheet shares the summary\'s place');
  h.forms[1].component.handleInput('A local handoff');
  const rows = h.forms[1].component.render(90).map((row: string) => stripVTControlCharacters(row));
  const y = rows.findIndex((row: string) => row.includes('Collapse'));
  assert.ok(y >= 0, 'the open sheet names its collapse corner');
  h.forms[1].component.handleMouse({ type: 'click', button: 'left', x: rows[y].indexOf('Collapse'), y, width: 90, height: rows.length,
    screenX: 0, screenY: 0, shift: false, alt: false, ctrl: false });
  await tick();
  assert.equal(h.forms.length, 3, 'collapsing returns to the summary');
  assert.equal(h.forms[2].options.overlayOptions, undefined);
  assert.match(sanitizeDisplayText(h.forms[2].component.render(90).join('\n')), /Keep this local\?/);
  assert.doesNotMatch(sanitizeDisplayText(h.forms[2].component.render(90).join('\n')), /A local handoff/, 'the summary names the question, not the draft');

  h.forms[2].component.handleInput('\x1b');
  await tick();
  const q = h.entries.filter(e => e.customType === POSTED_ENTRY).at(-1).data.questions[0];
  assert.equal(q.state, 'awaiting', 'dismissing the summary sends nothing');
  assert.equal(q.draft.textBuffer, 'A local handoff', 'the draft survives the round trip');
  assert.equal(h.messages.length, 0);
  });
});

test('a posted question wraps in the transcript on a phone and keeps its urgency detail', async () => {
  const h = harness(); await h.emit('session_start');
  const question = 'Which release boundary keeps the handoff local, or sends it to the studio today?';
  const result = await h.call({ op: 'post', question: { ...input, question } });
  const colors = Object.fromEntries(['accent', 'muted', 'warning', 'error', 'success'].map(k => [k, parseColor(k === 'accent' ? '#bbadff' : '#a2a9b5')]));
  const theme: any = { ...plainTheme, colors, style: (t: string) => t };
  for (const width of [32, 40, 48]) {
    const rows = h.tools.get('question_queue').renderResult(result, {}, theme).render(width);
    for (const row of rows) assert.ok(visibleWidth(row) <= width, `width ${width}`);
    const view = sanitizeDisplayText(rows.join(' ').replace(/┃/g, ' ')).replace(/\s+/g, ' ');
    assert.ok(view.includes(question), `width ${width}: the whole question is present`);
    assert.match(view, /waiting on you/, `width ${width}: urgency stays visible`);
    assert.doesNotMatch(sanitizeDisplayText(rows.join('\n')), /…/, `width ${width}: the question is wrapped, not cut`);
  }
});
