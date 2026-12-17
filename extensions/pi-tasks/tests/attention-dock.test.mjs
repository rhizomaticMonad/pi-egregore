import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const local=p=>jiti.import(fileURLToPath(new URL(p,import.meta.url)));
import {jiti,theme,visibleWidth,plain} from '../../pi-egregore/tests/host.mjs';
const {attentionDockRows}=await local('../attention-dock.ts');
const {dockRows}=await local('../typography.ts');
const {emptyPlan,mutate}=await local('../state.ts');
const {taskPanelRows,taskPanelDefaults}=await local('../../pi-egregore/task-presentation.ts');
const {layoutDock}=await jiti.import('pi-agent-contracts/dock');
const {taskFrame}=await local('../../../lib/task-frame.ts');
function plan(titles, phases = []){
 const empty=emptyPlan();
 return mutate(empty,empty.revision,{op:'add',items:titles.map((title,i)=>({title,...(phases[i]?{phase:phases[i]}:{})}))},'agent');
}
const update=(p,id,changes)=>mutate(p,p.revision,{op:'update',id,changes},'agent');
const q={id:'q1',revision:1,question:'Authorize credential creation or keep it deferred?',urgency:'blocking',state:'awaiting',planId:'p1',taskIds:['t2'],boundary:'Credential work waits; source review can continue'};

test('the dock publishes the whole checklist in plan order; the host, not Tasks, bounds it',()=>{
 let p=plan(['Inspect files','Review the prompt','Pick a layout','Check status display','Write docs','Ship it','Celebrate','Tidy up']);
 p=update(p,'t1',{status:'done',note:'Listed'}); p=update(p,'t2',{status:'active'});
 p=update(p,'t3',{status:'blocked',reason:'Needs a running Pi'});
 const before=structuredClone(p);
 const {rows,more}=dockRows(p,true);
 assert.deepEqual(rows.map(r=>r.text),['◉ Review the prompt','! Pick a layout · Needs a running Pi','○ Check status display','○ Write docs','○ Ship it','○ Celebrate','○ Tidy up'],'finished work is history, not a dock row');
 assert.deepEqual(rows.map(r=>r.tone),['accent','warning','text','text','text','text','text']);
 assert.equal(more,0,'a plan that fits is never pre-truncated');
 assert.deepEqual(p,before,'rendering never edits the plan');
 assert.match(dockRows(p,false).rows[0].text,/◉ Review the prompt · paused/);
 p=update(p,'t2',{status:'done',note:'Reviewed'});
 assert.equal(dockRows(p,true).rows[0].text,'! Pick a layout · Needs a running Pi','finishing the active task leaves the next open one first');
 const deps=update(plan(['Build','Test']),'t2',{dependsOn:['t1']});
 assert.deepEqual(dockRows(deps,true).rows.map(r=>r.text),['○ Build','○ Test · after Build']);
});

test('multi-phase plans get stable headers with each phase\'s progress',()=>{
 let p=plan(['Read code','Sketch','Build','Verify'],['Research','Research','Build','Build']);
 p=update(p,'t1',{status:'done',note:'Read'});
 assert.deepEqual(dockRows(p,true).rows.map(r=>r.text),['Research · 1/2','○ Sketch','Build · 0/2','○ Build','○ Verify'],'a finished task leaves only its phase header');
 p=update(p,'t2',{status:'done',note:'Sketch'});
 assert.deepEqual(dockRows(p,true).rows.map(r=>r.text),['Build · 0/2','○ Build','○ Verify'],'a finished phase leaves with its tasks instead of staying a checked-off row');
});

test('an open phase keeps its classification after earlier sections close',()=>{
 let p=plan(['Read code','Ship'],['Research','Release']);
 p=update(p,'t1',{status:'done',note:'Read'});
 assert.deepEqual(dockRows(p,true).rows.map(r=>r.text),['Release','○ Ship'],'the remaining section keeps its label; 0/1 is noise on a single task');
});

test('a one-phase plan needs no section header',()=>{
 const p=plan(['Read','Write'],['Work','Work']);
 assert.deepEqual(dockRows(p,true).rows.map(r=>r.text),['○ Read','○ Write']);
});

test('questions waiting on you lead the dock; answers already sent are not shown',()=>{
 let p=plan(['Review sources','Create credentials']); p=update(p,'t1',{status:'active'});
 const result=attentionDockRows(p,true,[q],'p1');
 assert.equal(result.rows[0].text,'? Authorize credential creation or keep it deferred?');
 assert.equal(result.rows[0].ref,'q1','the row names its question so a click opens it');
 assert.equal(result.rows[0].tone,'warning'); assert.equal(result.hint,'Alt+A answer');
 assert.equal(attentionDockRows(p,true,[],'p1').hint,'','no waiting question, no hint');
 assert.equal(attentionDockRows(p,true,[{...q,urgency:'deferred'}],'p1').rows[0].tone,'muted');
 for(const state of ['submitted','delivered','applied']) assert.doesNotMatch(attentionDockRows(p,true,[{...q,state}],'p1').rows.map(r=>r.text).join('\n'),/\?/);
 const many=attentionDockRows(p,true,[1,2,3].map(n=>({...q,id:`q${n}`})),'p1');
 assert.equal(many.rows.filter(r=>r.text.startsWith('?')).length,2); assert.equal(many.more,1,'a third question becomes a count');
 assert.equal(many.hint,'Alt+A answer 3');
});

test('a narrow pane wraps a task instead of cutting its text',()=>{
 let p=plan(['Reproduce: find every Tasks surface that truncates a row','Decide the owner: one row-wrapping rule shared by the dock','Verify with tests plus wide renders']);
 p=update(p,'t1',{status:'active'});
 const dock={version:1,sessionId:'s',id:'pi-tasks',title:'Plan',summary:'0 of 3 done',...attentionDockRows(p,true,[],'p1')};
 const frame={state:'working',active:false,progress:0,phase:0};
 for(const width of [40,60,120]) {
  const rows=taskPanelRows(theme,width,dock,taskPanelDefaults(),frame,7);
  const body=rows.slice(1,-1).map(plain).join(' ').replace(/[┃┏┓┗┛━]/g,' ').replace(/\s+/g,' ');
  assert.doesNotMatch(body,/…/,'a task row is never cut to fit the dock');
  assert.match(body,/Reproduce: find every Tasks surface that truncates a row/,'the active task reads whole');
  assert.match(body,/Decide the owner: one row-wrapping rule shared by the dock/);
 }
 // At phone width the list yields as a whole: rows that do not fit are counted, not shortened.
 const phone=taskPanelRows(theme,30,dock,taskPanelDefaults(),frame,7).map(plain).join('\n');
 assert.match(phone,/\+ 1 more · \/tasks/,'the dock says how much of the plan it could not show');
 assert.match(phone,/truncates a row/,'the showable part of the active task is complete');
});

test('both dock hosts fit every width',()=>{
 let p=plan(['Review and publish the verified implementation '.repeat(3),'Run the empty backend','Reconcile onboarding gates']);
 p=update(p,'t1',{status:'active'});
 const result=attentionDockRows(p,true,[q],'p1');
 const dock={version:1,sessionId:'s',id:'pi-tasks',title:'Inspect installation',summary:'1 waiting on you · 0 of 3 done',...result};
 const frame={state:'working',active:false,progress:0,phase:0};
 for(const width of [16,24,40,80,120,180]) {
  const egregore=taskPanelRows(theme,width,dock,taskPanelDefaults(),frame,7);
  const fallback=taskFrame(theme,width,layoutDock(dock,width-2,7).map(r=>r.text),dock.title,dock.summary,dock.hint,'heavy');
  for(const rows of [egregore,fallback]) for(const line of rows) assert.ok(visibleWidth(line)<=width);
  if(width>=80) { const text=egregore.map(plain).join('\n'); assert.match(text,/\? Authorize/); assert.match(text,/◉ Review and publish/); assert.match(text,/○ Run the empty backend/); }
 }
});

test('a short dock keeps the question and the active task; headers yield first',async ()=>{
 const {fitDock,prioritizeDock}=await jiti.import('pi-agent-contracts/dock');
 let p=plan(['Locate albums','Shortlist photos','Pick cover','Print','Mail'],['Gather','Gather','Gather','Ship','Ship']);
 p=update(p,'t1',{status:'done',note:'Found'}); p=update(p,'t2',{status:'active'});
 const {rows,more}=attentionDockRows(p,true,[{...q,urgency:'deferred'}],'p1');
 assert.deepEqual(rows.map(r=>r.kind),['question','header','task','task','header','task','task']);
 const picked=prioritizeDock(rows,3);
 assert.deepEqual(picked.rows.map(r=>r.text),['? Authorize credential creation or keep it deferred?','◉ Shortlist photos','○ Pick cover']);
 assert.equal(picked.hidden,2,'unshown open tasks count; headers and finished work do not');
 const fitted=fitDock({version:1,sessionId:'s',id:'pi-tasks',title:'Photos',rows,more},4);
 assert.equal(fitted.at(-1).text,'+ 2 more'); assert.ok(fitted.some(r=>r.text.startsWith('◉ Shortlist photos')));
 const egregore=taskPanelRows(theme,80,{version:1,sessionId:'s',id:'pi-tasks',title:'Photos',rows,more},taskPanelDefaults(),{state:'working',active:false,progress:0,phase:0},5).map(plain).join('\n');
 assert.match(egregore,/◉ Shortlist photos/,'the Egregore dock keeps the active task at its default height');
});

test('a long posted question wraps whole in the dock instead of being pre-cut', () => {
 const long = { ...q, question: 'Which release boundary keeps the handoff local, or sends it to the studio today and who owns the final check?' };
 let p = plan(['Review sources']); p = update(p, 't1', { status: 'active' });
 const { rows } = attentionDockRows(p, true, [long], 'p1');
 assert.equal(rows[0].text, `? ${long.question}`, 'the dock publishes the whole question for the shared wrap rule');
 const dock = { version: 1, sessionId: 's', id: 'pi-tasks', title: 'Plan', summary: '0 of 1 done', rows, more: 0, hint: 'Alt+A answer' };
 const phone = taskPanelRows(theme, 40, dock, taskPanelDefaults(), { state: 'working', active: false, progress: 0, phase: 0 }, 7).map(plain).join(' ').replace(/[┃┏┓┗┛━]/g, ' ').replace(/\s+/g, ' ');
 assert.match(phone, /Which release boundary keeps the handoff/);
 assert.match(phone, /local, or sends it to the studio today/);
 assert.match(phone, /who owns the final check\?/, 'the question end survives on a phone');
});
