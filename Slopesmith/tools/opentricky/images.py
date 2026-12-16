"""Bind original editor images to compiled terrain, material and flipbook slots."""
import struct
import numpy as np
from PIL import Image

import nc_course
from nc_xbd import XBD
from nc_textures import colour_entry, bump_entry_rgba, lightmap_entry_png, xsh_entries
from shpx import write_bank
from shape import bank
from texconv import lightmap_usage, convert_lightmap_bank, _ps2_rgba
from xbdwriter import write_xbd

import atlas
from detail import Detail, mipchain, native_mips, resize
from geometry import child, read
from xbox import draws, u32


def bindings(root, x, patches, models, detail):
    textures, modes = {}, {}
    source = read(root, "Materials", {"Materials": []})["Materials"]
    alpha = read(root, "TextureAlpha.overrides", {})
    blocks, materials, flips = x.material_blocks(), x.materials(), x.flipbooks()
    patched = bytearray(x.d)

    def assign(slot, path):
        if not 0 <= slot < x.n["tex"] or textures.setdefault(slot, path) != path:
            raise ValueError(f"Invalid or conflicting texture {path} in slot {slot}")
        modes[slot] = alpha.get(path, "opaque")

    if len(patches) != x.n["patch"]:
        raise ValueError("Terrain patch count changed in the compact export")
    for i, patch in enumerate(patches):
        assign(u32(x.d, x.off["patch"] + 720*i + 448) & 65535, patch["TexturePath"])

    for mid, model in enumerate(models, x.n["model"] - len(models)):
        block = blocks[u32(nc_course.retail_model(x, mid), 12)]
        meshes = ((j, m) for j, obj in enumerate(model["ModelObjects"]) for m in obj["MeshData"])
        for (j, mesh), (obj, local, strip) in zip(meshes, draws(x, mid), strict=True):
            if j != obj:
                raise ValueError(f"Object order changed in model {mid}")
            index = block[local]
            mat = materials[index]
            slot = u32(mat, 0) & 65535
            if mesh["MaterialID"] >= 0:
                original = source[mesh["MaterialID"]]
                assign(slot, original["TexturePath"])
                frames = original.get("TextureFlipbook")
                if frames:
                    for frame, path in zip(flips[u32(mat, 68)], frames, strict=True):
                        assign(frame, path)
                flags = u32(mat, 64) | 0x15008
                if modes[slot] in ("glow", "blend"):
                    flags = (flags & ~0x40000) | 0x20000
                struct.pack_into("<I", patched, x.off["mat"] + 72 * index + 64, flags)
            if detail:
                detail.mesh(root, x, mid, mesh, strip, modes.get(slot, "opaque"))
    return bytes(patched), textures, modes


def rgba(root, path, mode):
    with Image.open(child(root / "Textures", path)) as im:
        pixels = np.array(im.convert("RGBA"))
    if mode == "opaque":
        pixels[:, :, 3] = 255
    return pixels


def compact(img, mode, limit):
    h, w = img.shape[:2]
    scale = min(1, limit / max(w, h))
    def dim(n):
        return max(8, 2**round(np.log2(n * scale)))
    return resize(img, dim(w), dim(h), mode, True)


def sky_banks(folder, files, stem, detail):
    pages = bank(files[stem + "_sky.ssh"])[2]
    raw = write_xbd(files[stem + "_sky.pbd"], sky=True, n_tex=len(pages))
    x = XBD(raw)
    paths = {}
    materials = read(folder, "Materials", {"Materials": []})["Materials"]
    for slot, spec in zip(x.materials(), materials):
        paths[u32(slot, 0) & 65535] = spec["TexturePath"]
    entries = []
    for i, page in enumerate(pages):
        image = rgba(folder, paths[i], "opaque") if i in paths else _ps2_rgba(page["raw"])
        if i == 0 and i in paths:
            from sky import close_ring
            raw = close_ring(x, read(folder, "Sky", {}), image)
        entry = colour_entry(compact(image, "opaque", 256), levels=1, sky=True)
        if detail and i in paths:
            detail.image(entry, mipchain(image, "opaque"), "opaque")
        entries.append(entry)
    return raw, write_bank("custom_sky", b"G278", entries)


def make_banks(root, work, files, stem, retail, x, models, pages, terrain, hd=True):
    detail = Detail() if hd else None
    pairs = read(work, "pairs", {})
    patches = read(work / "compact", "Patches")["Patches"]
    out = {}
    out[".xbd"], textures, modes = bindings(root, x, patches, models, detail)
    print(f"Converting {len(pages)} Xbox pages ({len(textures)} authored)", flush=True)
    donor = xsh_entries(retail[stem + ".xsh"])
    entries, normals = [], {}
    for i, page in enumerate(pages):
        mode = modes.get(i, "opaque")
        native = i not in textures and i < len(donor) and (page["w"], page["h"]) == (donor[i]["w"], donor[i]["h"])
        if textures.get(i) in pairs:
            image = atlas.pixels(root, pairs[textures[i]])
        elif i in textures:
            image = rgba(root, textures[i], mode)
        elif native:
            d = donor[i]
            image = np.array(Image.frombytes("RGBA", (d["w"], d["h"]), d["data"],
                                             "bcn", ({0x60: 1, 0x61: 2}[d["type"]],)))
        else:
            image = _ps2_rgba(page["raw"])
        if i in terrain:
            # The compact normal bank stays resident with rider parts throughout the race.
            normal = bump_entry_rgba(compact(image, mode, 8))
            normal.update(mips=1, data=normal["data"][:160])
            normals[i] = normal
        limit = 128 if mode == "glow" else 32 if (i in terrain and textures.get(i) not in pairs) or native else 64
        entry = colour_entry(compact(image, mode, limit))
        entries.append(entry)
        if detail and (i in textures or native):
            chain = native_mips(donor[i]) if native else mipchain(image, mode)
            detail.image(entry, chain, mode)
    out[".xsh"] = write_bank("custom", b"G295", entries)
    out["_B.xsh"] = write_bank("custom_B", b"G295", [normals[i] for i in sorted(terrain)])
    light = files[stem[:6] + "_l.ssh"]
    light_pages = bank(light)[2]
    count = len(light_pages)
    usage = lightmap_usage([(p["LightMapPoint"], p["LightmapID"]) for p in patches], count)
    paths = [root / "Lightmaps" / f"{i:04d}.png" for i in range(count)]
    if all(p.is_file() for p in paths):
        lm = []
        for i, path in enumerate(paths):
            with Image.open(path) as im:
                lm.append(lightmap_entry_png(np.array(im.convert("RGBA")), usage[i]))
        out["_L.xsh"] = write_bank("custom_L", b"G278", lm)
    else:
        # A bare course can have a single small neutral lightmap instead of baked 128px pages.
        masks = [mask if mask.shape == (page["h"], page["w"]) else None
                 for mask, page in zip(usage, light_pages, strict=True)]
        out["_L.xsh"] = convert_lightmap_bank(light, "custom_L", masks)
    out["_sky.xbd"], out["_sky.xsh"] = sky_banks(root / "Skybox", files, stem, detail)
    return out, detail
