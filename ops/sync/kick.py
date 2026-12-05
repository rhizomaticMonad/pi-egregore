#!/usr/bin/env python3
"""Trigger the installed Pi Egregore sync on other machines.

The release path is deliberately dumb: each target already runs the same
`sync.py`, so a kick only starts it. Rex host labels are passed to `rex -S`;
`--via ssh` uses the machine's SSH aliases instead. No credentials or host list
is stored in the repository.
"""

import argparse
import os
import re
import shlex
import subprocess
import sys

SYNC = "$HOME/.local/share/pi-egregore-sync/sync.py"
HOST = re.compile(r"^[A-Za-z0-9_.@:-]+$")


def valid_host(host):
    return bool(HOST.fullmatch(host))


def command(host, via):
    remote = f'python3 "{SYNC}" sync'
    if via == "rex":
        # --wait returns the remote command's exit status instead of only creating the block.
        return ["rex", "-S", host, "run", "--focus=false", "--wait", "--", "sh", "-lc", remote]
    # A login shell is not guaranteed to be POSIX (the VPS runs nushell), so hand the
    # script to sh explicitly and quote it for whatever shell ssh starts.
    return ["ssh", host, f"sh -lc {shlex.quote(remote)}"]


def hosts_from(value):
    return [part.strip() for part in (value or "").split(",") if part.strip()]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hosts", help="Comma-separated Rex host labels or SSH targets; defaults to EGREGORE_HOSTS")
    parser.add_argument("--via", choices=("rex", "ssh"), default="rex")
    parser.add_argument("--dry-run", action="store_true", help="Print the commands without running them")
    parser.add_argument("--timeout", type=int, default=180, help="Seconds to wait for each target")
    args = parser.parse_args(argv)

    hosts = hosts_from(args.hosts or os.environ.get("EGREGORE_HOSTS", ""))
    if not hosts:
        print("No hosts. Set EGREGORE_HOSTS=mac,pc,vps or pass --hosts.", file=sys.stderr)
        return 2
    invalid = [host for host in hosts if not valid_host(host)]
    if invalid:
        print(f"Invalid host name: {', '.join(invalid)}", file=sys.stderr)
        return 2

    for host in hosts:
        args_for_host = command(host, args.via)
        if args.dry_run:
            print(shlex.join(args_for_host))
            continue
        try:
            subprocess.run(args_for_host, check=True, timeout=args.timeout, text=True)
        except FileNotFoundError:
            print(f"{args.via} is not available; install the CLI on this machine.", file=sys.stderr)
            return 2
        except subprocess.TimeoutExpired:
            print(f"{host}: timed out after {args.timeout}s", file=sys.stderr)
            return 1
        except subprocess.CalledProcessError as error:
            print(f"{host}: sync exited with {error.returncode}", file=sys.stderr)
            return 1
        print(f"synced {host}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
