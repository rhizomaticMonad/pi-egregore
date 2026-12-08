#!/usr/bin/env python3
"""Apply the shared Pi configuration that this release ships.

`ops/config/settings.json` is the authority for the resource lists (packages, extensions,
skills, prompts, theme) and display preferences that every machine should have. Keys the
file does not name are left alone, so device state such as `deviceId` and the default
model survives. The Egregore package source is stored as the `@EGREGORE@` token and
replaced with the active release, the one value that must differ between machines.

Which resources *exist* is the release's business; which ones *load* on this machine is
the machine's, because that is what `pi config` edits. So the resource lists are applied
as a delta against `RECORD_NAME`, the value this release last wrote: a machine the
release has no record of is seeded wholesale, and afterwards only the release's own
additions and withdrawals land, leaving an enable or disable chosen here in place.
Withdrawal wins over a stale local copy of the withdrawn entry, and a local entry the
release never wrote is kept.

Themes, appearance preferences and bundled skills are copied when their bytes differ.
Themes and preferences land in the agent directory; skills land in the Agent Skills
location `~/.agents/skills`, which Pi discovers alongside the agent directory and where
this profile keeps its other skills.

`ops/config/prefs/` carries the Egregore appearance authority (`pi-egregore.json`), the
Composer preferences (`pi-composer.json`) and the Tasks dock preferences
(`pi-tasks.json`). Because these are appearance, not machine state, the release owns
them: a local `/egregore` change is overwritten on the next sync. Edit them here.
"""
import argparse
import json
import os
from pathlib import Path
import tempfile

HERE = Path(__file__).resolve().parent
CONFIG = HERE.parent / "config"
TOKEN = "@EGREGORE@"
KEEP_BACKUPS = 5
RECORD_NAME = "settings.applied.json"
RESOURCE_LISTS = ("extensions", "skills", "prompts")
PACKAGE_LISTS = ("extensions", "skills", "prompts", "themes")


def agent_dir():
    configured = os.environ.get("PI_CODING_AGENT_DIR")
    return Path(configured) if configured else Path.home() / ".pi/agent"


def substitute(value, active):
    if isinstance(value, str):
        return value.replace(TOKEN, str(active))
    if isinstance(value, list):
        return [substitute(item, active) for item in value]
    if isinstance(value, dict):
        return {key: substitute(item, active) for key, item in value.items()}
    return value


def shared_settings(active, config=CONFIG):
    return substitute(json.loads((config / "settings.json").read_text(encoding="utf-8")), active)


def write_if_changed(path, data):
    if path.exists() and path.read_bytes() == data:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    mode = path.stat().st_mode & 0o777 if path.exists() else 0o600
    with tempfile.NamedTemporaryFile(prefix=f".{path.name}-", dir=path.parent, delete=False) as tmp:
        draft = Path(tmp.name)
        tmp.write(data)
    draft.chmod(mode)
    draft.replace(path)
    return True


def backup(settings, raw, backups):
    if backups is None or raw is None:
        return
    backups.mkdir(parents=True, exist_ok=True)
    index = len(list(backups.glob("settings.before-config-*.json")))
    target = backups / f"settings.before-config-{index:04d}.json"
    target.write_bytes(raw)
    kept = sorted(backups.glob("settings.before-config-*.json"))
    for stale in kept[:-KEEP_BACKUPS]:
        stale.unlink(missing_ok=True)


def read_record(backups):
    """The resource lists this release last wrote to this machine, or None."""
    if backups is None:
        return None
    try:
        record = json.loads((Path(backups) / RECORD_NAME).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return record if isinstance(record, dict) else None


def write_record(backups, shared):
    if backups is None or read_record(backups) == shared:
        return
    path = Path(backups) / RECORD_NAME
    path.parent.mkdir(parents=True, exist_ok=True)
    write_if_changed(path, (json.dumps(shared, indent=2, sort_keys=True, ensure_ascii=False) + "\n").encode("utf-8"))


def merge_list(local, desired, written):
    """Keep what this machine chose, then apply the release's own changes.

    `written` is what the release last wrote. An entry it withdraws leaves the local
    list even if the machine still has it; an entry it adds arrives; anything the
    release never wrote belongs to the machine and stays.
    """
    retired = set(written or ())
    kept = [entry for entry in local or () if entry not in retired or entry in (desired or ())]
    result = []
    for entry in kept + [entry for entry in desired or () if entry not in retired]:
        if entry not in result:
            result.append(entry)
    return result


def package_source(entry):
    return entry if isinstance(entry, str) else entry.get("source", "")


def merge_packages(local, desired, written):
    """The same delta, one level in: package by source, then its resource filters."""
    mine = {package_source(entry): entry for entry in local or ()}
    was = {package_source(entry): entry for entry in written or ()}
    result = []
    for entry in desired or ():
        source = package_source(entry)
        current = mine.get(source)
        if current is None:
            if source not in was:
                result.append(entry)
            continue
        if isinstance(current, str) and isinstance(entry, str):
            result.append(entry)
            continue
        merged = dict(entry) if isinstance(entry, dict) else {"source": source}
        current = current if isinstance(current, dict) else {}
        previous = was.get(source) if isinstance(was.get(source), dict) else {}
        for key in PACKAGE_LISTS:
            filters = merge_list(current.get(key), merged.get(key), previous.get(key))
            if filters:
                merged[key] = filters
            else:
                merged.pop(key, None)
        result.append(merged)
    for entry in local or ():
        source = package_source(entry)
        if source in was or any(package_source(other) == source for other in result):
            continue
        result.append(entry)
    return result


def merge_settings(current, shared, record):
    """Merge the release's shared keys over the machine's settings."""
    if record is None:
        return {**current, **shared}
    merged = {**current, **shared}
    for key in RESOURCE_LISTS:
        if key in shared:
            merged[key] = merge_list(current.get(key), shared[key], record.get(key))
    if "packages" in shared:
        merged["packages"] = merge_packages(current.get("packages"), shared["packages"], record.get("packages"))
    return merged


def copy_resources(agent, config=CONFIG, skills_root=None):
    skills_root = Path(skills_root) if skills_root is not None else Path.home() / ".agents/skills"
    written = []
    for source_root, target_root in ((config / "themes", agent / "themes"),
                                     (config / "prefs", agent),
                                     (config / "skills", skills_root)):
        if not source_root.is_dir():
            continue
        for source in sorted(path for path in source_root.rglob("*") if path.is_file()):
            target = target_root / source.relative_to(source_root)
            if write_if_changed(target, source.read_bytes()):
                written.append(target)
    return written


def apply(active, source=HERE, agent=None, backups=None, skills_root=None):
    """Merge shared settings into the agent directory and install bundled resources.

    `source` is the release whose `../config` is authoritative. `backups` is the state
    directory holding the settings backups and the record of what this release wrote.
    Returns the paths that changed, so a caller can report what it did.
    """
    active = Path(active)
    config = Path(source).parent / "config"
    agent = Path(agent) if agent is not None else agent_dir()
    backups = Path(backups) if backups is not None else None
    settings = agent / "settings.json"
    raw = settings.read_bytes() if settings.exists() else None
    current = json.loads(raw) if raw is not None else {}
    if not isinstance(current, dict):
        raise RuntimeError(f"{settings} must contain a JSON object")
    shared = shared_settings(active, config)
    merged = merge_settings(current, shared, read_record(backups))
    changed = [settings] if merged != current else []
    if changed:
        backup(settings, raw, backups)
        write_if_changed(settings, (json.dumps(merged, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))
    write_record(backups, shared)
    return changed + copy_resources(agent, config, skills_root)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--active", type=Path, default=HERE.parent.parent,
                        help="Release path written in place of the @EGREGORE@ token")
    parser.add_argument("--source", type=Path, default=HERE,
                        help="Release directory holding the ops/config it ships")
    parser.add_argument("--agent", type=Path, default=None,
                        help=f"Pi agent directory (default: ${'PI_CODING_AGENT_DIR'} or ~/.pi/agent)")
    parser.add_argument("--backups", type=Path, default=None,
                        help="State directory for settings backups and the applied record (default: alongside the release)")
    parser.add_argument("--skills-root", type=Path, default=None,
                        help="Skills directory (default: ~/.agents/skills)")
    args = parser.parse_args(argv)
    backups = args.backups if args.backups is not None else args.active.parent
    changed = apply(args.active, args.source, args.agent, backups, args.skills_root)
    print("\n".join(f"Wrote {path}" for path in changed) if changed else "Shared configuration already current",
          flush=True)


if __name__ == "__main__":
    main()
