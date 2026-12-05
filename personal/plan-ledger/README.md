# Plan Ledger

A plan mode for pi where the plan is a **durable, append-only document**, the
**planning and implement models are chosen independently**, and every surface is
drawn with the same terminal vocabulary as the rest of pi.

Enter with `/plan <goal>` (or `--plan`). pi goes read-only, writes a plan to
`.pi/plans/<slug>.md` by appending to a ledger, and asks you to approve it.
Approval picks how much context carries into implementation and which model
executes.

```
/plan Replace the in-memory job queue with Postgres. Preserve the public API.
```

## Why a ledger

Most plan modes produce chat text or a file the model rewrites freely. Both lose
the history of *why* the plan looks the way it does. Here the model never
rewrites the document — it appends:

- `write`/`edit` on the plan file are blocked in every mode; the model gets
  `plan_append` instead.
- Progress transitions are appended with **evidence**; `done` without a command
  and its output (or `file:line`) is rejected.
- The `## State` block is **derived by the harness** from the ledger, so status
  cannot be claimed in prose.
- Everything above the last entry stays byte-identical, which keeps the document
  cheap to re-read and safe to hand to a different model.
- Writes are serialized per file and refused if the ledger would shrink, so
  parallel `plan_append` calls cannot drop or tear entries.

## Surfaces

One vocabulary everywhere: `○` not started · `◉` in progress · `✓` done · `!`
blocked · `–` dropped · `◆` plan · `×` error · `?` question. No emoji, no second
glyph set, ` · ` between facts, sentence-case words.

**Status line** (footer): `◆ plan · Auth token refresh · 2/6`, switching to
`◆ review · Auth token refresh · 2/6`. While the plan is still a draft the count
and expected validation issues stay out of the line: `◆ plan · Auth token
refresh · drafting`. Blocked steps append `! S5`; review names blocking issues
in words (`2 issues`). Once the plan is approved and handed to Tasks, the
footer becomes `◆ spec · /plan open`: live progress belongs to the Tasks
checklist, and the footer only points back at the durable spec.

**Live plan frame** — above the editor once the plan has steps, or in a dock host
if one answers `pi-home:dock:v1:probe`. Under Egregore the plan checklist uses
the same first-class checklist frame and Tasks appearance settings as the Tasks
dock; the plan's own frame is the no-host fallback. While the plan is still a
thought the footer is the only surface; there is no empty frame or "no document
yet" placeholder. Blocked steps pin to the top, the rest is a window around the
active step, the remainder collapses to `+ N more · /plan open`.

```
┏ ◆ Plan · Auth token refresh ───────────── 2/6 ✓ ┓
┃ ! S5  Needs the staging API key                 ┃
┃ ◉ S3  Wire the dock contract        dock.ts     ┃
┃ ○ S4  Renderer tests               test/*.ts    ┃
┃ + 3 more · /plan open                           ┃
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
```

**Approval panel** — one screen instead of a chain of dialogs. The plan body is
on screen, and handoff and model are fields inside it.

```
┏ Approve plan · Auth token refresh ━━━━━━━ 2/6 ✓ ┓
┃ Goal                                            ┃
┃ Rotate refresh tokens behind a frozen clock so  ┃
┃ sessions survive a provider outage.             ┃
┃ Done when                                       ┃
┃ ○ node --test test/auth.test.ts → 0 fail        ┃
┃ Steps                                           ┃
┃ › ◉ S3  Wire the dock contract        dock.ts   ┃
┃   ○ S4  Renderer tests               test/*.ts  ┃
┃   ! S5  Needs the staging API key               ┃
┃ Handoff   here · keeps this transcript          ┃
┃ Model     planned opus → runs gpt-6.2-sol       ┃
┃ Notes     None yet · A to add one               ┃
┗ ↵ approve · H handoff · M model · A note · E edit ┛
```

Keys: `↑↓`/`j k` step · `Tab` section · `PgUp/PgDn` scroll · `↵` approve ·
`H` cycle handoff · `M` model · `A` note on the selected step · `E` edit the
Markdown · `R` refine · `X` abandon · `?` help · `esc` cancel. Approve is
disabled while a blocking issue exists and the issue stays on screen.

Review notes are appended to the ledger as `N … review-note` entries with the
step id in `refs`, and are listed under `## Review notes` in the execution
prompt, so the implementer sees the critique.

**Approval and the live checklist** — approving a plan writes a `P … approved`
entry and hands live status to Tasks. The execution prompt contains a ready
`tasks` `create` payload derived from the steps (`verify` becomes `doneWhen`),
and asks the implementer to record the Tasks plan id in the ledger. Tasks owns
the live checklist, blockers, notes, evidence, branch state and question
attention. The plan document remains the durable spec and decision log;
`plan_step` is not active after approval. A fresh handoff creates a new Tasks
checklist from the inlined plan, so the checklist does not disappear with the
old session.

**Inspector** (`/plan open`, and `/plan status` in a terminal) — the whole plan
with per-step detail, evidence, and the ledger entries that mention the step.

```
┏ Plan · Auth token refresh ━━━━━━━━━━━━━ 2/6 ✓ ┓
┃ › ✓ S1 Add clock injection │ ✓ S1 · Add clock… ┃
┃   ◉ S2 Cover Retry-After   │ Status   Done     ┃
┃   ! S3 Staging API key     │ Files    src/auth ┃
┃                            │ Verify   node …   ┃
┃                            │ Evidence 9 passed ┃
┗ ↑↓ step · / search · Tab pane · ↵ history ━━━━━┛
```

`/` searches id, title, and files; `Tab` switches panes; `↵` expands a step's
history.

**Transcript** — plan tools render as one row on the shared suite rail
(`✓ Finding F12 · guard.ts:196`, `◉ Started S3`, `◆ Plan proposed · 6 steps`,
`◆ Read plan · steps`), expandable in place. The name column is the same eight
cells every Tasks and Ask row uses, so targets line up across tools. Questions use Ask's own `consult` row, not a second plan tool. The
execution prompt renders as a collapsed card (`e` expands the plan), and each
mode transition is one dim durable row. Routine appends update the session
state without a transcript row; only phase, identity and recovery transitions
draw a `◆ plan` row.

## Document shape

```markdown
# Postgres job queue

<!-- plan:meta
slug: postgres-job-queue
status: draft              # draft | approved | executing | done | abandoned
plan-model: anthropic/claude-opus-4-5:high
implement-model: openai/gpt-6.2-sol:medium
created: 2025-11-30T13:10:00.000Z
approved: -
-->

## Goal
## Done when
## Steps            (| # | Step | Files | Verify |)

<!-- plan:state:begin (derived — do not hand-edit) -->
## State
S1 ✓ · S2 ◉ · 1/2 verified · now: S2
<!-- plan:state:end -->

## Ledger
### F1 · 2025-11-30T13:12Z · plan · finding
### D1 · … · decision
### T4 · … · implement · done · S2
**Evidence:** `node --test test/queue.test.js` → 9 passed
```

Entry kinds: `F` finding, `D` decision, `R` risk, `Q` question, `A` assumption,
`N` note, `T` step transition, `P` proposal/approval, `U` user edit.

Progress excludes superseded steps, so a plan can reach `N/N` after a step is
dropped. `plan_step` advances `status`: the first transition moves `approved` to
`executing`, and the last non-superseded `done` moves it to `done`.

## Commands and flags

| Command | What it does |
|---|---|
| `/plan <goal>` | Start a new plan and enter read-only mode |
| `/plan` | Toggle plan mode on/off (or pause) |
| `/plan open` | Full-screen inspector: steps, evidence, history, search |
| `/plan status` | The one-line status; opens the inspector in a terminal |
| `/plan review` | Approval panel (handoff + model + notes in one screen) |
| `/plan list` | Pick a plan from `.pi/plans` and adopt it |
| `/plan adopt <slug\|path>` | Adopt an existing ledger (survives machine changes) |
| `/plan model [spec]` | Set the plan model for this session |
| `/plan refine <notes>` | Append notes and send the planner back to work |
| `/plan off` | Leave plan mode |

Flags: `--plan`, `--plan-model <provider/model[:thinking]>`,
`--implement-model <…>`, `--plan-approve` (headless approval for CI).
Shortcut: `Ctrl+Alt+P` (`Shift+Tab` is the cross-tool convention, but pi binds it
to `app.thinking.cycle`).

## Asking about taste and direction

Plan mode is where taste gets set, so asking is expected work, not an
interruption. The prompt tells the planner to ask **early** — about scope edges,
naming, output shape, risk posture, what "done" means here, what to leave out —
and never about anything a read, a grep, or `--help` already answers. Questions
go through Ask's `consult` tool, with the same options, recommendation, tradeoff,
skip and note behavior as every other question in Pi. The harness records each
question and answer as `Q`/`A` ledger entries with refs, so the open-question
check and the inspector stay complete. A skipped question stays open and becomes
an assumption entry; a skip is not consent for a choice that is expensive to
undo.

## Model roles

```jsonc
// ~/.pi/agent/settings.json (global) or .pi/settings.json (project)
{
  "planMode": {
    "planModel": "anthropic/claude-opus-4-5:high",
    "implementModel": "openai/gpt-6.2-sol:medium",
    "dir": ".pi/plans",
    "strictTools": false
  }
}
```

Plan mode switches to `planModel` on entry and restores the pre-plan model **and
thinking level** on exit. `/plan model` is session-scoped: it never writes
settings, because pi has no extension-facing settings writer — an earlier version
pretended to save and printed a `(saved)` suffix that could never appear. Edit
the file above for a durable default.

Precedence: `--plan-model` flag → session state → merged `planMode` settings
(project settings override global).

## Approval handoffs

| Choice | Context | When |
|---|---|---|
| here | Same session, full transcript, plan inlined | Nuance from the discussion matters |
| compact | Transcript compacted, plan inlined | Discussion was noisy but not useless |
| fresh | New session, plan inlined; starts on the implement model | Plan is self-contained |
| Edit / Refine / Abandon | — | Plan needs work, or should not proceed |

The fresh handoff needs a command context, so it appears in `/plan review` (not
in the end-of-turn quick review).

## Tools (active only in plan mode, or after approval)

| Tool | Purpose |
|---|---|
| `plan_append(kind, body, refs?)` | Append a finding/decision/risk/note/assumption; questions are recorded by `consult` |
| `plan_read(section?)` | Read the document without a file read |
| `plan_step(id, status, evidence?)` | Shaping/legacy transitions: `start` / `done` (evidence required) / `blocked` / `superseded` / `reset`; not active after approval |
| `plan_propose({title, goal, doneWhen, steps})` | Fill the body and open review; validation blocks open questions, missing verify, `unverified` markers |

Questions are not a plan tool: use Ask's `consult` (read-only safe in plan mode).
The harness appends the question, its options and recommendation, and the answer
to the ledger, so `plan_propose` still sees an unanswered question as open and
the durable spec keeps the reasoning. Posted `question_queue` questions belong
to execution; plan mode blocks them, and Tasks mutations are read-only until
approval so the agent cannot create two competing checklists.

## The fence

In **plan mode**, `write`/`edit` are blocked and `bash` is lexed: the command is
split into segments and words with quote provenance, wrapper commands (`env`,
`command`, `nice`, `timeout`) are resolved, and each segment's real command must
be on a read-only allowlist. Redirects, command substitution, in-place edits,
package managers, git mutations, and inline code evaluation are denied — but a
*path* named `code` or an *argument* named `rm` no longer looks like a command.

Writes to the plan document are blocked in **every** mode.

This is a heuristic fence, not a sandbox — a determined command can slip the
allowlist. `planMode.strictTools: true` narrows the tool surface to a known
read-only set. The OS-level sandbox is the real boundary.

## Vendored Frame

`frame.ts` and `text.ts` carry a vendored subset of pi-egregore's Frame
primitives (MIT; source path in the file header). They are copied rather than
imported so the personal package draws with its own copy instead of depending on
the suite's workspace package and its bundled versions. `text.ts` also removes
the extension's only runtime dependency on pi-tui for measurement, which keeps
the renderers testable without pi's alias map.

## Tests

Plan Ledger ships inside the checkout's `personal/` package and runs in the
suite's Node pipeline:

```sh
npm run test:ledger
```

`test/run.mjs` runs the 146 unit tests through jiti, the loader Pi itself uses;
`test/smoke.mjs` loads the real extension with pi's alias map and drives session
start → `/plan` → guard → append → ask → propose → approve (through the panel) →
step transitions → resume → fresh-session handoff → slug rename → nudge cap →
live widget. The runner and fixtures use `tmpdir()`, `process.execPath` and
`node:path`, so they run on Windows, macOS and Linux.

Every renderer is tested at 120/80/40/20 columns and asserted to fit: panel,
inspector, plan frame, dialogs, execution card. `test/smoke.mjs` loads the real
extension through jiti with pi's alias map and drives session start → `/plan` →
guard → append → ask → propose → approve (through the panel) → step transitions
→ resume → fresh-session handoff → slug rename → nudge cap → live widget.

## Compaction and recovery

`AgentSession.compact()` **aborts the current run and clears queued messages**
before summarizing, so a handoff cannot be queued ahead of it. The compact
handoff therefore delivers the execution prompt from `onComplete` (and from
`onError`, so a failed compaction still executes rather than stranding an
approved plan).

If a session is resumed with an **approved plan that has no `T … start/done/blocked`
entry**, execution is assumed lost and `session_start` asks whether to resume
(inlining the plan again). Non-interactive sessions get a warning to run
`/plan execute`.

If the ledger shrank since approval — entries can only be appended, so this means
an outside edit — a `R … drift` entry is recorded and you are told to re-review.

## Known gaps

- No per-task classifier that decides *whether* to plan (that needs a judge model).
- No separate plan-critic role.
- The frame shimmer only runs when a renderer supplies hex colors; token-only
  themes get static frames.
- Dock hosting is opportunistic: a host must answer `pi-home:dock:v1:probe`.
  Otherwise the widget path is used, which is the common case.
