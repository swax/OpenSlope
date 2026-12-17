"""Recover the lighting inputs from a matching Slopesmith reference course."""
from math import isfinite
import struct

import numpy as np


def source_lightmap(rgba, used):
    """Slopesmith stores full-range GS residuals in PNG. Its light samples
    have already been expanded by the importer. Halving the residual again
    moves every non-peak colour toward white, especially at night."""
    p = rgba.astype(np.float32)
    rgb = np.clip(np.rint((127.5 - p[:, :, :3]) * (p[:, :, 3:] / 128)), 0, 255)
    rgba = np.empty_like(rgba)
    rgba[:, :, :3] = rgb[:, :, ::-1]
    rgba[~used.reshape(p.shape[:2]), :3] = 0
    rgba[:, :, 3] = 255
    return dict(type=0x7D, w=p.shape[1], h=p.shape[0], mips=0, data=rgba.tobytes())


def reference_records(rows, original, names):
    """Supply only the four colour vectors and world bounds used by the converter.

    Browser reference tables can omit helper props. Their source indices are
    stable, but row order is not. Keep the Xbox values for every unmatched row.
    """
    indices = []
    seen = set()
    data = bytearray()
    for row in rows:
        index = row.get("i")
        if not isinstance(index, int) or not 0 <= index < len(original) or index in seen:
            continue
        record = original[index]
        if row.get("n") != names[index] or row.get("m") != struct.unpack_from("<I", record, 64)[0]:
            continue
        keys, ambient = row.get("lk"), row.get("la")
        if not isinstance(keys, list) or len(keys) != 9 or not isinstance(ambient, list) or len(ambient) != 3:
            continue
        values = keys + ambient
        if not all(isinstance(v, (int, float)) and isfinite(v) and abs(v) < 1e30 for v in values):
            continue
        seen.add(index)
        indices.append(index)
        pos = len(data)
        data.extend(bytes(256))
        struct.pack_into("<3f4x3f4x3f4x3f4x", data, pos+128, *values)
        data[pos+204:pos+228] = record[76:100]
    return bytes(data), indices


def copy_lighting(original, indices, converted):
    """Apply colour, local-light indices and brightness without replacing Xbox transforms or flags."""
    for k, index in enumerate(indices):
        p = 144*k
        original[index][116:120] = converted[p+116:p+120]
        original[index][124:136] = converted[p+124:p+136]


def baked_colours(output, instances):
    """A prelit placement supplies RGB in the 256 = neutral scale. Carry
    coloured fill to the Xbox instance instead of deriving a zero sun key
    against the donor venue's ambient. Leave dynamic props on the light rig."""
    for i, item in enumerate(instances):
        ambient = item.get("AmbentLightColour") or []
        if len(ambient) < 3 or any((item.get("LightColour1") or [])[:3]):
            continue
        rgb = ambient[:3]
        if not any(rgb) or not all(isfinite(v) for v in rgb):
            continue
        r, g, b = (max(0, min(255, round(v * 255 / 256))) for v in rgb)
        struct.pack_into("<I", output, i * 144 + 116, 0xff000000 | r << 16 | g << 8 | b)
        struct.pack_into("<iif", output, i * 144 + 124, -1, -1, 0.0)
