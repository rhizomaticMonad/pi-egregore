# Dev checkout

Run the working checkout in a fresh Pi process without syncing or activating a
release.

```sh
npm run dev
```

or directly:

```sh
ops/dev/pi
```

The launcher runs:

```sh
pi -ne -e <checkout> -e <checkout>/personal
```

`-ne` disables configured package/extension discovery. The two explicit paths
load the suite and the personal package from the checkout, including `/portal`.
The normal Pi agent directory is still used, so models, auth and sessions are
the same as your live Pi.

It does **not** touch `~/.local/share/pi-egregore-sync/current`, and no commit,
push or sync is needed. Start a new dev process after changing package exports
or imported modules; `/reload` is enough for ordinary extension code.

## Add extensions you need

The dev process starts with only the suite and personal package. Add anything
else explicitly:

```sh
ops/dev/pi -e builtin:codemode
ops/dev/pi -e "$HOME/.pi/workspaces/pi-vim/index.ts"
```

Arguments after the launcher are passed to Pi. Run it from a Rex pane if you
are testing `/portal`, so `REX_SESSION` and `REX_BLOCK` are inherited.

## Preview the changed surface

A visible change is previewed by mounting the changed surface itself, not a
screenshot. Preview modules live in `ops/dev/preview/` and run in the dev
checkout:

```sh
ops/dev/pi -e ops/dev/preview/ask.ts
```

That opens the real Ask answer sheet with sample questions when the session
starts; `/ask-preview` reopens it. Previews use the live host theme and the
saved Ask appearance, start no model turn, and record nothing. Add
`ops/dev/preview/<surface>.ts` for a changed surface that has none, open it in a
Rex tab of its own labelled with what changed, and tell the person what to try in it.

## Test on another machine

Commit and push a WIP branch, then run it on the target:

```sh
git push origin HEAD:refs/heads/wip/portal
python3 ops/dev/remote.py --host <rex-host> --branch wip/portal --dry-run
python3 ops/dev/remote.py --host <rex-host> --branch wip/portal
```

`--host` is a Rex host label (`rex hosts`) or an SSH target. Use `--via ssh`
for a machine that is not a Rex host.

The remote script creates a detached worktree under
`~/.local/share/pi-egregore-dev/<branch>` and runs the same
`pi -ne -e . -e personal` command there. It reuses the target checkout's
`node_modules` when the lockfile matches, otherwise it runs `npm ci`. It never
touches `main` or the active release. The first run pays for `npm ci`; later
runs reuse the worktree.

## Release, not preview

`npm run dev` and `ops/dev/remote.py` are previews. For the version every
machine uses, run the tests, commit, and `git push` to `main`: the installed
`pre-push` hook deploys every Rex host in the background, and nothing polls. See
[the sync guide](../sync/README.md) for the hook, the deploy log and the
fresh-process boundary.

## Measure a launch

```sh
ops/dev/startup-time.py                 # first byte, composer and quiet, three runs
ops/dev/startup-time.py --timing        # plus Pi's own startup table
ops/dev/startup-time.py -- pi --no-session -ne   # bare Pi, for comparison
```

It runs the real command in a 160x50 pty, because Pi's interactive mode only starts on one.
