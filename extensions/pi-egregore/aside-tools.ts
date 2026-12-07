/** The research tools an aside may use. They are declared to the model inside the aside's own
 * request and never registered on the host: the main agent keeps its own tool set.
 *
 * Reading uses Pi's exported read/grep/find/ls definitions, so path resolution and truncation
 * match the main agent. Shell runs argv directly (never through a shell) and only after a
 * read-only allowlist check; fetch reads one public URL as text. Nothing here writes a file,
 * changes the session, or reaches a private address.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  createFindToolDefinition, createGrepToolDefinition, createLsToolDefinition, createReadToolDefinition,
  truncateHead, type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { Model } from "@earendil-works/pi-ai";

export type AsideText = { type: "text"; text: string };
export type AsideImage = { type: "image"; data: string; mimeType: string };
export type AsideContent = AsideText | AsideImage;
export type AsideToolResult = { content: AsideContent[]; isError: boolean };

/** One aside tool: its model-facing declaration and its runner. `run` never rejects for an
 * expected failure (bad path, refused command, HTTP error); it returns `isError` so the model
 * can read the reason and try another way. */
export type AsideTool = {
  name: string;
  description: string;
  parameters: unknown;
  run: (args: Record<string, unknown>, signal?: AbortSignal) => Promise<AsideToolResult>;
};

const MAX_SHELL_LINES = 400, MAX_SHELL_BYTES = 40_000, SHELL_TIMEOUT_MS = 15_000;
const MAX_PAGE_BYTES = 2_000_000, MAX_PAGE_LINES = 600, FETCH_TIMEOUT_MS = 15_000, MAX_REDIRECTS = 5;

/** Wrap a Pi tool definition for the aside loop. Only text and images survive; the model gets
 * the same truncation and notices the main agent does. */
function fromDefinition(def: ToolDefinition<any, any, any>, cwd: string, model?: Model<any>): AsideTool {
  return {
    name: def.name,
    description: def.description,
    parameters: def.parameters,
    run: async (args, signal) => {
      try {
        const result = await def.execute(randomUUID(), args as never, signal, undefined, { cwd, model } as never);
        const content = (result.content ?? []).filter((c): c is AsideContent =>
          (c.type === "text" && typeof c.text === "string") || (c.type === "image" && typeof c.data === "string"));
        if (!content.length) return { content: [{ type: "text", text: "(no result)" }], isError: false };
        return { content, isError: false };
      } catch (error) {
        return { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true };
      }
    },
  };
}

/** Split a command line the way a shell would split words, without giving a shell the line:
 * quotes group, backslashes escape, everything else is literal. Globs are not expanded. */
export function splitCommand(command: string): string[] | string {
  const argv: string[] = [];
  let word = "", quote: '"' | "'" | null = null, escaped = false;
  for (const char of command) {
    if (escaped) { word += char; escaped = false; continue; }
    if (quote) {
      if (char === quote) quote = null;
      else if (quote === '"' && char === "\\") escaped = true;
      else word += char;
      continue;
    }
    if (char === '"' || char === "'") { quote = char; continue; }
    if (char === "\\") { escaped = true; continue; }
    if (/\s/.test(char)) { if (word) { argv.push(word); word = ""; } continue; }
    word += char;
  }
  if (quote) return "Close the quote: the command must be one line with balanced quotes.";
  if (escaped) word += "\\";
  if (word) argv.push(word);
  return argv;
}

/** Shell syntax that could chain, redirect, substitute or background work, found only outside
 * quotes: a quoted `|` is a literal pattern for rg and is allowed through. */
export function shellSyntax(command: string): string | undefined {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    if (quote) {
      if (char === quote) quote = null;
      else if (quote === '"' && char === "\\") i++;
      continue;
    }
    if (char === '"' || char === "'") { quote = char; continue; }
    if (char === "\\") { i++; continue; }
    if (";&|<>`\0\n\r".includes(char)) return char;
    if (char === "$" && command[i + 1] === "(") return "$(";
  }
  return undefined;
}

/** Commands allowed as the first word, and the flags that make them something other than a
 * reader. A base command may never be path-qualified, so `/tmp/rg` cannot impersonate `rg`.
 * This table is the whole contract: the check below and the description the model reads are both
 * generated from it, so a command cannot be promised in prose and refused when it is run. */
type Rule = {
  deny?: string[]; subcommands?: string[]; requiresArgs?: string[];
  /** How the description names this command when its bare name is not the whole contract. */
  describe?: (rule: Rule) => string;
};
const RULES: Record<string, Rule> = {
  cat: {}, head: {}, tail: {}, wc: {}, ls: {}, ps: {}, pgrep: {}, lsof: {}, grep: {}, file: {}, stat: {}, which: {},
  rg: { deny: ["--pre", "--pre-glob", "--hostname-bin"] },
  find: { deny: ["-exec", "-execdir", "-ok", "-okdir", "-delete", "-fprint", "-fprint0", "-fls", "-fprintf"] },
  node: { requiresArgs: ["-v", "--version"] },
  npm: { subcommands: ["ls", "view", "info", "-v", "--version"] },
  git: {
    subcommands: ["log", "show", "diff", "status", "blame", "grep", "rev-parse", "describe", "shortlog",
      "ls-files", "ls-tree", "show-ref", "for-each-ref", "reflog", "whatchanged", "merge-base", "name-rev",
      "cherry", "count-objects", "branch", "tag", "remote"],
    deny: ["-c", "--config-env", "--exec-path", "--upload-pack", "--receive-pack", "--output", "--ext-diff",
      "--textconv", "-O", "--open-files-in-pager", "--filters", "--path"],
    describe: rule => `with ${rule.subcommands!.join(", ")}, and the listing forms of branch/tag/remote ` +
      "(no flag that creates, deletes or moves refs; no pager, helper or output flag)",
  },
};

/** One command's line in the description, or nothing when its bare name says it all. */
function ruleLine(name: string, rule: Rule): string | undefined {
  if (rule.describe) return `${name} ${rule.describe(rule)}`;
  if (rule.subcommands) return `${name} ${rule.subcommands.join(", ")}`;
  if (rule.requiresArgs) return `${name} ${rule.requiresArgs.join(", ")}`;
  return undefined;
}
const GIT_BRANCHING: Record<string, string[]> = {
  branch: ["-d", "-D", "-m", "-M", "-c", "-C", "-f", "--delete", "--move", "--copy", "--force", "--set-upstream-to",
    "-u", "--unset-upstream", "--edit-description", "--track", "--no-track", "--create-reflog"],
  tag: ["-a", "-s", "-d", "-f", "-m", "-F", "-u", "--delete", "--force", "--annotate", "--sign", "--message", "--file", "--local-user"],
  remote: ["add", "remove", "rm", "rename", "set-url", "set-head", "prune", "update"],
};
/** Flags that let git start another program instead of printing: a pager or a configured helper. */
const GIT_PAGER_FLAGS = new Set(["--paginate", "-O", "--open-files-in-pager"]);
const GIT_TEXT_SUBCOMMANDS = new Set(["log", "show", "diff", "blame", "whatchanged"]);

function denyFlag(token: string, denied: string[]): boolean {
  const name = token.includes("=") ? token.slice(0, token.indexOf("=")) : token;
  return denied.includes(name);
}

/** `branch`, `tag` and `remote` also create and delete; only their listing forms run. */
function gitRefListing(sub: string, args: string[]): string | undefined {
  for (const token of args) {
    if (denyFlag(token, GIT_BRANCHING[sub])) return `\`git ${sub} ${token}\` would change refs; only its listing form is available.`;
  }
  if (sub === "remote") return args.length ? "Only `git remote` (the list of names) is available; remote URLs can carry credentials, so they stay out of asides." : undefined;
  if (sub === "branch") {
    const safe = new Set(["-a", "--all", "-r", "--remotes", "-v", "-vv", "--verbose", "--show-current", "--list", "-l"]);
    return args.every(token => safe.has(token)) ? undefined : "Only `git branch` listings are available in an aside.";
  }
  if (!args.length) return undefined;
  if (args[0] !== "-l" && args[0] !== "--list") return "Only `git tag -l` is available; creating a tag needs the main chat.";
  return args.slice(1).every(token => !token.startsWith("-") || token === "-n" || /^-n\d*$/.test(token))
    ? undefined : "Only `git tag -l` patterns are available in an aside.";
}

/** A command is allowed only when its base name is known, it carries no shell syntax, and its
 * subcommand or flags cannot write, execute another program, or open a pager. */
export function readOnlyCommand(command: string): { argv: string[] } | { error: string } {
  const trimmed = command.trim();
  if (!trimmed) return { error: "Empty command." };
  const syntax = shellSyntax(trimmed);
  if (syntax) return { error: `\`${syntax}\` outside quotes means shell syntax (pipes, redirection, chaining, substitution). An aside runs one reader command directly; ask in the main chat for a pipeline.` };
  const split = splitCommand(trimmed);
  if (typeof split === "string") return { error: split };
  const [base, ...rest] = split;
  if (!base || !/^[a-z][a-z0-9-]*$/i.test(base) || base.includes("/")) return { error: "Use a bare command name from the read-only list, not a path." };
  const rule = RULES[base];
  if (!rule) return { error: `\`${base}\` is not a read-only command here. Allowed: ${Object.keys(RULES).join(", ")}.` };

  if (rule.requiresArgs && (rest.length !== 1 || !rule.requiresArgs.includes(rest[0]))) {
    return { error: `\`${base}\` is limited to ${rule.requiresArgs.join(" or ")} in an aside.` };
  }
  if (base === "npm") {
    const sub = rest[0];
    if (!sub || !rule.subcommands!.includes(sub)) {
      return { error: `npm is limited to ${rule.subcommands!.map(s => `\`${s}\``).join(", ")} in an aside.` };
    }
  }
  if (base === "git") {
    const sub = rest[0];
    if (!sub || !rule.subcommands!.includes(sub)) return { error: `git is read-only here: allowed subcommands are ${rule.subcommands!.join(", ")}.` };
    const branching = GIT_BRANCHING[sub];
    if (branching) {
      const refusal = gitRefListing(sub, rest.slice(1));
      if (refusal) return { error: refusal };
    }
    for (const token of rest.slice(1)) {
      if (denyFlag(token, rule.deny!)) return { error: `\`${token}\` is not allowed with git in an aside.` };
      if (GIT_PAGER_FLAGS.has(token)) return { error: `\`${token}\` can open a pager or run a helper; not allowed in an aside.` };
    }
    // Refuse helper execution through configured diffs for the commands that would use it.
    if (GIT_TEXT_SUBCOMMANDS.has(sub)) return { argv: [base, "--no-pager", ...rest, "--no-ext-diff", "--no-textconv"] };
    return { argv: [base, "--no-pager", ...rest] };
  }
  for (const token of rest) {
    if (rule.deny && denyFlag(token, rule.deny)) return { error: `\`${token}\` is not allowed with ${base} in an aside.` };
  }
  return { argv: split };
}

/** The shell's environment: no pager, no prompts, no optional index locks, no colour. */
function shellEnv(): NodeJS.ProcessEnv {
  return { ...process.env, GIT_PAGER: "cat", PAGER: "cat", GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "true", NO_COLOR: "1", TERM: "dumb", CLICOLOR: "0" };
}

export async function runReadOnlyShell(command: string, cwd: string, signal?: AbortSignal): Promise<AsideToolResult> {
  const checked = readOnlyCommand(command);
  if ("error" in checked) return { content: [{ type: "text", text: checked.error }], isError: true };
  const [file, ...args] = checked.argv;
  return new Promise(resolve => {
    execFile(file, args, { cwd, env: shellEnv(), timeout: SHELL_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024, signal },
      (error, stdout, stderr) => {
        const out = truncateHead(String(stdout), { maxLines: MAX_SHELL_LINES, maxBytes: MAX_SHELL_BYTES });
        let text = out.content;
        if (out.truncated) text += `\n[output truncated: ${out.outputLines} of ${out.totalLines} lines]`;
        if (String(stderr).trim()) text += `${text ? "\n" : ""}${String(stderr).trim()}`;
        if (error) {
          if (signal?.aborted) return resolve({ content: [{ type: "text", text: "Stopped." }], isError: true });
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "ENOENT") return resolve({ content: [{ type: "text", text: `\`${file}\` is not installed here.` }], isError: true });
          if ((error as { killed?: boolean }).killed) text += `\n[timed out after ${SHELL_TIMEOUT_MS / 1000}s]`;
          else if (typeof code === "number") text += `${text ? "\n" : ""}[exit ${code}]`;
          else text += `${text ? "\n" : ""}${error.message}`;
          return resolve({ content: [{ type: "text", text: text || "(no output)" }], isError: true });
        }
        resolve({ content: [{ type: "text", text: text || "(no output)" }], isError: false });
      });
  });
}

const PRIVATE_HOSTS = /^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i;
const PRIVATE_V4 = (a: number, b: number) =>
  a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
  (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)) || a >= 224;

function privateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const parts = address.split(".").map(Number);
    return PRIVATE_V4(parts[0], parts[1]);
  }
  if (version === 6) {
    const value = address.toLowerCase().replace(/^\[|\]$/g, "");
    if (value === "::" || value === "::1") return true;
    if (value.startsWith("fe80") || value.startsWith("fc") || value.startsWith("fd")) return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
    if (mapped) return privateAddress(mapped[1]);
    return false;
  }
  return false;
}

/** Refuse a URL that could reach this machine, its network or a link-local metadata service. */
export async function publicUrl(raw: string): Promise<URL> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error(`Not a URL: ${raw}`); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http and https URLs can be read.");
  if (url.username || url.password) throw new Error("URLs with credentials are not available in an aside.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host) throw new Error("The URL has no host.");
  if (PRIVATE_HOSTS.test(host) || privateAddress(host)) throw new Error(`Refusing a private or local address: ${host}`);
  if (!isIP(host)) {
    let addresses: { address: string }[] = [];
    try { addresses = await lookup(host, { all: true }); } catch { throw new Error(`Could not resolve ${host}.`); }
    // A name that resolves anywhere private is refused, so DNS cannot route around the check.
    if (addresses.some(entry => privateAddress(entry.address))) throw new Error(`Refusing ${host}: it resolves to a private address.`);
  }
  return url;
}

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", copy: "©", reg: "®", trade: "™", euro: "€",
  pound: "£", yen: "¥", deg: "°", bull: "•", middot: "·", times: "×", divide: "÷",
};
export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]*);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/** Keep the readable page: title, headings, paragraphs, list items; drop scripts and markup. */
export function htmlToText(html: string): string {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  let text = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, " ")
    .replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, " ")
    .replace(/<(script|style|noscript|svg|template|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|hr)\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|header|footer|tr|h[1-6]|blockquote|pre|table|ul|ol|nav|main|aside|figure)>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n\u2022 ")
    .replace(/<[^>]+>/g, " ");
  text = decodeEntities(text).replace(/\r/g, "").replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const heading = title ? decodeEntities(title).replace(/\s+/g, " ").trim() : "";
  return heading ? `${heading}\n\n${text}` : text;
}

async function readBody(response: Response): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: "", truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0, truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); total += value.length;
    if (total >= MAX_PAGE_BYTES) { truncated = true; await reader.cancel().catch(() => {}); break; }
  }
  const charset = /charset=["']?([^;"'\s]+)/i.exec(response.headers.get("content-type") ?? "")?.[1] ?? "utf-8";
  let decoder: TextDecoder;
  try { decoder = new TextDecoder(charset); } catch { decoder = new TextDecoder("utf-8"); }
  return { text: decoder.decode(Buffer.concat(chunks)), truncated };
}

/** Read one public page as text. Redirects are followed by hand so every hop is checked, the
 * body is bounded, and markup is reduced before it reaches the model. `request` is injectable so
 * tests never touch the network. */
export async function fetchPage(raw: string, signal?: AbortSignal, request: typeof fetch = fetch): Promise<AsideToolResult> {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    let url = await publicUrl(raw);
    let response: Response | undefined;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      response = await request(url, { redirect: "manual", signal: combined,
        headers: { "user-agent": "pi-egregore-aside/0.1", accept: "text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.1", "accept-language": "en" } });
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        if (hop === MAX_REDIRECTS) return { content: [{ type: "text", text: `Too many redirects for ${raw}.` }], isError: true };
        url = await publicUrl(new URL(location, url).href);
        continue;
      }
      break;
    }
    if (!response) return { content: [{ type: "text", text: `No response for ${raw}.` }], isError: true };
    if (!response.ok) return { content: [{ type: "text", text: `HTTP ${response.status} ${response.statusText} for ${url.href}` }], isError: true };
    const type = (response.headers.get("content-type") ?? "").toLowerCase();
    const readable = !type || type.includes("html") || type.startsWith("text/") || type.includes("json") || type.includes("xml");
    if (!readable) return { content: [{ type: "text", text: `Cannot read ${type.split(";")[0] || "that content"} as text: ${url.href}` }], isError: true };
    const body = await readBody(response);
    const text = type.includes("html") || type.includes("xhtml") ? htmlToText(body.text) : body.text.trim();
    const capped = truncateHead(text, { maxLines: MAX_PAGE_LINES, maxBytes: 32_000 });
    const header = [`URL: ${url.href}`, body.truncated ? `[body truncated at ${MAX_PAGE_BYTES / 1_000_000} MB]` : "",
      capped.truncated ? `[text truncated: ${capped.outputLines} of ${capped.totalLines} lines]` : ""].filter(Boolean).join("\n");
    return { content: [{ type: "text", text: `${header}\n\n${capped.content || "(the page had no readable text; it may be rendered by scripts)"}` }], isError: false };
  } catch (error) {
    if (signal?.aborted) return { content: [{ type: "text", text: "Stopped." }], isError: true };
    const message = error instanceof Error ? error.message : String(error);
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || /aborted due to timeout/i.test(message));
    return { content: [{ type: "text", text: timedOut ? `Timed out after ${FETCH_TIMEOUT_MS / 1000}s reading ${raw}.` : message }], isError: true };
  }
}

/** The shell tool's description, generated from the rule table so the words and the check cannot
 * disagree. `ps`, `pgrep` and `lsof` only read process and socket tables: none of them signals a
 * process, and `kill`/`pkill` are not in the table at all. */
export function shellDescription(): string {
  const lines = Object.entries(RULES).map(([name, rule]) => ruleLine(name, rule));
  const plain = Object.keys(RULES).filter((name, i) => !lines[i]);
  const described = lines.filter((line): line is string => !!line);
  return `Run one read-only command in the workspace. No shell is started: the command is split into words and run directly, so pipes, redirection, chaining, substitutions, background jobs and glob expansion are unavailable. Allowed first words: ${plain.join(", ")}, and:\n${described.map(line => `- ${line}`).join("\n")}\nRefused commands return the reason; use read/grep/find/ls or fetch instead.`;
}

const SHELL_DESCRIPTION = shellDescription();

const FETCH_DESCRIPTION = `Read one public web page as plain text. Pass an absolute http or https URL. The page is fetched once, bounded to about 2 MB, and reduced to title and readable text before it is returned. Private, local and link-local addresses are refused. This reads a URL you name; it does not search the web.`;

/** The tools an aside declares: Pi's readers, the read-only shell, and one-page fetch. */
export function asideTools(cwd: string, model?: Model<any>): AsideTool[] {
  return [
    fromDefinition(createReadToolDefinition(cwd), cwd, model),
    fromDefinition(createGrepToolDefinition(cwd), cwd, model),
    fromDefinition(createFindToolDefinition(cwd), cwd, model),
    fromDefinition(createLsToolDefinition(cwd), cwd, model),
    {
      name: "bash", description: SHELL_DESCRIPTION,
      parameters: {
        type: "object", required: ["command"],
        properties: { command: { type: "string", description: "The complete command line to run, for example: git log --oneline -n 5" } },
      },
      run: async (args, signal) => typeof args.command === "string"
        ? runReadOnlyShell(args.command, cwd, signal)
        : { content: [{ type: "text", text: "`command` must be a string." }], isError: true },
    },
    {
      name: "fetch", description: FETCH_DESCRIPTION,
      parameters: { type: "object", required: ["url"], properties: { url: { type: "string", description: "Absolute http(s) URL" } } },
      run: async (args, signal) => typeof args.url === "string"
        ? fetchPage(args.url, signal)
        : { content: [{ type: "text", text: "`url` must be a string." }], isError: true },
    },
  ];
}

/** One short line for the panel while a call runs. The panel truncates it to fit. */
export function toolActivity(name: string, args: Record<string, unknown>): string {
  const text = (value: unknown, fallback = "") => typeof value === "string" && value.trim() ? value.trim() : fallback;
  switch (name) {
    case "read": return `read ${text(args.path)}${typeof args.offset === "number" ? `:${args.offset}` : ""}`;
    case "grep": return `search “${text(args.pattern)}”${args.path ? ` in ${text(args.path)}` : ""}`;
    case "find": return `find ${text(args.pattern)}`;
    case "ls": return `list ${text(args.path, ".")}`;
    case "bash": return text(args.command);
    case "fetch": return `fetch ${text(args.url)}`;
    default: return name;
  }
}

/** The durable provenance of one exchange: files read, searches run, commands and pages. */
export function toolSource(name: string, args: Record<string, unknown>): string | undefined {
  const value = (key: string) => typeof args[key] === "string" ? String(args[key]).trim() : "";
  if (name === "read" || name === "ls") return value("path") || undefined;
  if (name === "grep") return `grep “${value("pattern")}”${value("path") ? ` in ${value("path")}` : ""}`;
  if (name === "find") return `find ${value("pattern")}`;
  if (name === "bash") return `$ ${value("command")}`;
  if (name === "fetch") return value("url") || undefined;
  return undefined;
}
