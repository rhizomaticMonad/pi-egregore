import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { writeCapture } from "./captures.mjs";
import { jiti, source, root, theme, plain, visibleWidth, colorToRgb } from "./host.mjs";
const { ActivityBlocks, toolStateStyle } = await jiti.import(join(source, "activity-blocks.ts"));
const { toolRows, placeWidth, railRows } = await jiti.import(join(source, "../../lib/frame.ts"));
const { transcriptDefaults } = await jiti.import(join(source, "transcript-presentation.ts"));
const host = await import(pathToFileURL(join(root, "@earendil-works/pi-coding-agent/dist/index.js")));
const { ToolExecutionComponent } = host;
const { Container, Text } = await import(pathToFileURL(join(root, "@earendil-works/pi-tui/dist/index.js")));
const { codemodeRenderers } = await import(pathToFileURL(join(root, "@earendil-works/pi-coding-agent/dist/extensions/codemode/renderer.js")));
const definitions = Object.fromEntries([['read','Read'],['write','Write'],['edit','Edit'],['bash','Bash'],['powershell','PowerShell'],['grep','Grep'],['find','Find'],['ls','Ls']].map(([name, factory]) => [name, host[`create${factory}ToolDefinition`]('/tmp')]));
definitions.codemode = codemodeRenderers;
let id = 0;
const output = (node, width = 90) => node.render(width).map(plain).join("\n");
/** The escape a theme colour paints with, for asserting the counts grammar. */
const fgOf = (color) => { const { r, g, b } = colorToRgb(color); return `\x1b[38;2;${r};${g};${b}m`; };
const textResult = (text, details) => ({ content: [{ type: "text", text }], details, isError: false });
const pendingNodes = new Set();
afterEach(() => {
  // Native Codemode now owns an elapsed-time interval during partial results.
  // Finish fixture lifecycles, including tests that intentionally end mid-stream.
  for (const node of pendingNodes) node.updateResult(node.result ?? textResult("Fixture finished"), false);
  pendingNodes.clear();
});
function fixture(name, args, result, definition = definitions[name], selectedTheme = theme, presentation = () => undefined) {
  const root = new Container();
  const node = new ToolExecutionComponent(name, `test-${++id}`, args, { showImages: false }, definition, { requestRender() {} }, "/tmp");
  pendingNodes.add(node);
  if (result) node.updateResult(result);
  root.addChild(node);
  const blocks = new ActivityBlocks(() => selectedTheme, () => {}, () => 'semantic', presentation);
  blocks.sync(root);
  return { node, blocks, root };
}
function click(node, row, width = 90, x = 3) {
  const rows = node.render(width);
  return node.handleMouse({ type: 'click', button: 'left', x, y: row, width, height: rows.length, screenX: x, screenY: row });
}
function rawToggle(node, label = 'Raw payload', width = 90) {
  const row = node.render(width).findIndex(row => plain(row).includes(label));
  assert.ok(row >= 0, label); assert.equal(click(node, row, width)?.handled, true);
}
function fits(node) { for (const w of [24, 40, 90, 140]) for (const row of node.render(w)) assert.equal(visibleWidth(row), w); }

test('Read compact is a line count; expansion retains syntax/content and cleanup restores native behavior', () => {
  const result = textResult(Array.from({ length: 30 }, (_, n) => `line ${n}`).join('\n'));
  const f = fixture('read', { path: '/tmp/example/SKILL.md' }, result);
  try {
    assert.match(output(f.node), /┃ ✓ Read +example\/SKILL.md +30 lines/);
    assert.doesNotMatch(output(f.node), /line 0|line 29|Arguments|expand/); assert.equal(f.node.render(90).length, 3);
    f.node.setExpanded(true); assert.match(output(f.node), /line 0/); assert.match(output(f.node), /line 29/); fits(f.node);
    assert.equal(f.node.result, result);
    f.node.setExpanded(false); f.blocks.dispose(); assert.doesNotMatch(output(f.node), /┃ ✓ Read/);
  } finally { f.blocks.dispose(); }
});

test('Edit collapses to one counted row with coloured counts; expansion reveals the diff and folds on body or heading click', () => {
  const diff = Array.from({ length: 18 }, (_, n) => `${n % 2 ? '+' : '-'}${n + 1} change${n}`).join('\n');
  const f = fixture('edit', { path: '/tmp/example.ts', edits: [{ oldText: 'old\ntext', newText: 'new\ntext' }] }, textResult('Applied exact edit', { diff }));
  try {
    const collapsedRows = f.node.render(90), collapsedText = collapsedRows.map(plain).join("\n"), collapsedRaw = collapsedRows.join("\n");
    assert.match(collapsedText, /┃ ✓ Edit +example.ts +\+9 −9/);
    assert.doesNotMatch(collapsedText, /change0|change17|old\\ntext|Arguments|Applied exact edit/);
    assert.equal(collapsedRows.length, 3, "one rail row between run spacers");
    assert.ok(collapsedRaw.includes(fgOf(theme.colors.success) + "+9"), "the collapsed added count is green");
    assert.ok(collapsedRaw.includes(fgOf(theme.colors.error) + "−9"), "the collapsed removed count is red");
    fits(f.node);
    // Click expands into the framed diff card; heading click folds it back.
    assert.equal(click(f.node, 1)?.handled, true);
    const rows = f.node.render(90), text = rows.map(plain).join("\n"), raw = rows.join("\n");
    assert.match(text, /Diff · \+9 −9/); assert.match(text, /change0/); assert.match(text, /change17/);
    assert.match(text, /Applied exact edit/); assert.match(text, /▾/);
    assert.doesNotMatch(text, /old\\ntext|Arguments/); assert.ok(rows.length > 3, "expanded card");
    // `/diff`'s grammar: added green, removed red. The diff body wears the same two
    // colours; a card that drew them grey would answer "how much" but not "which".
    assert.ok(raw.includes(fgOf(theme.colors.success) + "+9"), "the added count is green");
    assert.ok(raw.includes(fgOf(theme.colors.error) + "−9"), "the removed count is red");
    assert.ok(raw.includes(fgOf(theme.colors.toolDiffAdded) + "+2 "), "an added line is green");
    assert.ok(raw.includes(fgOf(theme.colors.toolDiffRemoved) + "-1 "), "a removed line is red");
    fits(f.node);
    const heading = rows.findIndex(line => plain(line).includes("┏"));
    assert.equal(click(f.node, heading + 1)?.handled, true, "expanded body click collapses the card");
    assert.equal(f.node.render(90).length, 3);
    assert.equal(click(f.node, 1)?.handled, true);
    const reopened = f.node.render(90), reopenedHeading = reopened.findIndex(line => plain(line).includes("┏"));
    assert.equal(click(f.node, reopenedHeading)?.handled, true, "heading click collapses the card");
    assert.equal(f.node.render(90).length, 3);
    // A side with nothing on it stays quiet rather than wearing the other side's colour.
    f.node.updateResult(textResult('Applied exact edit', { diff: '+1 only\n+1 added' }));
    const zeroRaw = f.node.render(90).join("\n");
    assert.match(output(f.node), /\+2 −0/);
    assert.ok(!zeroRaw.includes(fgOf(theme.colors.error) + "−0"), "a zero count is not painted red on the rail");
    f.node.setExpanded(true);
    assert.ok(!f.node.render(90).join("\n").includes(fgOf(theme.colors.error) + "−0"), "a zero count is not painted red in the card");
    f.node.setExpanded(false);
    f.node.updateResult({ ...textResult('No unique match'), isError: true });
    assert.match(output(f.node), /failed/); assert.match(output(f.node), /No unique match/); assert.doesNotMatch(output(f.node), /change0/);
  } finally { f.blocks.dispose(); }
});

for (const name of ['bash', 'powershell']) test(`${name} compact tail, early diagnostics and truncation remain visible; zero exit is quiet`, () => {
  const f = fixture(name, { command: 'run-checks' }, textResult('warning: sample\n' + Array.from({ length: 20 }, (_, n) => `log ${n}`).join('\n'), { exitCode: 0 }));
  try {
    assert.match(output(f.node), /run-checks +21 lines/); assert.doesNotMatch(output(f.node), /log 0\b|log 19|Exit 0|exit 0/);
    assert.equal(f.node.render(90).length, 3, "one row between run spacers"); fits(f.node);
    f.node.setExpanded(true); assert.match(output(f.node), /log 0\b/); assert.match(output(f.node), /Command/); assert.match(output(f.node), /Exit 0/);
    f.node.setExpanded(false);
    f.node.updateResult(textResult('tail', { exitCode: 2, truncation: { truncated: true }, fullOutputPath: '/tmp/full-output.txt' }));
    assert.match(output(f.node), /exit 2/); assert.match(output(f.node), /Output truncated/); assert.match(output(f.node), /Full output:/);
    f.node.updateResult(textResult('partial'), true); assert.doesNotMatch(output(f.node), /returned/);
  } finally { f.blocks.dispose(); }
});

test('Write collapses to its input line count; expansion shows source, not escaped JSON, and folds again', () => {
  const f = fixture('write', { path: '/tmp/new.ts', content: 'const alpha = 1;\nconst beta = 2;' });
  try {
    f.node.updateResult(textResult('Wrote file'));
    const collapsed = f.node.render(90), collapsedText = collapsed.map(plain).join("\n");
    assert.match(collapsedText, /┃ ✓ Write +new.ts +2 lines/);
    assert.doesNotMatch(collapsedText, /Input content|const alpha|const beta|;\\nconst/);
    assert.equal(collapsed.length, 3, "one rail row between run spacers");
    fits(f.node);
    f.node.setExpanded(true);
    const text = output(f.node), rows = f.node.render(90);
    assert.match(text, /Write +new.ts/); assert.match(text, /Input content/); assert.match(text, /const alpha/);
    assert.match(text, /const beta/); assert.doesNotMatch(text, /;\\nconst/);
    assert.match(text, /▾/); assert.ok(rows.length > 3, "expanded card");
    fits(f.node);
    const heading = rows.findIndex(line => plain(line).includes("┏"));
    assert.equal(click(f.node, heading)?.handled, true, "heading click collapses Write");
    assert.equal(f.node.render(90).length, 3);
    f.node.updateResult({ ...textResult('Permission denied'), isError: true }); assert.match(output(f.node), /Permission denied/);
  } finally { f.blocks.dispose(); }
});

for (const name of ['grep', 'find', 'ls']) test(`${name} is one counted row and all results on expansion`, () => {
  const f = fixture(name, { path: '/tmp', pattern: 'example' }, textResult('one.ts\ntwo.ts\nthree.ts\nfour.ts'));
  try {
    assert.match(output(f.node), /4 lines/); assert.doesNotMatch(output(f.node), /one.ts|four.ts/); assert.equal(f.node.render(90).length, 3);
    f.node.setExpanded(true); assert.match(output(f.node), /four.ts/); fits(f.node);
    f.node.setExpanded(false);
    const key = { grep: 'matchLimitReached', find: 'resultLimitReached', ls: 'entryLimitReached' }[name];
    f.node.updateResult(textResult('one.ts', { [key]: 100, linesTruncated: name === 'grep' }));
    assert.match(output(f.node), /limit reached: 100/);
    if (name === 'grep') assert.match(output(f.node), /Long result lines truncated/);
  } finally { f.blocks.dispose(); }
});

const demoCode = 'const results = await Promise.allSettled([\n  tools.read({ path: "demo.ts" }),\n]);\ntext(results);';
const demoResult = {
  content: [
    { type: 'text', text: 'Script completed\nWall time 2.0 seconds\nOutput:\n' },
    { type: 'text', text: JSON.stringify({ demoChild: 1, status: 'fulfilled', output: 'export function greet(name: string) {\n  return `Hello, ${name}!`;\n}' }) },
    { type: 'text', text: JSON.stringify({ demoChild: 2, status: 'fulfilled', output: { output: 'Demo child finished.\n', exit_code: 0 } }) },
  ],
  details: { calls: [{ name: 'read', args: '{"path":"/tmp/demo.ts"}', status: 'ok', durationMs: 5 }, { name: 'bash', args: '{"command":"sleep 2"}', status: 'ok', durationMs: 2000 }] }, isError: false,
};

test('screenshot regression: Codemode wrapper removed, readable records and actual script lines, raw separate', () => {
  const f = fixture('codemode', { code: demoCode }, demoResult);
  try {
    const compact = output(f.node);
    assert.match(compact, /2 calls · 2.0s/);
    assert.doesNotMatch(compact, /demoChild|const results|Script completed|Wall time|Output:|Arguments/);
    assert.match(compact, /✓ Read +demo.ts/); assert.match(compact, /✓ Bash +sleep 2/); assert.doesNotMatch(compact, /returned/);
    assert.equal(f.node.render(90).length, 5, "header and two child rows between run spacers"); fits(f.node);
    f.node.setExpanded(true);
    const readable = output(f.node);
    assert.match(readable, /Read  demo.ts/); assert.match(readable, /Bash  sleep 2/);
    assert.match(readable, /export function greet/); assert.match(readable, /return `Hello/);
    assert.match(readable, /Script · submitted/); assert.match(readable, /const results = await/);
    assert.ok(readable.indexOf('const results = await') < readable.indexOf('Recorded calls'));
    assert.ok(readable.indexOf('Recorded calls') < readable.indexOf('Result 1'));
    assert.doesNotMatch(readable, /Script completed|Wall time|Output:|\\n|\\"/); fits(f.node);
    rawToggle(f.node); const raw = output(f.node);
    assert.match(raw, /Raw output/); assert.match(raw, /Script completed/); assert.match(raw, /Raw arguments/);
    assert.ok(raw.includes(demoResult.content[1].text.slice(0, 60))); assert.match(raw, /Result details/);
    rawToggle(f.node, 'Readable view'); assert.doesNotMatch(output(f.node), /Script completed/);
    assert.equal(f.node.result, demoResult);
    f.blocks.setOutputMode(true); assert.match(output(f.node), /Raw arguments/);
    f.node.setExpanded(false); assert.doesNotMatch(output(f.node), /Raw arguments/);
    f.node.setExpanded(true); f.blocks.setOutputMode(false); assert.match(output(f.node), /Script · submitted/);
  } finally { f.blocks.dispose(); }
});

test('Codemode strips only the exact first separate wrapper block and retains child errors/cost/duration', () => {
  const calls = Array.from({ length: 6 }, (_, i) => ({ name: 'read', args: JSON.stringify({ path: 'file' + i }), status: i === 5 ? 'error' : 'ok', error: i === 5 ? 'Missing file' : '', durationMs: 42, cost: i === 5 ? 0.02 : undefined }));
  const f = fixture('codemode', { code: 'try {} catch {}' }, textResult('Script completed\nWall time 2.0 seconds\nOutput:\nuser text in same block', { calls }));
  try {
    f.blocks.clearHistory(); assert.match(output(f.node), /! Codemode.*1 failed/);
    assert.match(output(f.node), /× Read +file5 +failed/);
    assert.match(output(f.node), /\+3 more/);
    assert.doesNotMatch(output(f.node), /Read +file2/);
    assert.ok(f.node.render(90).length <= 8); fits(f.node);
    f.node.setExpanded(true); const value = output(f.node);
    assert.match(value, /Script completed/); assert.match(value, /Read  file5 · failed/); assert.match(value, /Missing file/); assert.match(value, /\$0.0200/);
    const row = f.node.render(90).find(row => plain(row).includes('file5'));
    assert.ok(row.includes(theme.style('×', { fg: toolStateStyle(theme, 'failed').color })));
    assert.ok(row.includes(theme.fg('muted', 'file5'))); fits(f.node);
  } finally { f.blocks.dispose(); }
});

test('Codemode action preview is bounded, stateful and sourced only from recorded calls', () => {
  const f = fixture('codemode', { code: 'if (false) await tools.bash({ command: "NEVER_RAN" });' });
  try {
    assert.doesNotMatch(output(f.node), /NEVER_RAN|Bash/);
    f.node.markExecutionStarted();
    for (let i = 0; i < 5; i++) {
      f.blocks.record('read', { path: `界面-${i}.ts` }, f.node.toolCallId, `child-${i}`);
      f.blocks.finish(`child-${i}`, f.node.toolCallId, false);
    }
    f.blocks.record('bash', { command: 'npm test\nprintf done' }, f.node.toolCallId, 'active');
    assert.match(output(f.node), /Bash +npm test.*running/);
    assert.match(output(f.node), /\+3 more/);
    assert.match(output(f.node), /✓ Read +界面-0.ts/); fits(f.node);
    f.blocks.finish('active', f.node.toolCallId, true);
    assert.match(output(f.node), /× Bash +npm test.*failed/);
    // Persisted metadata takes precedence over live events on completion/reload.
    const calls = [{ name: 'read', args: '{"path":"persisted.ts"}', status: 'cancelled' },
      { name: 'read', args: '{"path":"unknown.ts"}', status: 'future-status' }];
    const saved = textResult('Finished', { calls }); f.node.updateResult(saved);
    assert.match(output(f.node), /Read +persisted.ts +cancelled/);
    assert.match(output(f.node), /Read +unknown.ts +observed/);
    assert.doesNotMatch(output(f.node), /npm test|界面|NEVER_RAN/); fits(f.node);
    f.node.setExpanded(true);
    const expanded = output(f.node);
    assert.ok(expanded.indexOf('NEVER_RAN') < expanded.indexOf('Recorded calls'));
    assert.ok(expanded.indexOf('Recorded calls') < expanded.indexOf('Finished'));
    assert.equal((expanded.match(/Script · submitted/g) ?? []).length, 1);
    assert.equal(f.node.result, saved);
  } finally { f.blocks.dispose(); }
});

test('generic JSON, JSONL, duplicate keys and exact numbers are readable; raw has original source', () => {
  const raw = '{"id":90071992547409931234,"items":[{"deep":"FULL_DETAIL"}],"same":1,"same":2}';
  const result = textResult(raw), f = fixture('mcp.lookup', { query: 'sample' }, result);
  try {
    assert.match(output(f.node), /JSON · 4 fields/); assert.doesNotMatch(output(f.node), /FULL_DETAIL|Arguments|90071992547409931234/);
    assert.equal(click(f.node, 1)?.handled, true);
    let value = output(f.node); assert.match(value, /90071992547409931234/); assert.match(value, /same  1/); assert.match(value, /same  2/);
    assert.ok(value.indexOf('FULL_DETAIL') < value.indexOf('Arguments'));
    rawToggle(f.node); assert.ok(output(f.node).includes(raw)); assert.equal(f.node.result, result);
    f.blocks.setOutputMode(false); f.node.setExpanded(false);
    f.node.updateResult({ ...textResult('{"message":"Permission denied"}'), isError: true }); assert.match(output(f.node), /Permission denied/);
    f.node.updateResult(textResult('{"partial":'), true); assert.doesNotMatch(output(f.node), /JSON ·/); assert.match(output(f.node), /partial/); fits(f.node);
  } finally { f.blocks.dispose(); }
});

test('generic text sanitizes controls, collapses on a body click and keeps modified clicks selectable', () => {
  const f = fixture('mcp.demo.lookup', { query: 'item', many: [1,2,3] }, textResult('Hello\x1b]52;c;secret\x07\n' + 'long 界面 line '.repeat(60)));
  try {
    assert.match(output(f.node), /lookup +item +2 lines/); assert.doesNotMatch(f.node.render(90).join(''), /\x1b\]52/); assert.equal(f.node.render(90).length, 3);
    f.node.setExpanded(true); assert.match(output(f.node), /Arguments/); fits(f.node);
    assert.equal(click(f.node, 2)?.handled, true, "expanded body click collapses");
    assert.equal(f.node.render(90).length, 3, "back to the compact rail row");
    f.node.setExpanded(true);
    const rows = f.node.render(90), y = rows.findIndex(row => plain(row).includes('Raw payload'));
    assert.equal(f.node.handleMouse({ type:'click',button:'left',x:3,y,width:90,height:rows.length,screenX:3,screenY:y,ctrl:true }), undefined);
    assert.equal(f.node.render(90).length, rows.length, "modified click leaves the card expanded");
    f.node.invalidate(); assert.match(output(f.node), /Hello/); assert.doesNotMatch(output(f.node), /secret/);
  } finally { f.blocks.dispose(); }
});

for (const [name, definition] of [
  ['custom', { renderCall: () => new Text('CUSTOM TITLE'), renderResult: () => new Text('OWN RESULT') }],
  ['edit', { renderShell: 'self', renderCall: () => new Text('CUSTOM TITLE'), renderResult: () => new Text('OWN RESULT') }],
  ['read', { renderCall: () => new Text('CUSTOM TITLE'), renderResult: () => new Text('OWN RESULT') }],
]) test(`${name} custom UI stays native, not wrapped or reformatted`, () => {
  const f = fixture(name, {}, textResult('raw not for display'), definition);
  try { assert.match(output(f.node), /CUSTOM TITLE/); assert.match(output(f.node), /OWN RESULT/); assert.doesNotMatch(output(f.node), /raw not for display|┏/); }
  finally { f.blocks.dispose(); }
});

test('web access adapter frames existing custom call/progress/result components without altering payloads', () => {
  const definition = {
    renderCall: (args, th) => new Text(th.fg('accent', `search ${args.query}`), 0, 0),
    renderResult: (result, { expanded, isPartial }, th) => new Text(th.fg('toolOutput', isPartial ? 'searching 2 of 3' : expanded ? `full ${result.content[0].text}` : `preview ${result.content[0].text}`), 0, 0),
  };
  const f = fixture('web_search', { query: 'pi terminal' }, undefined, definition);
  try {
    f.node.markExecutionStarted();
    assert.match(output(f.node), /◉ Search +pi terminal +running/);
    f.node.updateResult(textResult('source-linked result'), true);
    assert.match(output(f.node), /running/);
    f.node.updateResult(textResult('source-linked result'));
    assert.match(output(f.node), /✓ Search +pi terminal/);
    assert.doesNotMatch(output(f.node), /\bdone\b|\breturned\b|preview/);
    assert.equal(click(f.node, 1)?.handled, true);
    assert.match(output(f.node), /┏ Web · Search/);
    assert.match(output(f.node), /search pi terminal/);
    assert.match(output(f.node), /full source-linked result/);
    fits(f.node);
    assert.deepEqual(f.node.result, textResult('source-linked result'));
    f.node.updateResult({ ...textResult('rate limited'), isError: true });
    assert.match(output(f.node), /× failed/);
    f.node.updateResult({ ...textResult('stopped', { cancelled: true }), isError: true });
    assert.match(output(f.node), /■ cancelled/);
    f.node.setExpanded(true);
    f.node.updateResult({ content: [{ type: 'image', data: 'x', mimeType: 'image/png' }] });
    assert.doesNotMatch(output(f.node), /┏ Web · Search/, 'image output stays native');
    f.blocks.dispose();
    assert.doesNotMatch(output(f.node), /┏ Web · Search/, 'dispose restores original renderer');
  } finally { f.blocks.dispose(); }
});

test('web tool uses transcript identity/status treatment but never matches failed or cancelled states', () => {
  const definition = { renderCall: () => new Text('custom search'), renderResult: () => new Text('native result') };
  let style = { ...transcriptDefaults(), tools: { identity: 'quiet', status: 'semantic' } };
  const f = fixture('web_search', { query: 'sample' }, textResult('unchanged'), definition, theme, () => style);
  try {
    f.node.setExpanded(true);
    const initial = f.node.render(90)[0];
    style = { ...style, tools: { identity: 'matched', status: 'matched' } };
    const updated = f.node.render(90)[0];
    assert.notEqual(initial, updated);
    assert.match(output(f.node), /Web · Search/);
    assert.match(output(f.node), /✓/);
    f.node.updateResult({ ...textResult('failed'), isError: true });
    assert.match(output(f.node), /× failed/);
    f.node.updateResult({ ...textResult('stopped', { cancelled: true }), isError: true });
    assert.match(output(f.node), /■ cancelled/);
    assert.equal(f.node.result.content[0].text, 'stopped');
  } finally { f.blocks.dispose(); }
});

test('a self-railed suite tool keeps the run place rail at one column', () => {
  // Tasks, Consult and the question tools draw their own rail for a native Pi host.
  // Egregore hands them the whole box and returns their rows untouched; narrowing and
  // railing them again here moved the rail one cell right of the tool rows beside them
  // and cost the card two columns of text.
  const definition = {
    renderShell: 'self',
    renderCall: () => new Text(''),
    renderResult: (result, options, th) => ({ invalidate() {}, render(width) {
      const box = width; width = placeWidth(width);
      return railRows(toolRows({ theme: th, width, marker: '◉', markerColor: th.colors.accent, railColor: th.colors.accent,
        name: th.fg('text', 'Started'), target: 'Verify source, nadir', detail: th.fg('dim', '1/3') }), box);
    } }),
  };
  const suite = fixture('tasks', { op: 'update', id: 't2' }, textResult('{}', { plan: { tasks: [] } }), definition);
  const native = fixture('bash', { command: 'cargo fmt' }, textResult('ok'));
  try {
    for (const width of [40, 60, 90]) {
      const suiteRows = suite.node.render(width).map(plain), nativeRows = native.node.render(width).map(plain);
      const railAt = rows => rows.find(row => row.includes('Started') || row.includes('Bash')).indexOf('┃');
      assert.equal(railAt(suiteRows), 1, `suite rail keeps the place rail at ${width}`);
      assert.equal(railAt(suiteRows), railAt(nativeRows), `suite and native rows share one rail at ${width}`);
      // The suite tool gets the whole box, so its own card keeps its columns.
      const row = suiteRows.find(row => row.includes('Started'));
      assert.equal(visibleWidth(row), width);
      assert.match(row, /1\/3 ?$/);
    }
  } finally { suite.blocks.dispose(); native.blocks.dispose(); }
});

test('an expanded self-railed suite tool keeps the run rail, the whole box and the run rhythm', () => {
  // The same card, opened: Pi's native expansion must not put Egregore back on the path
  // that narrows the width and rails the rows a second time. That showed as a one-column
  // indent under the click and a blank row, with nothing else changed.
  const row = (th, width, target) => toolRows({ theme: th, width, marker: '◉', markerColor: th.colors.accent,
    railColor: th.colors.accent, name: th.fg('text', 'Started'), target, detail: th.fg('dim', '1/3') });
  const definition = {
    renderShell: 'self',
    renderCall: () => new Text(''),
    renderResult: (result, options, th) => ({ invalidate() {}, render(width) {
      const box = width, narrow = placeWidth(box);
      const rows = [...row(th, narrow, 'Verify source, nadir')];
      if (options.expanded) rows.push(...row(th, narrow, 'Checkpoint the energy'));
      return railRows(rows, box);
    } }),
  };
  const root = new Container(), add = (name, args, def, details) => {
    const node = new ToolExecutionComponent(name, `call-${++id}`, args, { showImages: false }, def, { requestRender() {} }, '/tmp');
    node.markExecutionStarted();
    if (details) node.updateResult(details);
    root.addChild(node); return node;
  };
  const suite = add('tasks', { op: 'update', id: 't2' }, definition, textResult('{}', { plan: { tasks: [] } }));
  add('bash', { command: 'cargo fmt' }, definitions.bash, textResult('ok'));
  const blocks = new ActivityBlocks(() => theme, () => {});
  try {
    blocks.sync(root);
    const run = (width) => root.render(width).map(plain).map((line) => line.trimEnd());
    const collapsed = run(90);
    assert.equal(collapsed.length, 4, 'one run: spacer, two rows, spacer');
    assert.equal(collapsed[0], ''); assert.equal(collapsed[3], '');
    assert.match(collapsed[1], /Started/); assert.match(collapsed[2], /Bash/, 'no blank row between two calls of one run');
    suite.setExpanded(true);
    for (const width of [40, 90]) {
      const drawn = root.render(width).map(plain);
      const started = drawn.filter((line) => line.includes('Started'));
      assert.equal(started.length, 2, 'expansion shows the rest of the card');
      for (const line of started) {
        assert.equal(line.indexOf('┃'), 1, `the expanded card keeps the run rail at ${width}`);
        assert.equal(visibleWidth(line), width, `the expanded card keeps the whole box at ${width}`);
      }
      if (width >= 90) assert.ok(drawn.some((line) => line.includes('Checkpoint the energy')), 'the rest of the card is what expansion adds');
      assert.equal(drawn[0].trimEnd(), '', 'one spacer at the run edge, not one per row');
      assert.equal(drawn.at(-1).trimEnd(), '', 'and one at its end');
    }
    suite.setExpanded(false);
    assert.deepEqual(run(90), collapsed, 'closing the card returns the run exactly as it was');
  } finally { blocks.dispose(); }
});

test('web adapter leaves self-rendering, unfamiliar, and missing custom renderer shapes native', () => {
  for (const [name, definition] of [
    ['web_search', { renderShell: 'self', renderCall: () => new Text('SELF'), renderResult: () => new Text('RESULT') }],
    ['other_search', { renderCall: () => new Text('OTHER'), renderResult: () => new Text('RESULT') }],
    ['fetch_content', { renderCall: () => new Text('NO RESULT') }],
  ]) {
    const f = fixture(name, {}, textResult('data'), definition);
    try { assert.doesNotMatch(output(f.node), /┏ Web ·/); }
    finally { f.blocks.dispose(); }
  }
});

const { getThemeByName } = await import(pathToFileURL(join(root, '@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js')));
for (const name of ['dark', 'light']) test(`${name}: status colors/symbols survive streaming and expansion without coloring all successful edges`, () => {
  const selectedTheme = getThemeByName(name), f = fixture('codemode', { code: 'return 1' }, undefined, undefined, selectedTheme);
  try {
    assert.equal(new Set(['preparing','running','returned','failed','cancelled'].map(state => selectedTheme.style('x', { fg: toolStateStyle(selectedTheme, state).color }))).size, 5);
    f.node.markExecutionStarted(); assert.match(output(f.node), /◉ Codemode.*running/);
    f.node.updateResult(textResult('Result')); assert.match(output(f.node), /✓ Codemode/);
    assert.doesNotMatch(output(f.node), /✓ Codemode.*returned/);
    const row = f.node.render(90).find(line => plain(line).includes('Codemode'));
    assert.ok(row.includes(selectedTheme.style('✓', { fg: toolStateStyle(selectedTheme, 'returned').color, bold: true })),
      'status symbol keeps its semantic color while the rail stays quiet');
    assert.ok(!row.includes(selectedTheme.style('┃', { fg: toolStateStyle(selectedTheme, 'returned').color })));
    f.node.setExpanded(true); assert.doesNotMatch(output(f.node), /\breturned\b/, "a successful card says nothing in its corner"); f.node.setExpanded(false);
    f.node.updateResult({ ...textResult('Script failed'), isError: true }); assert.match(output(f.node), /× Codemode.*failed/);
    f.node.updateResult({ ...textResult('Stopped', { cancelled: true }), isError: true }); assert.match(output(f.node), /■ Codemode.*cancelled/);
    f.node.updateResult(textResult('partial'), true); assert.match(output(f.node), /running/); fits(f.node);
  } finally { f.blocks.dispose(); }
});

test('representative actual-renderer captures at wide and narrow widths in compact/readable modes', () => {
  const cases = [
    fixture('read', { path: '/tmp/example.ts' }, textResult('export function greet(name: string) {\n  return `Hello, ${name}!`;\n}')),
    fixture('edit', { path: '/tmp/example.ts' }, textResult('Updated example.ts', { diff: "-1 const label = 'YOU';\n+1 const label = 'jordan';" })),
    fixture('bash', { command: 'node --test examples.test.mjs' }, textResult('tests 5\npass 5\nfail 0')),
    fixture('codemode', { code: demoCode }, demoResult),
    fixture('mcp.lookup', { query: 'demo' }, textResult('{"name":"Demo","items":[{"id":1},{"id":2}],"warnings":["sample warning"]}')),
  ];
  try {
    const captures = [90,40].flatMap(width => [false,true].map(expanded => {
      for (const f of cases) f.node.setExpanded(expanded);
      return `WIDTH ${width} · ${expanded ? 'READABLE' : 'COMPACT'}\n` + cases.map(f => output(f.node,width)).join('\n\n');
    })).join('\n\n');
    writeCapture('pi-readable-tool-captures.txt', captures);
    assert.match(captures, /jordan/); assert.match(captures, /JSON ·/); assert.match(captures, /┃ ✓ Read/); assert.doesNotMatch(captures, /Script completed|\\nreturn/);
  } finally { for (const f of cases) f.blocks.dispose(); }
});
