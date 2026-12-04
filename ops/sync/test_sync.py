"""Exercise actual git, npm and Pi using a disposable copy of the deployed revision,
or of this checkout when run from the repository."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
import apply
import sync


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


if __name__ == "__main__":
    unittest.main()
