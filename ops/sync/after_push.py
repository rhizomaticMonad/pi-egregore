#!/usr/bin/env python3
"""Deploy a push without anyone typing a second command.

The global `pre-push` hook (this directory's `hooks/pre-push`, installed by
`install.py`) arms this script in the background when a push targets
`refs/heads/main` in this checkout. The push returns at once; this waits for
GitHub to serve that commit, then runs the same `kick.py` fan-out that used to
be `npm run ship`.

A machine that did not take the commit is never silent: the report is appended
to `~/.local/share/pi-egregore-sync/ship.log` and opened in a Rex tab labelled
with the commit. A successful deploy writes one line and opens nothing.
"""

import argparse
import json
import shlex
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
KICK = HERE / "kick.py"
STATE = Path.home() / ".local/share/pi-egregore-sync"
LOG = STATE / "ship.log"
# GitHub needs a moment to serve a ref it just accepted; a push that never landed
# (rejected, cancelled, dry-run) gives up quietly.
WAIT_TIMEOUT = 30
POLL = 0.4


def remote_main(repo=ROOT):
    """The commit GitHub serves as `main`, or None when it cannot be read."""
    try:
        listed = subprocess.run(
            ["git", "-C", str(repo), "ls-remote", "origin", "refs/heads/main"],
            capture_output=True, text=True, timeout=30,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    fields = listed.stdout.split()
    return fields[0] if listed.returncode == 0 and fields else None


def wait_for(sha, probe=remote_main, timeout=WAIT_TIMEOUT, poll=POLL):
    """True once `probe` serves `sha`; False when the wait runs out."""
    deadline = time.monotonic() + timeout
    while True:
        if probe() == sha:
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(poll)


def short(commit):
    return commit[:8] if commit else "unknown"


def write_log(text):
    """Append one entry beside the sync's own log, so a deploy leaves a trace."""
    try:
        STATE.mkdir(parents=True, exist_ok=True)
        with LOG.open("a", encoding="utf-8") as handle:
            handle.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {text.rstrip()}\n")
    except OSError:
        pass


def failed(commit, report):
    """A machine did not take the commit: the failure is worth a tab."""
    return f"A machine did not take {short(commit)}.\n\n{report}".rstrip()


def open_tab(label, path, repo=ROOT):
    """Show the report in Rex, without taking focus from what you are doing."""
    command = ["rex", "run", "--focus=false", "--keep-open", "-c", str(repo), "--label", label, "--",
               "sh", "-c", f"cat {shlex.quote(str(path))}; printf '\\nPress enter to close.\\n'; read _"]
    try:
        subprocess.run(command, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.SubprocessError):
        pass


def deploy(repo=ROOT, kick=KICK):
    """Run the fan-out from this checkout and return (ok, report)."""
    try:
        result = subprocess.run([sys.executable, str(kick)], capture_output=True, text=True, timeout=600)
    except (OSError, subprocess.SubprocessError) as error:
        return False, str(error)
    return result.returncode == 0, (result.stdout + result.stderr).strip()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wait", metavar="SHA", help="The commit that was pushed; defaults to this checkout's HEAD")
    parser.add_argument("--timeout", type=int, default=WAIT_TIMEOUT, help="Seconds to wait for GitHub to serve the commit")
    parser.add_argument("--repo", type=Path, default=ROOT)
    parser.add_argument("--no-tab", action="store_true", help="Log the result without opening a Rex tab")
    args = parser.parse_args(argv)

    commit = args.wait
    if not commit:
        try:
            commit = subprocess.run(["git", "-C", str(args.repo), "rev-parse", "HEAD"],
                                    capture_output=True, text=True, timeout=30).stdout.strip()
        except (OSError, subprocess.SubprocessError):
            commit = ""
    if not commit:
        return 0
    if not wait_for(commit, probe=lambda: remote_main(args.repo), timeout=args.timeout):
        write_log(f"deploy skipped: {short(commit)} never became origin/main")
        return 0

    ok, report = deploy(args.repo)
    write_log(("deploy ok: " if ok else "deploy failed: ") + (report or short(commit)))
    if not ok:
        path = STATE / "ship-failure.txt"
        try:
            STATE.mkdir(parents=True, exist_ok=True)
            path.write_text(failed(commit, report) + "\n", encoding="utf-8")
        except OSError:
            path = None
        if path is not None and not args.no_tab:
            open_tab(f"deploy ✗ {short(commit)}", path, args.repo)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
