# Recall

`Shift+Escape` recalls your last message. During a run it interrupts it first.
The branch goes back to just before the message that started the run — the same
move as `/tree` on that message with **No summary** — and the prompt returns to
the Composer, above whatever you typed while the agent was working. Edit it,
resend it, or leave it there. Resending leaves one copy of the prompt, not two.

With no run going there is nothing to stop, so the same key takes back the last
message on the branch: a run that has already finished, or one you rewound to.
The branch returns to just before that message and its words land in the
Composer the same way, above the draft. Nothing is interrupted. A session where
you have not sent a message yet leaves the key to the terminal, since there is
nothing of yours to take back.

Plain `Escape` stays Pi's own interrupt, exactly as without this package: the
run stops through Pi's handler, queued messages still come back, the draft and
the branch are untouched, and no prompt is restored. That aborted turn is
parked, so `/recall` typed by hand still puts its prompt back. Recall listens to
raw terminal input before the editor, so `Shift+Escape` also reaches a run while
pi-vim is in insert mode, where plain `Escape` only leaves insert mode. The two
keys are distinct only on terminals that report the modifier (Kitty keyboard
protocol or xterm `modifyOtherKeys`); a terminal that sends a plain Escape for
`Shift+Escape` gives it Escape's normal stop, and `/recall` is the way back.

```text
  ✻ working …  (Esc to interrupt)
  ┏━ Composer ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
  ┃ explain why the cache invalidation misses the second key  ┃
  ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
```

Recall never handles plain `Escape`: the abort happens first, and the settled
event only recalls when the raw `Shift+Escape` sequence asked for it. Plain
Escape therefore still reaches Egregore's double-`Escape` (`/paths`), Pi's
`doubleEscapeAction` and pi-vim's insert-to-normal `Escape` unchanged. A steer
sent mid-run is left to Pi's own queue restoration; the run's starting prompt is
the one that comes back.

The words land the moment the branch moves — the same instant `/tree` takes.
A one-row ghost then compresses inside the Composer's input row and drops away
as the echo of that arrival; nothing waits on it. The band is a non-capturing
overlay, so input and pi-vim stay live. It is skipped when the Composer's saved
`motion` is `off`, the terminal is too small, the draft is taller than four
lines, or no overlay can open — the prompt is in the Composer either way.

The abandoned attempt stays in the session file as the branch you rewound from
— `/paths` still lists it — but it leaves the active context and the screen, so
the turn you interrupt is the turn you undo. That is also what an idle recall
costs: the finished answer to that message leaves the branch, and `/paths` is
still how you get back to it. If the prompt was an image-only message there is
no text to restore, and Recall stays quiet. A prompt that another extension
transformed is restored as the text you typed, before that transformation — also
when the run that sent it has finished. When a host cannot navigate (a non-TUI
session, a refused or cancelled traversal) Recall only restores the text, as it
always did.

Pi gives tree navigation to command handlers only, so a `Shift+Escape` settle
hands its turn to `/recall`, this package's own command — and an idle recall
asks for the same command with the branch's last message in hand. `/recall`
typed by hand recalls any turn still waiting — including one a plain `Escape`
stopped — and otherwise says there is nothing to put back.

## Tests

```sh
npm run test:recall
```

`npm run test:personal` cold-loads the package through Pi's extension loader.
