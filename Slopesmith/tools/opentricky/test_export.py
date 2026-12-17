"""Small, redistributable format and geometry tests. No disc, converter or GPU needed."""
import json
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

import numpy as np
from PIL import Image

import atlas

from build import source_folder, write_package
from detail import Detail, HEADER, IMAGE, MESH, key, mipchain
from geometry import child, equivalent, geometry, group_models


class MapTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        (self.root / "Meshes").mkdir()
        (self.root / "Meshes/a.obj").write_text(
            "v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\n" +
            "vn 0 0 1\n"*3 + "f 1/1/1 2/2/2 3/3/3\n"
        )
        self.mesh = {"MeshPath": "a.obj", "MaterialID": 0}

    def test_equivalent_models_keep_all_placements(self):
        model = {"ModelName": "A", "ModelObjects": [{"MeshData": [self.mesh]}]}
        variants = [model, dict(model, ModelName="B"), dict(model, Unknown3=2),
                    dict(model, ModelObjects=[{"MeshData": [dict(self.mesh, MaterialID=1)]}])]
        rows = [{"ModelID": i, "EffectSlotIndex": i} for i in range(4)]
        models, poses, _ = group_models(self.root, variants, rows)
        self.assertEqual(len(models), 3)
        self.assertEqual(len(poses), 4)
        self.assertEqual([r["ModelID"] for r in rows], [0, 0, 1, 2])
        self.assertEqual([r["EffectSlotIndex"] for r in rows], list(range(4)))

    def test_web_mesh_matches_canonical_obj(self):
        # Same position, normal, UV and index conventions as the editor.
        vertices = np.array([[0, 0, 0, 0, 0, 1, 0, 0],
                             [1, 0, 0, 0, 0, 1, 1, 0],
                             [0, 1, 0, 0, 0, 1, 0, 1]], dtype="<f4")
        raw = struct.pack("<4sII", b"OTM1", 3, 3) + vertices.tobytes() + struct.pack("<3I", 0, 1, 2)
        path = self.root / "Meshes/a.otm"
        path.write_bytes(raw)
        mesh = dict(self.mesh, MeshPath=path.name)
        expected = geometry(self.root, self.mesh)
        for actual, wanted in zip(geometry(self.root, mesh), expected, strict=True):
            np.testing.assert_array_equal(actual, wanted)
        for damaged in (b"", b"BAD!" + raw[4:], raw[:-1], raw[:-4] + struct.pack("<I", 3),
                        raw[:12] + struct.pack("<f", float("nan")) + raw[16:]):
            path.write_bytes(damaged)
            with self.assertRaisesRegex(ValueError, "Invalid packed geometry"):
                geometry(self.root, mesh)

    def test_baked_light_capability(self):
        v, idx = geometry(self.root, self.mesh)
        raw = struct.pack("<4sII", b"OTM2", 3, 3) + v.tobytes() + idx.tobytes()
        strip = struct.pack("<3H", 0, 1, 2)
        course = type("Course", (), {"off": {"secB": 0}, "d": bytes(44)})
        variants = []
        detail, fallback = Detail(vertex_lighting=True), Detail()
        for i in (0, 1, 0):
            mesh = dict(self.mesh, MeshPath=f"light{i}.otm")
            path = self.root / "Meshes" / mesh["MeshPath"]
            light = bytes([i, 32, 128, 255]) * 3
            path.write_bytes(raw + light)
            variants.append({"ModelName": "sign", "ModelObjects": [{"MeshData": [mesh]}]})
            self.assertEqual(geometry(self.root, mesh, with_light=True)[2], light)
            fallback.mesh(self.root, course, 7, mesh, strip, "opaque")
            if i == 0:
                detail.mesh(self.root, course, 7, mesh, strip, "opaque")
            else:
                with self.assertRaisesRegex(ValueError, "different HD meshes"):
                    detail.mesh(self.root, course, 7, mesh, strip, "opaque")
        self.assertEqual(fallback.meshes[strip][7], 7 << 16)
        self.assertEqual(detail.meshes[strip][7], (7 << 16) | 8)
        off = detail.meshes[strip][4] + 32*len(v)
        self.assertEqual(detail.payload[off:off+12], light)
        self.assertEqual(len(group_models(self.root, variants, [])[0]), 1)
        rows = [{"ModelID": i} for i in range(3)]
        self.assertEqual(len(group_models(self.root, variants, rows, vertex_lighting=True)[0]), 2)
        self.assertEqual([row["ModelID"] for row in rows], [0, 1, 0])
        path.write_bytes(raw + light[:-1])
        with self.assertRaisesRegex(ValueError, "Invalid packed geometry"):
            geometry(self.root, mesh)

    def test_basis(self):
        v = np.column_stack((np.eye(3), np.eye(3)))
        scaled = v.copy()
        scaled[:, 0] *= 2
        self.assertIsNone(equivalent(v, scaled, False))
        np.testing.assert_allclose(equivalent(v, scaled, True), np.diag([2, 1, 1]))
        scaled[:, 3:] *= -1
        self.assertIsNone(equivalent(v, scaled, True))

    def test_safe_paths(self):
        with self.assertRaises(ValueError):
            child(self.root, "../outside.png")
        with ZipFile(self.root/"bad.zip", "w") as archive:
            archive.writestr("../test", b"")
        with self.assertRaises(ValueError):
            source_folder(self.root/"bad.zip", self.root)

    def test_detail_pair(self):
        detail = Detail()
        strip = struct.pack("<3H", 0, 1, 2)
        course = type("Course", (), {"off": {"secB": 0}, "d": bytes(44)})
        detail.mesh(self.root, course, 7, self.mesh, strip, "cutout")
        page = dict(w=8, h=8, type=0x60, data=bytes(32))
        chain = mipchain(np.zeros((2, 4, 4), "u1"), "opaque")
        detail.image(page, chain, "opaque")
        detail.image(page, chain, "opaque")
        blob = detail.encode(b"guest")
        self.assertEqual(HEADER.unpack_from(blob),
                         (b"OTD1", 40, len(blob), 1, 1, 0, key(b"guest"), key(blob[40:])))
        mesh = MESH.unpack_from(blob, 40)
        self.assertEqual(blob[mesh[2]:mesh[2]+6], strip)
        self.assertEqual(mesh[7], (7 << 16) | 4)
        image = IMAGE.unpack_from(blob, 40+MESH.size)
        self.assertEqual(image[3:6], (4, 2, 3))
        self.assertEqual(image[7] % 16, 0)
        self.assertEqual(image[8], (8+2+1)*4)
        with self.assertRaises(ValueError):
            detail.image(page, mipchain(np.full((2, 4, 4),255,"u1"), "opaque"), "opaque")

    def test_distinct_hd_bindings_preserve_compact_pixels(self):
        block = struct.pack("<HHI", 0xf800, 0x001f, 0xe4e4e4e4)
        for fmt in (0x60, 0x61):
            detail = Detail()
            raw = (block if fmt == 0x60 else bytes(range(8)) + block) * 5
            tail = b"\xff" * 16
            data = raw + bytes(-len(raw) % 16) + tail
            page = dict(w=8, h=8, mips=1, type=fmt, data=data)

            def decode(entry):
                kind = 1 if entry["type"] == 0x60 else 2
                off = 32 * kind
                return [Image.frombytes("RGBA", (n,n), entry["data"][i:], "bcn", (kind,)).tobytes()
                        for n, i in ((8, 0), (4, off))]

            keys = set()
            for i in range(6):
                chain = mipchain(np.full((16,16,4), i, "u1"), "opaque")
                bound = detail.image(page, chain, "opaque", reencode=True)
                self.assertEqual(decode(bound), decode(page))
                self.assertTrue(bound["data"].endswith(tail))
                self.assertEqual(detail.image(page, chain, "opaque", reencode=True), bound)
                sig = key(bound["data"][:32 if bound["type"] == 0x60 else 64])
                keys.add(sig)
                offset, size = detail.images[sig][-2:]
                self.assertEqual(detail.payload[offset:offset+size], chain[-1])
            self.assertEqual(len(keys), 6)
            self.assertEqual(len(detail.images), 6)
            self.assertEqual(page["data"], data)

    def test_compact_package(self):
        output = self.root/"level.zip"
        (self.root/"Slopesmith.json").write_text(json.dumps(dict(level="Test", title="Test course")))
        write_package(self.root, output, b"compact", None)
        with ZipFile(output) as archive:
            self.assertEqual(sorted(archive.namelist()), ["Test/Slopesmith.json", "Test/custom.big"])

    def test_terrain_pairing_retains_pixels_and_direction(self):
        dest = self.root / "staged"
        dest.mkdir()
        (self.root / "Textures").mkdir()
        rows = []
        for i, name in enumerate(["a.png", "b.png", "tiled.png"]):
            Image.new("RGB", (16, 16), (15*i, 21, 8)).save(self.root/"Textures"/name)
            rows.append(dict(TexturePath=name, UVPoints=[[2 if i == 2 else 1, -1], [0, 0]]))
        source = self.root / "Patches.json"
        source.write_text(json.dumps({"Patches": rows}))
        pairs = atlas.pair_pages(self.root, dest, target=2)
        name, pair = next(iter(pairs.items()))
        tiles = atlas.pixels(self.root, pair)
        self.assertEqual(tiles.shape, (16, 36, 4))
        np.testing.assert_array_equal(tiles[0, :, 0], [0]*18 + [15]*18)
        staged = (dest/"Patches.json").read_text()
        self.assertIn('"TexturePath":"', staged)
        a, b, untouched = json.loads(staged)["Patches"]
        self.assertEqual([a["TexturePath"], b["TexturePath"]], [name, name])
        self.assertEqual(a["UVPoints"], [[17/36, -1], [1/36, 0]])
        self.assertEqual(b["UVPoints"], [[35/36, -1], [19/36, 0]])
        self.assertEqual(untouched, rows[2])
        self.assertEqual(json.loads(source.read_text())["Patches"], rows)
