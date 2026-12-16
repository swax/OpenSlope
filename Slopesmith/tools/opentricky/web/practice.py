"""AIP start table for browser-only practice. Leave all existing path IDs intact."""
import struct

HEADER = struct.Struct("<4s5I")
SLOTS = 6


def extend(original, lanes):
    def header(data):
        if len(data) < HEADER.size + SLOTS * 4:
            raise ValueError("Truncated race path data")
        magic, version, _, offset, count, n = HEADER.unpack_from(data)
        end = 16 + offset
        if (magic != b"\x0a" * 4 or version != 2 or n != SLOTS or not count
                or not HEADER.size + SLOTS * 4 < end < len(data)):
            raise ValueError("The race paths do not support a custom start")
        return count, end

    count, end = header(original)
    added, stop = header(lanes)
    if added != SLOTS:
        raise ValueError("Expected six practice lanes")
    # Only append AI records. Both the old AI records and all timed race
    # lines (including checkpoint events) are copied byte for byte.
    records = lanes[HEADER.size + SLOTS * 4:stop]
    result = bytearray(original[:end] + records + original[end:])
    struct.pack_into("<II", result, 12, end - 16 + len(records), count + SLOTS)
    struct.pack_into("<6I", result, HEADER.size, *range(count, count + SLOTS))
    return bytes(result)
