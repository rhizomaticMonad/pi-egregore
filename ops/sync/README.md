# Egregore sync

A push to `main` deploys every machine. The global `pre-push` hook arms
`ops/sync/after_push.py` in the background, so `git push` returns at once and
the fleet is on the commit a second or two later; nothing polls. To undo a
deploy, revert and push; don't rewrite `main`.

For each new commit the job:

1. builds a detached checkout under `~/.local/share/pi-egregore-sync/releases/<commit>`,
2. reuses the active release's `node_modules` when `package-lock.json` is
   unchanged, otherwise installs locked runtime dependencies with npm scripts
   disabled,
3. starts Pi offline and checks that the release provides every command listed
   in `package.json` → `egregoreSync.requiredCommands`,
4. points `current` at the new checkout,
5. applies the shared Pi configuration the release ships (see below).

A release that fails the check is discarded and `current` stays where it was.
Older checkouts are kept so running Pi processes aren't pulled off them. Sync
activates a release but cannot hot-swap a running Pi process: start a fresh Pi
process to use it. `/reload` may refresh ordinary extension code, but package
or export changes need a new process.

The job never syncs credentials, updates Pi itself or restarts Pi. Updating Pi
is `pi update` on each machine.

## Push deploys

`git push` is the whole deploy. The hook installed by `install.py` reads the ref
being pushed, and when it is `refs/heads/main` starts `after_push.py` detached
with that commit. It waits for GitHub to serve that commit, then runs
`python3 ops/sync/kick.py`: the kick finds every machine from
`rex hosts check`, skips the one it runs on (matched by Tailscale name and
address) and any second endpoint for a machine it already has, syncs this
machine, and starts the installed `sync.py sync` on all the others in parallel.
It then reads back each machine's active commit:

```
local    ✓ 168be9ab
mac      ✓ 168be9ab  1.5s
vps      ✓ 168be9ab  2.8s
wsl      · same machine as another Rex host (http://jordan-pc.tail570e1d.ts.net:7297)

All machines on 168be9ab.
```

The report goes to `~/.local/share/pi-egregore-sync/ship.log`. A machine that
did not take the commit — unreachable, a failed sync, still on the old revision
— also opens a Rex tab labelled `deploy ✗ <commit>` with the report, so a failed
deploy is never silent and costs you nothing when it works. Nothing is stored:
no host list, no credentials.

Only `main` deploys. A push to another branch, a rejected push and a `--dry-run`
arm nothing: the waiter gives up when GitHub never serves the commit. Want the
report in the terminal instead of the tab? Run `python3 ops/sync/kick.py`
yourself after the push; `--dry-run` prints the plan, `--timeout` bounds each
machine, and `--no-local` skips this machine.

`--hosts` and `--via ssh` remain for machines that are not Rex hosts:

```sh
python3 ops/sync/kick.py --hosts studio,pc,vps --via ssh
python3 ops/sync/kick.py --hosts studio,pc --via ssh --dry-run
```

## Shared configuration

`ops/config/` is the single authority for what every machine should look like:

- `settings.json` holds the shared keys: `packages`, `extensions`, `skills`, `prompts`, `theme`, `defaultTools` and the display preferences. Keys the file does not name, such as `deviceId`, `defaultProvider`, `defaultModel` and `lastChangelogVersion`, are left untouched, so device state survives. Its extension filters retire the old agent-directory copies (`pi-tasks`, `plan-ledger`) so a machine that still has one cannot register a command or tool twice.
- `settings.json` also loads `@EGREGORE@/personal`, the release's second package for portable personal extensions, which also scopes `@` completion to the current directory. Its own `egregoreSync.requiredCommands` (`sid`, `context`, `diff`, `plan`, `portal`) join the same offline smoke; the root release contract names them too, so deleting the package fails the check.
- `themes/` holds the custom themes, currently the Rex pair generated on the Mac by `~/.pi/agent/scripts/rex-theme.mjs`. Copying them here is how Linux machines get the same colors.
- `prefs/` holds the Egregore appearance authority: `pi-egregore.json` (footer, Composer rails and customisation), `pi-composer.json` and `pi-tasks.json`. Appearance is not machine state, so the release owns these files and a local `/egregore` change is overwritten on the next sync.
- `skills/` holds skills that should exist on every machine.

`ops/sync/apply.py` merges those keys over the machine's settings and copies
changed theme and skill files. The Egregore package source is written as the
`@EGREGORE@` token in `settings.json` and replaced with the active release path,
since that path genuinely differs per machine. Every other list entry is literal
and portable: relative sources like `../workspaces/pi-vim` resolve from the
settings file's directory, so the same bytes resolve under `~/.pi/` and `~` on
any machine.

Which resources *exist* is the release's business; which ones *load* on a given
machine is that machine's, because that is what `pi config` edits. So the shared
resource lists are applied as a delta against `settings.applied.json`, the record
of what this release last wrote. A machine with no record is seeded wholesale, so
a drifted install still heals on the first run. After that only the release's own
additions and withdrawals land: an entry added to `ops/config/settings.json`
arrives, one removed from it goes, and an enable or disable chosen with
`pi config` on one machine stays put — the same rule one level in for a package's
own filter lists. Appearance files under `prefs/` are not in that record: a local
`/egregore` change is still overwritten on the next sync.

The job runs this on every check, including when the release is already current.
Applying rewrites `settings.json` only when the result differs and keeps the last
five `settings.before-config-*.json` backups beside the releases.

Prerequisites that the shared lists assume on every machine: a `pi-vim` checkout
at `~/.pi/workspaces/pi-vim`, and npm-registry access for the npm packages. Pi
warns and skips a package it cannot install.

## The host fixup: no frame before extensions are bound

After the shared configuration is applied, the deploy runs
`ops/sync/prebind_paint.py` against the Pi this machine actually runs (the `pi`
binary's package, or the managed release layout) and prints
`Pre-bind paint: <status>`. Pi paints its own editor, footer and splash before it
binds extensions and fires `session_start`, so every launch showed ~96 ms of
default Pi; the fixup holds the first frame until the extensions are bound. It
finds the bundle chunks by a stable anchor rather than by their content-hashed
names, writes `.pre-prebind.bak` backups beside them, is idempotent, and refuses
a bundle it does not recognise instead of half-patching it. A refusal or a
missing Pi package is reported in the deploy output and never fails a deploy.

## The launch warm-up

A release changes the content hash of every suite module, so the first launch after a
deploy re-transpiles the whole suite and has no bytecode for Pi's bundle: measured on
the vps at 10.5 s to first paint against 0.84 s warm. The deploy therefore starts one
throwaway `pi -p '' --no-session` as a detached child after activating the release, which
primes both caches in the background; the deploy does not wait for it and the process
exits on its own. Set `EGREGORE_NO_WARM_LAUNCH=1` to skip it. `ops/dev/startup-time.py`
measures a launch (first byte, composer, quiet) and, with `--timing`, prints Pi's own
startup table.

`pi update` installs a fresh release, so the next sync re-applies the fixup;
`python3 ops/sync/prebind_paint.py --revert` restores the backups on one machine.
The change belongs to Pi and is written up in
[the upstream record](../docs/upstream/prebind-paint.md), which is also where the
module is deleted from once it lands there.

## Renaming or removing a command

Update `egregoreSync.requiredCommands` in `package.json` in the same commit. The
check reads the list from the release it is testing, so nothing changes on the
machines.

## Install or migrate a machine

From a checkout of this repository:

```sh
python3 ops/sync/install.py
```

The installer copies `sync.py`, `kick.py`, `after_push.py`, `test_sync.py` and
this guide into `~/.local/share/pi-egregore-sync`, copies the `pre-push` hook to
`~/.local/share/pi-egregore-sync/hooks` and points `git config --global
core.hooksPath` at it, activates the first release, points Pi's settings at
`~/.local/share/pi-egregore-sync/current` and applies the shared configuration
described above. It replaces the old `pi-workspace-sync` entry and keeps its
extension filters. It also retires the polling jobs (`io.pi-egregore.sync` on
macOS, `pi-egregore-sync.timer` on Linux, and their `pi-workspace-sync`
predecessors): a push deploys now, so nothing polls.

`core.hooksPath` is global on purpose: a fresh clone deploys with no setup. The
hook runs a repository's own `.git/hooks/pre-push` first, so a repository that
has one keeps its veto, and it leaves every other repository alone.

Existing installations need one rerun of `install.py` from the new release to
install the hook and remove the timer. Until then the installed polling job
still covers their pushes. A release that changes the sync script itself (as the
pre-bind fixup does) also needs that rerun: the deploy runs the *installed*
`sync.py`, while the fixup module is loaded from the active release.

## Check on it

- The last deploy, including which machine failed and why: `tail -n 20 ~/.local/share/pi-egregore-sync/ship.log`.
- The active release on this machine: `git -C ~/.local/share/pi-egregore-sync/current rev-parse --short HEAD`.
- The hook a push will run: `git config --global core.hooksPath`.
- Run the fan-out by hand without pushing: `python3 ops/sync/kick.py`.
- Anywhere: `readlink ~/.local/share/pi-egregore-sync/current` shows the active commit.
- Anywhere with hosts: `python3 ops/sync/kick.py --hosts ... --dry-run` shows what `ship` would run.

## Test

```sh
python3 ops/sync/test_sync.py
python3 ops/dev/test_remote.py
```

The sync test clones this checkout into a temporary folder and runs real git,
npm and Pi. It covers a broken release that must not activate, a good one that
must, dependency reuse when the lockfile matches, declared command lists,
settings registration that keeps existing filters, and the Rex/SSH kick command
construction. The dev test covers the remote dev command and its dry run.

## Try the dev checkout instead

```sh
npm run dev
```

This starts a fresh Pi process from the working checkout and the personal
package without syncing or activating a release. It uses the normal Pi agent
directory for models, auth and sessions. See [the dev guide](../dev/README.md)
for extra extensions and remote preview.
