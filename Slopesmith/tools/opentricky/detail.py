"""OpenTricky OTD1 sidecar. All offsets and hashes refer to the final compact course."""
import struct

import numpy as np
from PIL import Image

from geometry import geometry

HEADER = struct.Struct("<4s5I2Q")
MESH = struct.Struct("<8I32s")
IMAGE = struct.Struct("<Q8I")
FLAGS = {"opaque": 0, "glow": 1, "blend": 2, "cutout": 4}
VERTEX_LIGHT = 8  # web capability: an RGBA8 light stream after the complete float buffer


def key(blob):
    # OpenTricky hdtex_key mixes whole 64-bit words, then any trailing bytes.
    size = len(blob) & ~7
    h = 0xCBF29CE484222325
    for (v,) in struct.iter_unpack("<Q", memoryview(blob)[:size]):
        h = ((h ^ v) * 0x100000001B3) & 0xFFFFFFFFFFFFFFFF
    for v in blob[size:]:
        h = ((h ^ v) * 0x100000001B3) & 0xFFFFFFFFFFFFFFFF
    return h


def resize(pixels, w, h, mode, backup=False):
    """Premultiply during filtering. Let Pillow unpremultiply the result, keeping saturated bulb rims."""
    im = Image.fromarray(pixels)
    if im.size != (w, h):
        im = im.resize((w, h), Image.Resampling.LANCZOS)
    a = np.array(im)
    if backup and mode == "glow":
        # The guest draws a very low-resolution mip chain. Protect small bright spots and
        # give the disc-compatible version of the material a visible core.
        a[..., 3] = np.minimum(255, np.rint(a[..., 3].astype(float) * 2.3)).astype(np.uint8)
    return a


def mipchain(img, mode):
    h, w = img.shape[:2]
    width, height = w, h
    buf = bytearray()
    levels = 0
    while True:
        a = resize(img, w, h, mode)
        if mode == "cutout" and levels:
            # Preserve alpha-test coverage on thin branches beyond level zero.
            aim = (img[..., 3] >= 128).mean()
            if 0.001 < aim < 0.999:
                cutoff = max(48, min(170, float(np.percentile(a[..., 3], 100 - aim * 100))))
                a[..., 3] = np.minimum(255, a[..., 3].astype(float) * (128.0 / cutoff)).astype("u1")
        buf += a[..., [2, 1, 0, 3]].tobytes()
        levels += 1
        if w == 1 and h == 1:
            break
        w, h = max(1, w // 2), max(1, h // 2)
    return width, height, levels, buf


def native_mips(page):
    # The unmodified Xbox pages already have filtered mip levels. Decode each in order.
    w, h = page["w"], page["h"]
    blob = page["data"]
    bc = {0x60: 1, 0x61: 2}[page["type"]]
    pos = 0
    pixels = bytearray()
    for level in range(page["mips"] + 1):
        size = max(4, w) * max(4, h) // (2 if bc == 1 else 1)
        im = Image.frombytes("RGBA", (w, h), blob[pos : pos + size], "bcn", (bc,))
        pixels += im.tobytes("raw", "BGRA")
        pos += size
        w, h = max(1, w // 2), max(1, h // 2)
    return page["w"], page["h"], page["mips"] + 1, pixels


def page_encodings(page):
    """Lossless alternatives when two HD images compress to the same Xbox page.

    OTD1 identifies the page by its top mip bytes. DXT3 always has four colours,
    so swapping endpoints and exchanging selectors 0/1 and 2/3 changes the key
    without changing a pixel. Only pay for this on a conflicting binding.
    """
    yield page
    if page["type"] not in (0x60, 0x61):
        return
    data = bytearray(page["data"])
    blocks = (page["w"] // 4) * (page["h"] // 4)
    if page["type"] == 0x60:
        # Our opaque DXT1 encoder uses four-colour blocks. Promote every mip
        # to DXT3 with explicit opaque alpha before reversing any endpoints.
        count = sum(max(1, page["w"] >> (i + 2)) * max(1, page["h"] >> (i + 2))
                    for i in range(page["mips"] + 1))
        promoted = bytearray()
        for off in range(0, count * 8, 8):
            a, b, bits = struct.unpack_from("<HHI", data, off)
            if a < b or (a == b and bits & (bits >> 1) & 0x55555555):
                return
            promoted.extend(b"\xff" * 8)
            promoted.extend(data[off:off+8])
        # Keep the trailing sky marker, omitting the old DXT1 alignment.
        promoted.extend(data[(count*8 + 15) & ~15:])
        data = promoted
        yield dict(page, type=0x61, data=bytes(data))
    # Visit 2^n combinations by toggling one block at a time. A map holds at most 4096 images.
    for i in range(1, 1 << min(12, blocks)):
        off = ((i & -i).bit_length() - 1) * 16 + 8
        a, b, bits = struct.unpack_from("<HHI", data, off)
        struct.pack_into("<HHI", data, off, b, a, bits ^ 0x55555555)
        yield dict(page, type=0x61, data=bytes(data))


class Detail:
    def __init__(self, *, vertex_lighting=False):
        self.vertex_lighting = vertex_lighting
        self.meshes = {}
        self.images = {}
        self.payload = bytearray()

    def append(self, blob):
        self.payload.extend(bytes(-len(self.payload) % 16))
        off = len(self.payload)
        if off + len(blob) > 512 << 20:
            raise ValueError("MapDetail.bin exceeds the renderer's 512 MiB limit")
        self.payload.extend(blob)
        return off

    def mesh(self, root, x, mid, mesh, strip, mode):
        v, idx, light = geometry(root, mesh, with_light=True)
        if not self.vertex_lighting:
            light = b""
        style = FLAGS[mode] | (VERTEX_LIGHT if light else 0)
        vb = v.tobytes() + light
        if not 0 < len(v) <= 32768 or not 0 < len(idx) <= 196608 or not 6 <= len(strip) <= 131070:
            raise ValueError(f"Mesh exceeds renderer limits or is empty: {mesh['MeshPath']}")
        first = struct.unpack_from("<H", strip)[0]
        start = x.off["secB"] + 12 + first * 32
        sample = x.d[start:start + 32]
        if strip in self.meshes:
            old = self.meshes[strip]
            if (old[7] & 0xffff != style or old[3] != len(v) or
                    self.payload[old[4]:old[4]+len(vb)] != vb or
                    self.payload[old[6]:old[6]+4*old[5]] != idx.tobytes()):
                raise ValueError(f"Two different HD meshes share a draw: {mesh['MeshPath']}")
            return
        self.meshes[strip] = [first, len(strip)//2, self.append(strip), len(v), self.append(vb),
                              len(idx), self.append(idx.tobytes()), mid << 16 | style, sample]

    def image(self, page, chain, mode, *, reencode=False):
        w, h, levels, pixels = chain
        if max(w, h) > 4096 or levels > 13:
            raise ValueError(f"Texture {w} x {h} exceeds OpenTricky's 4096 px limit")
        for candidate in page_encodings(page) if reencode else (page,):
            size = candidate["w"] * candidate["h"] // (2 if candidate["type"] == 0x60 else 1)
            sig = key(candidate["data"][:size])
            info = [sig, candidate["w"], candidate["h"], w, h, levels, FLAGS[mode]]
            old = self.images.get(sig)
            if old is None:
                self.images[sig] = info + [self.append(pixels), len(pixels)]
                return candidate
            if old[:7] == info and self.payload[old[7]:old[7]+old[8]] == pixels:
                return candidate
        raise ValueError("Different HD textures match the same compact page")

    def encode(self, big):
        meshes = sorted(self.meshes.values(), key=lambda row: row[:2])
        images = sorted(self.images.values())
        if len(meshes) > 16384 or len(images) > 4096:
            raise ValueError("Too many meshes or textures for MapDetail.bin")
        table = HEADER.size + len(meshes) * MESH.size + len(images) * IMAGE.size
        start = table + (-table % 16)
        if start + len(self.payload) > 512 << 20:
            raise ValueError("MapDetail.bin exceeds the renderer's 512 MiB limit")
        body = bytearray(start)
        body.extend(self.payload)
        at = HEADER.size
        for entry in meshes:
            row = entry.copy()
            for i in (2, 4, 6):
                row[i] += start
            MESH.pack_into(body, at, *row)
            at += MESH.size
        for entry in images:
            row = entry.copy()
            row[7] += start
            IMAGE.pack_into(body, at, *row)
            at += IMAGE.size
        HEADER.pack_into(body, 0, b"OTD1", HEADER.size, len(body), len(meshes), len(images), 0,
                         key(big), key(memoryview(body)[HEADER.size:]))
        print(f"HD: {len(meshes)} draws, {sum(m[5] for m in meshes)//3:,} triangles, "
              f"{len(images)} textures, {len(body):,} bytes", flush=True)
        return body
