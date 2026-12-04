# Portal

`/portal` is a waiting-first roster of the Pi agents in the current Rex session.
It is a personal-package extension, not part of the Egregore suite: it needs the
Rex CLI and Rex's `REX_SESSION` environment variable, and it no-ops elsewhere.

```text
┏━ Portal ━━━━━━━━━━━━━━━━━━ pc rune ━━━━━━━━━━━━━━━ 2 waiting ┓
┃                                                             ┃
┃  Waiting for you                                            ┃
┃  › !  api-migration      permission · Allow `npm test`?  8m ┃
┃    !  fix-login-redirect question · Which database?      2m ┃
┃                                                             ┃
┃  Working  2                                                 ┃
┃    ◉  docs-pass          tab 3 · here                  4m  ┃
┃    ◉  portal-design      tab 2                        12s  ┃
┃                                                             ┃
┃  Finished  1                                                ┃
┃    ✓  release-notes      tab 4                         6m  ┃
┃                                                             ┃
┃  Idle  1                                                    ┃
┃    ·  spike-cache        tab 2                        12m  ┃
┃                                                             ┃
┗━ ↑↓ move · ↵ portal · esc close · r refresh ━━━━━━━━━━━━━━━┛
```

The top section comes from Rex's OSC 7501 program status: Pi already reports
`blocked` with the dialog title, so a blocked row says what it is waiting for.
Working, finished and idle panes follow. If Pi is not reporting, the surface
lists the panes under **Not reporting** and says `status unavailable` rather
than claiming nothing is waiting. A pane running Pi but without a status is
still found through its foreground process.

Keys: `↑`/`↓` or `j`/`k` move, PageUp/PageDown and Home/End move farther,
`Enter` focuses the selected block, `r` refreshes, `Escape` closes. Selecting
the current block closes with "You're already here" and makes no Rex call.
Focus keeps the surface open until Rex confirms; a stale block stays on screen
with an inline reason and a refreshed list.

The command reads Rex live and stores nothing. It only lists the current
session; cross-session jumps and live status updates are later surfaces. It
does not read pane output, aggregate Ask/Tasks questions, write preferences, or
run a timer.

## Tests

```sh
npm run test:portal
```

The tests inject a Rex runner; no live server is needed. `npm run test:personal`
cold-loads the package and its declared commands through Pi's extension loader.
