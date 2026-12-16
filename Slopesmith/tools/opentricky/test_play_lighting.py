"""Synthetic placement records for the browser converter."""
import struct
import unittest
from web.play_lighting import copy_lighting, reference_records


class CourseLightTests(unittest.TestCase):
    def setUp(self):
        self.target = bytearray(range(144))
        struct.pack_into("<I", self.target, 64, 17)
        self.row = dict(i=1, m=17, n="lamp", la=[10, 11, 12], lk=list(range(1, 10)))
        self.names = ["helper", "lamp"]
        self.records = [bytearray(144), self.target]

    def test_colour_order_and_moved_box(self):
        native, indices = reference_records([self.row, self.row], self.records, self.names)
        self.assertEqual(indices, [1])
        self.assertEqual(len(native), 256)
        self.assertEqual(struct.unpack_from("<16f", native, 128),
                         (1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0, 10, 11, 12, 0))
        self.assertEqual(native[204:228], self.target[76:100])

    def test_preserve_missing_or_mismatched_sources(self):
        rows = [dict(self.row, **patch) for patch in
                (dict(n="tree"), dict(m=1), dict(i=-1), dict(i=2), dict(la=[]), dict(lk=None),
                 dict(la=[1, 2, float("nan")]))]
        self.assertEqual(reference_records(rows, self.records, self.names), (b"", []))

    def test_only_light_fields_replaced(self):
        before = bytes(self.target)
        copy_lighting(self.records, [1], bytes([11])*144)
        self.assertEqual(self.records[0], bytes(144))
        self.assertEqual(self.target, before[:116]+bytes([11])*4+before[120:124]+bytes([11])*12+before[136:])
