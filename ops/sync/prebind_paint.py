#!/usr/bin/env python3
"""Hold Pi's first frame until extensions are bound.

Pi's interactive mode starts the terminal, paints its own editor, footer and splash header,
and only then binds extensions and fires `session_start`. The first moment an extension can
replace that chrome is the following frame, so every launch shows one or two frames of
default Pi — measured at 96 ms on 1.8.0. No extension hook exists earlier, which is why this
is a host fixup rather than something the suite can do.

The change is small and fully described in `docs/upstream/prebind-paint.md`:

* pi-tui's `TuiBase` gains `holdRender()`/`releaseRender()` and three gates, so a held frame
  never reaches the terminal and the request stays queued (`renderNow()` still paints).
* `InteractiveMode.init()` holds before `ui.start()` and releases right after
  `await this.rebindCurrentSession()`, the call that binds extensions and emits
  `session_start`.

Pi ships its own bundled copy of pi-tui, so the edits land in the bundle chunks. Anchors are
matched by content, never by the content-hashed file name: an unfamiliar bundle is refused
rather than half-patched, and `pi update` installing a new release is not an error — it is
re-applied on the next sync.

Ownership: this module is the fleet's single implementation; `sync.py` calls it after the
release's configuration is applied, and `docs/upstream/prebind-paint.md` records the change
for upstream so this step can be deleted once Pi binds extensions before its first paint.
"""
from pathlib import Path
import shutil
import sys

CHUNKS = Path("dist/bundle/chunks")
BACKUP_SUFFIX = ".pre-prebind.bak"

# The TuiBase field declaration and the two calls the host has to make. The finders are
# stable across the patch itself, so an already-patched bundle is still recognised.
TUI_MARKER = "renderRequested=!1;contentChanged=!0;immediateRenderScheduled=!1;"
TUI_FINDER = "contentChanged=!0;immediateRenderScheduled=!1"
MODE_MARKER = "this.ui.setSuspendSignalHandler(()=>this.handleCtrlZ()),this.ui.start(),"
MODE_FINDER = "await this.rebindCurrentSession(),"
TUI_PATCHED = "holdRender(){this.renderHeld"
MODE_PATCHED = "this.ui.holdRender()"

TUI_EDITS = (
    (TUI_MARKER, "renderRequested=!1;renderHeld=!1;contentChanged=!0;immediateRenderScheduled=!1;"),
    ("scheduleRender(){if(this.stopped||this.renderTimer||!this.renderRequested)return;",
     "scheduleRender(){if(this.stopped||this.renderHeld||this.renderTimer||!this.renderRequested)return;"),
    ("this.immediateRenderScheduled=!1,!(this.stopped||!this.renderRequested)&&",
     "this.immediateRenderScheduled=!1,!(this.stopped||this.renderHeld||!this.renderRequested)&&"),
    ("this.renderTimer=void 0,!(this.stopped||!this.renderRequested)&&",
     "this.renderTimer=void 0,!(this.stopped||this.renderHeld||!this.renderRequested)&&"),
    ("requestRender(force=!1){if(force){",
     "holdRender(){this.renderHeld=!0,this.cancelRenderTimer()}"
     "releaseRender(){this.renderHeld&&(this.renderHeld=!1,this.renderRequested&&"
     "(this.renderRequested=!1,this.requestViewRender()))}"
     "requestRender(force=!1){if(force){"),
)

MODE_EDITS = (
    (MODE_MARKER, MODE_MARKER.replace("this.ui.start(),", "this.ui.holdRender(),this.ui.start(),")),
    ("await this.rebindCurrentSession(),this.renderInitialMessages(),",
     "await this.rebindCurrentSession(),this.ui.releaseRender(),this.renderInitialMessages(),"),
)


def package_from(path):
    """The Pi package root for a `pi` binary, its cli.js, or the package directory itself."""
    try:
        resolved = Path(path).resolve(strict=True)
    except OSError:
        return None
    if resolved.name == "cli.js" and resolved.parent.name == "bundle" and resolved.parent.parent.name == "dist":
        package = resolved.parents[2]
        return package if (package / "package.json").is_file() else None
    if resolved.is_dir() and (resolved / CHUNKS).is_dir() and (resolved / "package.json").is_file():
        return resolved
    return None


def active_package(agent, explicit=None):
    """The Pi package this machine runs: the binary first, then the managed release layout.

    Two shapes exist in the fleet — a managed install under `<agent>/install/releases/<v>`
    (whose `pi` is a shell launcher) and a global npm package (whose `pi` resolves to the
    CLI) — so the binary is the reliable source and the layout is the fallback.
    """
    for candidate in (explicit, shutil.which("pi")):
        if candidate:
            package = package_from(candidate)
            if package:
                return package
    try:
        current = (Path(agent) / "install" / "current-version").read_text(encoding="utf-8").strip()
    except OSError:
        return None
    if not current:
        return None
    managed = Path(agent) / "install" / "releases" / current / "node_modules" / "@earendil-works" / "pi-coding-agent"
    return managed if (managed / CHUNKS).is_dir() else None


def _find_chunk(package, marker):
    """The one bundle chunk carrying `marker`, or None when the bundle is unfamiliar."""
    matches = [path for path in sorted((package / CHUNKS).glob("*.js"))
               if marker in path.read_text(encoding="utf-8", errors="replace")]
    return matches[0] if len(matches) == 1 else None


def _edit(path, edits):
    text = path.read_text(encoding="utf-8")
    for old, new in edits:
        count = text.count(old)
        if count != 1:
            raise RuntimeError(f"{path.name}: expected one {old[:48]!r}, found {count}")
        text = text.replace(old, new)
    backup = path.with_name(path.name + BACKUP_SUFFIX)
    if not backup.exists():
        backup.write_text(path.read_text(encoding="utf-8"), encoding="utf-8")
    path.write_text(text, encoding="utf-8")
    return path.name


def apply(package):
    """Patch `package`'s bundle. Returns a one-line status; never raises for a refusal."""
    package = Path(package)
    tui, mode = _find_chunk(package, TUI_FINDER), _find_chunk(package, MODE_FINDER)
    if tui is None or mode is None:
        return "refused: this Pi bundle is not recognised (no unique chunk for the anchor)"
    tui_text, mode_text = tui.read_text(encoding="utf-8"), mode.read_text(encoding="utf-8")
    if TUI_PATCHED in tui_text and MODE_PATCHED in mode_text:
        return "already patched"
    written = []
    try:
        if TUI_PATCHED not in tui_text:
            written.append(_edit(tui, TUI_EDITS))
        if MODE_PATCHED not in mode_text:
            written.append(_edit(mode, MODE_EDITS))
    except RuntimeError as error:
        return f"refused: {error}"
    return f"patched {', '.join(written)} (backups beside them)"


def revert(package):
    """Restore every `*.pre-prebind.bak` in the bundle, for a manual rollback."""
    chunks = Path(package) / CHUNKS
    restored = []
    for backup in sorted(chunks.glob(f"*{BACKUP_SUFFIX}")):
        target = backup.with_name(backup.name[: -len(BACKUP_SUFFIX)])
        target.write_text(backup.read_text(encoding="utf-8"), encoding="utf-8")
        backup.unlink()
        restored.append(target.name)
    return f"reverted {', '.join(restored)}" if restored else "nothing to revert"


def main(argv=None):
    import argparse
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true", help="report the state without changing anything")
    parser.add_argument("--revert", action="store_true", help="restore the .pre-prebind.bak backups")
    parser.add_argument("--pi", help="the pi binary, its cli.js, or the Pi package directory")
    parser.add_argument("--agent", default=None, help="Pi agent directory (default: ~/.pi/agent)")
    args = parser.parse_args(argv)
    agent = Path(args.agent) if args.agent else Path.home() / ".pi/agent"
    package = active_package(agent, args.pi)
    if package is None:
        print("no Pi package found", file=sys.stderr)
        return 2
    if args.revert:
        print(revert(package))
        return 0
    if args.check:
        tui, mode = _find_chunk(package, TUI_FINDER), _find_chunk(package, MODE_FINDER)
        patched = bool(tui and mode and TUI_PATCHED in tui.read_text(encoding="utf-8")
                      and MODE_PATCHED in mode.read_text(encoding="utf-8"))
        print(f"{package}: {'patched' if patched else 'not patched'}")
        return 0 if patched else 1
    print(f"{package}: {apply(package)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
