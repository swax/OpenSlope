"""Synthetic start and race path records. No game data or converter required."""
import struct
import unittest
from web.practice import extend


def sample(n, prefix):
    data = prefix * n
    return (struct.pack("<4s5I6I", b"\x0a" * 4, 2, 0, 32 + len(data), n, 6, *range(6))
            + data + b"checkpoint events")


class PracticeStart(unittest.TestCase):
    def test_append_six_without_changing_the_race_line_or_existing_routes(self):
        original = sample(9, b"original")
        new = extend(original, sample(6, b"practice"))
        offset, count, slots = struct.unpack_from("<3I", new, 12)
        self.assertEqual((count, slots), (15, 6))
        self.assertEqual(struct.unpack_from("<6I", new, 24), tuple(range(9, 15)))
        self.assertEqual(new[48:16 + offset], b"original" * 9 + b"practice" * 6)
        self.assertEqual(new[16 + offset:], b"checkpoint events")

    def test_invalid_layout(self):
        regular = sample(6, b"path")
        for bad in (b"", regular[:50], b"invalid" + regular[7:]):
            with self.assertRaises(ValueError):
                extend(bad, regular)
        with self.assertRaises(ValueError):
            extend(regular, sample(8, b"path"))
