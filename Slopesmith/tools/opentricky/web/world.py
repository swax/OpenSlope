"""Assemble Xbox XBD + LTG from canonical editor files and a disc venue.
Keep native instance indices stable so that logic, collision and sound still agree.
"""
import struct
import numpy as np
import build_course
import nc_course
import nc_hash
import nc_instances
import nc_ltg
import nc_materials
import nc_models
import nc_patches
import nc_splines
import nc_texslots
import nc_xbd
import lightslots
from play_lighting import reference_records, copy_lighting, baked_colours
import xbdwriter as xb

import atlas
import play_terrain
from geometry import group_models, geometry, read
from xbox import assemble, sections, u32


def light_touches_cell(a, b, lo, hi):
    """Match nc_ltg's inclusive corner test, without constructing eight new
    NumPy vectors for every light/cell pair. A cross with no corner inside
    either rectangle is intentionally excluded by the course format."""
    return (((lo[0] <= a[0] <= hi[0] or lo[0] <= b[0] <= hi[0]) and
             (lo[1] <= a[1] <= hi[1] or lo[1] <= b[1] <= hi[1])) or
            ((a[0] <= lo[0] <= b[0] or a[0] <= hi[0] <= b[0]) and
             (a[1] <= lo[1] <= b[1] or a[1] <= hi[1] <= b[1])))


def bounds(data, offset):
    return tuple(np.frombuffer(data, "<f4", 6, offset).reshape(2, 3))


def apply_revision(x, names, revision):
    if not revision:
        return {i for i, name in enumerate(names) if not name.lower().startswith("mdl_stagearea_")}, {}
    edits = {}
    hidden = set()
    for r in revision.get("instances", []) + list(revision.get("effectTargets", {}).values()):
        i = r["index"]
        if not 0 <= i < x.n["inst"] or r["name"] != names[i] or u32(x.d, x.off["inst"]+i*144+64) != r["model"]:
            raise ValueError(f"The Xbox disc does not match revision placement {i}")
    for r in revision.get("instances", []):
        if r.get("hide"):
            hidden.add(r["index"])
        else:
            edits[r["index"]] = r
    return hidden, edits


def move(rec, edit):
    a = np.frombuffer(rec, "<f4", 16).reshape(4, 4)
    prev = a.copy()
    if "Rotation" in edit or "Scale" in edit:
        size = np.linalg.norm(prev[:3, :3], axis=1)
        if "Rotation" in edit:
            a[:] = nc_instances.transform(prev[3, :3], edit["Rotation"], edit.get("Scale", size))
        else:
            a[:3, :3] *= np.array(edit["Scale"])[:, None] / np.maximum(size[:, None], 1e-8)
    if "Location" in edit:
        a[3, :3] = edit["Location"]
    lo, hi = bounds(rec, 76)
    center, half = (lo + hi) / 2 - prev[3, :3], (hi - lo) / 2
    rel = np.linalg.pinv(prev[:3, :3]) @ a[:3, :3]
    center, half = center @ rel + a[3, :3], half @ np.abs(rel)
    lo[:], hi[:] = center - half, center + half


class DrawVertices:
    """Each guest strip must have its own indices to identify the HD draw."""
    def __init__(self):
        self.list = []
        self.index = {}

    def add(self, v, n, uv):
        if len(self.list) >= 65535:
            raise ValueError("Too many unique prop parts for Xbox vertex indices")
        self.list.append(struct.pack("<8f", *v, *n, *uv))
        return len(self.list) - 1


def guest_mesh(root, path):
    # The browser requires HD. A short strip identifies the draw. Extrema
    # still enclose every vertex and gameplay uses separate collision models.
    v, indices = geometry(root, {"MeshPath": path})
    t = indices.reshape(-1, 3)
    subset = t[np.linspace(0, len(t)-1, min(3, len(t)), dtype=int)].reshape(-1)
    attrs = v[subset]
    pos = attrs[:, :3].tolist() + [v[:, :3].min(0).tolist(), v[:, :3].max(0).tolist()]
    uv = [(u, 1.0-y) for u, y in attrs[:, 6:]]
    tri = [[(j, j, j) for j in range(k, k+3)] for k in range(0, len(subset), 3)]
    return pos, uv, attrs[:, 3:6], tri


def model_table(blobs, vertices):
    table = np.cumsum([0]+[len(blob) for blob in blobs[:-1]]).astype("<u4")
    vb = struct.pack("<3I", len(vertices.list), 0, 0)+b"".join(vertices.list)
    return dict(mptr=table.tobytes(), model=b"".join(blobs), secB=vb)


def materials_and_models(root, x, data, counts, patches, instances, keep, overrides, pages, report,
                         *, vertex_lighting=False):
    models, poses, points = group_models(root, read(root, "Models")["Models"], instances,
                                          vertex_lighting=vertex_lighting)
    materials = read(root, "Materials")["Materials"]
    untextured = any(m["MaterialID"] < 0 for a in models for o in a["ModelObjects"] for m in o["MeshData"])
    lookup, slots, counts["tex"] = nc_texslots.assign(x, patches, materials, untextured)
    data["mat"], data["flip"], counts["mat"], counts["flip"], base = nc_materials.build(
        x, materials, lookup, untextured, nc_texslots.UNTEXTURED)
    data["mblk"], counts["mblk"] = nc_materials.blocks_section(x, keep, models, base, len(materials))
    verts = DrawVertices()
    original = nc_course.retail_vertices(x) if x.off["secB"] else []
    blobs = [nc_course.remap_model(nc_course.retail_model(x, i), original, verts) if i in keep
             else nc_course.empty_model(x, i) for i in range(x.n["model"])]
    if overrides:
        # Append the extra pages after authored textures. Keep all existing
        # slots (including flipbooks) and the native model indices stable.
        remap = {}
        for mid, page in pages.items():
            remap[mid] = counts["mat"]
            slots[page["path"]] = counts["tex"]
            flags = 0x15008 | (0x20000 if page["mode"] in ("glow", "blend") else 0)
            data["mat"] += nc_materials.material_record(counts["tex"], flags, -1)
            counts["mat"] += 1
            counts["tex"] += 1
        table = bytearray(data["mblk"])
        pos = 0
        for i in range(x.n["model"]):
            n = u32(table, pos)
            if i in overrides:
                spec, ids, surfaces, _ = overrides[i]
                if n != len(ids):
                    raise ValueError("Reference model material block mismatch")
                struct.pack_into(f"<{n}I", table, pos+4, *(remap.get(j, j) for j in ids))
                blobs[i] = nc_models.model_blob(spec, i, lambda j: surfaces[int(j)], verts)
            pos += 4+4*n
        data["mblk"] = bytes(table)
    report(f"Binding {len(models)} prop models to {len(instances)} placements")
    for model in models:
        blobs.append(nc_models.model_blob(model, len(blobs), lambda path: guest_mesh(root, path), verts))
    data.update(model_table(blobs, verts))
    counts["model"] = len(blobs)
    return models, poses, points, lookup, slots


def lights_for_course(x, root, revision):
    # Retained native light slots and hashes continue to point at the
    # corresponding lamp. Only replace the sun and ambient when edited.
    src = read(root, "Lights", {"Lights": []})["Lights"]
    lights = []
    if revision and x.n["light"]:
        h = x.off["hash"]
        n, base = struct.unpack_from("<2I", x.d, h+28)
        hashes = {i: k for k, i in struct.iter_unpack("<iI", x.d[h+base:h+base+8*n])}
        for i in range(x.n["light"]):
            rec = bytearray(x.d[x.off["light"]+92*i:x.off["light"]+92*(i+1)])
            # Reconstruct the authored colour scale expected by convert_lights.
            np.frombuffer(rec, "<f4", 3, 16)[:] *= 2
            lights.append((hashes.get(i, 0), rec))
    for item in src:
        rec = nc_splines.light_record(item)
        if item["Type"] in (0, 3):
            k = next((i for i, (_, r) in enumerate(lights) if u32(r, 0) == item["Type"]), None)
            if k is not None:
                if revision.get("sunChanged"):
                    lights[k] = (lights[k][0], rec)
                continue
        lights.append((item.get("Hash", 0), rec))
    return lights


def instance_data(instances, points, poses, x, race):
    records = []
    for row, pose in zip(instances, poses, strict=True):
        vertices = points[row["ModelID"]][:, :3]
        r = bytearray(nc_instances.instance_record(row, x.n["model"], None))
        a = np.frombuffer(r, "<f4", 16).reshape(4, 4)
        a[:3, :3] = pose @ a[:3, :3]
        lo, hi = nc_instances.world_box(a, vertices)
        struct.pack_into("<6f", r, 204, *lo, *hi)
        if race and (row.get("Hash", 0) & 0xffffffff) == nc_instances.STAGE_AREA_START_HASH:
            r = nc_instances.relocate_stage_area(bytes(r), race)
        records.append(r)
    return b"".join(records)


def apply_lights(out, pbd, order):
    # Broad phase in NumPy. A full nested loop over 2,000 props and
    # 3,000 lights would spend most of the export in the Python interpreter.
    lights = [a for a in lightslots.lights_of(pbd.d, pbd.H) if a["t"] in (1, 2)]
    if not lights:
        return
    lo = np.array([a["lo"] for a in lights])
    hi = np.array([a["hi"] for a in lights])
    remap = {old: new for new, old in enumerate(order)}
    for k in range(pbd.n_inst):
        offset = 144*k
        low, high = bounds(out, offset+76)
        use = np.nonzero(np.all((lo <= high) & (hi >= low), axis=1))[0]
        if not len(use):
            continue
        c2, c3 = [np.frombuffer(pbd.d, "<f4", 3, pbd.off["inst"]+256*k+o) for o in (144, 160)]
        rows = [lights[i] for i in use]
        selected = (lightslots.choose(rows, low, high, c2, c3) if c2.any() or c3.any()
                    else lightslots.strongest(rows, low, high))
        picks = [remap[i] for i in selected] + [-1, -1]
        struct.pack_into("<ii", out, offset+124, *picks[:2])

def build(root, work, x, ltg, names, revision, hidden, edits, instances, splines, overrides, pages, report,
          *, vertex_lighting=False):
    data = sections(x)
    counts = dict(x.n)
    pairs = atlas.pair_pages(root, work)
    patches = read(work if pairs else root, "Patches")["Patches"]
    original = [bytearray(x.d[x.off["inst"]+144*i:x.off["inst"]+144*(i+1)]) for i in range(len(names))]
    keep = {u32(r, 64) for i, r in enumerate(original) if i not in hidden}
    models, poses, points, lookup, slots = materials_and_models(
        root, x, data, counts, patches, instances, keep, overrides, pages, report, vertex_lighting=vertex_lighting)
    report("Lighting the course")
    lights = lights_for_course(x, root, revision)
    if len(lights) < 2:
        raise ValueError("The export needs sunlight and ambient light")
    race = None if revision else (read(root, "SOP", {}).get("RaceLines") or [None])[0]
    records = instance_data(instances, points, poses, x, race)
    states = nc_ltg.read_states(ltg)
    for i, row in enumerate(original):
        if i in hidden:
            states[i] = -1
            row[76:100] = bytes(24)
        elif i in edits:
            move(row, edits[i])
        if overrides and i not in hidden and (mid := u32(row, 64)) in overrides:
            matrix = np.frombuffer(row, "<f4", 16).reshape(4, 4)
            lo, hi = nc_instances.world_box(matrix, overrides[mid][3])
            struct.pack_into("<6f", row, 76, *lo, *hi)
        if not revision:
            struct.pack_into("<ii", row, 124, -1, -1)
    # The desktop converter derives the ambient baseline across the entire
    # course, including the original placements. A revision's new lamps must
    # also be able to illuminate surviving scenery.
    direct = read(root, "PlayLighting", {}).get("source")
    source = read(root, "ReferenceLighting", []) if revision and not direct else []
    native, indices = reference_records(source, original, names)
    lights_ps2 = b"".join(raw for _, raw in lights)
    pbd = nc_course.mini_pbd(dict(inst=native+records, light=lights_ps2),
                             dict(inst=len(indices)+len(instances), light=len(lights)))
    order = xb.light_order(pbd)
    ambient = None if revision else nc_course.GARI_BASE_AMBIENT
    converted = bytearray(xb.convert_instances(pbd, order=order, base_ambient=ambient))
    apply_lights(converted, pbd, order)
    copy_lighting(original, indices, converted)
    added = converted[144*len(indices):]
    if direct:
        baked_colours(added, instances)
    data["inst"] = b"".join(original)+added
    # An unedited Tricky reference already has the Xbox light table.
    # The converter fills missing PS2 parameters, including deliberate
    # zeroes on Snowdream and Garibaldi. Preserve the original bytes here.
    if not (direct and revision and not revision.get("sunChanged")
            and order == list(range(x.n["light"]))):
        data["light"] = xb.convert_lights(pbd, fix_params=True, order=order)
    counts["inst"] += len(instances)
    counts["light"] = len(lights)
    data["hash"] = nc_hash.build(x, instances, [{"Hash": lights[i][0]} for i in order], len(names))
    report("Tracing rails and paths")
    spl, seg, counts["spl"], counts["seg"] = nc_splines.build(splines)
    data["spl"] = spl
    data["seg"] = xb.convert_segments(nc_course.mini_pbd(dict(seg=seg), dict(seg=counts["seg"])))
    records = [nc_patches.patch_record(p, lookup(p["TexturePath"])) for p in patches]
    report("Building spatial visibility and collision lists")
    instance_bounds = [(*bounds(row, 76), states.get(k, -1)) for k, row in enumerate(original)]
    instance_bounds += [(*bounds(added, 144*k+76), r.get("LTGState", 0)) for k, r in enumerate(instances)]
    grid = nc_ltg.regenerate(ltg[:2]+b"\x1b"+ltg[3:4], [bounds(r, 336) for r in records], instance_bounds,
                             [bounds(seg, 128*k+92) for k in range(counts["seg"])],
                             [(u32(r, 0), *bounds(r, 52), np.frombuffer(r, "<f4", 3, 40)) for _, r in lights],
                             [bounds(data["pinst"], 112*k+68) for k in range(x.n["pinst"])])
    if not revision:
        lows = [bounds(r, 336)[0][2] for r in records] + [b[0][2] for b in instance_bounds[len(original):]]
        grid = play_terrain.set_fall_limit(grid, min(lows))
    report(f"Converting {len(records)} terrain patches")
    terrain = sorted({lookup(p["TexturePath"]) for p in patches})
    pallet = nc_course.direction_palette()
    data["pal"] = pallet.tobytes()
    counts.update(pal=len(pallet), patch=len(records))
    pp = nc_course.mini_pbd(dict(patch=b"".join(records)), dict(patch=len(records)))
    n_lightmaps = len(list((root/"Lightmaps").glob("*.png"))) or 1
    data["patch"], data["secA"], _ = xb.build_patches(pp, grid, pallet, {t:k for k,t in enumerate(terrain)},
                                                        counts["tex"], n_lightmaps)
    packed = nc_xbd.XBD(assemble(counts, data))
    return packed, build_course.convert_ltg(grid, order), pairs, patches, models, terrain, slots
