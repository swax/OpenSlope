"""Browser course logic retains only shapes referenced by placed objects."""
import unittest

import nc_ssf
from web.course_logic import PROPS, compact_references


def prop(mode=0, index=-1):
    return PROPS.pack(0.0, 0.0, 0, 0, 0, mode, index, -1, 0)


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
