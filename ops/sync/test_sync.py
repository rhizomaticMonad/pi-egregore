"""Exercise actual git, npm and Pi using a disposable copy of the deployed revision,
or of this checkout when run from the repository."""
import json
import io
import os
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
import subprocess
import tempfile
import unittest
import after_push
import apply
import kick
import prebind_paint
import shutil
import sync
import time
from unittest import mock


class SharedConfigTest(unittest.TestCase):
    def test_merges_shared_keys_and_preserves_device_state(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            release = root / "release"
            config = release / "ops/config"
            (release / "ops/sync").mkdir(parents=True)
            (config / "themes").mkdir(parents=True)
            (config / "skills/socratic-tutor").mkdir(parents=True)
            (config / "prefs").mkdir(parents=True)
            (config / "themes/night.json").write_text('{"name": "night"}')
            (config / "skills/socratic-tutor/SKILL.md").write_text("---\nname: socratic-tutor\n---\n")
            (config / "prefs/pi-egregore.json").write_text('{"version": 1, "density": "compact"}')
            (config / "settings.json").write_text(json.dumps({
                "theme": "night",
                "packages": [{"source": "@EGREGORE@", "extensions": ["+a.ts"]}, "npm:kept"],
                "extensions": ["+builtin:codemode"],
                "tuiMode": "fullscreen",
            }))
            agent = root / "agent"
            agent.mkdir()
            settings = agent / "settings.json"
            device = {"deviceId": "abc", "defaultModel": "m", "custom": {"keep": True}}
            settings.write_text(json.dumps(device))
            active = root / "current"

            skills = root / "agents/skills"
            changed = apply.apply(active, release / "ops/sync", agent, root / "backups", skills)
            applied = json.loads(settings.read_text())
            self.assertEqual(applied, {**device, "theme": "night",
                                       "packages": [{"source": str(active), "extensions": ["+a.ts"]}, "npm:kept"],
                                       "extensions": ["+builtin:codemode"], "tuiMode": "fullscreen"})
            self.assertIn(agent / "themes/night.json", changed)
            self.assertIn(skills / "socratic-tutor/SKILL.md", changed)
            self.assertEqual((agent / "pi-egregore.json").read_text(), '{"version": 1, "density": "compact"}')
            self.assertIn(agent / "pi-egregore.json", changed)
            self.assertTrue((root / "backups").is_dir())

            raw = settings.read_bytes()
            self.assertEqual(apply.apply(active, release / "ops/sync", agent, root / "backups", skills), [])
            self.assertEqual(settings.read_bytes(), raw)

    def test_substitutes_only_the_egregore_token(self):
        rendered = apply.substitute({"a": "@EGREGORE@/x", "b": ["@EGREGORE@"], "c": 1}, Path("/rel"))
        self.assertEqual(rendered, {"a": "/rel/x", "b": ["/rel"], "c": 1})


class LocalChoiceTest(unittest.TestCase):
    """What `pi config` turns on or off on one machine is that machine's, not the release's."""

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        root = Path(self.directory.name).resolve()
        self.root = root
        self.release = root / "release"
        self.config = self.release / "ops/config"
        (self.release / "ops/sync").mkdir(parents=True)
        self.config.mkdir(parents=True)
        self.active = root / "current"
        self.agent = root / "agent"
        self.agent.mkdir()
        self.settings = self.agent / "settings.json"
        self.state = root / "state"
        self.settings.write_text(json.dumps({"deviceId": "abc"}))
        self.share({
            "packages": [{"source": "@EGREGORE@", "extensions": ["+questions.ts", "+tasks.ts"]}, "npm:kept"],
            "extensions": ["-extensions/retired.ts"],
        })

    def tearDown(self):
        self.directory.cleanup()

    def share(self, settings):
        (self.config / "settings.json").write_text(json.dumps(settings))

    def run_apply(self):
        return apply.apply(self.active, self.release / "ops/sync", self.agent, self.state, self.root / "skills")

    def applied(self):
        return json.loads(self.settings.read_text())

    def local(self, **changes):
        settings = self.applied()
        settings.update(changes)
        self.settings.write_text(json.dumps(settings))

    def test_a_machine_is_seeded_wholesale_the_first_time(self):
        self.run_apply()
        self.assertEqual(self.applied()["packages"][0]["extensions"], ["+questions.ts", "+tasks.ts"])
        self.assertEqual(self.applied()["extensions"], ["-extensions/retired.ts"])
        self.assertTrue((self.state / apply.RECORD_NAME).is_file())

    def test_a_toggle_in_pi_config_survives_the_next_sync(self):
        self.run_apply()
        # `pi config` writes an exact override into the package entry and the top-level list.
        settings = self.applied()
        settings["packages"][0]["extensions"].append("-extensions/pi-egregore/index.ts")
        settings["extensions"].append("+extensions/mine.ts")
        self.settings.write_text(json.dumps(settings))

        self.assertEqual(self.run_apply(), [])
        self.assertEqual(self.applied()["packages"][0]["extensions"],
                         ["+questions.ts", "+tasks.ts", "-extensions/pi-egregore/index.ts"])
        self.assertEqual(self.applied()["extensions"], ["-extensions/retired.ts", "+extensions/mine.ts"])

    def test_the_release_still_adds_and_withdraws_its_own_entries(self):
        self.run_apply()
        self.local(**{})
        self.share({
            "packages": [{"source": "@EGREGORE@", "extensions": ["+questions.ts", "+tasks.ts", "-later.ts"]},
                         "npm:kept"],
            "extensions": ["-extensions/replaced.ts"],
        })
        self.run_apply()
        self.assertEqual(self.applied()["extensions"], ["-extensions/replaced.ts"])
        self.assertEqual(self.applied()["packages"][0]["extensions"], ["+questions.ts", "+tasks.ts", "-later.ts"])

    def test_a_machine_that_turned_a_shared_entry_off_keeps_it_off(self):
        self.run_apply()
        self.local(extensions=[])
        self.run_apply()
        self.assertEqual(self.applied()["extensions"], [])

    def test_a_package_the_release_withdraws_goes_and_one_it_adds_arrives(self):
        self.run_apply()
        self.share({
            "packages": [{"source": "@EGREGORE@", "extensions": ["+questions.ts", "+tasks.ts"]},
                         "npm:new"],
            "extensions": ["-extensions/retired.ts"],
        })
        self.run_apply()
        self.assertEqual([apply.package_source(entry) for entry in self.applied()["packages"]],
                         [str(self.active), "npm:new"])

    def test_an_unreadable_record_seeds_instead_of_failing(self):
        self.state.mkdir()
        (self.state / apply.RECORD_NAME).write_text("not json")
        self.local(extensions=["+extensions/mine.ts"])
        self.run_apply()
        self.assertEqual(self.applied()["extensions"], ["-extensions/retired.ts"])


class DeploymentTest(unittest.TestCase):
    @staticmethod
    def _write(directory, manifest):
        directory.mkdir()
        (directory / "package.json").write_text(json.dumps(manifest))
        return directory

    def test_publish_only_after_smoke_and_preserve_local_filters(self):
        live = sync.ACTIVE.resolve() if sync.ACTIVE.is_symlink() else Path(__file__).resolve().parents[2]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            upstream = root / "upstream"
            subprocess.run(["git", "clone", "--quiet", str(live), str(upstream)], check=True)

            def commit(*args):
                return sync.run("git", "-c", "user.name=Sync Test", "-c", "user.email=test@example.invalid",
                                "-c", "commit.gpgsign=false", *args, cwd=upstream)

            commit("switch", "-C", "main")
            state = root / "state"
            state.mkdir()
            agent = root / "agent"
            agent.mkdir()
            os.environ["PI_CODING_AGENT_DIR"] = str(agent)
            self.addCleanup(os.environ.pop, "PI_CODING_AGENT_DIR", None)
            sync.URL, sync.STATE = str(upstream), state
            sync.MIRROR, sync.RELEASES, sync.ACTIVE = state / "git", state / "releases", state / "current"
            sync.sync()
            original = sync.ACTIVE.resolve()
            manifest = upstream / "package.json"
            intact = manifest.read_text()
            broken = json.loads(intact)
            broken["pi"]["extensions"] = []
            manifest.write_text(json.dumps(broken))
            commit("commit", "-am", "Break extension discovery")
            with self.assertRaisesRegex(RuntimeError, "Missing Pi commands"):
                sync.sync()
            self.assertEqual(sync.ACTIVE.resolve(), original)
            self.assertEqual(list(sync.RELEASES.iterdir()), [original])
            manifest.write_text(intact)
            commit("commit", "-am", "Restore extension discovery")
            sync.sync()
            replacement = sync.ACTIVE.resolve()
            self.assertNotEqual(replacement, original)
            self.assertTrue(original.is_dir())
            sync.sync()
            self.assertEqual(sync.ACTIVE.resolve(), replacement)

            # A release declares its own commands: dropping one is allowed, an unknown one is rejected.
            declared = json.loads(intact)
            declared["egregoreSync"] = {"requiredCommands": ["egregore", "tasks"]}
            manifest.write_text(json.dumps(declared))
            commit("commit", "-am", "Declare required commands")
            sync.sync()
            declaring = sync.ACTIVE.resolve()
            self.assertNotEqual(declaring, replacement)
            declared["egregoreSync"] = {"requiredCommands": ["egregore", "no-such-command"]}
            manifest.write_text(json.dumps(declared))
            commit("commit", "-am", "Require a missing command")
            with self.assertRaisesRegex(RuntimeError, "no-such-command"):
                sync.sync()
            self.assertEqual(sync.ACTIVE.resolve(), declaring)
            declared["egregoreSync"] = {"requiredCommands": []}
            self.assertRaisesRegex(RuntimeError, "non-empty list", sync.required_commands,
                                   self._write(root / "empty", declared))

            settings = root / "pi" / "settings.json"
            settings.parent.mkdir()
            old = {"packages": [{"source": "/dev/checkout", "extensions": []}, "keep"], "custom": 1}
            settings.write_text(json.dumps(old))
            sync.register(settings, "/dev/checkout")
            updated = json.loads(settings.read_text())
            self.assertEqual(updated, {"packages": [{"source": str(sync.ACTIVE), "extensions": []}, "keep"], "custom": 1})
            self.assertEqual(json.loads(next(state.glob("settings.before-registration-*.json")).read_text()), old)
            raw = settings.read_bytes()
            sync.register(settings, "/dev/checkout")
            self.assertEqual(settings.read_bytes(), raw)


class PersonalPackageTest(unittest.TestCase):
    def test_personal_commands_join_the_requirement(self):
        with tempfile.TemporaryDirectory() as directory:
            candidate = Path(directory)
            (candidate / "personal").mkdir()
            (candidate / "package.json").write_text(json.dumps({"egregoreSync": {"requiredCommands": ["suite"]}}))
            (candidate / "personal/package.json").write_text(json.dumps({"egregoreSync": {"requiredCommands": ["personal"]}}))
            self.assertEqual(sync.required_commands(candidate), {"suite", "personal"})
            (candidate / "personal/package.json").write_text("{}")
            with self.assertRaisesRegex(RuntimeError, "must declare"):
                sync.required_commands(candidate)
            (candidate / "personal/package.json").unlink()
            self.assertEqual(sync.required_commands(candidate), {"suite"})


class DependencyReuseTest(unittest.TestCase):
    def test_reuses_only_when_the_lockfile_matches(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            previous, candidate = root / "previous", root / "candidate"
            (previous / "node_modules/pkg").mkdir(parents=True)
            (previous / "node_modules/pkg/index.js").write_text("same")
            (previous / "package-lock.json").write_text('{"lockfileVersion": 3}')
            candidate.mkdir()
            (candidate / "package-lock.json").write_text('{"lockfileVersion": 3}')
            self.assertTrue(sync.can_reuse_dependencies(candidate, previous))
            sync.copy_dependencies(previous, candidate)
            self.assertEqual((candidate / "node_modules/pkg/index.js").read_text(), "same")
            (candidate / "package-lock.json").write_text('{"lockfileVersion": 2}')
            self.assertFalse(sync.can_reuse_dependencies(candidate, previous))

    def test_missing_lockfile_or_dependencies_is_not_reused(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            previous, candidate = root / "previous", root / "candidate"
            previous.mkdir()
            candidate.mkdir()
            (candidate / "package-lock.json").write_text("{}")
            self.assertFalse(sync.can_reuse_dependencies(candidate, previous))
            self.assertFalse(sync.can_reuse_dependencies(candidate, None))
            (previous / "node_modules").mkdir()
            (previous / "package-lock.json").write_text("{}")
            self.assertTrue(sync.can_reuse_dependencies(candidate, previous))


class KickTest(unittest.TestCase):
    def test_builds_rex_and_ssh_commands(self):
        rex = kick.command("studio", "rex", "Dev")
        self.assertEqual(rex[:10], ["rex", "-S", "studio", "run", "--focus=false", "--keep-open", "--json", "-s", "Dev", "--"])
        self.assertIn("sync.py", rex[-1])
        self.assertIn(kick.MARK, rex[-1], "the check must read the machine's active commit")
        ssh = kick.command("user@host", "ssh")
        self.assertEqual(ssh[0], "ssh")
        self.assertEqual(ssh[1], "user@host")
        self.assertTrue(ssh[2].startswith("sh -lc "), "ssh must not depend on a POSIX login shell")
        self.assertIn("sync.py", ssh[2])

    def test_a_rex_run_without_a_session_still_builds(self):
        self.assertNotIn("-s", kick.command("studio", "rex"))

    def test_reads_the_last_reported_commit(self):
        output = "Activated 77dc372\n\nEGREGORE-COMMIT=77dc372abc\n"
        self.assertEqual(kick.commit_from(output), "77dc372abc")
        self.assertEqual(kick.commit_from("EMPTY\n\nEGREGORE-COMMIT=none"), "none")
        self.assertIsNone(kick.commit_from("no answer here"))

    def test_recognises_this_machine_and_keeps_the_rest(self):
        names = {"jordan-pc.tail570e1d.ts.net", "jordan-pc", "100.125.248.37"}
        hosts = [
            ("mac", "https://jordan-mac-rex.tail570e1d.ts.net", True),
            ("pc", "http://jordan-pc.tail570e1d.ts.net:7297", False),
            ("vps", "http://agent-vps.tail570e1d.ts.net:7297", True),
        ]
        targets, skipped, duplicates = kick.plan(hosts, names)
        self.assertEqual([label for label, _e, _r in targets], ["mac", "vps"])
        self.assertEqual([label for label, _e, _r in skipped], ["pc"])
        self.assertEqual(duplicates, [])
        self.assertTrue(kick.is_self("http://127.0.0.1:7297", set()))
        self.assertTrue(kick.is_self("unix:///run/user/1000/rex/server.sock", set()))
        self.assertTrue(kick.is_self("/run/user/1000/rex/server.sock", set()), "a bare path is a local socket")
        self.assertFalse(kick.is_self("https://jordan-mac-rex.tail570e1d.ts.net", names))

    def test_one_machine_reached_by_two_endpoints_is_synced_once(self):
        """The real fleet: `pc` by Tailscale name and `wsl` by its address are the same box."""
        addresses = {"jordan-pc.tail570e1d.ts.net": {"100.125.248.37"}, "100.125.248.37": {"100.125.248.37"}}
        with mock.patch.object(kick, "resolve", lambda host: addresses.get(host, set())), \
                mock.patch.dict(kick.RESOLVED, {}, clear=True):
            hosts = [
                ("pc", "http://jordan-pc.tail570e1d.ts.net:7297", True),
                ("vps", "http://agent-vps.tail570e1d.ts.net:7297", True),
                ("wsl", "http://100.125.248.37:7297", True),
            ]
            targets, skipped, duplicates = kick.plan(hosts, {"jordan-mac-rex.tail570e1d.ts.net"})
        self.assertEqual([label for label, _e, _r in targets], ["pc", "vps"])
        self.assertEqual([label for label, _e, _r in duplicates], ["wsl"], "a second endpoint for the same box")
        self.assertEqual(skipped, [])

    def test_a_different_machine_on_the_same_port_is_kept(self):
        with mock.patch.object(kick, "resolve", lambda host: {"10.0.0.1"} if host == "pc" else {"10.0.0.2"}), \
                mock.patch.dict(kick.RESOLVED, {}, clear=True):
            targets, _skipped, duplicates = kick.plan(
                [("pc", "http://pc:7297", True), ("studio", "http://studio:7297", True)], set(),
            )
        self.assertEqual([label for label, _e, _r in targets], ["pc", "studio"])
        self.assertEqual(duplicates, [])

    def test_two_labels_for_one_name_are_merged_without_dns(self):
        with mock.patch.object(kick, "resolve", lambda host: set()), mock.patch.dict(kick.RESOLVED, {}, clear=True):
            targets, _skipped, duplicates = kick.plan(
                [("pc", "http://pc:7297", True), ("pc-alias", "http://pc:7297", True)], set(),
            )
        self.assertEqual([label for label, _e, _r in targets], ["pc"])
        self.assertEqual([label for label, _e, _r in duplicates], ["pc-alias"])

    def test_reads_hosts_check_json(self):
        raw = '{"hosts":[{"label":"mac","endpoint":"https://mac","status":"reachable"},{"label":"pc","endpoint":"http://pc:7297","status":"down"}]}'
        self.assertEqual(kick.discovered(raw), [("mac", "https://mac", True), ("pc", "http://pc:7297", False)])
        self.assertEqual(kick.discovered("not json"), [])

    def test_an_unreachable_machine_is_reported_not_taken_for_this_one(self):
        """The real shape `rex hosts check` prints for a sleeping machine.

        It carries no top-level `endpoint`, only the attempts it made. Reading the empty
        endpoint as a local socket skipped the machine as "this machine", so the deploy
        printed `All machines on <commit>` while that machine still ran the old one.
        """
        raw = ('{"hosts":[{"label":"mac","status":"unreachable_from_here","detail":"timed out",'
               '"attempts":[{"endpoint":"https://mac","error":"timed out"}]}]}')
        self.assertEqual(kick.discovered(raw), [("mac", "https://mac", False)])
        targets, skipped, duplicates = kick.plan(kick.discovered(raw), {"agent-vps.tail570e1d.ts.net"})
        self.assertEqual(targets, [("mac", "https://mac", False)], "an unreachable machine is still a machine")
        self.assertEqual(skipped, [])
        self.assertEqual(duplicates, [])
        self.assertFalse(kick.is_self("", set()), "an endpoint the check never learned is not this machine")

    def test_rejects_shell_hosts(self):
        self.assertFalse(kick.valid_host("bad host"))
        self.assertFalse(kick.valid_host("bad;host"))
        self.assertTrue(kick.valid_host("studio"))
        self.assertTrue(kick.valid_host("user@host"))
        with redirect_stderr(io.StringIO()):
            self.assertEqual(kick.main(["--hosts", "mac,bad host", "--dry-run"]), 2)

    def test_dry_run_lists_every_host_without_running_anything(self):
        with redirect_stdout(io.StringIO()) as output:
            self.assertEqual(kick.main(["--hosts", "mac,pc", "--dry-run", "--no-local"]), 0)
        lines = output.getvalue().splitlines()
        self.assertEqual(len(lines), 2)
        self.assertTrue(all("sync.py" in line for line in lines))


class AfterPushTest(unittest.TestCase):
    def test_waits_until_github_serves_the_pushed_commit(self):
        seen = []
        moved = "9f2c1ab0"

        def probe():
            seen.append(1)
            return moved if len(seen) >= 3 else "old00000"

        self.assertTrue(after_push.wait_for(moved, probe=probe, timeout=5, poll=0.01))

    def test_gives_up_when_the_push_never_lands(self):
        self.assertFalse(after_push.wait_for("deadbee", probe=lambda: "old00000", timeout=0.05, poll=0.01))

    def test_the_failure_line_names_the_commit(self):
        text = after_push.failed("9f2c1ab0ff", "vps  ✗ unreachable")
        self.assertIn("did not take 9f2c1ab0", text)
        self.assertIn("vps  ✗ unreachable", text)


@unittest.skipUnless(shutil.which("sh") and shutil.which("cmp"), "a POSIX shell runs the hook")
class HookTest(unittest.TestCase):
    """The installed pre-push hook reads the refs git hands it and arms the deploy."""

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        self.repo = self.root / "repo"
        (self.repo / "ops/sync").mkdir(parents=True)
        (self.repo / ".git/hooks").mkdir(parents=True)
        (self.repo / "ops/sync/after_push.py").write_text("")
        subprocess.run(["git", "init", "-q", str(self.repo)], check=True)
        self.hook = after_push.HERE / "hooks/pre-push"
        self.armed = self.root / "armed"

    def tearDown(self):
        self.directory.cleanup()

    def run_hook(self, refs, repo=None):
        """Run the hook with a stub interpreter that records what it was asked to deploy."""
        stub = self.root / "python"
        stub.write_text(f"#!/bin/sh\nprintf '%s\\n' \"$@\" > {self.armed}\n")
        stub.chmod(0o755)
        return subprocess.run(
            [str(self.hook), "origin", "git@github.com:rhizomaticMonad/pi-egregore.git"],
            input=refs, cwd=str(repo or self.repo), capture_output=True, text=True, timeout=30,
            env={**os.environ, "EGREGORE_PYTHON": str(stub)},
        )

    def wait_armed(self):
        for _ in range(100):
            if self.armed.exists():
                return self.armed.read_text()
            time.sleep(0.02)
        return ""

    def test_a_push_to_main_arms_the_deploy_with_that_commit(self):
        result = self.run_hook("refs/heads/main 9f2c1ab0ff refs/heads/main 0000000000\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        args = self.wait_armed().split()
        self.assertIn("--wait", args)
        self.assertEqual(args[args.index("--wait") + 1], "9f2c1ab0ff")

    def test_another_branch_arms_nothing(self):
        result = self.run_hook("refs/heads/work 9f2c1ab0ff refs/heads/work 0000000000\n")
        self.assertEqual(result.returncode, 0)
        self.assertFalse(self.armed.exists(), "only main deploys")

    def test_a_repository_without_this_project_is_left_alone(self):
        other = self.root / "other"
        (other / ".git/hooks").mkdir(parents=True)
        subprocess.run(["git", "init", "-q", str(other)], check=True)
        result = self.run_hook("refs/heads/main 9f2c1ab0ff refs/heads/main 0000000000\n", repo=other)
        self.assertEqual(result.returncode, 0)
        self.assertFalse(self.armed.exists())

    def test_a_repositorys_own_hook_still_runs_and_can_refuse(self):
        own = self.repo / ".git/hooks/pre-push"
        own.write_text("#!/bin/sh\necho own-hook-ran >&2\nexit 1\n")
        own.chmod(0o755)
        result = self.run_hook("refs/heads/main 9f2c1ab0ff refs/heads/main 0000000000\n")
        self.assertEqual(result.returncode, 1, "the chained hook keeps its veto")
        self.assertIn("own-hook-ran", result.stderr)
        self.assertFalse(self.armed.exists())


class PrebindPaintTest(unittest.TestCase):
    """The host fixup that holds Pi's first frame until extensions are bound."""

    def bundle(self, root):
        package = root / "pi"
        chunks = package / "dist/bundle/chunks"
        chunks.mkdir(parents=True)
        (package / "package.json").write_text("{}")
        # The fixture is built from the module's own edit table, so it cannot drift from the patch.
        (chunks / "chunk-tui-HASH.js").write_text("".join(old for old, _ in prebind_paint.TUI_EDITS) + "tail;")
        (chunks / "chunk-mode-HASH.js").write_text("".join(old for old, _ in prebind_paint.MODE_EDITS) + "tail;")
        return package

    def test_patches_the_bundle_once_and_keeps_a_revertible_backup(self):
        with tempfile.TemporaryDirectory() as directory:
            package = self.bundle(Path(directory))
            chunks = package / "dist/bundle/chunks"
            before = {path.name: path.read_bytes() for path in chunks.glob("*.js")}
            status = prebind_paint.apply(package)
            self.assertTrue(status.startswith("patched"), status)
            self.assertEqual(prebind_paint.apply(package), "already patched", "a second deploy must not re-edit")
            self.assertIn(prebind_paint.TUI_PATCHED, (chunks / "chunk-tui-HASH.js").read_text())
            self.assertIn(prebind_paint.MODE_PATCHED, (chunks / "chunk-mode-HASH.js").read_text())
            for name in ("chunk-tui-HASH.js", "chunk-mode-HASH.js"):
                self.assertTrue((chunks / f"{name}{prebind_paint.BACKUP_SUFFIX}").is_file())
            prebind_paint.revert(package)
            self.assertEqual({path.name: path.read_bytes() for path in chunks.glob("*.js")}, before,
                             "revert restores the exact bundle")

    def test_refuses_an_unfamiliar_bundle_and_leaves_it_untouched(self):
        with tempfile.TemporaryDirectory() as directory:
            chunks = Path(directory) / "pi/dist/bundle/chunks"
            chunks.mkdir(parents=True)
            (chunks / "chunk.js").write_text("renderRequested=!1;")
            before = (chunks / "chunk.js").read_bytes()
            status = prebind_paint.apply(chunks.parents[2])
            self.assertTrue(status.startswith("refused"), status)
            self.assertEqual((chunks / "chunk.js").read_bytes(), before)


class LaunchWarmUpTest(unittest.TestCase):
    """The deploy primes the caches so the next launch is not the cold one."""

    def test_warm_up_runs_the_extension_path_detached(self):
        with mock.patch.object(sync.shutil, "which", return_value="/usr/bin/pi"), \
             mock.patch.object(sync.subprocess, "Popen") as popen:
            sync.warm_launch_caches()
        args = popen.call_args[0][0]
        self.assertEqual(args[1:], ["-p", "", "--no-session"],
                         "the warm-up must load extensions, not just start node")
        self.assertTrue(popen.call_args[1].get("start_new_session"), "a deploy must not wait for it")

    def test_warm_up_is_skippable_and_never_fails_a_deploy(self):
        with mock.patch.dict(os.environ, {"EGREGORE_NO_WARM_LAUNCH": "1"}), \
             mock.patch.object(sync.subprocess, "Popen") as popen:
            sync.warm_launch_caches()
        popen.assert_not_called()
        with mock.patch.object(sync.shutil, "which", return_value="/usr/bin/pi"), \
             mock.patch.object(sync.subprocess, "Popen", side_effect=OSError("boom")):
            sync.warm_launch_caches()


if __name__ == "__main__":
    unittest.main()
