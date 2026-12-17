"""Build the compact Xbox texture banks and the paired HD image/mesh data."""
import struct
import numpy as np
from PIL import Image
import nc_models
import nc_materials
import nc_texslots
import nc_textures
import nc_xbd
from shpx import write_bank
from texconv import lightmap_usage

import atlas
from detail import Detail, native_mips, mipchain
from play_terrain import same_terrain, native_terrain
from play_lighting import source_lightmap
from geometry import read, child
from images import rgba, compact, bindings
from sky import close_ring
from world import model_table
from xbox import assemble


def sky(root, source, detail):
    folder = root / "Skybox"
    info = read(folder, "Sky", {})
    materials = read(folder, "Materials", {}).get("Materials")
    models = read(folder, "Models", {}).get("Models")
    if not models or not materials:
        return source("_sky.xbd"), source("_sky.xsh")
    verts = nc_models.Verts()
    def load(path):
        return nc_models.load_obj(str(child(folder / "Meshes", path)))
    blobs = [nc_models.model_blob(m, i, load, verts) for i, m in enumerate(models)]
    data = {k: b"" for k in nc_xbd.OFF_NAMES}
    data.update(model_table(blobs, verts))
    entries = []
    table = bytearray()
    first = None
    for index, spec in enumerate(materials):
        pixels = rgba(folder, spec["TexturePath"], "opaque")
        if not index:
            first = pixels
        entry = nc_textures.colour_entry(compact(pixels, "opaque", 256), levels=1, sky=True)
        entries.append(detail.image(entry, mipchain(pixels, "opaque"), "opaque", reencode=True))
        table.extend(nc_materials.material_record(index, spec.get("UnknownInt18") or 0x15008, -1))
    data["mat"] = table
    blocks = [nc_materials.material_block(m, 0, len(materials)) for m in models]
    data["mblk"] = b"".join(struct.pack(f"<I{len(b)}I", len(b), *b) for b in blocks)
    counts = dict.fromkeys(nc_xbd.COUNT_NAMES, 0)
    counts.update(secB_n=1, mat=len(materials), tex=len(entries), model=len(blobs), mblk=len(blocks))
    x = nc_xbd.XBD(assemble(counts, data, sky=True))
    return close_ring(x, info, first), write_bank("custom_sky", b"G278", entries)


def banks(root, source, sky_source, x, pairs, patches, models, terrain, slots, reference_modes, report,
          *, vertex_lighting=False):
    detail = Detail(vertex_lighting=vertex_lighting)
    report("Linking original meshes to course draws")
    xbd, textures, modes = bindings(root, x, patches, models, detail)
    donor = nc_textures.xsh_entries(source(".xsh"))
    direct = read(root, "PlayLighting", {}).get("source")
    slot = read(root, "ReferenceRevision", {}).get("slot")
    venue = nc_xbd.XBD(source(".xbd")) if direct and slot else None
    original = venue and same_terrain(x, venue)
    if original:
        report("Keeping original Xbox surface lighting and bumps")
        xbd = native_terrain(x, venue, xbd)
    entries, normal = [], {}
    other = {slot: name for name, slot in slots.items()}
    for i in range(x.n["tex"]):
        if i % 40 == 0:
            report(f"Building HD textures ({i}/{x.n['tex']})")
        path = textures.get(i, other.get(i))
        mode = modes.get(i, reference_modes.get(path, "opaque"))
        native = path is None and i < len(donor)
        if native:
            d = donor[i]
            # Garibaldi includes a 32-bit page with native Xbox tiling.
            # Preserve the complete record and its mips at full resolution.
            # Terrain and editor models always have an explicit binding above.
            if d["type"] not in (0x60, 0x61):
                entries.append(d)
                continue
            bc = 1 if d["type"] == 0x60 else 2
            image = np.asarray(Image.frombytes("RGBA", (d["w"], d["h"]), d["data"], "bcn", (bc,)))
        elif path == nc_texslots.UNTEXTURED:
            image = np.full((16, 16, 4), (153, 153, 153, 255), dtype=np.uint8)
        elif path in pairs:
            image = atlas.pixels(root, pairs[path])
        else:
            image = rgba(root, path, mode)
        if i in terrain and not original:
            # These normals stay resident with the rider textures. Give small
            # libraries more resolution without growing large course banks.
            if direct:
                size = 64 if len(terrain) <= 24 else 32 if len(terrain) <= 96 else 16
                normal[i] = nc_textures.bump_entry_rgba(compact(image, mode, size))
            else:
                bump = nc_textures.bump_entry_rgba(compact(image, mode, 8))
                bump.update(mips=1, data=bump["data"][:160])
                normal[i] = bump
        limit = 128 if mode == "glow" else 32 if (i in terrain and path not in pairs) or native else 64
        entry = nc_textures.colour_entry(compact(image, mode, limit))
        chain = native_mips(donor[i]) if native else mipchain(image, mode)
        entries.append(detail.image(entry, chain, mode, reencode=True))
    report("Assembling the sky and lightmaps")
    lightmaps = sorted((root / "Lightmaps").glob("*.png"))
    light = []
    if original:
        light_bank, bumps = source("_l.xsh"), source("_b.xsh")
    elif lightmaps:
        masks = lightmap_usage([(p["LightMapPoint"], p["LightmapID"]) for p in patches], len(lightmaps))
        for mask, path in zip(masks, lightmaps, strict=True):
            with Image.open(path) as im:
                encode = source_lightmap if direct else nc_textures.lightmap_entry_png
                light.append(encode(np.array(im.convert("RGBA")), mask))
    else:
        light.append(nc_textures.lightmap_entry_png(np.full((128, 128, 4), 255, np.uint8)))
    if not original:
        light_bank = write_bank("custom_L", b"G278", light)
        bumps = write_bank("custom_B", b"G295", [normal[i] for i in terrain])
    sky_mesh, sky_bank = sky(root, sky_source, detail)
    return {".xbd": xbd, ".xsh": write_bank("custom", b"G295", entries),
            "_B.xsh": bumps, "_L.xsh": light_bank,
            "_sky.xbd": sky_mesh, "_sky.xsh": sky_bank}, detail
