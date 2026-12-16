"""Recover the lighting inputs from a matching Slopesmith reference course."""
from math import isfinite
import struct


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
