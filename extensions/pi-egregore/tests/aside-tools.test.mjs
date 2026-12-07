import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { jiti, source } from "./host.mjs";
const {
  asideTools, decodeEntities, fetchPage, htmlToText, publicUrl, readOnlyCommand, shellDescription, shellSyntax, splitCommand, toolActivity, toolSource,
} = await jiti.import(join(source, "aside-tools.ts"));

const allowed = command => readOnlyCommand(command).argv ?? [];
const denied = command => readOnlyCommand(command).error ?? "";

test("read-only readers pass and keep their words; unsafe first words are refused", () => {
  assert.deepEqual(allowed("rg frameRows lib"), ["rg", "frameRows", "lib"]);
  assert.deepEqual(allowed("git log --oneline -n 5"), ["git", "--no-pager", "log", "--oneline", "-n", "5", "--no-ext-diff", "--no-textconv"]);
  assert.match(denied("sh -c 'rm -rf .'"), /not a read-only command/);
  assert.match(denied("/usr/bin/rg x"), /bare command name/);
  assert.match(denied("git push"), /git is read-only here/);
  assert.match(denied("npm run build"), /npm is limited/);
  assert.match(denied("node -e 'process.exit()'"), /node.*limited/);
});

test("git forms that create or move refs are refused; listings pass", () => {
  assert.deepEqual(allowed("git branch"), ["git", "--no-pager", "branch"]);
  assert.deepEqual(allowed("git branch -a"), ["git", "--no-pager", "branch", "-a"]);
  assert.match(denied("git branch -D main"), /would change refs/);
  assert.match(denied("git tag v1"), /creating a tag/);
  assert.deepEqual(allowed("git tag -l"), ["git", "--no-pager", "tag", "-l"]);
  assert.deepEqual(allowed("git tag -l 'v*'"), ["git", "--no-pager", "tag", "-l", "v*"]);
  assert.match(denied("git remote -v"), /remote URLs can carry credentials/);
  assert.match(denied("git remote add origin x"), /would change refs/);
});

test("flags that write, execute a helper or open a pager are refused", () => {
  assert.match(denied("git -c alias.x=!rm x"), /git is read-only here/);
  assert.match(denied("git log --output=leak"), /not allowed with git/);
  assert.match(denied("git grep -O less pattern"), /not allowed with git/);
  assert.match(denied("rg --pre 'rm -rf .' pattern"), /not allowed with rg/);
  assert.match(denied("find . -delete"), /not allowed with find/);
  assert.match(denied("find . -exec rm {} +"), /not allowed with find/);
});

test("shell syntax is refused outside quotes and allowed inside them", () => {
  assert.match(denied("ls | head"), /outside quotes/);
  assert.match(denied("cat a > b"), /outside quotes/);
  assert.match(denied("echo $(id)"), /outside quotes/);
  assert.equal(shellSyntax("ls | head"), "|");
  assert.equal(shellSyntax("rg 'a|b' src"), undefined, "a quoted pipe is an rg pattern, not syntax");
  assert.equal(shellSyntax("rg \"a>b\""), undefined);
  assert.equal(shellSyntax("cat a; rm b"), ";");
  assert.deepEqual(splitCommand("rg \"a b\" 'c d'"), ["rg", "a b", "c d"]);
  assert.match(splitCommand("rg 'unclosed"), /Close the quote/);
});

test("only public http(s) URLs are fetched", async () => {
  assert.equal((await publicUrl("https://8.8.8.8/")).hostname, "8.8.8.8");
  for (const [url, reason] of [
    ["http://localhost:3000/", /private or local/], ["http://127.0.0.1/", /private or local/],
    ["http://10.1.2.3/", /private or local/], ["http://169.254.169.254/latest", /private or local/],
    ["http://[::1]/", /private or local/], ["file:///etc/passwd", /http and https/],
    ["https://user:secret@example.com/", /credentials/],
  ]) {
    await assert.rejects(publicUrl(url), reason, url);
  }
});

test("HTML is reduced to title and readable text without scripts, styles or head noise", () => {
  const html = `<!doctype html><html><head><title>A &amp; B</title><style>body{}</style></head>
    <body><h1>Heading</h1><p>One &lt;two&gt; &#8212; three</p><ul><li>First</li><li>Second</li></ul>
    <script>alert(1)</script><noscript>hidden</noscript></body></html>`;
  const text = htmlToText(html);
  assert.match(text, /^A & B\n\n/);
  assert.match(text, /Heading/);
  assert.match(text, /One <two> — three/);
  assert.match(text, /• First\n• Second/);
  assert.doesNotMatch(text, /alert|body\{\}|hidden/);
  assert.equal(decodeEntities("&#65;&#x42;&amp;&unknown;"), "AB&&unknown;", "numeric entities decode; &amp; is a literal ampersand; an unknown entity is left alone");
});

test("fetch follows checked redirects, returns text, and reports refusals as tool errors", async () => {
  const calls = [];
  const page = body => new Response(body, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  const request = async (url, init) => {
    calls.push([url.href, init.redirect]);
    if (url.href === "https://8.8.8.8/start") return new Response("", { status: 302, headers: { location: "https://8.8.8.8/next" } });
    if (url.href === "https://8.8.8.8/next") return page("<title>Next</title><p>Arrived</p>");
    if (url.href === "https://8.8.8.8/private") return new Response("", { status: 302, headers: { location: "http://127.0.0.1/" } });
    if (url.href === "https://8.8.8.8/missing") return new Response("nope", { status: 404, statusText: "Not Found" });
    if (url.href === "https://8.8.8.8/pdf") return new Response("%PDF", { status: 200, headers: { "content-type": "application/pdf" } });
    return new Response("", { status: 500 });
  };
  const ok = await fetchPage("https://8.8.8.8/start", undefined, request);
  assert.equal(ok.isError, false);
  assert.match(ok.content[0].text, /URL: https:\/\/8\.8\.8\.8\/next/);
  assert.match(ok.content[0].text, /Next\n\nArrived/);
  assert.deepEqual(calls.map(c => c[1]), ["manual", "manual"], "redirects are followed by hand so each hop is checked");

  const blocked = await fetchPage("https://8.8.8.8/private", undefined, request);
  assert.equal(blocked.isError, true);
  assert.match(blocked.content[0].text, /private or local/);
  const missing = await fetchPage("https://8.8.8.8/missing", undefined, request);
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /HTTP 404 Not Found/);
  const pdf = await fetchPage("https://8.8.8.8/pdf", undefined, request);
  assert.equal(pdf.isError, true);
  assert.match(pdf.content[0].text, /Cannot read application\/pdf/);
});

test("the aside tool set is Pi's readers plus the safe shell and fetch", () => {
  const tools = asideTools(process.cwd());
  assert.deepEqual(tools.map(t => t.name), ["read", "grep", "find", "ls", "bash", "fetch"]);
  for (const tool of tools) {
    assert.equal(tool.parameters.type, "object", tool.name);
    assert.ok(tool.description.length > 40, tool.name);
  }
});

test("process and socket readers are available; nothing that signals a process is", () => {
  assert.deepEqual(allowed("ps aux"), ["ps", "aux"]);
  assert.deepEqual(allowed("pgrep -fl vite"), ["pgrep", "-fl", "vite"]);
  assert.deepEqual(allowed("lsof -nP -i :3000"), ["lsof", "-nP", "-i", ":3000"]);
  assert.deepEqual(allowed("lsof -i -sTCP:LISTEN"), ["lsof", "-i", "-sTCP:LISTEN"]);
  assert.match(denied("pkill -f vite"), /not a read-only command/);
  assert.match(denied("kill 1234"), /not a read-only command/);
});

test("the shell description is generated from the allowlist it enforces", () => {
  const description = shellDescription();
  const plain = /Allowed first words: (.*), and:/.exec(description)[1].split(", ");
  assert.deepEqual(plain.filter(name => ["ps", "pgrep", "lsof"].includes(name)).sort(), ["lsof", "pgrep", "ps"], "the readers answer a port question");
  for (const name of plain) assert.deepEqual(allowed(name), [name], `promised and accepted: ${name}`);
  const bullets = [...description.matchAll(/^- (\S+) (.+)$/gm)].map(match => [match[1], match[2]]);
  assert.deepEqual(bullets.map(([name]) => name).sort(), ["git", "node", "npm"], "a command with a subcommand is described, not just listed");
  for (const sub of bullets.find(([name]) => name === "npm")[1].split(", ")) {
    assert.deepEqual(allowed(`npm ${sub}`), ["npm", sub], `the bullet offers what the check allows: npm ${sub}`);
  }
});

test("activity and provenance lines name the work without dumping it", () => {
  assert.equal(toolActivity("read", { path: "lib/frame.ts" }), "read lib/frame.ts");
  assert.equal(toolActivity("read", { path: "lib/frame.ts", offset: 20 }), "read lib/frame.ts:20");
  assert.equal(toolActivity("grep", { pattern: "frameRows", path: "lib" }), "search “frameRows” in lib");
  assert.equal(toolActivity("bash", { command: "git log -1" }), "git log -1");
  assert.equal(toolActivity("fetch", { url: "https://example.com" }), "fetch https://example.com");
  assert.equal(toolSource("read", { path: "lib/frame.ts" }), "lib/frame.ts");
  assert.equal(toolSource("grep", { pattern: "x", path: "lib" }), "grep “x” in lib");
  assert.equal(toolSource("bash", { command: "git status" }), "$ git status");
  assert.equal(toolSource("fetch", { url: "https://example.com" }), "https://example.com");
  assert.equal(toolSource("read", {}), undefined);
});
