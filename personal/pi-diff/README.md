# Pi Diff

`/diff` is the repository workbench: one read model of the git work tree on the
left, a proof sheet on the right, a live activity ledger, and the daily git
operations — review what the agent changed, ask about an exact line, stage a
hunk, commit, stash, or step back a turn.

## What it owns

- **The repository read model.** `repo.ts` runs `git` with argv arrays and an
  abort signal, parses one snapshot (branch, ahead/behind, changes, local
  branches, recent commits, stashes) and lazily reads the selected item's real
  blob pair. The surface never parses a patch to find lines.
- **The review stream.** A line cursor, a one-cell proof margin, hunk headers,
  inline marginalia, content-keyed review marks and a coverage rail. Notes can
  anchor to a file, a hunk, or one exact `path:line`; the send sheet carries the
  person's question plus every attached note into one message to the live agent.
- **The activity ledger.** One bottom drawer records agent edits, git commands
  and their results, review marks, notes, sends and checkpoints. `@` toggles it;
  collapsed, the footer always carries the last action. It is a projection, not
  a second state store: git owns undo, Pi owns the conversation.
- **The git operations.** `ops.ts` runs one argv-only command per action: file
  and hunk stage/unstage, commit/amend, stash create/apply/pop/drop, discard,
  branch checkout/create/delete and a soft undo of the last commit. Every
  command and result goes to the ledger; destructive actions ask first.
- **Session baselines.** The first `tool_call` for `edit` or `write` on a path
  snapshots the on-disk content before execution (`null` when the file did not
  exist) and appends it as a `pi-diff-file` custom session entry, so the
  session fallback survives `/reload` and resume.

It does not own the diff computation or the diff's colours. Those come from Pi:
`generateDiffString` produces the rows and `generateUnifiedPatch` the patch, and
the lines use Pi's `toolDiffAdded`, `toolDiffRemoved` and `toolDiffContext`
foreground roles. Changed words are emphasised with reverse video, paired k-th
removed with k-th added inside a change run only when the counts match.

Per-turn workspace snapshots and the `/tree` / `/fork` restore prompt are a
separate owner, **Checkpoints** (`personal/checkpoints`). `/diff` only reads its
sidecar to show checkpoint rows in the ledger; it does not implement undo.

## Sources and what they show

| Pane | Selection | Diff shown |
| --- | --- | --- |
| Changes | a status entry | `HEAD` → the file on disk; untracked is `null` → disk |
| Branches | a local branch | that branch's tip commit files, and its log fills Commits |
| Commits | a recent commit | parent → commit, for every changed file |
| Stash | a stash entry | `stash^1` → the stash tree |

Changes is the working-tree review: staged and unstaged edits both appear as
they will land in a commit, and the two status letters still say which side
carries them (` M`, `M `, `MM`, `??`, ` D`). A change row carries its own
`+n −n` at the right edge once the background index has read that file — added
green, removed red, and a side with nothing on it dim — so "how much" answers
before a file is opened. A commit or stash with more than one file is one scroll
stream with a `◆ path +n −n` header per file.

When the working directory is not a git work tree, `/diff` falls back to this
session's edit baselines and draws only Changes and the review stream.

## Review

- The cursor is a real row in the proof sheet; `↑`/`↓` move it, `[`/`]` jump
  hunks, the wheel and a click move it too. The viewport follows the cursor.
- `m` marks the current hunk reviewed; `M` marks the whole view; `U` clears it.
  A mark is keyed by the hunk's bytes, so an edit from the agent resets that
  hunk automatically and the coverage stays honest.
- The diff frame carries `+a −d`, a ten-cell rail and `reviewed/total` hunks;
  the header carries the repo-wide hunks and lines when the background index
  has caught up. `✓ Reviewed` replaces the rail when the view is complete.
- `c` notes the exact line under the cursor (or the hunk/file); notes appear
  inline as marginalia. `d` removes the note at the anchor. `s` opens the send
  sheet: your question first, the anchored line, then every note as one message.

## Activity ledger

```text
14:02  agent  edit   src/foo.ts
14:05  you    mark   src/foo.ts · hunk 2     reviewed
14:06  git    stage  src/foo.ts:18 hunk      git apply --cached …
14:07  you    send   2 notes                 Why is this here?
14:08  checkpoint     before turn
```

`@` opens the drawer, `↑`/`↓` move through actions, `@` or `Esc` closes it.
The footer keeps the newest action visible while the drawer is closed. The
ledger is bounded at 400 rows and is never persisted.

## Keys

| Key | Action |
| --- | --- |
| `↑`/`↓`, `j`/`k` | Move in the focused list or the review cursor |
| `Tab` / `Shift-Tab` | Cycle panes |
| `1`–`4`, `0` | Changes, Branches, Commits, Stash, diff |
| `Enter` | Focus the stream; apply the selected stash |
| `Space` | Stage/unstage the file (Changes), the hunk (diff), checkout the branch |
| `C` / `A` | Commit / amend staged changes |
| `S` | Stash the working tree |
| `x` | Discard the selected change (asks first) |
| `n` | Create a branch |
| `p` | Pop the selected stash |
| `z` | Soft-undo the last commit (asks first) |
| `d` | Delete the note at the anchor, branch, or stash (context) |
| `r` | Re-read the repository |
| `/` | Filter changes |
| `[` / `]` | Previous / next hunk |
| `m` / `M` / `U` | Mark hunk / mark view / clear marks |
| `c` | Note at the cursor; `s` send; `@` activity |
| `Esc` | Clear the filter, leave the diff, then close |
| `q` | Close |

The mouse scrolls the pane under the pointer; a click focuses that pane and
selects the row, file or line under it. Fullscreen is where Pi routes pointer
events; every action above also has a keyboard path in regular mode.

## Craft

The surface is a proof sheet: one heavy frame on the focused pane, hairlines on
the rest, a one-cell margin for the cursor and the reviewed ink, bold titles,
dim labels, right-aligned numbers and sentence-case words from the shared
vocabulary. Long lines wrap under the text column; every rendered row closes
its SGR state before the frame pads it, so a wrapped reverse-video emphasis
cannot paint the rest of the row. The left column drops panes before clipping
(four, then Changes + Commits, then Changes alone); below 50 columns the proof
sheet takes the whole width and keeps the keyboard path.

## Fallback

Outside a TUI, `/diff` notifies that it requires interactive mode. In a
directory that is not a work tree, it shows this session's edit baselines. With
neither repository changes nor tracked edits, it notifies and does not open. A
git read that fails keeps the previous view and reports the failure in the diff
pane. Git operations are absent outside a work tree and say so. The frame falls
back when `pi-embeddable-frame` is unavailable.

## Files

| File | Owns |
| --- | --- |
| `index.ts` | Command, session baselines, tool-call activity, the data adapter |
| `repo.ts` | Git reads, porcelain parsing and the blob pairs |
| `ops.ts` | Git mutations and their command lines |
| `diff.ts` | Adapter over Pi's diff presentation and the note hunk model |
| `review.ts` | Content-keyed hunk marks, coverage totals and the rail |
| `ledger.ts` | The bounded activity record |
| `emphasis.ts` | Word spans and reverse-video emphasis |
| `viewer.ts` | Workbench layout, input, pointer routing, notes and send |
| `feedback.ts` | Review-feedback markdown |
| `frame.ts` | Frame loader and fallback |

Tests: `npm run test:personal` includes `personal/pi-diff/*.test.ts`.
Preview: `ops/dev/pi -e ops/dev/preview/diff.ts` (or `/diff-preview`) mounts the
workbench with a synthetic repository and fake git operations; it reads nothing
it reports and changes nothing on disk.
