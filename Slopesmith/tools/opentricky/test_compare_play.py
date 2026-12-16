"""Synthetic checks for the optional desktop versus browser comparison."""
import struct
from types import SimpleNamespace
import unittest

from compare_play import detail_fingerprint, gameplay
from detail import HEADER, MESH, IMAGE


def detail(zero, last_pixel=1, flags=4, vertex=2):
    at = HEADER.size + MESH.size + IMAGE.size
    points = struct.pack("<24f", zero, *range(1, 24))
    faces = struct.pack("<3I", 0, 1, vertex)
    image = bytes([10, 9, 8, last_pixel])
    table = MESH.pack(0, 3, 0, 3, at, 3, at+len(points), flags, bytes(32))
    table += IMAGE.pack(0, 1, 1, 1, 1, 1, 0, at+len(points)+len(faces), len(image))
    body = table + points + faces + image
    return HEADER.pack(b"OTD1", HEADER.size, HEADER.size+len(body), 1, 1, 0, 0, 0) + body


class ComparePlay(unittest.TestCase):
    def test_signed_zero_topology_and_pixels(self):
        a = detail_fingerprint(detail(0.))
        self.assertEqual(a, detail_fingerprint(detail(-0.)))
        for changed in (detail(.25), detail(0., flags=5), detail(0., last_pixel=2), detail(0., vertex=1)):
            self.assertNotEqual(a, detail_fingerprint(changed))
        with self.assertRaisesRegex(ValueError, "Invalid desktop"):
            detail_fingerprint(detail(0.)[:-1])

    def test_reindexed_shapes_and_effects(self):
        def rows(index, effect=b"move", shape=b"triangle"):
            prop = struct.pack("<ffHHihhhh", 0, 0, 0, 1, -1, 1, index, index, 0)
            slot = struct.pack("<7i", index, *[-1]*6)
            pad = [None]*index
            return list(gameplay(SimpleNamespace(props=[prop], states=[0], collision=pad+[shape],
                                                 slots=pad+[slot], effects=pad+[[effect]])))
        self.assertEqual(rows(0), rows(12))
        self.assertNotEqual(rows(0), rows(12, effect=b"wrong"))
        self.assertNotEqual(rows(0), rows(12, shape=b"wrong"))
