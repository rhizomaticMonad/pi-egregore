#!/usr/bin/env python3
"""Measure how long a Pi launch takes, and where the time goes.

A launch is measured in a real pty at a fixed 160x50, because Pi's interactive mode only
starts on one. Three moments are reported, all from just before the child is spawned:

* **first byte** — the terminal has been taken over; Node and Pi's bundle are loaded.
* **composer** — the surface a person types into exists (`What's next?`, or `--marker`).
* **quiet** — no output for `--settle` seconds; the launch's own churn has stopped.

`--timing` additionally sets `PI_TIMING=1` and prints the two startup tables Pi writes to
stderr (main, and per-extension), which is where the time inside the first byte goes.

    ops/dev/startup-time.py                     # the installed pi
    ops/dev/startup-time.py --timing            # plus Pi's own breakdown
    ops/dev/startup-time.py -- pi --no-session -ne   # bare Pi, no extensions

The wrapper is `pi --no-session` by default; a `--` before a command replaces it.
"""
import argparse
import os
import pty
import re
import select
import signal
import statistics
import struct
import sys
import time
import fcntl
import termios

ROWS, COLS = 50, 160


def kill(pid: int) -> None:
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.kill(pid, sig)
        except OSError:
            return
        for _ in range(50):
            try:
                done, _ = os.waitpid(pid, os.WNOHANG)
            except ChildProcessError:
                return
            if done:
                return
            time.sleep(0.02)


def launch(command: list[str], marker: bytes, timeout: float, settle: float) -> tuple[dict, bytes]:
    start = time.monotonic()
    pid, fd = pty.fork()
    if pid == 0:
        os.environ.setdefault("TERM", "xterm-256color")
        os.execvp(command[0], command)
        os._exit(127)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))
    os.kill(pid, signal.SIGWINCH)
    first_byte = composer = None
    buf = bytearray()
    quiet_since = last = None
    try:
        while time.monotonic() - start < timeout:
            ready, _, _ = select.select([fd], [], [], 0.02)
            now = time.monotonic() - start
            if not ready:
                if quiet_since is not None and now - quiet_since >= settle:
                    break
                continue
            try:
                data = os.read(fd, 65536)
            except OSError:
                break
            if not data:
                break
            if first_byte is None:
                first_byte = now
            buf.extend(data)
            if marker and composer is None and marker in buf:
                composer = now
            quiet_since, last = now, now
    finally:
        kill(pid)
        try:
            os.close(fd)
        except OSError:
            pass
    return {"first_byte": first_byte, "composer": composer, "quiet": quiet_since or last}, bytes(buf)


def timing_tables(raw: bytes) -> list[str]:
    text = raw.decode("utf-8", "replace")
    tables = []
    for name in ("main", "extensions"):
        match = re.search(rf"--- Startup Timings: {name} ---(.*?)\n-{{5,}}", text, re.S)
        if match:
            tables.append(f"Startup Timings: {name}{match.group(1)}")
    return tables


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--timeout", type=float, default=12.0)
    parser.add_argument("--settle", type=float, default=0.35)
    parser.add_argument("--marker", default="What’s next?", help="text that marks the usable surface")
    parser.add_argument("--timing", action="store_true", help="also print Pi's PI_TIMING breakdown")
    parser.add_argument("command", nargs=argparse.REMAINDER, help="command to run (after --)")
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    command = command or ["pi", "--no-session"]
    if args.timing:
        os.environ["PI_TIMING"] = "1"

    results, raw = [], b""
    for index in range(args.runs):
        moments, raw = launch(command, args.marker.encode(), args.timeout, args.settle)
        results.append(moments)
        shown = "  ".join(f"{key} {'—' if value is None else f'{value:.3f}s'}" for key, value in moments.items())
        print(f"run {index + 1}: {shown}")

    def median_all(key):
        values = [moment[key] for moment in results if moment[key] is not None]
        return round(statistics.median(values), 3) if values else None

    print("median: " + "  ".join(f"{key} {median_all(key)}" for key in ("first_byte", "composer", "quiet")))
    if args.timing:
        for table in timing_tables(raw):
            print("\n" + table.strip())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
