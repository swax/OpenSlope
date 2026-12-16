"""Re-use only terrain direction indices when another part of a course changes."""
import hashlib

import numpy as np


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
