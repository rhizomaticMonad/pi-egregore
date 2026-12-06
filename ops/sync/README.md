# Egregore sync

Each machine (Mac, PC under WSL, VPS) checks `main` on GitHub every minute: that
is the fallback. `npm run ship` pushes and then syncs every machine at once, so a
shipped commit is live everywhere in a couple of seconds. To undo a deploy,
revert and push; don't rewrite `main`.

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

## Ship now

`npm run ship` is `git push` followed by `python3 ops/sync/kick.py`. The kick
finds every machine from `rex hosts check`, skips the one it runs on (matched by
Tailscale name and address), syncs this machine, and starts the installed
`sync.py sync` on all the others in parallel. It then reads back each machine's
active commit and prints one line per machine:

```
local    ✓ 168be9ab
mac      ✓ 168be9ab  1.5s
vps      ✓ 168be9ab  2.8s

All machines on 168be9ab.
```

It exits non-zero when any machine did not take the pushed commit — a host that
is unreachable, a sync that fails, or a machine still on the old revision — so a
failed deploy is never reported as a success. Nothing is stored: no host list,
no credentials. `--dry-run` prints the plan, `--timeout` bounds each machine,
and `--no-local` skips this machine.

`--hosts` and `--via ssh` remain for machines that are not Rex hosts:

```sh
python3 ops/sync/kick.py --hosts studio,pc,vps --via ssh
python3 ops/sync/kick.py --hosts studio,pc --via ssh --dry-run
```

`ship` pushes the current branch; only `main` deploys. If `rex` is unavailable,
the push still lands and the one-minute timer picks it up.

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
and portable: relative sources like `../workspaces/pi-vim` and
`../../code/pi-update-impact` resolve from the settings file's directory, so the
same bytes resolve under `~/.pi/` and `~` on any machine.

The job runs this on every check, including when the release is already current,
so a hand-edited or drifted machine heals on the next run. Settings that this
file owns are therefore overwritten by the next run; change them in
`ops/config/settings.json`, not on one machine. Applying rewrites `settings.json`
only when the result differs and keeps the last five
`settings.before-config-*.json` backups beside the releases.

Prerequisites that the shared lists assume on every machine: a `pi-vim` checkout
at `~/.pi/workspaces/pi-vim`, a `pi-update-impact` checkout at
`~/code/pi-update-impact`, and npm-registry access for the npm packages. Pi
warns and skips a package it cannot install.

## Renaming or removing a command

Update `egregoreSync.requiredCommands` in `package.json` in the same commit. The
check reads the list from the release it is testing, so nothing changes on the
machines.

## Install or migrate a machine

From a checkout of this repository:

```sh
python3 ops/sync/install.py
```

The installer copies `sync.py`, `kick.py`, `test_sync.py` and this guide into
`~/.local/share/pi-egregore-sync`, activates the first release, points Pi's
settings at `~/.local/share/pi-egregore-sync/current` and applies the shared
configuration described above. It replaces the old `pi-workspace-sync` entry
and keeps its extension filters. It schedules the job every minute (launchd
`io.pi-egregore.sync` on macOS, systemd user timer `pi-egregore-sync.timer` on
Linux) and turns off the old `pi-workspace-sync` job. The old folder stays until
you delete it.

Existing installations need one rerun of `install.py` to copy the updated
`sync.py`, install `kick.py` and adopt the shorter fallback timer. The installed
job keeps using the old copy until then.

## Check on it

- macOS: `launchctl kickstart gui/$(id -u)/io.pi-egregore.sync`, then `tail -n 30 ~/.local/share/pi-egregore-sync/sync.log`.
- Linux and WSL: `systemctl --user start pi-egregore-sync.service`, then `journalctl --user -u pi-egregore-sync.service -n 30`.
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
