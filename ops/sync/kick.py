#!/usr/bin/env python3
"""Activate the pushed commit on every machine, and prove each one took it.

A push is the whole deploy: every machine runs the same installed `sync.py`
against GitHub `main`. This script only removes the wait. It discovers the
other machines from `rex hosts check`, starts that same sync on all of them in
parallel, reads back each machine's active commit, and fails loudly when one
did not take the revision.

Rex host labels are discovered, not stored; `--hosts` and `--via ssh` exist for
machines that are not Rex hosts. No credentials are kept here.
"""

import argparse
import json
import os
import re
import shlex
import socket
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

STATE = Path.home() / ".local/share/pi-egregore-sync"
SYNC = STATE / "sync.py"
ACTIVE = STATE / "current"
# The remote machine's own home, never this machine's: the fleet does not share a username.
REMOTE_SYNC = '"$HOME/.local/share/pi-egregore-sync/sync.py"'
REMOTE_ACTIVE = '"$HOME/.local/share/pi-egregore-sync/current"'
HOST = re.compile(r"^[A-Za-z0-9_.@:-]+$")
# Printed by the remote command after the sync, so the check reads one machine's real commit.
MARK = "EGREGORE-COMMIT="
LOCAL = "(this machine)"
HERE = Path(__file__).resolve().parent.parent.parent


def valid_host(host):
    return bool(HOST.fullmatch(host))


def hosts_from(value):
    return [part.strip() for part in (value or "").split(",") if part.strip()]


def remote_script():
    """The same sync every machine already runs, followed by its active commit."""
    return (
        f"python3 {REMOTE_SYNC} sync; "
        f"printf '\\n{MARK}%s\\n' \"$(git -C {REMOTE_ACTIVE} rev-parse HEAD 2>/dev/null || echo none)\""
    )


def commit_from(output):
    """The last commit a machine reported, or None when it never answered."""
    found = [line.split(MARK, 1)[1].strip() for line in output.splitlines() if MARK in line]
    return found[-1] if found else None


def command(host, via, session=None):
    """How this machine starts the sync on `host`."""
    script = remote_script()
    if via == "rex":
        args = ["rex", "-S", host, "run", "--focus=false", "--keep-open", "--json"]
        if session:
            args += ["-s", session]
        return args + ["--", "sh", "-lc", script]
    # A login shell is not guaranteed to be POSIX (the VPS runs nushell), so hand the
    # script to sh explicitly and quote it for whatever shell ssh starts.
    return ["ssh", host, f"sh -lc {shlex.quote(script)}"]


def finish_args(host, block):
    return ["rex", "-S", host, "block", "close", block]


def wait_args(host, block, timeout):
    return ["rex", "-S", host, "wait", block, "--for", f"{timeout}s"]


def capture_args(host, block):
    return ["rex", "-S", host, "capture", "-b", block, "--trim", "--unwrap"]


def self_names():
    """Names and addresses that mean "this machine", so it is not kicked over Rex."""
    names = {socket.gethostname().lower(), socket.getfqdn().lower()}
    try:
        status = json.loads(subprocess.run(
            ["tailscale", "status", "--json"], check=True, capture_output=True, text=True, timeout=10,
        ).stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        return names
    me = status.get("Self") or {}
    if me.get("DNSName"):
        names.add(me["DNSName"].rstrip(".").lower())
    if me.get("HostName"):
        names.add(me["HostName"].lower())
    for address in me.get("TailscaleIPs") or []:
        names.add(str(address).lower())
    return names


def endpoint_hostname(endpoint):
    """The host a Rex endpoint points at, lowercased, without a port."""
    if not endpoint:
        return ""
    text = endpoint.split("://", 1)[-1]
    if text.startswith("unix:") or text.startswith("/"):
        return ""
    authority = text.split("/", 1)[0]
    if authority.count(":") == 1:
        authority = authority.split(":", 1)[0]
    return authority.strip("[]").rstrip(".").lower()


def is_self(endpoint, names):
    # A unix socket or a path is this machine. An endpoint the check never learned is not:
    # reading it as "" made an unreachable machine look like this one, so it was skipped
    # instead of reported, and the deploy claimed every machine was on the commit.
    if endpoint.startswith("unix:") or endpoint.startswith("/"):
        return True
    host = endpoint_hostname(endpoint)
    return bool(host) and (host in names or host in {"localhost", "127.0.0.1", "::1"})


def attempted_endpoint(host):
    """The address a host was last checked at.

    `rex hosts check` prints `endpoint` only for a reachable host; an unreachable one
    carries the addresses it tried instead, so that is the address to report.
    """
    if host.get("endpoint"):
        return host["endpoint"]
    for attempt in reversed(host.get("attempts") or []):
        if attempt.get("endpoint"):
            return attempt["endpoint"]
    return ""


def discovered(hosts_json):
    """(label, endpoint, reachable) for every machine this one knows about."""
    try:
        parsed = json.loads(hosts_json)
    except ValueError:
        return []
    return [
        (host.get("label", ""), attempted_endpoint(host), host.get("status") == "reachable")
        for host in parsed.get("hosts") or []
        if host.get("label")
    ]


def check_hosts():
    try:
        result = subprocess.run(["rex", "hosts", "check", "--json"], check=True, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.SubprocessError):
        return None
    return result.stdout


def resolve(host):
    """Every address a host name means, or an empty set."""
    try:
        return {info[4][0] for info in socket.getaddrinfo(host, None)}
    except (OSError, UnicodeError):
        return set()


RESOLVED = {}


def machine_key(endpoint):
    """The addresses an endpoint means; two endpoints are one machine when they share one.

    `pc` and `wsl` are the same box reached by a Tailscale name and by its address.
    A name that does not resolve keeps its own string, so machines merge only on
    evidence, and nothing is merged when DNS cannot answer.
    """
    host = endpoint_hostname(endpoint)
    if not host:
        return frozenset()
    if host not in RESOLVED:
        RESOLVED[host] = frozenset(resolve(host)) or frozenset({host})
    return RESOLVED[host]


def plan(hosts, names):
    """Split discovered hosts into the ones to sync, this machine, and one machine reached twice.

    Two labels for one box would mean two syncs of it: the second waits on the first
    one's lock (sync.py now blocks rather than skipping), so it is only slower, but it
    is still one machine wearing two names.
    """
    targets, skipped, duplicates = [], [], []
    seen = []
    for label, endpoint, reachable in hosts:
        if is_self(endpoint, names):
            skipped.append((label, endpoint, reachable))
            continue
        key = machine_key(endpoint)
        if key and any(key & other for other in seen):
            duplicates.append((label, endpoint, reachable))
            continue
        if key:
            seen.append(key)
        targets.append((label, endpoint, reachable))
    return targets, skipped, duplicates


def session_for(host, timeout):
    """A host with more than one session refuses `run` without one; reuse any."""
    try:
        listing = subprocess.run(
            ["rex", "-S", host, "ls", "--json"], check=True, capture_output=True, text=True, timeout=timeout,
        )
        sessions = json.loads(listing.stdout).get("sessions") or []
    except (OSError, subprocess.SubprocessError, ValueError):
        return None
    return sessions[0].get("label") if sessions else None


class KickError(RuntimeError):
    """One machine did not answer with a commit."""


def reason(result):
    """The one line worth showing when a call fails."""
    lines = [line for line in (result.stderr or result.stdout or "").strip().splitlines() if line.strip()]
    return lines[-1] if lines else f"exit {result.returncode}"


def run_sync(host, via, timeout):
    """Start the sync on one machine and return what it printed."""
    if via == "ssh":
        result = subprocess.run(command(host, via), capture_output=True, text=True, timeout=timeout)
        output = result.stdout + result.stderr
        if result.returncode != 0 and MARK not in output:
            raise KickError(f"ssh: {reason(result)}")
        return output
    session = session_for(host, timeout)
    created = subprocess.run(command(host, via, session), capture_output=True, text=True, timeout=timeout)
    if created.returncode != 0:
        raise KickError(f"rex: {reason(created)}")
    try:
        block = json.loads(created.stdout)["block_ids"][0]
    except (ValueError, KeyError, IndexError):
        raise KickError("rex: no block was created")
    try:
        subprocess.run(wait_args(host, block, timeout), capture_output=True, text=True, timeout=timeout + 30)
        return subprocess.run(capture_args(host, block), capture_output=True, text=True, timeout=timeout).stdout
    finally:
        subprocess.run(finish_args(host, block), capture_output=True, text=True, timeout=timeout)


def expected_commit():
    """The commit GitHub serves as `main`, which is what every machine syncs to.

    The local checkout can be ahead or behind `main`; the pushed revision is the one that ships.
    """
    try:
        listed = subprocess.run(
            ["git", "-C", str(HERE), "ls-remote", "origin", "refs/heads/main"],
            check=True, capture_output=True, text=True, timeout=60,
        ).stdout.split()
        if listed:
            return listed[0]
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        return subprocess.run(
            ["git", "-C", str(HERE), "rev-parse", "HEAD"], check=True, capture_output=True, text=True, timeout=30,
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return active_commit()


def active_commit():
    try:
        return subprocess.run(
            ["git", "-C", str(ACTIVE.resolve()), "rev-parse", "HEAD"], check=True, capture_output=True, text=True, timeout=30,
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None


def short(commit):
    return commit[:8] if commit else "unknown"


def sync_here():
    """Bring this machine to the pushed commit with the same script the others run."""
    if not SYNC.is_file():
        return None, "not installed here"
    try:
        result = subprocess.run([sys.executable, str(SYNC), "sync"], capture_output=True, text=True, timeout=300)
    except (OSError, subprocess.SubprocessError) as error:
        return None, str(error)
    if result.returncode != 0:
        return None, (result.stderr or result.stdout).strip().splitlines()[-1:] or ["sync failed"]
    return active_commit(), None


def target_report(host, via, wanted, timeout):
    started = time.monotonic()
    try:
        output = run_sync(host, via, timeout)
    except KickError as error:
        return host, None, str(error), time.monotonic() - started
    except subprocess.TimeoutExpired:
        return host, None, f"timed out after {timeout}s", time.monotonic() - started
    except OSError as error:
        return host, None, str(error), time.monotonic() - started
    commit = commit_from(output)
    if commit is None:
        return host, None, "no answer", time.monotonic() - started
    if commit != wanted:
        return host, commit, f"active commit is {short(commit)}, not {short(wanted)}", time.monotonic() - started
    return host, commit, None, time.monotonic() - started


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hosts", help="Comma-separated Rex host labels or SSH targets; defaults to every Rex host that is not this machine")
    parser.add_argument("--via", choices=("rex", "ssh"), default="rex")
    parser.add_argument("--dry-run", action="store_true", help="Print the commands without running them")
    parser.add_argument("--timeout", type=int, default=180, help="Seconds to wait for each machine")
    parser.add_argument("--no-local", action="store_true", help="Do not sync this machine first")
    args = parser.parse_args(argv)

    explicit = hosts_from(args.hosts or os.environ.get("EGREGORE_HOSTS", ""))
    invalid = [host for host in explicit if not valid_host(host)]
    if invalid:
        print(f"Invalid host name: {', '.join(invalid)}", file=sys.stderr)
        return 2

    names = self_names()
    if explicit:
        targets = [(host, "", True) for host in explicit]
        skipped, duplicates = [], []
    else:
        raw = check_hosts()
        if raw is None:
            print("rex is not available; set EGREGORE_HOSTS or pass --hosts.", file=sys.stderr)
            return 2
        targets, skipped, duplicates = plan(discovered(raw), names)
        if not targets:
            print("No other machines found. This deploy covers this machine only.", file=sys.stderr)

    wanted = expected_commit()
    if args.dry_run:
        if not args.no_local:
            print(f"{'local':8} python3 {SYNC} sync")
        for host, _endpoint, _reachable in targets:
            print(f"{host:8} {shlex.join(command(host, args.via))}")
        return 0

    failures = []
    if not args.no_local:
        commit, error = sync_here()
        if error:
            failures.append(("local", error))
            print(f"{'local':8} ✗ {error}")
        else:
            state = "✓" if commit == wanted else "✗"
            print(f"{'local':8} {state} {short(commit)}")
            if commit != wanted:
                failures.append(("local", f"active commit is {short(commit)}, not {short(wanted)}"))

    unreachable = [(host, endpoint) for host, endpoint, reachable in targets if not reachable]
    live = [(host, endpoint) for host, endpoint, reachable in targets if reachable]
    for host, endpoint in unreachable:
        failures.append((host, f"unreachable ({endpoint})"))
        print(f"{host:8} ✗ unreachable {endpoint}")

    if live:
        with ThreadPoolExecutor(max_workers=len(live)) as pool:
            results = list(pool.map(lambda item: target_report(item[0], args.via, wanted, args.timeout), live))
        for host, commit, error, elapsed in sorted(results):
            if error:
                failures.append((host, error))
                print(f"{host:8} ✗ {error}")
            else:
                print(f"{host:8} ✓ {short(commit)}  {elapsed:.1f}s")

    for label, _endpoint, _reachable in skipped:
        print(f"{label:8} · {LOCAL}", file=sys.stderr)
    for label, endpoint, _reachable in duplicates:
        print(f"{label:8} · same machine as another Rex host ({endpoint})", file=sys.stderr)

    if failures:
        print(f"\n{len(failures)} machine(s) did not take {short(wanted)}. Run this again to retry.", file=sys.stderr)
        return 1
    print(f"\nAll machines on {short(wanted)}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
