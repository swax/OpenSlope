"""Compare local Play output to a desktop OpenTricky ZIP for the same project revision."""
import base64
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import struct
import sys
from zipfile import ZipFile

import numpy as np
from detail import HEADER, MESH, IMAGE


def detail_fingerprint(data):
    magic, at, size, n, m, *_ = HEADER.unpack_from(data)
    if magic != b"OTD1" or size != len(data) or n > 16384 or m > 4096:
        raise ValueError("Invalid desktop MapDetail.bin")
    view = memoryview(data)
    draws, images = [], []
    for _ in range(n):
        _, _, _, nv, p, ni, q, flags, _ = MESH.unpack_from(data, at)
        at += MESH.size
        # OBJ and directly packed float attributes can differ by the sign of zero.
        v = np.frombuffer(view, "<u4", 8*nv, p).copy()
        v[v == 0x80000000] = 0
        draws.append((nv, ni, flags, hashlib.sha256(v).hexdigest(), hashlib.sha256(view[q:q+ni*4]).hexdigest()))
    for _ in range(m):
        _, _, _, w, h, levels, mode, p, length = IMAGE.unpack_from(data, at)
        at += IMAGE.size
        images.append((w, h, levels, mode, length, hashlib.sha256(view[p:p+length]).hexdigest()))
    return draws, images


def gameplay(ssf):
    """Compare the records actually referenced by each instance, independent of table sharing."""
    for state in ssf.states:
        fields = struct.unpack("<ffHHihhhh", ssf.props[state])
        mode, shape, slot = fields[5:8]
        geometry = None
        if shape >= 0:
            geometry = ssf.physics[shape] if mode == 3 else ssf.collision[shape]
        scripts = None
        if slot >= 0:
            indices = struct.unpack("<7i", ssf.slots[slot])
            scripts = [ssf.effects[i] if i >= 0 else None for i in indices]
        yield fields[:6] + fields[8:], geometry, scripts


def compare(zip_path, sample):
    tools = Path(os.environ.get("OPENTRICKY_TOOLS") or
                 Path(__file__).resolve().parents[4]/"OpenTricky-Tools/Custom-Maps-Converter")
    if (tools/"Custom-Maps-Converter").is_dir():
        tools /= "Custom-Maps-Converter"
    if not (tools/"lib/nc_package.py").is_file():
        raise ValueError("Set OPENTRICKY_TOOLS to the Custom-Maps-Converter checkout")
    sys.path.insert(0, str(tools/"lib"))
    import nc_ltg
    import nc_package
    import nc_ssf
    import nc_xbd

    errors = []

    def check(ok, message):
        if not ok:
            errors.append(message)

    def compare_bag(label, desktop, browser):
        a, b = Counter(desktop), Counter(map(tuple, browser))
        check(a == b, f"{label}: {sum((a-b).values())} missing, {sum((b-a).values())} extra")

    with ZipFile(zip_path) as archive:
        def read(name, limit):
            candidates = [v for v in archive.infolist() if v.filename.split("/")[-1] == name]
            if len(candidates) != 1 or not 0 < candidates[0].file_size <= limit:
                raise ValueError(f"Expected one valid {name} in the desktop HD ZIP")
            return archive.read(candidates[0])
        draws, images = detail_fingerprint(read("MapDetail.bin", 512 << 20))
        compare_bag("HD mesh, material flags or topology", draws, sample["draws"])
        compare_bag("HD image or mip chain", images, sample["images"])
        desktop = nc_package.big_members(read("custom.big", 16 << 20))
    browser = nc_package.big_members(base64.b64decode(sample["big"], validate=True))
    check(set(desktop) == set(browser), "Xbox member list differs")
    for ext in ("aip", "sop", "adl"):
        check(desktop["custom."+ext] == browser["custom."+ext], f"{ext} data differs")
    state = [nc_ltg.read_states(src["custom.ltg"]) for src in (desktop, browser)]
    check(state[0] == state[1], "Visibility or race lists differ")
    a, b = [nc_xbd.XBD(src["custom.xbd"]) for src in (desktop, browser)]
    check(a.flipbooks() == b.flipbooks(), "Flipbook bindings differ")

    def rows(x, key, words):
        return np.frombuffer(x.d, "<u4", x.n[key]*words, x.off[key]).reshape(-1, words)

    def same(x, y):
        return x.shape == y.shape and np.array_equal(x, y)

    for key, width in [("patch", 180), ("seg", 32), ("light", 23)]:
        check(same(rows(a, key, width), rows(b, key, width)), key+" records differ")
    x, y = rows(a, "inst", 36), rows(b, "inst", 36)
    check(same(x[:, 12:17], y[:, 12:17]), "Prop positions or model IDs differ")
    if len(x) == len(y):
        active = sorted(state[0])
        slots = np.count_nonzero(np.any(x[active, 31:33] != y[active, 31:33], axis=1))
        delta = np.abs(x[active, 33].view("<f4") - y[active, 33].view("<f4"))
        print(f"Lighting diagnostic: {slots} different local light pairs, max brightness delta {delta.max(initial=0):.5f}")
    r, s = [nc_ssf.SSF(src["custom.xsf"]) for src in (desktop, browser)]
    check(r.splines == s.splines, "Spline properties differ")
    check(len(r.states) == len(s.states) == len(x), "Gameplay instance counts differ")
    changes = [0, 0, 0]
    for left, right in zip(gameplay(r), gameplay(s)):
        for i in range(3):
            changes[i] += left[i] != right[i]
    for name, count in zip(("object properties", "collision shapes", "effect chains"), changes):
        check(not count, f"{name} differ on {count} placements")
    if errors:
        raise ValueError("Desktop comparison failed\n" + "\n".join(errors))
    print(f"Desktop comparison passed for {len(draws)} HD draws, {len(images)} mip chains, "
          f"{a.n['patch']} patches and {len(x)} placements")


if __name__ == "__main__":
    compare(sys.argv[1], json.load(sys.stdin))
