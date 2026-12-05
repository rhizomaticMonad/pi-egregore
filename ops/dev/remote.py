#!/usr/bin/env python3
"""Run the working checkout on another machine from a pushed branch.

The remote machine already has a checkout and the Pi host. This creates a
detached worktree there, reuses its node_modules when the lockfile matches,
and starts the same `pi -ne -e . -e personal` process as `npm run dev`. It does
not touch `main` or the active release. Commit and push a WIP branch first.
"""

import argparse
import re
import shlex
import subprocess
import sys

HOST = re.compile(r"^[A-Za-z0-9_.@:-]+$")
BRANCH = re.compile(r"^[A-Za-z0-9._/-]+$")


def valid_host(host):
    return bool(HOST.fullmatch(host))


def valid_branch(branch):
    return bool(BRANCH.fullmatch(branch)) and ".." not in branch and not branch.startswith("-")


def slug(branch):
    return re.sub(r"[^A-Za-z0-9._-]+", "-", branch).strip("-") or "branch"


def script(branch):
    worktree = f'$HOME/.local/share/pi-egregore-dev/{slug(branch)}'
    return f"""set -eu
src="$HOME/code/pi-egregore"
dst="{worktree}"
git -C "$src" fetch --quiet origin {branch}
rev=$(git -C "$src" rev-parse FETCH_HEAD)
if [ -d "$dst/.git" ]; then
  git -C "$dst" checkout --detach "$rev"
else
  mkdir -p "$(dirname "$dst")"
  git -C "$src" worktree add --detach "$dst" "$rev"
fi
cd "$dst"
if [ ! -d node_modules ]; then
  if [ -d "$src/node_modules" ] && cmp -s package-lock.json "$src/package-lock.json"; then
    cp -al "$src/node_modules" node_modules 2>/dev/null || npm ci --omit=dev --ignore-scripts --no-audit --no-fund
  else
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund
  fi
fi
exec pi -ne -e "$dst" -e "$dst/personal"
"""


def command(host, branch, via):
    body = script(branch)
    if via == "rex":
        return ["rex", "-S", host, "run", "--focus=false", "--", "sh", "-lc", body]
    # Run the script through sh: the login shell may be nushell or another non-POSIX
    # shell, and this body relies on POSIX quoting and `exec`.
    return ["ssh", "-t", host, f"sh -lc {shlex.quote(body)}"]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, help="Rex host label or SSH target")
    parser.add_argument("--branch", required=True, help="Pushed WIP branch to run")
    parser.add_argument("--via", choices=("rex", "ssh"), default="rex")
    parser.add_argument("--dry-run", action="store_true", help="Print the command without running it")
    args = parser.parse_args(argv)
    if not valid_host(args.host):
        print(f"Invalid host name: {args.host}", file=sys.stderr)
        return 2
    if not valid_branch(args.branch):
        print(f"Invalid branch name: {args.branch}", file=sys.stderr)
        return 2
    args_for_host = command(args.host, args.branch, args.via)
    if args.dry_run:
        print(shlex.join(args_for_host))
        return 0
    try:
        subprocess.run(args_for_host, check=True, text=True)
    except FileNotFoundError:
        print(f"{args.via} is not available; install the CLI on this machine.", file=sys.stderr)
        return 2
    except subprocess.CalledProcessError as error:
        return error.returncode or 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
