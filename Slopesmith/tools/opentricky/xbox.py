"""Xbox layout adapter. Import OpenTricky-Tools from the configured checkout, never edit it."""
import struct

import numpy as np

import build_course as converter
import nc_course
import nc_models
import nc_xbd
import nc_package
import xbdwriter as xb
from big import entries
from refpack import unpack
from shape import bank
from ssfconv import convert_ssf, sanitize_collision, sanitize_object_properties

from geometry import read


def u32(data, pos):
    return struct.unpack_from("<I", data, pos)[0]


def sections(x):
    offsets = x.off
    return {key: bytearray(x.d[pos:min((v for v in offsets.values() if v > pos), default=len(x.d))])
            if pos else bytearray() for key, pos in offsets.items()}


def assemble(counts, data, sky=False):
    layout = xb.Layout(156)
    for key in nc_xbd.OFF_NAMES:
        layout.put(key, data[key], 16 if key in {"patch", "inst", "model", "pmptr", "pmodel"} else 1)
    header = xb.XBD_MAGIC + struct.pack("<38I", *(counts[k] for k in nc_xbd.COUNT_NAMES),
                                        *(layout.where[k] for k in nc_xbd.OFF_NAMES))
    result = layout.assemble(header)
    xb.check_xbd(result, sky=sky)
    return result


def draws(x, model):
    """Return each object's rendered material and exact triangle strip."""
    blob = nc_course.retail_model(x, model)
    for j in range(u32(blob, 4)):
        at = 60 + 24 * j
        offset = struct.unpack_from("<i", blob, at + 4)[0]
        if offset <= 0:
            continue
        block = at + offset
        for k in range(u32(blob, block + 32)):
            table = block + 44 + k * 4
            start = table + u32(blob, table)
            count = struct.unpack_from("<H", blob, start + 14)[0]
            yield j, u32(blob, start + 4), blob[start + 16:start + 16 + count * 2]


def append_models(pbd, base, authored):
    # The legacy converter numbers vertices separately inside each model. Compact the donor
    # before adding authored vertices. Keep distinct guest draws for different HD models.
    verts = nc_models.Verts()
    retail = nc_course.retail_vertices(base) if base.off["secB"] else []
    offsets, models = [], bytearray()
    first = base.n["model"]
    for mid in range(first):
        offsets.append(len(models))
        models += nc_course.remap_model(nc_course.retail_model(base, mid), retail, verts)

    section = xb.PBD(pbd)
    section.off["mptr"] += 4 * first
    section.n_model = len(authored)
    local = []
    pointers, payload = xb.build_models(section, local)
    if len(local) + len(verts.list) >= 65536:
        raise ValueError(f"Xbox prop indices overflow with {len(verts.list)} donor and {len(local)} "
                         "authored vertices. Reduce the compact vertex budget.")
    indices = np.arange(len(local), dtype="<u2") + len(verts.list)
    for i in range(len(authored)):
        start = u32(pointers, 4 * i)
        part = bytearray(payload[start:start + u32(payload, start)])
        offsets.append(len(models))
        for j in range(u32(part, 4)):
            at = 60 + j * 24
            if struct.unpack_from("<i", part, at + 4)[0] <= 0:
                continue
            block = at + u32(part, at + 4)
            for k in range(u32(part, block + 32)):
                table = block + 44 + 4 * k
                e = table + u32(part, table)
                strip = np.frombuffer(part, "<u2", struct.unpack_from("<H", part, e + 14)[0], e + 16)
                strip[:] = indices[strip]
        models += part
    vertices = verts.list + local
    return dict(mptr=struct.pack(f"<{len(offsets)}I", *offsets), model=models,
                secB=struct.pack("<3I", len(vertices), 0, 0) + b"".join(vertices) if vertices else b"")


def placements(parts, x, work, root, models, instances):
    if not instances:
        return
    from geometry import geometry, parts as meshes
    poses = np.load(work / "poses.npy", allow_pickle=False)
    origin = x.n["inst"] - len(instances)
    bounds = {}
    for i, (item, transform) in enumerate(zip(instances, poses, strict=True)):
        mid = item["ModelID"]
        offset = 144 * (origin + i)
        if u32(parts["inst"], offset + 64) != x.n["model"] + mid:
            raise ValueError(f"Lost instance binding at {i}")
        matrix = np.frombuffer(parts["inst"], "<f4", 16, offset).reshape(4, 4)
        matrix[:3, :3] = transform @ matrix[:3, :3]
        # Do not cull full-size scenery at the edge of a reduced model's bounds.
        if mid not in bounds:
            bounds[mid] = [geometry(root, m)[0][:, :3] for m in meshes(models[mid])]
        if not bounds[mid] or any(o.get("IncludeMatrix") for o in models[mid]["ModelObjects"]):
            continue
        points = np.vstack(bounds[mid]) @ matrix[:3, :3] + matrix[3, :3]
        box = np.frombuffer(parts["inst"], "<f4", 6, offset + 76).reshape(2, 3)
        box[0] = np.minimum(box[0], points.min(axis=0))
        box[1] = np.maximum(box[1], points.max(axis=0))


def share_collision_shapes(blob):
    """Intern identical collision records, retaining every original ID and effect reference."""
    from ssf import ssf_header
    header = ssf_header(blob)["sections"]
    count, table = header["CollisionModels"]
    rows = [struct.unpack_from("<III", blob, table+12*i) for i in range(count)]
    end = header["ObjectProperties"][1]
    if not rows or rows[-1][0]+rows[-1][1] != end or any(
        pos+size != following[0] for (pos, size, _), following in zip(rows, rows[1:])
    ):
        return blob
    result = bytearray(blob[:rows[0][0]])
    offsets = {}
    for i, (pos, size, _) in enumerate(rows):
        if size % 16:
            return blob
        record = blob[pos:pos+size]
        if record not in offsets:
            offsets[record] = len(result)
            result.extend(record)
        struct.pack_into("<I", result, table+12*i, offsets[record])
    saved = end - len(result)
    result.extend(blob[end:])
    for section in (5, 6, 7):
        field = 16 + 8 * section
        struct.pack_into("<I", result, field, u32(blob, field) - saved)
    return bytes(result)


def convert(root, work, files, slot, xbox, hd=True):
    from images import make_banks
    stem = slot.lower()
    retail = nc_package.big_members(nc_package.CourseFiles(str(xbox)).read(stem))
    pbd = files[stem + ".pbd"]
    grid = files[stem + ".ltg"]
    models = read(work / "compact", "Models", {"Models": []})["Models"]
    instances = read(work / "compact", "Instances", {"Instances": []})["Instances"]
    original = xb.PBD(pbd)
    keep = original.n_model - len(models)
    if keep < 0:
        raise ValueError("The compiled course does not contain the exported models")
    donor = bytearray(pbd)
    struct.pack_into("<I", donor, 44, keep)
    pages = bank(files[stem + ".ssh"])[2]
    lighting = files[stem[:6] + "_l.ssh"]
    info = {}
    base = nc_xbd.XBD(xb.write_xbd(bytes(donor), grid, n_tex=len(pages),
                                   n_lightmaps=len(bank(lighting)[2]), report=info,
                                   material_flags_fix=True, light_params_fix=True))
    data = sections(base)
    data.update(append_models(pbd, base, models))
    placements(data, base, work, root, models, instances)
    data["inst"] = bytes(data["inst"])
    base.n["model"] = original.n_model
    x = nc_xbd.XBD(assemble(base.n, data))
    print(f"Xbox course: {u32(data['secB'], 0) if data['secB'] else 0} prop vertices, {x.n['inst']} placements", flush=True)
    out, detail = make_banks(root, work, files, stem, retail, x, models, pages, info["terrain_textures"], hd)
    out[".ltg"] = converter.convert_ltg(grid, info["light_order"])
    out[".map"] = converter.convert_map(files[stem + ".map"])
    out["_sky.map"] = converter.sky_map("custom")
    logic = convert_ssf(files[stem + ".ssf"], retail[stem + ".xsf"][8:12])
    logic, _ = sanitize_collision(logic)
    logic, _ = sanitize_object_properties(logic)
    out[".xsf"] = share_collision_shapes(logic)
    for ext in (".aip", ".sop", ".adl"):
        out[ext] = files[stem + ext]
    return out, detail


def pack(parts):
    expected = [("data/models/custom" + ext, parts[ext]) for ext in converter.ORDER]
    for name, blob in expected:
        if len(blob) >= 1 << 24:
            raise ValueError(f"{name} exceeds the Xbox converter's 24-bit RefPack size")
    result = converter.write_big(expected)
    if (len(result) + 127) // 128 * 128 >= 1 << 24:
        raise ValueError("OpenTricky requires the aligned course archive to be smaller than 16 MiB")
    kind, members = entries(result)
    if kind != "c0fb" or len(members) != 13:
        raise ValueError("Invalid Xbox archive directory")
    for (name, offset, size), (key, data) in zip(members, expected, strict=True):
        if name != key or offset % 128 or unpack(result[offset:offset + size]) != data:
            raise ValueError(f"Xbox member failed readback: {key}")
    return result
