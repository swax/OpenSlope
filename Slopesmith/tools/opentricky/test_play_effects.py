"""Browser effects follow the same spline lifecycle as Snowknife."""
import unittest
from web.play_effects import export_nodes


class MoverEffects(unittest.TestCase):
    def setUp(self):
        self.mover = {"mainType": 2, "payload": {"type2": {"SubType": 1, "SplineAnimation": {}}},
                      "references": {"spline": "test"}}
        self.guard = {"mainType": 5, "payload": {"type5": {"U0": 3, "U1": 0.0, "U2": 0}}}
        self.wait = {"mainType": 0, "payload": {"type0": {"SubType": 2, "Debounce": -1.0}}}

    def test_guard_movers_once_without_changing_the_source(self):
        extra = {"mainType": 0, "payload": {"type0": {"SubType": 256}}}
        graph = {"nodes": [self.mover, extra, self.mover]}
        rows = list(export_nodes(graph))
        self.assertEqual(rows, [self.guard, self.wait, self.mover, extra, self.mover])
        self.assertEqual(graph["nodes"], [self.mover, extra, self.mover])
        self.assertEqual(list(export_nodes({"nodes": rows})), rows)

    def test_preserve_native_timing_and_exclude_ps2_hud(self):
        timed = {"mainType": 0, "payload": {"type0": {"SubType": 2, "Debounce": 4.0}}}
        native = [self.guard, timed, self.mover]
        self.assertEqual(list(export_nodes({"nodes": [{"mainType": 12}, *native]})), native)

    def test_no_mover_for_other_emitters_or_spline_references(self):
        nodes = [{"mainType": 2, "payload": {"type2": {"SubType": 0}}},
                 {"mainType": 25, "payload": {"Spline": {"SplineIndex": 1}}}]
        self.assertEqual(list(export_nodes({"nodes": nodes})), nodes)
        self.assertEqual(list(export_nodes({})), [])
