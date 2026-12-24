"""Browser course logic retains only shapes referenced by placed objects."""
import struct
import unittest

import nc_ssf
from web.course_logic import PROPS, compact_references, effects


def prop(mode=0, index=-1):
    return PROPS.pack(0.0, 0.0, 0, 0, 0, mode, index, -1, 0)


class GatedClipTests(unittest.TestCase):
    def setUp(self):
        self.logic = nc_ssf.SSF()
        self.logic.states = [0, 1]
        self.logic.props = [PROPS.pack(1.0, 0.5, 0, 0, 12, 1, 0, 0, 0), prop()]
        self.logic.slots = [struct.pack("<7i", 0, *([-1] * 6))]
        player = struct.pack("<3i", 0, 44, 257) + bytes(32)
        grant = struct.pack("<3if", 3, 16, 2, 30)
        self.call = struct.pack("<4i", 7, 16, 0, 1)
        self.unrelated = struct.pack("<4i", 7, 16, 0, 0)
        self.logic.effects = [[player, grant], [grant], [self.call, self.unrelated]]
        self.logic.functions = [(b"landing", [self.call])]
        self.edit = {"index": 0, "hide": True, "replacementId": "kicker"}
        self.ext = {"bakedGroups": {"kicker": ["new"]}, "propClips": {"kicker": {"clipFrames": 30}}}

    def convert(self):
        doc = {"extensions": {"slopesmith": self.ext}}
        return effects(doc, self.logic, {"instances": [self.edit]}, ["old", "trigger"],
                       [{"InstanceName": "other"}, {"InstanceName": "new"}], {0}, 0)

    def test_reskin_keeps_player_surface_and_grants(self):
        self.assertEqual(self.convert(), ({3: (0, False)}, {3: (1, 12)}))
        redirected = struct.pack("<4i", 7, 16, 3, 1)
        self.assertEqual(self.logic.effects[2], [redirected, self.unrelated])
        self.assertEqual(self.logic.functions[0][1], [redirected])

    def test_removed_disabled_and_ambiguous_replacements_are_left_alone(self):
        self.edit["effectRemoved"] = True
        self.assertEqual(self.convert(), ({}, {}))
        del self.edit["effectRemoved"]
        self.ext["attachments"] = [{"enabled": False, "target": {"id": "kicker"}}]
        self.assertEqual(self.convert(), ({}, {}))
        del self.ext["attachments"]
        self.ext["bakedGroups"]["kicker"].append("missing")
        self.assertEqual(self.convert(), ({}, {}))
        self.assertEqual(self.logic.effects[2][0], self.call)

    def test_static_replacement_does_not_inherit_a_player(self):
        del self.ext["propClips"]
        self.assertEqual(self.convert(), ({}, {}))
        self.assertEqual(self.logic.effects[2][0], self.call)


class CompactLogicTests(unittest.TestCase):
    def test_active_collision_and_physics_keep_their_shapes(self):
        logic = nc_ssf.SSF()
        logic.collision = [[], [()], []]
        logic.physics = [[], [()]]
        logic.props = [prop(1, 0), prop(1, 2), prop(3, 1), prop()]
        logic.states = [1, 2, 3, 1]

        compact_references(logic)

        self.assertEqual(logic.states, [0, 1, 2, 0])
        self.assertEqual(logic.collision, [[]])
        self.assertEqual(logic.physics, [[()]])
        self.assertEqual([PROPS.unpack(p)[5:7] for p in logic.props],
                         [(1, 0), (3, 0), (0, -1)])

    def test_invalid_active_shape_is_rejected(self):
        logic = nc_ssf.SSF()
        logic.props = [prop(1, 9)]
        logic.states = [0]
        with self.assertRaisesRegex(ValueError, "missing collision"):
            compact_references(logic)


if __name__ == "__main__":
    unittest.main()
