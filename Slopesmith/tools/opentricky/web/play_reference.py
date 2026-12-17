"""Read static, single-object remodels which own an extra reference texture.

Only models with matching placements, model IDs and stock material bindings
can replace an Xbox model. Preserve every instance and gameplay ID.
"""
import base64
import struct

import numpy as np


def disc_targets(revision, x, names):
    """For an unedited disc course, bind PS2 effect targets by unique name.
    Xbox Mesablanca adds bridge triggers and collision proxies, shifting
    both the instance and model tables. Never reinterpret a placement edit.
    Unresolved targets still go through apply_revision's strict checks."""
    targets = revision.get("effectTargets")
    if not targets or revision.get("instances"):
        return revision
    indices = {}
    for i, name in enumerate(names):
        indices[name] = i if name not in indices else None

    def bind(row):
        i = indices.get(row["name"])
        if i is None:
            return row
        model, = struct.unpack_from("<I", x.d, x.off["inst"]+144*i+64)
        return dict(row, index=i, model=model)

    return dict(revision, effectTargets={key: bind(row) for key, row in targets.items()})


def array(data, width, dtype="<f4"):
    blob = base64.b64decode(data, validate=True)
    values = np.frombuffer(blob, dtype).reshape(-1, width)
    if not len(values) or not np.isfinite(values).all():
        raise ValueError("Invalid reference prop coordinates")
    return values


def triangles(mesh):
    vertices = array(mesh["pos"], 3)
    faces = array(mesh["idx"], 3, "<u4")
    if faces.max() >= len(vertices):
        raise ValueError("Invalid reference prop triangle")
    return vertices, faces


def surface(mesh):
    points, faces = triangles(mesh)
    uv, normals = array(mesh["uv"], 2), array(mesh["nor"], 3)
    if not len(points) == len(uv) == len(normals) or len(faces) > 10922:
        raise ValueError("Invalid reference prop mesh size")
    return points.tolist(), uv.tolist(), normals.tolist(), [
        [(i, i, i) for i in face] for face in faces.tolist()
    ]


def collision(mesh):
    points, faces = triangles(mesh)
    a, b, c = points[faces].transpose(1, 0, 2)
    normals = np.cross(b-a, c-a)
    size = np.linalg.norm(normals, axis=1)
    keep = (size > 0) & np.isfinite(size)
    if not keep.any():
        raise ValueError("Empty reference prop collision")
    normals = normals[keep] / size[keep, None]
    vertices = np.ones((len(points), 4), "<f4")
    vertices[:, :3] = points
    directions = np.zeros((len(normals), 4), "<f4")
    directions[:, :3] = normals
    return faces[keep].ravel().tolist(), vertices.tobytes(), directions.tobytes()


def replacements(x, names, hidden, source):
    if not source:
        return {}, {}, {}
    from nc_course import retail_model
    materials = {m["id"]: m for m in source["materials"] if m["id"] >= x.n["mat"]}
    rows = {}
    for row in source["placements"]:
        i = row["i"]
        if i in hidden or not 0 <= i < len(names) or names[i] != row["n"]:
            continue
        mid, = struct.unpack_from("<I", x.d, x.off["inst"]+144*i+64)
        if mid == row["m"]:
            rows.setdefault(mid, []).append(row)

    blocks = x.material_blocks()
    meshes = {m["id"]: m for m in source["collision"]}
    shapes, models, pages = {}, {}, {}
    for model in source["models"]:
        mid = model["id"]
        if mid not in rows or not 0 <= mid < x.n["model"]:
            continue
        blob = retail_model(x, mid)
        count, _, block, _, flags, duration = struct.unpack_from("<5If", blob, 4)
        if count != 1 or block != mid or duration or struct.unpack_from("<i", blob, 76)[0] > 0:
            continue
        parts = model["subs"]
        ids = [s["mat"] for s in parts]
        owned = set(ids) & materials.keys()
        if not owned or len(ids) != len(blocks[mid]) or any(
                v != stock and v not in owned for v, stock in zip(ids, blocks[mid])):
            continue
        surfaces = [surface(s) for s in parts]
        points = np.vstack([v[0] for v in surfaces])
        pages.update((i, materials[i]) for i in sorted(owned))
        offset, = struct.unpack_from("<i", blob, 64)
        obj_flags = struct.unpack_from("<I", blob, 60+offset+28)[0] if offset > 0 else 0
        obj = dict(Flags=obj_flags, MeshData=[{"MeshPath": str(j)} for j in range(len(parts))])
        models[mid] = (dict(ModelObjects=[obj], Unknown3=flags), ids, surfaces, points)
        for row in rows[mid]:
            keys = tuple(row.get("cp") or [])
            if keys and all(k in meshes for k in keys):
                shapes[row["i"]] = keys
    parsed = {key: collision(meshes[key]) for key in {k for keys in shapes.values() for k in keys}}
    return models, pages, {i: [parsed[k] for k in keys] for i, keys in shapes.items()}
