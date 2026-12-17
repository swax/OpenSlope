"""Synthetic static reference meshes. No game assets or converter required."""
import base64
import unittest
from types import SimpleNamespace

import numpy as np
from web.play_reference import collision, disc_targets, replacements, surface


def encode(values, dtype="<f4"):
    return base64.b64encode(np.asarray(values, dtype).tobytes()).decode()


class ReferenceModels(unittest.TestCase):
    def setUp(self):
        self.mesh = dict(pos=encode([[0, 0, 0], [1, 0, 0], [0, 1, 0]]),
                         idx=encode([0, 1, 2], "<u4"), nor=encode([[0, 0, 1]]*3),
                         uv=encode([[0, 0], [1, 0], [0, 1]]))

    def test_render_data_preserves_order_and_local_uvs(self):
        pos, uv, n, faces = surface(self.mesh)
        self.assertEqual(pos[-1], [0, 1, 0])
        self.assertEqual(uv[1], [1, 0])
        self.assertEqual(n[0], [0, 0, 1])
        self.assertEqual(faces, [[(0, 0, 0), (1, 1, 1), (2, 2, 2)]])
        self.assertEqual(replacements(None, [], set(), {}), ({}, {}, {}))

    def test_unedited_disc_effects_follow_unique_names_only(self):
        data = bytearray(3 * 144)
        data[144+64] = 119
        x = SimpleNamespace(d=data, off={"inst": 0})
        names = ["proxy", "sign", "proxy"]
        ps2 = dict(index=0, model=116, name="sign")
        keys = dict(screen=ps2, unresolved=dict(ps2, name="missing"), ambiguous=dict(ps2, name="proxy"))
        rev = {"effectTargets": keys, "instances": []}
        targets = disc_targets(rev, x, names)["effectTargets"]
        self.assertEqual(targets["screen"], dict(index=1, model=119, name="sign"))
        self.assertEqual(keys["screen"]["index"], 0)
        for key in ("unresolved", "ambiguous"):
            self.assertIs(targets[key], keys[key])
        edited = dict(rev, instances=[dict(ps2, hide=True)])
        self.assertIs(disc_targets(edited, x, names), edited)

    def test_collision_filters_degenerate_triangles(self):
        faces, points, normals = collision(dict(self.mesh, idx=encode([0, 0, 1, 0, 1, 2], "<u4")))
        self.assertEqual(faces, [0, 1, 2])
        self.assertEqual(np.frombuffer(points, "<f4").reshape(3, 4)[:, 3].tolist(), [1, 1, 1])
        self.assertEqual(np.frombuffer(normals, "<f4").tolist(), [0, 0, 1, 0])

    def test_invalid_replacements(self):
        with self.assertRaises(ValueError):
            collision(dict(self.mesh, idx=encode([0, 1, 3], "<u4")))
        with self.assertRaises(ValueError):
            collision(dict(self.mesh, idx=encode([0, 1, 1], "<u4")))
        with self.assertRaises(ValueError):
            surface(dict(self.mesh, uv=encode([1, 0])))
        with self.assertRaises(ValueError):
            surface(dict(self.mesh, nor=encode([[float("nan"), 0, 0]]*3)))
