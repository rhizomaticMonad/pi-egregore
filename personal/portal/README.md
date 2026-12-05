# Portal

`/portal` is a waiting-first roster of the Pi agents in the current Rex session.
It is a personal-package extension, not part of the Egregore suite: it needs the
Rex CLI and Rex's `REX_SESSION` environment variable, and it no-ops elsewhere.

```text
┏━ Portal ━━━━━━━━━━━━━━━ pc rune ━━━━━━━━━━━━ 1 waiting · 1 unread ┓
┃                                                                  ┃
┃  Waiting for you                                                 ┃
┃  › !  api-migration      permission · Allow `npm test`?      8m  ┃
┃                                                                  ┃
┃  Unread  1                                                       ┃
┃    ●  release-notes      unread · tab 4                      6m  ┃
┃                                                                  ┃
┃  Working  1                                                      ┃
┃    ◉  docs-pass          working · tab 3 · here             4m   ┃
┃                                                                  ┃
┃  Read · still open  1                                            ┃
┃    ✓  fix-login-redirect read · tab 2                       12m  ┃
┃                                                                  ┃
┃  Idle  1                                                         ┃
┃    ·  spike-cache        idle · tab 2                       12m  ┃
┃                                                                  ┃
┗━ ↑↓ move · ↵ portal · esc close · r refresh ━━━━━━━━━━━━━━━━━━━━┛
```

The states come from Rex's OSC 7501 program status: Pi reports `working`,
`blocked` with the dialog title and kind, then `done`, `error` or `idle`.
A blocked row says what it is waiting for; working, idle and panes that are not
reporting follow. If Pi is not reporting, the surface lists the panes under
**Not reporting** and says `status unavailable` rather than claiming nothing is
waiting. A pane running Pi but without a status is still found through its
foreground process.

OSC 7501 has no read state. `/portal` therefore keeps a small **visit book**,
one file per Rex session and block under `portal-visits/` in the Pi agent
directory. A visit records the exact status (`updated_at`) that was seen and
happens when:

- you focus a pane from `/portal`, or
- you open `/portal` while a finished pane is the current one.

A finished report newer than its visit is **unread**. An equal or older one is
**read · still open**: it stays in the roster until the pane closes or reports
again. A failed report is unread until seen too. Working and blocked panes are
never marked read; a blocked pane remains **Waiting for you** even after a look.
Visits are per block, written with a temp file and rename, so two Pi panes
marking different agents cannot lose each other's visit. A malformed visit is
ignored, which leaves the agent unread rather than claiming it was seen.

While Pi runs in a Rex TUI, the portal refreshes this snapshot every ten
seconds and publishes it on `pi-portal:attention:v1:update`
(`pi-agent-contracts/attention`). Egregore consumes that validated event and
shows a compact `1 waiting`, `1 failed`, `2 unread` or `1 read` in the
Composer's **Agent attention** element (top-right by default). The summary
prefers waiting, then failure, then unread, then read. Outside Rex, without the
portal, or when Rex cannot answer, Egregore keeps its normal local status. The
portal starts no model turn and does not touch the draft, answers, plans or run
state.

Keys: `↑`/`↓` or `j`/`k` move, PageUp/PageDown and Home/End move farther,
`Enter` focuses the selected block, `r` refreshes, `Escape` closes. Selecting
the current block closes with "You're already here" and makes no Rex call.
Focus keeps the surface open until Rex confirms; a stale block stays on screen
with an inline reason and a refreshed list.

The command only lists the current session; cross-session jumps are a later
surface. It never reads pane output, aggregates Ask/Tasks questions, or writes
preferences. It writes only the visit book.

## Tests

```sh
npm run test:portal
```

The tests inject a Rex runner and a temporary visit directory; no live server is
needed. `npm run test:personal` cold-loads the package and its declared
commands through Pi's extension loader.
