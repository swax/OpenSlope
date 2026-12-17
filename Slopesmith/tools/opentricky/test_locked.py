"""Exercise the public submodule and converter pins without network access."""
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from web import locked


def fixture(root):
    remote = root / "fixture.git"
    subprocess.run(["git", "init", "--quiet", "--bare", remote], check=True)
    git = ["git", "-C", remote]
    commits = []
    for value in ("tested", "different"):
        data = (f"commit refs/heads/main\ncommitter Fixture <test@example.invalid> 1700000000 +0000\n"
                f"data {len(value)}\n{value}\n"
                + ("from " + commits[0] + "\n" if commits else "")
                + f"M 100644 inline player.txt\ndata {len(value)}\n{value}\n\ndone\n")
        subprocess.run([*git, "fast-import", "--quiet"], input=data.encode(), check=True)
        commits.append(subprocess.check_output([*git, "rev-parse", "refs/heads/main"], text=True).strip())
    return remote, commits


class LockedSourcesTests(unittest.TestCase):
    def test_lock_requires_full_ids_and_a_matching_sdk(self):
        original = locked.LOCK.read_text(encoding="utf8")
        with TemporaryDirectory() as folder, patch.object(locked, "player_commit", return_value="a" * 40):
            pins, revision, stamp = locked.read_lock()
            self.assertEqual(set(pins), {"converter", "emsdk"})
            root = Path(folder)
            lock = root / "versions.json"
            with patch.object(locked, "LOCK", lock):
                lock.write_bytes(original.replace("\n", "\r\n").encode())
                self.assertEqual(locked.read_lock(), (pins, revision, stamp))
                with self.assertRaisesRegex(SystemExit, "Activate emsdk"):
                    with locked.build(root, root / "missing", 1):
                        self.fail("An SDK mismatch must stop before fetching sources")
                for bad in ("main", "feature/web-play", "a" * 39, "0" * 41):
                    pins["converter"]["commit"] = bad
                    lock.write_text(json.dumps(pins))
                    with self.assertRaisesRegex(ValueError, "full converter commit"):
                        locked.read_lock()

    def test_submodule_index_controls_snapshot_and_stamp(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            remote, commits = fixture(root)
            app = root / "Slopesmith"
            app.mkdir()
            subprocess.run(["git", "init", "--quiet", root], check=True)
            player = app / "OpenTricky"
            subprocess.run(["git", "clone", "-q", "-b", "main", remote, player], check=True)
            (player / "player.txt").write_text("local edit")
            (player / "generated").touch()

            def pin(commit):
                subprocess.run(["git", "-C", root, "update-index", "--add", "--cacheinfo",
                                "160000", commit, "Slopesmith/OpenTricky"], check=True)

            with patch.object(locked, "APP", app):
                with self.assertRaisesRegex(ValueError, "submodule"):
                    locked.read_lock()
                pin(commits[0])
                _, revision, stamp = locked.read_lock()
                self.assertEqual(revision, commits[0])
                source = locked.player_snapshot(root, revision)
                self.assertEqual((source / "player.txt").read_text(), "tested")
                self.assertFalse((source / "generated").exists())
                self.assertEqual((player / "player.txt").read_text(), "local edit")
                pin(commits[1])
                self.assertNotEqual(locked.read_lock()[2], stamp)

    def test_old_converter_commit_and_clean_rebuild_from_cache(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            remote, commits = fixture(root)
            cache = root / "cache"
            cache.mkdir()
            pin = dict(commit=commits[0], repository=remote.as_uri())
            for run in ("initial", "rebuild"):
                work = root / run
                work.mkdir()
                checkout = locked.converter_snapshot(cache, work, pin)
                self.assertEqual((checkout / "player.txt").read_text(), "tested")
                self.assertEqual([p.name for p in checkout.iterdir()], ["player.txt"])
                (checkout / "player.txt").write_text("edited")
                (checkout / "generated").touch()
                pin["repository"] = (root / "unavailable.git").as_uri()
