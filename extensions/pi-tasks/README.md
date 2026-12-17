# Tasks

A visible checklist for substantial work. The agent keeps named plans of tasks in the session; you see the current plan above the input and can browse earlier ones with `/tasks`.

```
┏ Photos for Mom ━━━━━━━━━━━━━━━━━━━ 1 waiting on you · 1 of 4 done ┓
┃ ? Which cover photo?                                              ┃
┃ ✓ Gather the photos                                               ┃
┃ ◉ Print 4×6 copies                                                ┃
┃ ! Order the album · waiting for the shop to reopen                ┃
┃ ○ Mail it                                                         ┃
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ Alt+A answer ━┛
```

## The dock

- **Rows follow the plan's order** around the work in progress: the task just finished, the active task, what comes next, then any earlier tasks not yet started. Tasks that don't fit become `+ N more`.
- **Height is fixed, not chat-sized.** The checklist keeps one modest height on every terminal — title rail, up to eight task rows, hint rail — so the tasks you have stay visible while the transcript keeps the rest of the screen. A narrow or short pane no longer folds it to a summary line; only a pane too short for the editor shrinks it further. `+ N more` names what did not fit, and `/tasks` still lists every task.
- **Glyphs:** `✓` done, `◉` in progress (with `· paused` when the agent isn't running), `!` blocked with its reason, `○` not started (with `· after …` when it waits on another task), `–` dropped.
- **Phases:** when a plan defines more than one phase, each phase with open work keeps a header in plan order. A phase with more than one task shows its progress (`Research · 2/3`); a one-task phase needs only its name. A finished phase leaves the dock with its tasks: the summary counts it and `/tasks` still browses it.
- **Session name:** creating, switching, or renaming a plan sets the session name to that plan's title. There is no naming prompt at startup. `/name` still sets a name by hand, and a hand-set name is never overwritten.
- **Questions** the agent posted for you lead the dock as `?` rows. Click one, or press `Alt+A`, to answer every waiting question in one sheet; `/questions` and the `/tasks` panel open it too. A long question publishes its whole text so the shared wrap rule can break it across rows (only a question taller than the whole dock is marked as cut), never a silent 120-character slice. Once you answer, the row goes away.
- **When every task is done or dropped,** the dock shows `✓ Plan finished` for about four seconds and then gets out of the way. The plan stays in `/tasks history`.
- Use `/tasks hide` to hide it while keeping the plan.

## In the transcript

Each Tasks call is one row on the shared tool rail. The verb is the change, and plan progress sits on the right:

```
┃ ◆ Plan     Photos for Mom · 4 tasks          0/4
┃ ✓ Done     Gather the photos                 1/4
┃ ◉ Started  Print 4×6 copies                  1/4
┃ ! Blocked  Order the album                   1/4
┃   waiting for the shop to reopen
```

A long plan or task title wraps under its target column on a narrow terminal instead of ending in an ellipsis, and a blocked reason wraps beneath it. Click a row, or press Pi's expand key, to see the full checklist with notes and evidence. A refused call reads `× Tasks … failed` with its reason beneath; expanding it shows the whole report — what was wrong, and the arguments Pi or the tool actually received.

## Commands

| Command | What it does |
| --- | --- |
| `/tasks` | Open the panel for the current plan |
| `/tasks new <name>` | Start a named plan (older plans are kept) |
| `/tasks add <task>` | Add a task to the current plan |
| `/tasks history` | Browse earlier plans |

Everything else lives in the panel's keys (press `?` there): switch to a plan (`S`), rename (`T`), archive (`X`), restore (`R`), clear (`C`), turn Tasks off (`O`). For keyboards and scripts, `/tasks` tab-completes all subcommands (`new`, `add`, `history`, `use`, `archive`, `restore`, `rename`, `clear`, `hide`, `unhide`, `on`, `off`).

### Inspect history without changing current work

`/tasks history` lists plans as Current, Open, Finished and Archived; `/` filters by title. Opening a plan from the list shows its tasks without making it current or starting anything. Escape steps back.

## Panel keys

- **Up/Down** (or mouse wheel / left-click) choose a row; **Enter** opens a task's details or answers the selected question.
- **E** edit a task, **A** add, **N** new plan, **F** show finished and dropped work.
- **H** plan library, **S** make a plan current, **R** restore an archived plan.
- **T** rename, **X** archive, **C** clear (asks first), **O** turn Tasks off.
- **?** help, **Escape** back, **Ctrl+C** close.

## For the agent

The `tasks` tool takes one operation:

- `create` with a goal-level `title` and optional `items` starts a plan and makes it current. Use `phase` on items for stages when the plan has more than one.
- `add` appends `items`, or one task when you pass just a `title`.
- `update` names one task with `id` and passes its change **flat**: `status` (`pending`, `active`, `blocked` with a `reason`, `done` with a `note`, or `cancelled`), `title`, `phase`, `doneWhen`, `dependsOn`, `note`, `evidence`. The same fields also work grouped in `changes`, and `changes` also accepts a bare status name or that object as JSON text, so a call written either way applies. A call whose change is empty or names a field that does not exist is refused rather than reported as an update.
- `list` and `plans` read; `select`, `rename` and `archive` manage plans.
- A refusal names the open tasks (`Unknown task t9. Open: t1 Read the brief, t2 Verify`) so the next call needs no extra read.

One task is active at a time. Only you can reopen a task you closed, restore an archive or regenerate a plan you cleared. Questions for later go through Ask's `question_queue` with `planId` and `taskIds`; their answers arrive as messages, and the agent updates the tasks itself.

## Storage

Plans live in the session as custom entries, per branch, so forks and rewinds keep the state of the branch you're on. Older plan records (`pi-tasks:plan-v1`, earlier library versions, blocker-owner fields) are still read. `~/.pi/agent/pi-tasks.json` stores only whether Tasks is on and whether the dock is hidden.

Limits: 100 plans, 100 tasks per plan, and bounded snapshot sizes. Hitting one is an explicit error; nothing is evicted silently.

## Without Egregore

Tasks works on its own with a native dock above the input and the same `/tasks` panel. Egregore, when loaded, draws the dock instead; neither replaces the other's state.

## Tests

```sh
npm run test:tasks && npm run test:egregore
```
