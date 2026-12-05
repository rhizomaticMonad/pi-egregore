import io
import unittest
from contextlib import redirect_stderr, redirect_stdout

import remote


class RemoteDevTest(unittest.TestCase):
    def test_script_uses_a_detached_worktree_and_the_dev_launcher(self):
        body = remote.script("wip/portal")
        self.assertIn('dst="$HOME/.local/share/pi-egregore-dev/wip-portal"', body)
        self.assertIn('git -C "$src" fetch --quiet origin wip/portal', body)
        self.assertIn('git -C "$dst" checkout --detach "$rev"', body)
        self.assertIn('pi -ne -e "$dst" -e "$dst/personal"', body)

    def test_builds_rex_and_ssh_commands(self):
        rex = remote.command("studio", "wip/portal", "rex")
        self.assertEqual(rex[:5], ["rex", "-S", "studio", "run", "--focus=false"])
        self.assertIn("pi -ne", rex[-1])
        ssh = remote.command("user@host", "wip/portal", "ssh")
        self.assertEqual(ssh[:2], ["ssh", "-t"])
        self.assertEqual(ssh[2], "user@host")
        self.assertTrue(ssh[3].startswith("sh -lc "), "ssh must not depend on a POSIX login shell")
        self.assertIn("pi -ne", ssh[3])

    def test_rejects_unsafe_names(self):
        self.assertTrue(remote.valid_host("studio"))
        self.assertFalse(remote.valid_host("bad host"))
        self.assertTrue(remote.valid_branch("wip/portal"))
        self.assertFalse(remote.valid_branch("wip;rm"))
        self.assertFalse(remote.valid_branch("a..b"))
        self.assertFalse(remote.valid_branch("-main"))

    def test_dry_run_prints_the_command_and_fails_cleanly(self):
        with redirect_stdout(io.StringIO()) as output:
            self.assertEqual(remote.main(["--host", "studio", "--branch", "wip/portal", "--dry-run"]), 0)
        self.assertIn("rex -S studio run", output.getvalue())
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()) as error:
            self.assertEqual(remote.main(["--host", "bad host", "--branch", "wip/portal"]), 2)
        self.assertIn("Invalid host", error.getvalue())


if __name__ == "__main__":
    unittest.main()
