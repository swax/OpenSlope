"""Pair non-tiling terrain pages in the temporary copy, before Snowknife builds UV tables."""
from collections import defaultdict
import json

import numpy as np
from PIL import Image

from geometry import child, read


# A measured working budget for dense courses, not a file-format limit. A larger
# table can pass all archive checks but stall during Xbox level loading.
TERRAIN_TARGET = 216


def pair_pages(root, dest, target=TERRAIN_TARGET):
    doc = read(root, "Patches")
    uses = defaultdict(list)
    for patch in doc["Patches"]:
        uses[patch["TexturePath"]].append(patch)
    needed = len(uses) - target
    if needed <= 0:
        return {}
    alpha = read(root, "TextureAlpha.overrides", {})
    reserved = set()
    for mat in read(root, "Materials", {"Materials": []})["Materials"]:
        reserved.add(mat.get("TexturePath"))
        reserved.update(mat.get("TextureFlipbook") or [])
    groups = defaultdict(list)
    for name, rows in uses.items():
        if name in reserved or alpha.get(name, "opaque") != "opaque":
            continue
        # Only U changes. Every sample must stay in one image. Leave repeating slopes alone.
        if any(not 0 <= u <= 1 for row in rows for u, _ in row["UVPoints"]):
            continue
        with Image.open(child(root / "Textures", name)) as im:
            if im.width <= 1800 and im.height <= 4096:
                groups[im.size].append(name)
    atlases = {}
    for (width, _), names in sorted(groups.items(), key=lambda item: -len(item[1])):
        # Prefer infrequently used pages. Repeat edge pixels to isolate neighbours during filtering.
        names.sort(key=lambda n: (len(uses[n]), n))
        for a, b in zip(names[::2], names[1::2]):
            if len(atlases) == needed:
                break
            path = f"OpenTricky_pair_{len(atlases):04d}.png"
            if (root / "Textures" / path).exists():
                raise ValueError(f"Reserved atlas name {path} already in use")
            border = max(1, width // 16)
            stride = width + 2 * border
            atlases[path] = [a, b]
            for side, name in enumerate((a, b)):
                for row in uses[name]:
                    row["TexturePath"] = path
                    for point in row["UVPoints"]:
                        point[0] = (side * stride + border + point[0] * width) / (2 * stride)
    if len(atlases) < needed:
        raise ValueError(f"Cannot fit {len(uses)} terrain pages in the tested guest budget. "
                         "Reduce the number of distinct tiled or translucent terrain textures.")
    # Snowknife scans compact JSON keys when assigning foreign slots.
    (dest / "Patches.json").write_text(json.dumps(doc, separators=(",", ":")), encoding="utf8")
    print(f"Packed {len(uses)} terrain images into {len(uses)-len(atlases)} pages", flush=True)
    return atlases


def pixels(root, pair):
    tiles = []
    for name in pair:
        with Image.open(child(root / "Textures", name)) as im:
            image = np.array(im.convert("RGBA"))
        image[:, :, 3] = 255
        border = max(1, image.shape[1] // 16)
        tiles.append(np.pad(image, ((0, 0), (border, border), (0, 0)), mode="edge"))
    return np.concatenate(tiles, axis=1)
