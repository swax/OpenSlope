"""Check the ephemeral grid cache with synthetic 448-byte patch records."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np
from web.play_terrain import memoize


class TerrainCacheTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name)
        self.palette = np.eye(3, dtype="<f4")
        self.raws = [bytearray(448), bytearray(448)]
        self.raws[1][200] = 17
        self.calls = 0
        self.expected = np.arange(256, dtype="<u2").reshape(2, 2, 64)
        self.generate = memoize(self.compute, self.work, lambda _message: None)
        self.generate(self.raws, self.palette)
        self.previous = self.work / "previous.grids"
        (self.work / "current.grids").rename(self.previous)

    def compute(self, raws, _palette):
        self.calls += 1
        return [(g[0], g[1]) for g in self.expected[:len(raws)]], {"computed": True}

    def test_surface_and_lightmap_edits_reuse_all_indices_exactly(self):
        self.raws[0][0] ^= 1
        self.raws[1][424] ^= 1
        indices, _ = self.generate(self.raws, self.palette)
        self.assertEqual(self.calls, 1)
        self.assertEqual(indices.tobytes(), self.expected.tobytes())

    def test_uv_seams_control_points_order_and_palette_invalidate_together(self):
        for offset in (16, 79, 80, 335):
            self.raws[0][offset] ^= 1
            self.assertTrue(self.generate(self.raws, self.palette)[1]["computed"])
            self.raws[0][offset] ^= 1
        self.assertTrue(self.generate(self.raws[::-1], self.palette)[1]["computed"])
        self.assertTrue(self.generate(self.raws[:1], self.palette)[1]["computed"])
        self.assertTrue(self.generate(self.raws, -self.palette)[1]["computed"])
        self.previous.write_bytes(self.previous.read_bytes()[:-1])
        self.assertTrue(self.generate(self.raws, self.palette)[1]["computed"])
        self.assertEqual(self.calls, 9)
