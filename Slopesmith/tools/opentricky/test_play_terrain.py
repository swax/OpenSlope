"""Check the ephemeral grid cache with synthetic 448-byte patch records."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np
from types import SimpleNamespace
from web.play_terrain import memoize, native_terrain, same_terrain, set_fall_limit


class FallLimitTests(unittest.TestCase):
    def test_only_the_lowest_height_changes(self):
        # .ltg header: four version bytes, then the low and high corners.
        grid = bytes(4)+np.array([-7, -8, -234000, 9, 10, 11], "<f4").tobytes()+b"cells"
        limited = set_fall_limit(grid, -4600)
        np.testing.assert_array_equal(np.frombuffer(limited, "<f4", 6, 4), [-7, -8, -4600, 9, 10, 11])
        self.assertEqual((limited[:12], limited[16:]), (grid[:12], grid[16:]))


class TerrainCacheTests(unittest.TestCase):
    def test_restore_shared_retail_tile_and_its_directions_only_on_matching_geometry(self):
        def course():
            return SimpleNamespace(n={"patch": 1, "pal": 1}, off={"patch": 0, "pal": 720}, d=bytearray(732))
        x, native = course(), course()
        x.d[380] = 44
        for start in (0, 450, 452, 705, 727):
            native.d[start] = 13
        self.assertTrue(same_terrain(x, native))
        output = native_terrain(x, native, x.d)
        self.assertEqual([output[k] for k in (0, 450, 452, 705, 727, 380)], [13]*5+[44])
        self.assertEqual(x.d[450], 0)
        for start in (16, 80, 360, 448):
            changed = course()
            changed.d[start:start+4] = bytes([1, 0, 32, 64])
            self.assertFalse(same_terrain(changed, native))

    def test_layout_tolerance_is_measured_on_control_points(self):
        def course():
            return SimpleNamespace(n={"patch": 1}, off={"patch": 0}, d=bytearray(720))
        x, native = course(), course()
        power = np.frombuffer(x.d, "<f4", 64, 80).reshape(16, 4)[::-1]
        # Move only the control point (2, 2) by 1.25 mm.
        power[[10, 11, 14, 15], 0] = [1.125, -1.125, -1.125, 1.125]
        self.assertTrue(same_terrain(x, native))
        power[0, 1] = 0.3
        self.assertFalse(same_terrain(x, native))
        power[0, 1] = np.nan
        self.assertFalse(same_terrain(x, native))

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
