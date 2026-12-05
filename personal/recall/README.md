# Recall

One press of `Escape` interrupts a run. Recall takes the branch back to just
before the message that started it — the same move as `/tree` on that message
with **No summary** — and puts the prompt back into the Composer, above whatever
you typed while the agent was working. Edit it, resend it, or leave it there.
Resending leaves one copy of the prompt, not two.

`Shift+Escape` is the plain stop. It aborts through Pi's own handler — queued
messages still come back — and leaves the Composer draft alone. It listens to
raw terminal input before the editor, so it also stops a run while pi-vim is in
insert mode, where plain `Escape` only leaves insert mode. The two keys are
distinct only on terminals that report the modifier (Kitty keyboard protocol or
xterm `modifyOtherKeys`); a terminal that sends a plain Escape for `Shift+Escape`
gives it Escape's recall behavior.

```text
  ✻ working …  (Esc to interrupt)
  ┏━ Composer ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
  ┃ explain why the cache invalidation misses the second key  ┃
  ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
```

Recall never handles plain `Escape`: the abort happens first, then it reacts to
`agent_settled`. It only watches the raw `Shift+Escape` sequence for the plain
stop, so Egregore's double-`Escape` (`/paths`), Pi's `doubleEscapeAction` and
pi-vim's insert-to-normal `Escape` behave as before. A steer sent mid-run is
left to Pi's own queue restoration; the run's starting prompt is the one that
comes back.

The prompt does not appear all at once. A one-row ghost compresses inside the
Composer's input row and drops away, then the exact text lands. The band is a
non-capturing overlay, so input and pi-vim stay live. It is skipped when the
Composer's saved `motion` is `off`, the terminal is too small, or the draft is
taller than four lines; the restore is then instant.

The abandoned attempt stays in the session file as the branch you rewound from
— `/paths` still lists it — but it leaves the active context and the screen, so
the turn you interrupt is the turn you undo. If the prompt was an image-only
message there is no text to restore, and Recall stays quiet. A prompt that
another extension transformed is restored as the text you typed, before that
transformation. When a host cannot navigate (a non-TUI session, a refused or
cancelled traversal) Recall only restores the text, as it always did.

Pi gives tree navigation to command handlers only, so the settled abort hands
the turn to `/recall`, this package's own command. `/recall` typed by hand
recalls a turn that is still waiting and otherwise says there is nothing to put
back.

## Tests

```sh
npm run test:recall
```

`npm run test:personal` cold-loads the package through Pi's extension loader.
