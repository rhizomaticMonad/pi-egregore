#!/usr/bin/env python3
"""Install or update the Pi Egregore deploy for this user.

Copies the sync script into ~/.local/share/pi-egregore-sync, activates the first release,
points Pi's settings at it (keeping the old entry's extension filters), installs the
`pre-push` hook that makes `git push` deploy every machine, and retires the old polling
job and the pi-workspace-sync one. The old folder is left in place so running Pi processes
keep their release; remove it after they have restarted.
"""
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys

HERE = Path(__file__).resolve().parent
HOME = Path.home()
STATE = HOME / ".local/share/pi-egregore-sync"
OLD_STATE = HOME / ".local/share/pi-workspace-sync"
SETTINGS = HOME / ".pi/agent/settings.json"
LABEL = "io.pi-egregore.sync"
OLD_LABEL = "io.pi-workspace.sync"
FILES = ("sync.py", "test_sync.py", "kick.py", "after_push.py", "README.md")


def run(*args, check=True):
    print("+", " ".join(map(str, args)), flush=True)
    return subprocess.run([str(a) for a in args], check=check, text=True)


def install_files():
    STATE.mkdir(parents=True, exist_ok=True)
    STATE.chmod(0o700)
    for name in FILES:
        target = STATE / name
        shutil.copyfile(HERE / name, target)
        target.chmod(0o600)
    hooks = STATE / "hooks"
    hooks.mkdir(exist_ok=True)
    hook = hooks / "pre-push"
    shutil.copyfile(HERE / "hooks/pre-push", hook)
    hook.chmod(0o755)


def first_sync_and_register():
    run(sys.executable, STATE / "sync.py", "sync")
    register = [sys.executable, STATE / "sync.py", "register", "--settings", SETTINGS]
    old = str(OLD_STATE / "current")
    if SETTINGS.exists() and old in SETTINGS.read_text(encoding="utf-8"):
        register += ["--replace", old]
    run(*register)


def install_hook():
    """Point every clone on this machine at the hook a push arms.

    `core.hooksPath` is global, so a fresh clone deploys with no setup of its own;
    the hook chains a repository's own pre-push, so that keeps its veto.
    """
    hooks = STATE / "hooks"
    try:
        current = subprocess.run(["git", "config", "--global", "--get", "core.hooksPath"],
                                 capture_output=True, text=True)
        value = current.stdout.strip()
    except OSError:
        value = ""
    if value and Path(value).expanduser().resolve() != hooks.resolve():
        print(f"core.hooksPath is already {value}; leaving it alone.")
        print(f"Point it at {hooks} to make `git push` deploy.")
        return
    run("git", "config", "--global", "core.hooksPath", str(hooks))


def retire_timers():
    """A push is the deploy now; remove the polls that used to cover for it."""
    system = platform.system()
    if system == "Darwin":
        agents = HOME / "Library/LaunchAgents"
        for label in (LABEL, OLD_LABEL):
            plist = agents / f"{label}.plist"
            if plist.exists():
                run("launchctl", "bootout", f"gui/{os.getuid()}", plist, check=False)
                plist.rename(plist.with_suffix(".plist.disabled"))
    elif system == "Linux":
        units = HOME / ".config/systemd/user"
        for unit in ("pi-egregore-sync", "pi-workspace-sync"):
            run("systemctl", "--user", "disable", "--now", f"{unit}.timer", check=False)
            for suffix in (".timer", ".service"):
                (units / f"{unit}{suffix}").unlink(missing_ok=True)
        run("systemctl", "--user", "daemon-reload", check=False)


def main():
    install_files()
    first_sync_and_register()
    if platform.system() not in ("Darwin", "Linux"):
        raise SystemExit("Only macOS and Linux (including WSL) are supported")
    install_hook()
    retire_timers()
    print(f"Installed. Active release: {(STATE / 'current').resolve()}")
    print("A push to main deploys every machine from now on; nothing polls.")
    if OLD_STATE.exists():
        print(f"The old folder {OLD_STATE} is untouched. Remove it once no Pi process from before the migration is running.")


if __name__ == "__main__":
    main()
