"""Use the top colour from a Slopesmith sky ring when the venue has a different clear colour."""
import math
import struct
import numpy as np
from PIL import ImageColor

import nc_course
from xbdwriter import _join
from xbox import assemble, draws, sections, u32


def put(blob, at, value):
    struct.pack_into("<I", blob, at, value)


def close_ring(c, info, tile):
    if info.get("Source") != "custom" or not info.get("TopColor") or c.n["model"] != 1:
        return c.d
    data = sections(c)
    m = bytearray(nc_course.retail_model(c, 0))
    if u32(m, 4) != 1 or u32(m, 8) != 60 or u32(m, 76):
        return c.d
    b = 60 + u32(m, 64)
    meshes = [(obj, mat, list(struct.unpack(f"<{len(raw)//2}H", raw))) for obj, mat, raw in draws(c, 0)]
    if not meshes or meshes[0][1] != 0 or u32(m, b+40) != 44:
        return c.d
    verts = [struct.unpack("<8f", v) for v in nc_course.retail_vertices(c)]
    h = max(v[2] for v in verts)
    edge = {(v[0], v[1]) for v in verts if abs(v[2] - h) < 0.01}
    radius = [math.hypot(x, y) for x, y in edge]
    if len(edge) < 8 or min(radius) < 0.85 * max(radius):
        return c.d
    loop = sorted(edge, key=lambda v: math.atan2(v[1], v[0]))
    if not all(x * y2 - x2 * y > 0 for (x, y), (x2, y2) in zip(loop, loop[1:] + loop[:1])):
        return c.d
    top = np.asarray(ImageColor.getrgb(info["TopColor"]), dtype=float)
    row = tile[0, :, :3].astype(float)
    k = int(np.argmin(np.linalg.norm(row - top, axis=1)))
    if np.abs(row[k] - top).max() > 5:
        return c.d
    u, v = (k + 0.5) / tile.shape[1], 0.5 / tile.shape[0]
    count = len(verts)
    for x, y in [(0.0, 0.0)] + loop:
        data["secB"].extend(struct.pack("<8f", x, y, h, 0.0, 0.0, -1.0, u, v))
    put(data["secB"], 0, count + len(loop) + 1)
    fan = []
    for j in range(len(loop)):
        fan.extend((count + 1 + j, count))
    fan.append(count + 1)
    # Flat triangles facing into the ring. Repeated centre indices stitch the fan.
    strips = [_join((meshes[0][2], fan))] + [list(x[2]) for x in meshes[1:]]
    block = m[b : b + 44] + bytearray(4 * len(meshes))
    for i, ((_, mat, _), idx) in enumerate(zip(meshes, strips, strict=True)):
        off = 44 + 4 * i
        put(block, off, len(block) - off)
        block.extend(struct.pack("<3IHH", 16 + 2 * len(idx), mat, 12, 1, len(idx)))
        block.extend(struct.pack(f"<{len(idx)}H", *idx))
    put(block, 0, len(block))
    put(block, 36, u32(m, b + 36) + len(loop))
    model = m[:b] + block
    model += bytes(-len(model) % 16)
    put(model, 0, len(model))
    put(model, 44, count + len(loop) + 1)
    put(model, 52, sum(map(len, strips)))
    data["model"] = model
    return assemble(c.n, data, sky=True)
