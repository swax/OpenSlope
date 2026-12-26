"""Re-use only terrain direction indices when another part of a course changes."""
import hashlib
import struct

import numpy as np


def set_fall_limit(grid, lowest):
    """The game puts riders back on the course 100 m below the grid's lowest
    point. An authored course keeps volumes from the disc venue whose slot it
    borrows, over 2 km down on Garibaldi. Those would drop riders for a minute
    and a half. Use the lowest point of the course itself."""
    grid = bytearray(grid)
    struct.pack_into("<f", grid, 12, lowest)
    return bytes(grid)


def same_terrain(x, native):
    """Only reuse platform-specific maps for the identical unedited layout.
    A venue name alone says nothing about a changed PS2 or authored course."""
    n = x.n["patch"]
    if not n or n != native.n["patch"]:
        return False
    def field(course, start, dtype, width):
        return np.ndarray((n, width), dtype, course.d, course.off["patch"] + start, (720, np.dtype(dtype).itemsize))
    # UV corners, surface class and diffuse slot must match too.
    for offset, fmt, count, tol in [(16, "<f4", 16, 0.0001), (360, "<u4", 1, 0), (448, "<u2", 1, 0)]:
        if not np.allclose(field(x, offset, fmt, count), field(native, offset, fmt, count), rtol=0, atol=tol):
            return False

    # Compare positions in centimetres. A float32 round trip can amplify
    # sub-millimetre errors to over 1 in the cubic power coefficients on
    # Garibaldi. Invert the two Bezier basis changes on their difference.
    basis = np.array([[1, 0, 0, 0], [1, 1/3, 0, 0], [1, 2/3, 1/3, 0], [1, 1, 1, 1]])
    delta = field(x, 80, "<f4", 64).astype(np.float64) - field(native, 80, "<f4", 64)
    # The file stores 16 xyzw coefficients in reverse order.
    xyz = delta.reshape(n, 16, 4)[:, ::-1, :3].reshape(n, 4, 4, 3).transpose(0, 3, 1, 2)
    return bool(np.max(np.abs(basis @ xyz @ basis.T)) <= 0.25)


def native_terrain(x, native, data):
    """Bind a matching reference to the original platform's lighting.
    Slopesmith repacks light tiles sequentially. Retail courses can share a
    tile. Restore each original atlas rect and page ID together with the bank.
    The edited geometry, UVs, flags and regenerated LTG cells stay intact."""
    result = bytearray(data)
    def patches(course, blob):
        return np.ndarray((course.n["patch"], 720), np.uint8, blob, course.off["patch"])
    target = patches(x, result)
    original = patches(native, native.d)
    target[:, :16] = original[:, :16]
    # Bump page, light page, normals and tangent indices. The indices must
    # be resolved in their own direction palette.
    target[:, 450:454] = original[:, 450:454]
    if x.n["pal"] == native.n["pal"]:
        target[:, 456:712] = original[:, 456:712]
        size = 12 * native.n["pal"]
        result[x.off["pal"]:x.off["pal"]+size] = native.d[native.off["pal"]:native.off["pal"]+size]
    return bytes(result)


def memoize(generate, work, report):
    """Wrap the pinned converter's patch_grids in the one-shot browser worker."""
    def grids(raws, palette):
        # Normals blend across patch borders. Match the *entire ordered* set
        # of UV corners and control points, plus the direction palette.
        digest = hashlib.sha256(palette.tobytes())
        for raw in raws:
            digest.update(raw[16:336])
        key = digest.digest()
        previous = work / "previous.grids"
        result = work / "current.grids"
        if previous.is_file():
            saved = previous.read_bytes()
            if len(saved) == len(key) + len(raws) * 256 and saved.startswith(key):
                report("Reusing unchanged terrain normals and tangents")
                previous.rename(result)
                indices = np.frombuffer(saved, "<u2", offset=len(key)).reshape(len(raws), 2, 64)
                return indices, {}
        indices, stats = generate(raws, palette)
        result.write_bytes(key + np.asarray(indices, dtype="<u2").tobytes())
        return indices, stats

    return grids
