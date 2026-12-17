# Pi Egregore

A calmer, clearer workspace for [Pi](https://github.com/earendil-works/pi) — built so anyone, from first-time builders to seasoned engineers, can think, plan, and build with an agent without losing the thread.

Egregore frames the conversation around Pi's native editor, **Tasks** keeps a visible checklist of the work, and **Ask** brings you in cleanly when a decision is yours. Every surface uses one heavy border language, starts with plain text icons that work in any stock terminal, and adapts smoothly from wide desktops down to phone-sized terminals (including Rex mobile).

```text
 ┏ Tasks · Build a solar weather station ━━━━━━━━━━━━━━━━━━━━━━━━━ 2/5 ┓
 ┃ ✓ Wire temperature & light sensor mock                              ┃
 ┃ ◉ Log readings into local SQLite timeline                           ┃
 ┃ ○ Draw sparkline chart in terminal frame                            ┃
 ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
 ┏ You · main ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ claude-sonnet-4 ━━━┓
 ┃ Let's add a test for narrow 38-column phone screens next.           ┃
 ┗ Ready · ~/weather-station · 18% ━━━━━━━━━━━━━━━━━━━━━━━━ /egregore ━┛
```

An *egregore* is a thought-form that grows from shared attention and intention. The name describes the working relationship you build with the agent over time.

## Quick start

Requires **Pi 1.3.0+**, **Node.js 22.23.2+** (for native TypeScript execution), npm, and Git.

```sh
git clone https://github.com/rhizomaticMonad/pi-egregore.git
cd pi-egregore
npm ci
```

Try it immediately in a fresh Pi session without changing your global Pi setup:

```sh
npm run dev
```

Or install it into Pi:

```sh
pi install "$PWD"
```

Once inside Pi, type `/egregore` to customize colors, density, icons (plain by default, Nerd Font optional), and preview every change live without saving until you press `s`. See [docs/INSTALL.md](docs/INSTALL.md) for Windows, macOS, Linux, transfer, and removal details.

## What's in the suite

Pi stays the host: it owns sessions, the model and tool loop, and the native editor. The root package loads **Egregore**, **Tasks**, and **Ask** once, and bundles **Frame** and **Contracts** as libraries.

| Part | What it does | Guide |
| --- | --- | --- |
| **Egregore** | Composer frame, chat and tool rails, footer, and `/egregore` live appearance editor | [extensions/pi-egregore](extensions/pi-egregore/README.md) |
| **Tasks** | Named plans of tasks with status, notes, history, the `tasks` tool, and `/tasks` | [extensions/pi-tasks](extensions/pi-tasks/README.md) |
| **Ask** | Blocking questions (`consult`) and posted questions (`/questions`) you can answer when ready | [packages/pi-ask](packages/pi-ask/README.md) |
| **Frame** | Shared terminal drawing primitives: heavy rules, responsive phone/desktop layouts, hint bars, scrolling, and tool rails | [packages/pi-frame](packages/pi-frame/README.md) |
| **Contracts** | Small versioned data protocols (`dock`, `posted`, `attention`, `copy`, `thought`) that let extensions cooperate cleanly | [packages/pi-agent-contracts](packages/pi-agent-contracts/README.md) |

## Optional companion extensions (`personal/`)

Beside the core suite, the checkout includes a second package under `personal/package.json` with focused workflow extensions (`npm run dev` loads both automatically):

| Extension | Command / Trigger | What it does | Source path |
| --- | --- | --- | --- |
| **Plan Ledger** | `/plan`, `plan_*` | Append-only plan files with framed review, inspector, and Tasks handoff | `personal/plan-ledger/README.md` |
| **Diff** | `/diff` | Framed Git diff viewer with hunk staging, commits, branches, and inline review notes | `personal/pi-diff/README.md` |
| **Context** | `/context` | Animated token-usage and compaction meter across session sources | `personal/context/README.md` |
| **Portal** | `/portal` | Multi-agent switcher for Rex sessions and spawned thought terminals, waiting agents first | `personal/portal/README.md` |
| **Rex orchestration** | `rex`, `irc`, `/rex` | Named subagents in Rex tabs with per-host rules and model roles, plus a same-machine agent mailbox | `personal/rex/README.md` |
| **Recall** | `Shift+Escape`, `/recall` | Rewinds the branch and restores the interrupted prompt above your draft | `personal/recall/README.md` |
| **@ Path Nav** | `@` in editor | Scoped directory-by-directory path completion (`@@` for recursive search) | `personal/at-path-navigation/README.md` |
| **Text Me** | `/textme`, `text_me` | Optional remote message bridge for waiting questions and check-ins | `personal/text-me/README.md` |
| **Session ID** | `/sid` | Shows and copies the current session ID | `personal/session-id.ts` |

## How it fits together

Every surface in the suite is one of four kinds, and **Frame** names them so any new extension lands in the right place with the same spacing on desktop and mobile:

- **Input** takes the composer's place at the bottom while you answer, type, or step through something: questions (`consult`), side questions (`/btw`), and `/paths`.
- **Panel** opens over the transcript for browsing: `/egregore`, `/tasks`, `/plan`, `/diff`, `/context`, `/portal`.
- **Dock** shows live status right above the composer: the Tasks or Plan checklist.
- **Transcript** is history: your messages, the agent's replies, and tool calls as rows on one rail.

Every frame draws with one heavy rule (`┏━┓┃`). What needs your attention right now stands out by color and bold labels, never by competing box styles. When a launcher (such as Chronomancer or Rex) spawns one Pi terminal per thought, [`pi-agent-contracts/thought`](packages/pi-agent-contracts/README.md) and [`pi-agent-contracts/attention`](packages/pi-agent-contracts/README.md) let each terminal title itself and report waiting/working status cleanly.

To build your own surface, start with [Building a new surface](packages/pi-frame/README.md#building-a-new-surface).

## What persists

- **Tasks, posted questions, and side questions** live in the Pi session, per branch. Forks and rewinds keep the state of the branch you are on; side questions never enter the model's context.
- **Appearance** lives in `pi-egregore.json` in the Pi agent directory. Composer toggles live in `pi-composer.json`, and Tasks visibility lives in `pi-tasks.json`.

## Find your way

| I want to… | Start here |
| --- | --- |
| Install, update, or remove the suite | [Install guide](docs/INSTALL.md) |
| Try a safe live appearance preview | [Preview walkthrough](docs/TRY-PREVIEW.md) and [Egregore settings](extensions/pi-egregore/FOOTER.md) |
| Work with plans and tasks | [Tasks commands](extensions/pi-tasks/README.md#commands) (and `personal/plan-ledger/README.md` in the checkout) |
| Answer or revise questions | [Ask usage](packages/pi-ask/README.md#best-usage-ask-when-inquiry-is-worth-the-interruption) |
| Look up any setting | [Settings reference](docs/SETTINGS-REVIEW.md) |
| Build your own framed surface | [Building a new surface](packages/pi-frame/README.md#building-a-new-surface) |
| Integrate with Tasks, Ask, or Thought protocols | [Primitive contracts](docs/PRIMITIVES.md) |
| Contribute or add an extension | [Contributing](CONTRIBUTING.md), [The workbench](docs/WORKBENCH.md), and [Design language](docs/DESIGN-LANGUAGE.md) |

The [documentation index](docs/README.md) lists every guide in the repository.

## Develop & Workbench

This checkout is also a **workbench**: [`workbench.json`](workbench.json) records every loaded package, owner, surface, tool, command, settings file, native adapter, preview module, and fallback. [`docs/DESIGN-LANGUAGE.md`](docs/DESIGN-LANGUAGE.md) holds the binding visual and integration laws, and `npm run test:workbench` fails when the record and loaded extensions drift apart.

From the repository root:

```sh
npm ci
npm test
npm run pack:check
```

- Start a fresh Pi process after changing package exports or imported modules, since `/reload` can keep cached modules.
- Run `npm run dev` (or `ops/dev/pi`) to test the working checkout on its own; see [ops/dev](ops/dev/README.md) for live surface previews (`ops/dev/pi -e ops/dev/preview/plan.ts`, `ask.ts`, etc.).
- See [Contributing](CONTRIBUTING.md#test-environment) for host overrides and running a single component's tests. The [evaluation harness](eval/harness/README.md) is for development only and does not ship.
- Maintainer note: optional multi-machine Rex deployment scripts live under [ops/sync](ops/sync/README.md).
