import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


SOURCE = Path(__file__).resolve().parents[2]


class CalendarInstallerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="calendar-installer-test-")
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.repo, self.release = root / "repo", root / "release"
        self.repo.mkdir()
        (self.release / "deploy").mkdir(parents=True)
        for name in ("install-chatroom-updates.sh", "install-calendar-bundle.sh"):
            shutil.copyfile(SOURCE / "deploy" / name, self.release / "deploy" / name)
        self.git("init", "-b", "master")
        self.git("config", "user.name", "Installer Test")
        self.git("config", "user.email", "installer@example.test")
        (self.repo / ".gitignore").write_text(".env\ndata/\n")
        self.git("add", ".gitignore")
        self.commit("app.txt", "base\n", "base")
        self.base = self.git("rev-parse", "HEAD").stdout.strip()
        self.git("switch", "-c", "feat/notification-calendar")
        self.commit("app.txt", "calendar\n", "calendar")
        self.feature = self.git("rev-parse", "HEAD").stdout.strip()
        self.git("bundle", "create", str(self.release / "notification-calendar.bundle"),
                 self.base + "..feat/notification-calendar")
        self.git("switch", "master")
        (self.repo / ".env").write_text("PRIVATE_VALUE=kept\n")
        (self.repo / "data").mkdir()
        (self.repo / "data" / "keep.txt").write_text("existing data\n")

    def git(self, *args):
        return subprocess.run(["git", "-C", str(self.repo), *args], text=True,
                              capture_output=True, check=True)

    def commit(self, path, text, message):
        (self.repo / path).write_text(text)
        self.git("add", path)
        self.git("commit", "-m", message)

    def install(self):
        return subprocess.run(["bash", str(self.release / "deploy" / "install-chatroom-updates.sh"),
                               str(self.repo)], text=True, capture_output=True)

    def unchanged(self, head, branch):
        self.assertEqual(self.git("rev-parse", "HEAD").stdout.strip(), head)
        self.assertEqual(self.git("branch", "--show-current").stdout.strip(), branch)

    def test_merge_keeps_newer_commits_configuration_data_and_is_idempotent(self):
        self.commit("newer.txt", "newer local commit\n", "newer fix")
        latest = self.git("rev-parse", "HEAD").stdout.strip()
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual((self.repo / "app.txt").read_text(), "calendar\n")
        self.assertEqual((self.repo / "newer.txt").read_text(), "newer local commit\n")
        self.assertEqual((self.repo / ".env").read_text(), "PRIVATE_VALUE=kept\n")
        self.assertEqual((self.repo / "data" / "keep.txt").read_text(), "existing data\n")
        self.git("merge-base", "--is-ancestor", latest, "HEAD")
        self.git("merge-base", "--is-ancestor", self.feature, "HEAD")
        branch = self.git("branch", "--show-current").stdout.strip()
        self.assertTrue(branch.startswith("update/notification-calendar-"))
        head = self.git("rev-parse", "HEAD").stdout.strip()
        again = self.install()
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertIn("déjà présente", again.stdout)
        self.unchanged(head, branch)
        self.assertEqual(self.git("worktree", "list", "--porcelain").stdout.count("worktree "), 1)

    def test_dirty_worktree_is_refused_without_losing_changes(self):
        (self.repo / "app.txt").write_text("uncommitted edit\n")
        (self.repo / "notes.txt").write_text("untracked notes\n")
        result = self.install()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("modifications locales", result.stderr)
        self.unchanged(self.base, "master")
        self.assertEqual((self.repo / "app.txt").read_text(), "uncommitted edit\n")
        self.assertEqual((self.repo / "notes.txt").read_text(), "untracked notes\n")

    def test_conflict_is_detected_before_changing_active_branch_or_files(self):
        self.commit("app.txt", "different fix\n", "conflicting fix")
        latest = self.git("rev-parse", "HEAD").stdout.strip()
        result = self.install()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("copie temporaire", result.stderr)
        self.unchanged(latest, "master")
        self.assertEqual((self.repo / "app.txt").read_text(), "different fix\n")
        self.assertEqual(self.git("status", "--porcelain").stdout, "")
        self.assertEqual(self.git("worktree", "list", "--porcelain").stdout.count("worktree "), 1)

    def test_base_can_be_installed_without_a_merge_commit(self):
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.git("rev-parse", "HEAD").stdout.strip(), self.feature)
        self.assertEqual((self.repo / ".env").read_text(), "PRIVATE_VALUE=kept\n")
        self.assertEqual((self.repo / "data" / "keep.txt").read_text(), "existing data\n")

    def test_generic_bundle_selects_its_feature_branch(self):
        self.git("branch", "feat/temporary-password", self.feature)
        self.git("bundle", "create", str(self.release / "chatroom-update.bundle"),
                 self.base + "..feat/temporary-password")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(self.git("branch", "--show-current").stdout.strip().startswith("update/temporary-password-"))
        self.assertEqual((self.repo / "app.txt").read_text(), "calendar\n")

    def test_bundle_with_multiple_heads_is_refused(self):
        self.git("branch", "feat/temporary-password", self.feature)
        self.git("bundle", "create", str(self.release / "chatroom-update.bundle"),
                 self.base + "..feat/temporary-password", "feat/notification-calendar")
        result = self.install()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("exactement une branche", result.stderr)
        self.unchanged(self.base, "master")


if __name__ == "__main__":
    unittest.main()
