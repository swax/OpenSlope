"""Share equivalent authored models while keeping each placement and its gameplay data."""
from collections import defaultdict
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import struct
import subprocess

import numpy as np


def child(folder, name):
    # Mesh, texture and preview names are authored data. Never follow them outside their tree.
    if not name or "\\" in name or ":" in name or any(p in ("", ".", "..") for p in name.split("/")):
        raise ValueError(f"Invalid asset name {name!r}")
    path = (folder / name).resolve()
    if not path.is_relative_to(folder.resolve()) or not path.is_file():
        raise ValueError(f"Missing map asset {name}")
    return path


def read(root, name, default=None):
    path = root / (name + ".json")
    return json.loads(path.read_bytes()) if path.exists() else default


def geometry(root, mesh, *, with_light=False):
    """Slopesmith writes matched position/normal/UV indices and triangles in local centimetres."""
    path = child(root / "Meshes", mesh["MeshPath"])
    if path.suffix == ".otm":
        # Packed browser export of the same local, matched-index OBJ data.
        data = path.read_bytes()
        if len(data) < 12:
            raise ValueError(f"Invalid packed geometry in {path.name}")
        magic, n, count = struct.unpack_from("<4sII", data)
        lit = magic == b"OTM2"
        size = 12 + (36 if lit else 32)*n + 4*count
        if (not lit and magic != b"OTM1") or not n or not count or count % 3 or len(data) != size:
            raise ValueError(f"Invalid packed geometry in {path.name}")
        vertices = np.frombuffer(data, "<f4", 8*n, 12).reshape(-1, 8).copy()
        normal = vertices[:, 3:6]
        lengths = np.linalg.norm(normal, axis=1, keepdims=True)
        np.divide(normal, lengths, out=normal, where=lengths > 0)
        vertices[:, 7] = 1 - vertices[:, 7]
        idx = np.frombuffer(data, "<u4", count, 12 + 32*n).reshape(-1, 3)
        if idx.max() >= n:
            raise ValueError(f"Invalid packed geometry in {path.name}")
        idx = idx[(idx[:, 0] != idx[:, 1]) & (idx[:, 1] != idx[:, 2]) & (idx[:, 2] != idx[:, 0])]
        if not len(idx) or not np.isfinite(vertices).all():
            raise ValueError(f"Invalid packed geometry in {path.name}")
        if with_light:
            return vertices, idx.ravel(), data[-4*n:] if lit else b""
        return vertices, idx.ravel()
    lines = path.read_bytes().splitlines()

    def array(prefix, width, dtype="<f4"):
        data = b" ".join(line[len(prefix):] for line in lines if line.startswith(prefix))
        return np.fromstring(data.replace(b"/", b" "), dtype=dtype, sep=" ").reshape(-1, width)

    pos, normal, uv = array(b"v ", 3), array(b"vn ", 3), array(b"vt ", 2)
    tri = array(b"f ", 9, "<i4").reshape(-1, 3)
    if (not len(tri) or tri.min() < 1 or tri.max() > len(pos) or
            not np.all(tri == tri[:, :1]) or len(normal) != len(pos) or len(uv) != len(pos)):
        raise ValueError(f"Expected a canonical Slopesmith mesh in {path.name}")
    lengths = np.linalg.norm(normal, axis=1, keepdims=True)
    np.divide(normal, lengths, out=normal, where=lengths > 0)
    uv[:, 1] = 1 - uv[:, 1]
    vertices = np.column_stack((pos, normal, uv)).astype("<f4")
    indices = (tri[:, 0] - 1).reshape(-1, 3)
    indices = indices[(indices[:, 0] != indices[:, 1]) & (indices[:, 1] != indices[:, 2])
                      & (indices[:, 2] != indices[:, 0])]
    if not len(indices) or not np.isfinite(vertices).all():
        raise ValueError(f"Invalid geometry in {path.name}")
    result = vertices, indices.astype("<u4").flatten()
    return (*result, b"") if with_light else result


def parts(model):
    return [mesh for obj in model["ModelObjects"] for mesh in obj.get("MeshData") or []]


def equivalent(a, b, rigid):
    if np.array_equal(a, b):
        return np.eye(3)
    if not rigid:
        return None
    # Rotations and scale can be baked into the local vertices. Check all points and normals,
    # without translating the local origin, changing winding or moving animated parts.
    basis, _, rank, _ = np.linalg.lstsq(a[:, :3].astype(float), b[:, :3], rcond=None)
    if rank < 3 or np.linalg.det(basis) <= 0.000001:
        return None
    if np.max(np.abs(a[:, :3] @ basis - b[:, :3])) > 0.01:
        return None
    normals = a[:, 3:6] @ np.linalg.inv(basis).T
    norms = np.linalg.norm(normals, axis=1, keepdims=True)
    np.divide(normals, norms, out=normals, where=norms > 0)
    if not np.allclose(normals, b[:, 3:6], atol=0.005):
        return None
    return basis


def group_models(root, models, instances, *, vertex_lighting=False):
    unique, lookup, candidates, points = [], [], defaultdict(list), []
    for model in models:
        # Names are labels, not evidence that two models have the same shape.
        signature = deepcopy(model)
        signature.pop("ModelName", None)
        for mesh in parts(signature):
            del mesh["MeshPath"]
        digest = hashlib.sha256(json.dumps(signature, sort_keys=True).encode())
        rigid = not any(o.get("IncludeMatrix") or o.get("Animation") for o in model["ModelObjects"])
        rows = []
        for mesh in parts(model):
            v, f, light = geometry(root, mesh, with_light=True)
            if vertex_lighting:
                # Placements can have identical geometry but different baked shadows.
                digest.update(struct.pack("<I", len(light)))
                digest.update(light)
            digest.update(struct.pack("<II", len(v), len(f)))
            digest.update(f.tobytes())
            digest.update(v[:, 6:].tobytes())
            rows.append(v[:, :6])
        combined = np.vstack(rows) if rows else np.empty((0, 6))
        group = candidates[digest.digest()]
        for index in group:
            transform = equivalent(points[index], combined, rigid)
            if transform is not None:
                break
        else:
            index, transform = len(unique), np.eye(3)
            group.append(index)
            unique.append(model)
            points.append(combined)
        lookup.append((index, transform))
    transforms = []
    for inst in instances:
        if not 0 <= inst["ModelID"] < len(models):
            raise ValueError("Invalid prop model reference")
        inst["ModelID"], basis = lookup[inst["ModelID"]]
        transforms.append(basis)
    return unique, transforms, points


def prepare_models(root, adapted, budget):
    obj = read(root, "Models", {"Models": []})
    doc = read(root, "Instances", {"Instances": []})
    models, instances = obj["Models"], doc["Instances"]
    if not models:
        return
    unique, transforms, _ = group_models(root, models, instances)
    obj["Models"] = unique
    (adapted / "Models.json").write_text(json.dumps(obj), encoding="utf8")
    (adapted / "Instances.json").write_text(json.dumps(doc), encoding="utf8")
    np.save(adapted.parent / "poses.npy", np.asarray(transforms))
    print(f"Sharing {len(unique)} models across {len(instances)} placements", flush=True)
    subprocess.run(["node", Path(__file__).with_name("simplify.mjs"), root, adapted, str(budget)], check=True)
