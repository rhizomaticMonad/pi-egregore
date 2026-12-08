import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Input, TuiAltScreen, TuiMainScreen, getKeybindings, visibleWidth } from '@earendil-works/pi-tui';
import { postedSheetUI, postedInboxUI } from '../extensions/ask-user-question/posted-ui.ts';
import { emptyPostedBook, postQuestion } from '../extensions/ask-user-question/posted-state.ts';
import { sanitizeDisplayText } from '../extensions/ask-user-question/tui-primitives.ts';

const theme: any = { fg: (_: string, t: string) => t, bg: (_: string, t: string) => t, bold: (t: string) => t };
for (const Renderer of [TuiMainScreen, TuiAltScreen]) {
  test(`${Renderer.name}: shared Ask inbox navigates, resizes, opens by ID and cancels without editing the draft`,async()=>{
    let send=(_data:string)=>{};
    const terminal:any={columns:100,rows:36,kittyProtocolActive:false,start(cb:any){send=cb;},stop(){},async drainInput(){},write(){},moveBy(){},hideCursor(){},showCursor(){},clearLine(){},clearFromCursor(){},clearScreen(){},setTitle(){},setProgress(){}};
    const tui=new Renderer(terminal,false),native=new Input();native.setValue('Preserved draft');tui.addChild(native);tui.setFocus(native);
    let shell:any;
    // The real host mounts a non-overlay custom in the editor's place; the inbox is that surface.
    const ctx:any={cwd:process.cwd(),ui:{custom(make:any,options:any){mountOptions=options;return new Promise(resolve=>{shell=make(tui,theme,getKeybindings(),(value:any)=>{tui.removeChild(shell);tui.addChild(native);tui.setFocus(native);resolve(value);});tui.removeChild(native);tui.addChild(shell);tui.setFocus(shell);});}}};
    let mountOptions:any;
    let book=emptyPostedBook();
    for(let i=0;i<30;i++)book=postQuestion(book,{question:`Question ${i+1}: ${'long wording '.repeat(12)}`,why:'Your perspective matters',boundary:'Only this decision waits',urgency:i?'deferred':'blocking'});
    try {
      tui.start();const pending=postedInboxUI(ctx,()=>book.questions,()=>undefined,()=>{});
      assert.equal(mountOptions.overlay ?? false,false,'the inbox is the composer, not an overlay');
      assert.equal(mountOptions.overlayOptions,undefined);
      tui.renderNow(true);assert.equal(tui.getFocusedComponent(),shell);
      send('\x1b[B');send('\x1b[B');
      terminal.columns=48;terminal.rows=24;tui.renderNow(true);
      for(const width of [16,32,48,100])assert.ok(shell.render(width).every((line:string)=>visibleWidth(line)<=width));
      const inbox = sanitizeDisplayText(shell.render(100).join('\n'));
      assert.match(inbox, /Can wait/, 'the section the cursor is in leads the window and carries the status');
      assert.doesNotMatch(inbox, /\bq\d+ /, 'the internal id is not in the row');
      assert.equal(inbox.match(/Question inbox/), null, 'no jargon heading');
      // Walking back up brings the earlier section back with its own heading.
      send('\x1b[A'); send('\x1b[A');
      assert.match(sanitizeDisplayText(shell.render(100).join('\n')), /Waiting on you/);
      send('\x1b[B'); send('\x1b[B');
      send('\r');assert.equal(await pending,'q3');assert.equal(tui.getFocusedComponent(),native);
      const cancelled=postedInboxUI(ctx,()=>book.questions,()=>undefined,()=>{});send('\x1b');assert.equal(await cancelled,undefined);
      assert.equal(native.getValue(),'Preserved draft');
    }finally{tui.stop();}
  });
  test(`${Renderer.name}: posted Ask takes the composer's place and keeps the native draft`, async () => {
    let send = (_data: string) => {}; const writes: string[] = [];
    const terminal: any = { columns: 100, rows: 36, kittyProtocolActive: false,
      start(callback: any) { send = callback; }, stop() {}, async drainInput() {}, write(data: string) { writes.push(data); },
      moveBy() {}, hideCursor() {}, showCursor() {}, clearLine() {}, clearFromCursor() {}, clearScreen() {}, setTitle() {}, setProgress() {} };
    const tui = new Renderer(terminal, false), native = new Input(); native.setValue('Native draft remains untouched'); tui.addChild(native); tui.setFocus(native);
    try {
      tui.start();
      let shell: any, mount: any;
      const ctx: any = { cwd: process.cwd(), ui: { custom(make: any, options: any) {
        mount = options;
        return new Promise(resolve => {
          // Pi's non-overlay custom replaces the editor in its place; the composer is not an overlay.
          shell = make(tui, theme, getKeybindings(), (value: any) => { tui.removeChild(shell); tui.addChild(native); tui.setFocus(native); resolve(value); });
          tui.removeChild(native); tui.addChild(shell); tui.setFocus(shell);
        });
      } } };
      const q = postQuestion(emptyPostedBook(), { question: 'Which release boundary?', urgency: 'blocking', why: 'This is your decision.', boundary: 'Only release waits.' }).questions[0];
      const pending = postedSheetUI(ctx, [{ question: q, links: () => [] }], () => true, () => {});
      assert.equal(mount.overlay ?? false, false, 'the sheet is the composer, not an overlay over it');
      assert.equal(mount.overlayOptions, undefined, 'no floating geometry');
      assert.equal(tui.getFocusedComponent(), shell);
      send('Keep the handoff local'); tui.renderNow(true);
      assert.equal(native.getValue(), 'Native draft remains untouched');
      assert.match(sanitizeDisplayText(writes.join('')), /Which release boundary/);
      for (const width of [16, 32, 80]) assert.ok(shell.render(width).every((line: string) => visibleWidth(line) <= width));
      terminal.columns = 54; terminal.rows = 24; tui.renderNow(true);
      send('\x1b'); send('\x1b'); const outcome = await pending;
      assert.equal(outcome.result, null); assert.equal(outcome.drafts[0]?.textBuffer, 'Keep the handoff local');
      assert.equal(tui.getFocusedComponent(), native, 'closing returns the editor');
    } finally { tui.stop(); }
  });
}
