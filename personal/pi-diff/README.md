# Pi Diff

`/diff` reviews the file changes this Pi session made. It is a `panel` surface
(`diff.viewer`) owned by the personal `pi-diff` component; it starts no model
turn and records no preference.

## What it owns

- **Baselines.** The first `tool_call` for `edit` or `write` on a path snapshots
  the on-disk content before execution (`null` when the file did not exist) and
  appends it as a `pi-diff-file` custom session entry, so tracking survives
  `/reload` and resume.
- **The review overlay.** File sidebar, framed diff pane, inline notes, and the
  feedback composer.

It does not own the diff computation or the diff's colours. Those come from Pi:
`generateDiffString` produces the rows and `generateUnifiedPatch` the patch, and
the lines use Pi's `toolDiffAdded`, `toolDiffRemoved` and `toolDiffContext`
foreground roles. A `/diff` pane and an edit tool row therefore share one
grammar: one right-aligned line number, `+`/`-`/space prefixes, four context
lines and `...` between distant changes. Changed words are emphasised with
reverse video, paired k-th removed with k-th added inside a change run only
when the counts match; a lopsided rewrite gets no invented pairing.

The diff shown is always **baseline → current disk content**, computed when the
overlay opens. Sequential edits, manual tweaks and reverts therefore read as the
file is now, not as a replay of tool calls. A trailing-newline-only change is a
change: the bytes differ.

Long lines wrap under the text column rather than being cut at the frame edge.
Every rendered row closes its SGR state before the frame pads it, so a wrapped
reverse-video emphasis span cannot paint the rest of the row or the frame's
padding as a white band on a narrow terminal.

## Keys

| Key | Action |
| --- | --- |
| `↑`/`↓`, `j`/`k` | Move in the file list, or scroll the diff when it is focused |
| `Tab` | Switch between the file list and the diff |
| `Esc` | Clear the filter, then close |
| `/` | Filter files |
| `[` / `]` | Previous / next hunk |
| `c` | Note on the focused hunk (or the file when the diff is not focused) |
| `d` | Delete the note at the anchor |
| `s` | Compose feedback for the agent; `Enter` sends |

Notes anchor to a hunk, or to the whole file when no hunk is focused. Feedback
quotes the changed lines and uses the hunk's real unified header, with new-file
line numbers.

## Fallback

Outside a TUI, `/diff` notifies that it requires interactive mode. With no
tracked changes it notifies and does not open. The frame falls back when
`pi-embeddable-frame` is unavailable.

## Files

| File | Owns |
| --- | --- |
| `index.ts` | Command, session baselines, tool-call tracking |
| `diff.ts` | Adapter over Pi's diff presentation and the note hunk model |
| `emphasis.ts` | Word spans and reverse-video emphasis |
| `viewer.ts` | Overlay, layout, input, note and feedback composition |
| `feedback.ts` | Review-feedback markdown |
| `frame.ts` | Frame loader and fallback |

Tests: `npm run test:personal` includes `personal/pi-diff/*.test.ts`.
Preview: `ops/dev/pi -e ops/dev/preview/diff.ts` (or `/diff-preview`).
