"""Exercise the opt-in Git lock without network access or a private checkout."""
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from web import locked


class LockedSourcesTests(unittest.TestCase):
    def test_lock_requires_full_ids_and_a_matching_sdk(self):
        pins, stamp = locked.read_lock()
        original = locked.LOCK.read_text(encoding="utf8")
        with TemporaryDirectory() as folder:
            root = Path(folder)
            lock = root / "versions.json"
            with patch.object(locked, "LOCK", lock):
                lock.write_bytes(original.replace("\n", "\r\n").encode())
                self.assertEqual(locked.read_lock(), (pins, stamp))
                with self.assertRaisesRegex(SystemExit, "Activate emsdk"):
                    with locked.build(root, root / "missing", 1):
                        self.fail("An SDK mismatch must stop before fetching sources")
                for bad in ("main", "feature/web-play", "a" * 39, "0" * 41):
                    pins["player"]["commit"] = bad
                    lock.write_text(json.dumps(pins))
                    with self.assertRaisesRegex(ValueError, "full player commit"):
                        locked.read_lock()

    def test_old_commit_and_clean_rebuild_from_cache(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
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
            cache = root / "cache"
            cache.mkdir()
            pin = dict(commit=commits[0], repository=remote.as_uri())
            for run in ("initial", "rebuild"):
                work = root / run
                work.mkdir()
                checkout = locked.snapshot(cache, work, "player", pin)
                self.assertEqual((checkout / "player.txt").read_text(), "tested")
                self.assertEqual([p.name for p in checkout.iterdir()], ["player.txt"])
                (checkout / "player.txt").write_text("edited")
                (checkout / "generated").touch()
                pin["repository"] = (root / "unavailable.git").as_uri()
