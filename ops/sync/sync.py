#!/usr/bin/env python3
"""Fetch, check and activate Pi Egregore releases without touching a dev checkout."""
import argparse
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

URL = "https://github.com/rhizomaticMonad/pi-egregore.git"
STATE = Path(__file__).resolve().parent
MIRROR = STATE / "upstream.git"
ACTIVE = STATE / "current"
RELEASES = STATE / "releases"
# Releases without an egregoreSync manifest predate it and still need these commands.
LEGACY_REQUIRED = {"egregore", "tasks", "questions", "quests"}


def declared_commands(manifest_path, default):
    """Read one manifest's declared commands, or its default when it declares none."""
    manifest = json.loads(Path(manifest_path).read_text(encoding="utf-8"))
    declared = manifest.get("egregoreSync", {}).get("requiredCommands")
    if declared is None:
        return default
    if not isinstance(declared, list) or not declared or not all(isinstance(c, str) and c for c in declared):
        raise RuntimeError(f"{manifest_path} egregoreSync.requiredCommands must be a non-empty list of command names")
    return set(declared)


def required_commands(candidate):
    """Each release names the commands it must provide, so renames ship with the code.

    The release may also ship a `personal/` package beside the suite. Its declared
    commands join the same check, so the personal extensions cannot silently disappear.
    """
    candidate = Path(candidate)
    required = set(declared_commands(candidate / "package.json", LEGACY_REQUIRED))
    personal = candidate / "personal/package.json"
    if personal.is_file():
        extra = declared_commands(personal, None)
        if extra is None:
            raise RuntimeError("personal/package.json must declare egregoreSync.requiredCommands")
        required |= extra
    return required


def run(*args, **kwargs):
    return subprocess.run(args, check=True, text=True, timeout=240, **kwargs)


def lockfile(release):
    path = Path(release) / "package-lock.json"
    return path.read_bytes() if path.is_file() else None


def can_reuse_dependencies(candidate, previous):
    """A new release needs no npm install when the lockfile is byte-identical."""
    if previous is None:
        return False
    previous = Path(previous)
    if not (previous / "node_modules").is_dir():
        return False
    lock = lockfile(candidate)
    return lock is not None and lock == lockfile(previous)


def _link_or_copy(source, target):
    try:
        os.link(source, target)
    except OSError:
        shutil.copy2(source, target)


def copy_dependencies(previous, candidate):
    source = Path(previous) / "node_modules"
    target = Path(candidate) / "node_modules"
    if target.is_symlink():
        target.unlink()
    elif target.exists():
        shutil.rmtree(target)
    shutil.copytree(source, target, symlinks=True, copy_function=_link_or_copy)


def install_dependencies(candidate, previous):
    if can_reuse_dependencies(candidate, previous):
        print(f"Reusing dependencies from {previous}", flush=True)
        copy_dependencies(previous, candidate)
        return
    run("npm", "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", cwd=candidate)


def git(*args, **kwargs):
    return run("git", "--git-dir", str(MIRROR), *args, **kwargs)


def smoke(candidate):
    required = required_commands(candidate)
    with tempfile.TemporaryDirectory(prefix="pi-egregore-check-") as tmp:
        scratch = Path(tmp)
        settings = scratch / "settings.json"
        packages = [str(candidate)]
        personal = Path(candidate) / "personal"
        if (personal / "package.json").is_file():
            packages.append(str(personal))
        settings.write_text(json.dumps({"packages": packages}), encoding="utf-8")
        result = run("pi", "--offline", "--no-session", "--mode", "rpc", cwd=tmp,
                     env={**os.environ, "PI_CODING_AGENT_DIR": tmp},
                     input='{"type":"get_commands"}\n', capture_output=True)
        commands = set()
        for line in result.stdout.splitlines():
            if not line.startswith("{"):
                continue
            reply = json.loads(line)
            if reply.get("type") == "response" and reply.get("command") == "get_commands" and reply.get("success"):
                commands.update(c["name"] for c in reply["data"]["commands"] if c["source"] == "extension")
            if reply.get("type") == "extension_error":
                raise RuntimeError(f"Pi startup extension error: {reply}")
        if not required <= commands:
            raise RuntimeError(f"Missing Pi commands {sorted(required - commands)}\n{result.stderr}\n{result.stdout}")
        if result.stderr.strip():
            print(result.stderr.strip(), flush=True)


def sync():
    os.environ.update(GIT_TERMINAL_PROMPT="0", NO_COLOR="1")
    RELEASES.mkdir(exist_ok=True)
    if not MIRROR.exists():
        run("git", "init", "--bare", "-b", "main", str(MIRROR), stdout=subprocess.DEVNULL)
    git("fetch", "--quiet", "--no-tags", URL, "refs/heads/main")
    revision = git("rev-parse", "FETCH_HEAD", capture_output=True).stdout.strip()
    candidate = RELEASES / revision
    if ACTIVE.is_symlink() and ACTIVE.resolve() == candidate:
        print(f"Already current: {revision}", flush=True)
        apply_config()
        return
    if ACTIVE.is_symlink():
        git("merge-base", "--is-ancestor", ACTIVE.resolve().name, revision)
    elif ACTIVE.exists():
        raise RuntimeError(f"Refusing to replace non-symlink {ACTIVE}")
    previous = ACTIVE.resolve() if ACTIVE.is_symlink() and ACTIVE.is_dir() else None
    if not candidate.exists():
        git("worktree", "add", "--detach", str(candidate), revision)
        try:
            install_dependencies(candidate, previous)
            smoke(candidate)
        except Exception:
            git("worktree", "remove", "--force", str(candidate))
            raise
    else:
        # An interrupted build may have left a checkout. Never activate it without a check.
        try:
            if not (candidate / "node_modules").is_dir():
                install_dependencies(candidate, previous)
            smoke(candidate)
        except Exception:
            git("worktree", "remove", "--force", str(candidate))
            raise
    with tempfile.TemporaryDirectory(dir=STATE) as tmp:
        link = Path(tmp) / "current"
        link.symlink_to(candidate, target_is_directory=True)
        link.replace(ACTIVE)
    print(f"Activated {revision}", flush=True)
    apply_config()


def apply_config():
    """Apply the shared Pi configuration from the active release.

    The release owns both the code and the configuration it ships, so the module is
    loaded from ACTIVE rather than from this script's own copy.
    """
    module = release_module("ops/sync/apply.py", "egregore_apply")
    if module is None:
        return
    for path in module.apply(ACTIVE, backups=STATE):
        print(f"Wrote {path}", flush=True)
    keep_frame_held()
    warm_launch_caches()


def release_module(relative, name):
    """Import a module the active release ships, or None when this release has no such file."""
    source = ACTIVE / relative
    if not source.is_file():
        return None
    spec = importlib.util.spec_from_file_location(name, source)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def keep_frame_held():
    """Hold Pi's first frame until extensions are bound.

    Pi starts its terminal, paints its own editor, footer and splash, and only then binds
    extensions and fires `session_start`; an extension's chrome can only land on the next
    frame, so every launch showed ~96 ms of default Pi. No extension hook exists earlier, so
    the release carries the host fixup and this step re-applies it after a `pi update`. An
    unfamiliar bundle is refused by the module and reported here; it never fails a deploy.
    """
    module = release_module("ops/sync/prebind_paint.py", "egregore_prebind")
    if module is None:
        return
    try:
        agent = Path(os.environ.get("PI_CODING_AGENT_DIR") or Path.home() / ".pi/agent")
        package = module.active_package(agent)
        if package is None:
            print("Pre-bind paint: no Pi package found; skipped", flush=True)
            return
        print(f"Pre-bind paint: {module.apply(package)}", flush=True)
    except Exception as error:  # a host fixup must never fail the release that ships it
        print(f"Pre-bind paint: not applied ({error})", flush=True)


def warm_launch_caches():
    """Prime the two caches a launch depends on, after the release is active.

    The first launch after a release is cold twice over: jiti re-transpiles every suite module
    (content-hashed, so a new release never matches the old entries) and Node has no bytecode for
    Pi's bundle. Measured on the vps: 10.5 s to first paint cold against 0.84 s warm. One throwaway
    non-interactive run pays that in the background instead of at the person's next launch.

    The child is detached: a deploy must not wait the ~10 s it takes, and it exits by itself.
    """
    if os.environ.get("EGREGORE_NO_WARM_LAUNCH"):
        return
    binary = shutil.which("pi")
    if not binary:
        print("Launch warm-up: no pi on PATH; skipped", flush=True)
        return
    try:
        subprocess.Popen([binary, "-p", "", "--no-session"], cwd=str(Path.home()),
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         start_new_session=True)
        print("Launch warm-up: started (the next launch pays no transpile)", flush=True)
    except OSError as error:  # a warm-up must never fail the deploy
        print(f"Launch warm-up: not started ({error})", flush=True)


def register(settings, replace):
    if not ACTIVE.is_symlink() or not ACTIVE.is_dir():
        raise RuntimeError("Run sync successfully before registration")
    settings.parent.mkdir(parents=True, exist_ok=True)
    raw = settings.read_bytes() if settings.exists() else None
    config = json.loads(raw) if raw is not None else {}
    packages = config.setdefault("packages", [])
    paths = [p if isinstance(p, str) else p["source"] for p in packages]
    source = str(ACTIVE)
    if source in paths:
        return
    if replace:
        index = paths.index(replace)
        old = packages[index]
        packages[index] = source if isinstance(old, str) else {**old, "source": source}
    else:
        packages.append(source)
    with tempfile.NamedTemporaryFile(prefix=".egregore-settings-", dir=settings.parent, delete=False) as tmp:
        draft = Path(tmp.name)
        tmp.write((json.dumps(config, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))
    try:
        if (settings.read_bytes() if settings.exists() else None) != raw:
            raise RuntimeError("Pi settings changed during registration; retry")
        if raw is not None:
            with tempfile.NamedTemporaryFile(prefix="settings.before-registration-", suffix=".json", dir=STATE, delete=False) as handle:
                handle.write(raw)
                print(f"Settings backup: {handle.name}", flush=True)
        draft.replace(settings)
    finally:
        draft.unlink(missing_ok=True)
    print(f"Registered {source} in {settings}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("sync")
    setup = commands.add_parser("register")
    setup.add_argument("--settings", type=Path, default=Path.home() / ".pi/agent/settings.json")
    setup.add_argument("--replace", help="Replace this existing source without changing its filters")
    args = parser.parse_args()
    with (STATE / "sync.lock").open("a") as lock:
        if args.action == "sync":
            # A deploy can arrive from two Rex endpoints for one machine, or from two
            # pushes close together. The second waits and then finds the release current
            # instead of reporting the commit it saw before the first finished.
            fcntl.flock(lock, fcntl.LOCK_EX)
            sync()
            return
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("Sync is running; try registration again shortly") from None
        register(args.settings, args.replace)


if __name__ == "__main__":
    main()
