"""Authored Sled Storm level object and waypoints in ISO9660 and Mode 2 BIN."""

import json
import base64
import math
from pathlib import Path
import struct
import subprocess
import sys
import tempfile

from audio_import_test import disc
from import_test import refpack
from madtrix_import_test import raw_bin


BOOT = 'SLUS_203.63'  # repo-hygiene: allow[boot-elf] -- disc identity fixture
COURSE = 'SLEDSTORM_TRACK01'
PREFIX = '../art/tracks/track01/track01'


def level_archive(members):
    entries = [(name.encode(), refpack(data)) for name, data in members.items()]
    offset = table_size = 6 + sum(7 + len(name) for name, _ in entries)
    table = bytearray(b'\xc0\xfb' + struct.pack('>HH', table_size - 4, len(entries)))
    for name, data in entries:
        table.extend(offset.to_bytes(3, 'big') + len(data).to_bytes(3, 'big') + name + b'\0')
        offset += len(data)
    return table + b''.join(data for _, data in entries)


def elf(data, symbols, relocations):
    header = bytearray(64)
    header[:6] = b'\x7fELF\x01\x01'
    base = 64 + len(data)
    struct.pack_into('<I', header, 32, base)
    struct.pack_into('<HH', header, 46, 40, 5)
    names = bytearray(b'\0')
    records = bytearray(struct.pack('<IIIBBH', 0, 0, 0, 3, 0, 1))
    for name, offset in symbols:
        records.extend(struct.pack('<IIIBBH', len(names), offset, 4, 0x11, 0, 1))
        names.extend(name.encode() + b'\0')
    rels = b''.join(struct.pack('<II', at, 2) for at in relocations)
    data_section = struct.pack('<10I', 0, 1, 3, 0, 64, len(data), 0, 0, 16, 0)
    records_at = base + 200
    names_at = records_at + len(records)
    symtab = struct.pack('<10I', 0, 2, 0, 0, records_at, len(records), 3, 0, 4, 16)
    strtab = struct.pack('<10I', 0, 3, 0, 0, names_at, len(names), 0, 0, 1, 0)
    reltab = struct.pack('<10I', 0, 9, 0, 0, names_at + len(names), len(rels), 2, 1, 4, 8)
    return header + data, bytes(40) + data_section + symtab + strtab + reltab + records + names + rels


def shape(label, color):
    bank = bytearray(112)
    bank[:4] = b'SHPS'
    struct.pack_into('<II4s4sI', bank, 4, 168, 1, b'G275', label, 112)
    bank.extend(struct.pack('<IHHII', 0x1802, 4, 2, 0, 0) + bytes(8))
    bank.extend(struct.pack('<IHHII', 0x2021, 1, 1, 1, 0) + bytes(color) + bytes(12))
    return bank


def unpack(format_id, address, count, payload):
    return struct.pack('<HBB', 0xc000 | address, count, format_id) + payload + bytes(-len(payload) % 4)


def add_draw(data, relocs, payload, material=None):
    data.extend(bytes(-len(data) % 16))
    start = len(data)
    payload += bytes(-len(payload) % 16)
    data.extend(struct.pack('<4I', 0x60000000 | (len(payload) // 16), 0, 0, 0) + payload)
    tail = len(data)
    relocs.append(tail + 4)
    data.extend(struct.pack('<4I', 0x50000000, start, 0, 0))
    if material is not None:
        relocs.append(len(data) + 4)
        data.extend(struct.pack('<2I', 0x12, material))
    relocs.append(len(data) + 4)
    data.extend(struct.pack('<2I', 0x03000002, tail))


def polygon(sky=False):
    position = [(0, 0, .01), (.01, 0, .01), (0, .01, .01)] if sky else [
        (10000, 12000, 20000), (15000, 12000, 20000), (10000, 15000, 21000)
    ]
    header = unpack(0x6c, 0, 1, struct.pack('<4I', 3, 0, 0, 0))
    address = 22 if sky else 23
    for index in range(address - 3, address):
        header += unpack(0x6e, index, 1, bytes(4))
    uv = [(0, 0), (1, 0), (0, 1)]
    if sky:
        header += unpack(0x6c, address, 3, b''.join(struct.pack('<4f', *p, 1) for p in position))
        header += unpack(0x6c, 98, 3, b''.join(struct.pack('<4f', *t, 1, 0) for t in uv))
    else:
        header += unpack(0x79, address, 3, b''.join(struct.pack('<3H', *p) for p in position))
        header += unpack(0x75, 95, 3, b''.join(struct.pack('<2h', u * 4096, v * 4096) for u, v in uv))
    return header + unpack(0x6e, 174 if sky else 167, 3, bytes([64, 96, 128, 128]) * 3)


def backdrop(label, color, flare=False):
    data = bytearray(bytes(4) + label + bytes(8))
    rels = []
    add_draw(data, rels, polygon(sky=True), material=0)
    bank_at = len(data)
    data.extend(shape(label, color))
    symbols = [(f'__Shape::shape_{label.decode()}', bank_at + 112)]
    if flare:
        symbols.append(('Flare.sun_flare', len(data)))
        data.extend(struct.pack('<4f', 0.8, 0.6, 0, 0))
        symbols.append(('__Shape::shape_SFLR', len(data) + 112))
        data.extend(shape(b'SFLR', (248, 222, 196, 128)))
    obj, trailer = elf(data, symbols, rels)
    return obj + trailer


def scenery_frame(label, color, diffuse, ambient, addresses):
    data = bytearray(bytes(4) + label + bytes(8))
    pos, uv, tint = addresses
    rows = unpack(0x6c, 0, 1, bytes(16))
    for address in range(pos - 3, pos):
        rows += unpack(0x6e, address, 1, bytes(4))
    rows += unpack(0x78, pos, 3, struct.pack('<9f', 0, 0, 0, 1, 0, 0, 0, 1, 0))
    rows += unpack(0x74, uv, 3, struct.pack('<6f', 0, 1, 1, 1, 0, 0))
    rows += unpack(0x6e, tint, 1, bytes((*diffuse, 0)))
    rows += unpack(0x6e, tint + 1, 1, bytes((*ambient, 128)))
    rels = []
    add_draw(data, rels, rows, material=0)
    offset = len(data)
    data.extend(shape(label, color))
    obj, trailer = elf(data, [(f'__Shape::shape_{label.decode()}', offset + 112)], rels)
    return obj + trailer


def fog_script():
    data = bytearray(218)
    struct.pack_into('<I', data, 0, 1)
    struct.pack_into('<3I', data, 20, 4, 64, 54)
    data[64:118] = b'fog::colour\0fog::neardist\0fog::fardist\0fog::faramount\0'
    struct.pack_into('<2H4f', data, 0x96, 0, 2, .25, .5, .75, 1)
    for at, prop, opcode, value in [(0xaa, 0, 5, 10), (0xb6, 1, 3, 500), (0xc2, 2, 3, .75)]:
        struct.pack_into('<HIHf', data, at, prop, opcode, 1, value)
    struct.pack_into('<HI', data, 0xce, 3, 3)
    return data


def collision():
    floor = ((0, 10, -12, 1), (4, 12, -12, 1), (0, 10, -8, 1), (-.4472136, .8944272, 0, 0))
    wall = ((0, 10, -8, 1), (4, 12, -8, 1), (0, 13, -8, 1), (0, 0, 1, 0))
    return (
        struct.pack('<2I', 3, 2)
        + b''.join(struct.pack('<4f', *vector) for triangle in (floor, wall) for vector in triangle)
        + struct.pack('<4I', 1, 0, 2, 0)
    )


def track(malformed=False):
    data = bytearray(struct.pack('<6f', 64, 64, 64, -30, 0, -30) + bytes(12) + b'TILE' + bytes(8))
    positions = bytearray(82 * 6)
    for slot, row in enumerate((0, 8, 1, 7, 2, 6, 3, 5, 4)):
        for col in range(9):
            i = slot * 9 + col
            struct.pack_into('<3H', positions, i * 6, (8 - col) * 4096, (8 - row) * 512, row * 4096)
    tile = struct.pack('<I4f', 0x30000000, 128, 128, 128, 1)
    tile += unpack(0x79, 13, 82, positions) + bytes(16)
    tile += unpack(0x6e if not malformed else 0, 95, 82, bytes([64, 96, 128, 128]) * 82)
    tile += unpack(0x75, 177, 4, struct.pack('<8h', 1024, 4096, 8192, 4096, 1024, 0, 8192, 0))
    rels = []
    add_draw(data, rels, tile, material=32)
    add_draw(data, rels, polygon(), material=None)
    shape_at = len(data) + 112
    data.extend(shape(b'TILE', (235, 166, 70, 128)))
    geometry, trailer = elf(data, [('__SCALEDATA::scale_offset', 0), ('__Shape::shape_TILE', shape_at)], rels)

    route = bytearray(112 + 3 * 56)
    struct.pack_into('<I', route, 0, 30)
    struct.pack_into('<III', route, 28, 112, 1, 3)
    for i in range(3):
        struct.pack_into('<III3f', route, 112 + i * 56, 0, i, 1, -5, 3, -20 + i * 8)
    model_start = len(route)
    instance_start = model_start + 144
    struct.pack_into('<4I', route, 56, 2, model_start, 1, instance_start)
    route.extend(struct.pack('<72s72s', b'lighta', b'lightb') + bytes(220))
    struct.pack_into('<16f', route, instance_start, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -5, 8, -4, 1)
    struct.pack_into('<ff3I', route, instance_start + 112, 1, 0, 2, 0, 1)
    struct.pack_into('<2f', route, instance_start + 156, 0, .25)
    struct.pack_into('<2f', route, instance_start + 188, .25, 1)
    return {
        PREFIX + '.ord': geometry, PREFIX + '.orl': trailer, PREFIX + '.dat': route,
        PREFIX + '.scm': collision(),
        PREFIX + '_sky.cmo': backdrop(b'MORN', (105, 164, 221, 128), flare=True),
        PREFIX + '_ground.cmo': backdrop(b'HILL', (45, 91, 124, 64)),
        '../art/tracks/track01/scripts/levelfog.smc': fog_script(),
        '../art/tracks/track01/models/lighta.cmo': scenery_frame(
            b'ONAA', (250, 80, 30, 128), (128, 128, 128), (0, 0, 0), (115, 163, 259)
        ),
        '../art/tracks/track01/models/lightb.cmo': scenery_frame(
            b'OFFB', (90, 10, 5, 128), (96, 64, 48), (32, 48, 32), (36, 108, 252)
        ),
    }


def sled_disc(malformed=False, recognized=True, raw=True):
    files = {'LEVEL1.VIV': level_archive(track(malformed))}
    if recognized:
        files[BOOT] = b'fixture'
    image = disc(files)
    return raw_bin(image) if raw else image


def main():
    importer = sys.argv[1]
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        source = root / 'Sled Storm.bin'
        source.write_bytes(sled_disc())
        output = root / 'Maps'
        result = subprocess.check_output([importer, 'list', source], text=True)
        assert result.split()[0] == COURSE
        iso = root / 'Sled Storm.iso'
        iso.write_bytes(sled_disc(raw=False))
        assert subprocess.check_output([importer, 'list', iso], text=True) == result
        subprocess.run([importer, 'extract', source, COURSE, output], check=True)
        course = output / COURSE
        patches = json.loads((course / 'Patches.json').read_bytes())['Patches']
        assert len(patches) == 4
        assert all(math.isclose(a, b) for a, b in zip(patches[0]['Points'][0], [200.04882887006943, 3000, 400.0061036087587]))
        assert patches[0]['LightColorPoints'][0] == [0.5, 0.75, 1.0]
        # The entire fixture is affine in row and column with a translated origin.
        # In Bernstein form each control lies at an even subdivision of the plane.
        for patch in patches:
            controls = patch['Points']
            origin, row_end, col_end = controls[0], controls[12], controls[3]
            # The portable ground normal points up in both the native and editor basis.
            assert ((row_end[0] - origin[0]) * (col_end[1] - origin[1])
                    - (row_end[1] - origin[1]) * (col_end[0] - origin[0])) > 0
            for row in range(4):
                for col in range(4):
                    expected = [a + (b - a) * row / 3 + (c - a) * col / 3
                                for a, b, c in zip(origin, row_end, col_end)]
                    assert all(math.isclose(a, b, abs_tol=1e-8)
                               for a, b in zip(controls[row * 4 + col], expected))
            assert patch['LightColorPoints'] == [[0.5, 0.75, 1.0]] * 16
        route = json.loads((course / 'AIP.json').read_bytes())
        assert route['StartPosList'] == [0] and len(route['AIPaths'][0]['PathPoints']) == 2
        assert patches[0]['TexturePath'] == 'sled-storm-TILE.png'
        assert patches[0]['UVPoints'] == [[.25, 1], [1.125, 1], [.25, .5], [1.125, .5]]
        instance, lamp_a, lamp_b, collider = json.loads((course / 'Instances.json').read_bytes())['Instances']
        assert instance['PlayerCollision'] is False
        assert base64.b64decode(instance['VertexLighting']) == struct.pack('<3H', *([0xc188] * 3))
        model, *_ = json.loads((course / 'Models.json').read_bytes())['Models']
        part, = model['ModelObjects'][0]['MeshData']
        assert (course / 'Meshes' / part['MeshPath']).read_text().count('\nf ') == 1
        sky = json.loads((course / 'Skybox/Materials.json').read_bytes())['Materials']
        assert [(row['TexturePath'], row['AlphaMode']) for row in sky] == [
            ('sled-backdrop-dome-MORN.png', 'opaque'), ('sled-backdrop-horizon-HILL.png', 'blend'),
        ]
        assert lamp_a['TransformMatrix'][12:15] == [-500, 400, 800]
        assert lamp_a['VisibilityCycle'] == [1, 0, 0, .25]
        assert lamp_b['VisibilityCycle'] == [1, 0, .25, 1]
        assert base64.b64decode(lamp_a['VertexLighting']) == struct.pack('<3H', *([0xc210] * 3))
        assert base64.b64decode(lamp_b['VertexLighting']) == struct.pack('<3H', *([0xa9d0] * 3))
        assert collider['PlayerCollision'] and collider['PlayerBounce'] and not collider['Visable']
        assert collider['SurfaceType'] == 1
        proxy = course / 'Collision' / collider['CollsionModelPaths'][0]
        assert 'f 1//1 2//1 3//1' in proxy.read_text()
        assert proxy.read_text().splitlines()[1] == 'v 0 800 1000'  # order corrected to source normal
        world = json.loads((course / 'World.json').read_bytes())
        assert world['Fog'] == dict(Enabled=True, Start=10, End=500, Color=[64, 128, 191], Amount=.75)
        assert math.isclose(world['Glare']['ElevationDegrees'], math.degrees(math.asin(.6)), abs_tol=1e-5)
        assert (course / 'Textures' / world['Glare']['SpriteTexture']).is_file()
        assert json.loads((course / 'Origin.json').read_bytes())['Game'] == 'sled-storm'
        manifest = json.loads((course / 'Import.json').read_bytes())
        assert manifest['DisplayName'] == 'Cedar Canyon'
        assert (manifest['SceneryTriangles'], manifest['SkyTriangles']) == (3, 2)
        assert (manifest['SceneryCollisionTriangles'], manifest['AnimatedSceneryPlacements']) == (2, 1)

        source.write_bytes(sled_disc(malformed=True))
        failed_output = root / 'failed'
        result = subprocess.run([importer, 'extract', source, COURSE, failed_output], capture_output=True, text=True)
        assert result.returncode and 'Invalid Sled Storm terrain color packet' in result.stderr
        assert not list(failed_output.iterdir())
        source.write_bytes(sled_disc(recognized=False))
        assert subprocess.run([importer, 'list', source], capture_output=True).returncode


if __name__ == '__main__':
    main()
