# Rex orchestration

`personal/rex` adds named subagents that live in Rex tabs, a small same-machine
agent mailbox, and one rules file the person owns.

- **`rex` tool** — `spawn`, `wait`, `capture`, `close`.
  `spawn` starts a named preset from `pi-rex.json` in a new Rex tab (never
  stealing focus, always kept open): a steerable interactive Pi agent, a
  headless one-shot `pi -p` task, or a fixed command preset. The tool returns
  the new agent id, window id and block id without the agent parsing Rex JSON.
  `wait` / `capture` / `close` work on any allowed host and use the same
  guarded shape.
- **`irc` tool** — `list`, `send`, `wait`, `inbox` over a same-machine agent
  bus. Each Pi running this extension joins with an agent id (`Main`, or the
  id handed to a spawned child). A message steers a busy recipient at its next
  step or wakes an idle one with a real turn; it is injected into the
  recipient's transcript as a `rex:irc` custom message. Direct messages queue
  for agents that have not joined yet; broadcasts go only to live peers.
- **`/rex`** — shows the active rules file (or built-in defaults), model roles,
  presets, and this agent's identity, depth and spawn allowance.

## `pi-rex.json` version 1

One operator-managed file in the Pi agent directory (`~/.pi/agent/pi-rex.json`,
or `$PI_CODING_AGENT_DIR/pi-rex.json`) is the only rules authority. It is read
fresh for every spawn and `/rex`. A malformed file or unknown newer version
fails closed with the reason and is never rewritten. A missing file uses
built-in defaults: local root at the session's working directory, `maxDepth: 1`,
overrides off, and two presets: `worker` (steerable agent tab) and `task`
(headless print task).

```json
{
  "version": 1,
  "models": {
    "task": "provider/model-id:high",
    "fast": "provider/fast-model"
  },
  "defaults": {
    "model": "@task",
    "thinking": "medium"
  },
  "rules": {
    "roots": {
      "local": ["~/code", "~/Projects"],
      "vps": ["/home/jordan/rune-weaver"]
    },
    "maxDepth": 1,
    "allowModelOverride": false,
    "commands": ["npm", "tail"]
  },
  "presets": {
    "worker": {
      "description": "Build things in this repository",
      "kind": "agent",
      "model": "@task",
      "thinking": "high",
      "tools": ["read", "edit", "bash"],
      "instructions": "Stay inside the assigned files.",
      "spawns": ["scout"]
    },
    "scout": {
      "description": "Read-only research",
      "kind": "agent",
      "model": "@fast",
      "tools": ["read", "grep", "find"]
    },
    "task": {
      "description": "One-shot headless task",
      "kind": "task"
    },
    "logs": {
      "description": "Follow the app log",
      "kind": "command",
      "argv": ["tail", "-f", "app.log"],
      "cwd": "/home/jordan/project"
    }
  }
}
```

### Fields

- **`models`** maps role names to model selectors; `@role` anywhere in `model`
  (or `defaults.model`) resolves through the map, including role-to-role
  aliases, with cycles refused.
- **`defaults.model` / `defaults.thinking`** apply when a preset names neither.
  With no model anywhere, the child uses Pi's own default model.
- **`rules.roots`** names the allowed hosts and each host's allowed working
  roots. `"local"` is this machine. A list of paths is shorthand for
  `{ "local": [...] }`. A preset's or spawn's `cwd` must resolve inside a root
  of that host. When the file is missing (or `rules.roots` is omitted), local
  defaults to the current session directory. Remote roots must be absolute
  paths on that host, and a remote spawn needs an explicit `cwd`.
- **`rules.maxDepth`** (default 1) — depth 0 is the top-level session; children
  are depth 1. A child may spawn only while its depth is below `maxDepth` and
  only presets named in its parent preset's `spawns` list (`"*"` allows any;
  omitted or `[]` forbids spawning).
- **`rules.allowModelOverride`** (default false) — when true, a spawn call may
  pass `model` / `thinking` to override the preset's choice.
- **`rules.commands`** — optional executable allowlist for `kind: "command"`
  presets (exact path or basename). When omitted, any preset argv in the file is
  allowed. The agent can only choose preset names; it cannot invent argv.
- **Presets** (`kind`: `agent` default, `task`, `command`):
  - `agent`: interactive `pi` in a new Rex tab, with the brief as its first
    prompt, so the person can watch and steer it. `--name`, `--model`,
    `--thinking`, `--tools`, `--append-system-prompt` are passed as set.
  - `task`: headless `pi -p <brief>` in a new Rex tab with `--keep-open`, so the
    caller can `rex wait`, `rex capture`, then `rex close`.
  - `command`: fixed `argv` run in the tab; no agent id/mailbox.
  - `host` (default `"local"`), `cwd`, `pi` (Pi executable on that host; default
    `pi`, and on the vps the binary is `/home/jordan/.local/bin/pi`), `session`
    (Rex session id on a host with more than one session), `spawns`,
    `instructions`, `tools`, `description`.
- An explicit `presets` object in the file replaces the built-in defaults;
  omitting `presets` keeps `worker` and `task`.

## Child identity and persistence

Each spawned child receives `PI_REX_AGENT`, `PI_REX_PARENT`, `PI_REX_DEPTH`,
`PI_REX_PRESET` and `PI_REX_SPAWNS` through Rex's `--env`. The extension stores
the same identity as a `rex:identity` session entry, so a child resumed with
`pi --session` or re-entering its tab keeps its name, parent, depth and spawn
allowlist. Presence lives under `~/.pi/agent/rex-bus/v1/agents/` and mail under
`.../mail/<agentId>/`; each write is temp-file + rename, mailboxes cap at 100
messages and messages at 4000 characters. Stale presence from a dead pid is
ignored, and an absent recipient's direct message queues until it joins.

## Fallbacks and boundaries

- Without the `rex` CLI, spawn/wait/capture/close fail with "Rex CLI is not
  available."; the `irc` tool and `/rex` still work because they are local files
  and `pi-rex.json`.
- Outside Rex, `rex` spawn still asks the local Rex CLI (never starting a server,
  `--autostart=false`), so a missing server is a clear error rather than a
  hidden daemon.
- Cross-host messaging is not in v1: the bus is local to one machine. Spawning
  on another host is allowed only when `rules.roots` names that host; messages
  between hosts are a later transport.
- No custom visual surface: the tools use Pi's native tool cards and `/rex` uses
  a notification, per the workbench record. Portal remains the read-only roster,
  visit book and attention publisher; this extension never writes appearance
  preferences or takes over dialogs.

## Tests

```sh
npm run test:rex
```

Unit tests cover settings validation and fail-closed failures, model roles and
override gating, host/root/command guardrails, depth and spawn allowlists, argv
and env construction, Rex CLI arg building/parsing, mailbox claiming and the
inbox watcher against temporary directories — no live Rex server is needed.
`npm run test:personal` and `npm run test:workbench` cold-load the extension and
check that its tools, command and settings are recorded.
