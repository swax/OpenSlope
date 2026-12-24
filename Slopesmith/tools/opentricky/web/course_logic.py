"""Build Xbox course logic using the disc's existing instance, physics and effect IDs."""
import struct

import nc_effects
import nc_ssf
import nc_ssfgen
from ssfconv import convert_ssf, sanitize_collision, sanitize_object_properties
from geometry import read, child
from xbox import share_collision_shapes
from play_effects import export_nodes

PROPS = struct.Struct("<ffHHihhhh")
CHANNELS = ("persistent", "collision", "slot3", "slot4", "trigger", "slot6", "slot7")


def inherit_gated_clips(logic, revision, ext, targets, hidden):
    """A reskin retires the stock instance. Keep its animation player and
    send the disc's frame grants to the matching replacement instead."""
    clips = ext.get("propClips", {})
    attached = {a["target"]["id"] for a in ext.get("attachments", [])}
    wiring, replacements, surfaces = {}, {}, {}

    def grant(node):
        return node.startswith(struct.pack("<3i", 3, 16, 2))

    for edit in revision.get("instances", []):
        old, pid = edit["index"], edit.get("replacementId")
        if old not in hidden or edit.get("effectRemoved") or pid in attached or pid not in clips:
            continue
        dest = targets.get(pid, [])
        if len(dest) != 1 or len(ext["bakedGroups"][pid]) != 1:
            continue
        original = PROPS.unpack(logic.props[logic.states[old]])
        slot = original[7]
        if not 0 <= slot < len(logic.slots):
            continue
        persistent, *others = struct.unpack("<7i", logic.slots[slot])
        if not 0 <= persistent < len(logic.effects) or any(i >= 0 for i in others):
            continue
        nodes = logic.effects[persistent]
        if not nodes or not nodes[0].startswith(struct.pack("<3i", 0, 44, 257)) or not all(map(grant, nodes[1:])):
            continue
        replacements[old] = dest[0]
        wiring[dest[0]] = (slot, False)
        if original[4] >= 0 and pid not in ext.get("propSurfaces", {}):
            surfaces[dest[0]] = (original[5], original[4])

    if replacements:
        # Only scan native groups, before encoding any editor graphs.
        for group in logic.effects + [nodes for _, nodes in logic.functions]:
            for i, node in enumerate(group):
                if len(node) != 16:
                    continue
                kind, _, target, graph = struct.unpack("<4i", node)
                if kind != 7 or target not in replacements or not 0 <= graph < len(logic.effects):
                    continue
                called = logic.effects[graph]
                if called and all(map(grant, called)):
                    group[i] = struct.pack("<4i", 7, 16, replacements[target], graph)
    return wiring, surfaces


def effects(doc, logic, revision, names, additions, hidden, spline_count):
    """Resolve editor references before encoding. Graphs/functions can refer
    to one another, so allocate their ordinals before visiting nodes."""
    ext = doc.get("extensions", {}).get("slopesmith", {})
    grouped = ext.get("bakedGroups", {})
    index = {i["InstanceName"]: len(names)+k for k, i in enumerate(additions)}
    targets = {pid: [index[n] for n in groups if n in index] for pid, groups in grouped.items()}
    for i, name in enumerate(names):
        if i not in hidden:
            targets.setdefault(f"reference-prop:{i}", [i])
    instances = {key: row["index"] for key, row in revision.get("effectTargets", {}).items()}
    for inst in doc.get("instances", []):
        pid = inst.get("extensions", {}).get("slopesmith", {}).get("placement")
        if targets.get(pid):
            # A verified disc target can have a different Xbox ordinal.
            instances.setdefault(inst["id"], targets[pid][0])
    splines = {s["id"]: s.get("originalIndex", -1) for s in doc.get("splines", [])}
    graphs = {g["id"]: g for g in doc.get("graphs", [])}
    slots = {s["id"]: s for s in doc.get("slots", [])}
    functions = {f["id"]: f for f in doc.get("functions", [])}
    appended, linked, calls = {}, {}, {}

    def resolve_function(key):
        if key not in calls:
            f = functions[key]
            name = f["name"].encode("latin1")[:16].ljust(16, b"\0")
            calls[key] = len(logic.functions)
            logic.functions.append((name, []))
            logic.functions[calls[key]][1].extend(nodes(f))
        return calls[key]

    def resolve_graph(key):
        if key not in appended:
            appended[key] = len(logic.effects)
            logic.effects.append([])
            logic.effects[appended[key]].extend(nodes(graphs[key]))
        return appended[key]

    def nodes(group):
        for node in export_nodes(group):
            mt = node["mainType"]
            data = nc_ssfgen._strip(node["payload"])
            data["MainType"] = mt
            refs = {k: v for k, v in (node.get("references") or {}).items() if v is not None}
            if "spline" in refs:
                path = splines.get(refs.pop("spline"))
                if path is None or not 0 <= path < spline_count:
                    raise ValueError(f"{group['id']} uses a missing spline")
                field = data["type2"]["SplineAnimation"] if mt == 2 else data["Spline"]
                field["SplineIndex"] = path
            if "instance" in refs:
                dest = instances.get(refs.pop("instance"))
                if dest is None or dest in hidden:
                    raise ValueError(f"{group['id']} uses a missing instance")
                if mt == 7:
                    data.setdefault("Instance", {})["InstanceIndex"] = dest
                else:
                    data["TeleportInstanceIndex"] = dest
            if "effectGraph" in refs:
                data.setdefault("Instance", {})["EffectIndex"] = resolve_graph(refs.pop("effectGraph"))
            if "function" in refs:
                data["FunctionRunIndex"] = resolve_function(refs.pop("function"))
            if refs:
                raise ValueError(f"Unsupported references in {group['id']}: {', '.join(refs)}")
            yield nc_effects.encode(data)

    wiring, surfaces = inherit_gated_clips(logic, revision, ext, targets, hidden)
    for a in ext.get("attachments", []):
        if a.get("enabled") is False:
            continue
        dest = targets.get(a["target"]["id"])
        if not dest:
            continue
        key = a["slot"]
        if key not in linked:
            channels = slots[key]["circumstances"]
            ids = [resolve_graph(channels[k]) if channels.get(k) else -1 for k in CHANNELS]
            scroll = any(n["mainType"] == 0 and n["payload"]["type0"]["SubType"] in (10, 19)
                         for k in CHANNELS if channels.get(k) for n in graphs[channels[k]]["nodes"])
            linked[key] = (len(logic.slots), scroll)
            logic.slots.append(struct.pack("<7i", *ids))
        for i in dest:
            wiring.setdefault(i, linked[key])
    return wiring, surfaces


def compact_references(logic):
    """Remove template properties and shapes unreachable from instance states."""
    selected = sorted(set(logic.states))
    if any(not 0 <= i < len(logic.props) for i in selected):
        raise ValueError("Course state uses a missing object property")
    props = [list(PROPS.unpack(logic.props[i])) for i in selected]
    collisions = sorted({row[6] for row in props if row[5] == 1 and row[6] >= 0})
    physics = sorted({row[6] for row in props if row[5] == 3 and row[6] >= 0})
    if any(i >= len(logic.collision) for i in collisions) or any(i >= len(logic.physics) for i in physics):
        raise ValueError("Course property uses a missing collision or physics shape")
    collision_ids = {old: new for new, old in enumerate(collisions)}
    physics_ids = {old: new for new, old in enumerate(physics)}
    for row in props:
        if row[5] == 1 and row[6] >= 0:
            row[6] = collision_ids[row[6]]
        elif row[5] == 3 and row[6] >= 0:
            row[6] = physics_ids[row[6]]
    property_ids = {old: new for new, old in enumerate(selected)}
    logic.states = [property_ids[i] for i in logic.states]
    logic.props = [PROPS.pack(*row) for row in props]
    logic.collision = [logic.collision[i] for i in collisions]
    logic.physics = [logic.physics[i] for i in physics]


def build(root, retail, revision, names, hidden, instances, splines, shapes):
    logic = nc_ssf.SSF(retail)
    if len(logic.states) != len(names):
        raise ValueError("Disc instance and collision tables disagree")
    doc = read(root, "Effects", {})
    wiring, surfaces = effects(doc, logic, revision, names, instances, hidden, len(splines))
    # A stock template can retain references to splines removed by the editor.
    def keep(e):
        mt, = struct.unpack_from("<i", e)
        pos = 8 if mt == 25 else 12 if mt == 2 and struct.unpack_from("<i", e, 8)[0] == 1 else 0
        return not pos or -1 <= struct.unpack_from("<i", e, pos)[0] < len(splines)
    logic.effects = [list(filter(keep, group)) for group in logic.effects]
    logic.functions = [(name, list(filter(keep, group))) for name, group in logic.functions]
    props = {b: i for i, b in enumerate(logic.props)}
    def intern(row):
        data = PROPS.pack(*row)
        if data not in props:
            props[data] = len(logic.props)
            logic.props.append(data)
        return props[data]

    for i in hidden | set(shapes) | (set(wiring) & set(range(len(names)))):
        row = list(PROPS.unpack(logic.props[logic.states[i]]))
        if i in hidden:
            row[3] &= ~(1 | 32 | 128)
            row[5:8] = 0, -1, -1
        elif i in wiring:
            row[7], scroll = wiring[i]
            if scroll:
                row[3] |= 8192
        if i in shapes and row[5] == 1:
            row[6] = len(logic.collision)
            logic.collision.append(shapes[i])
        logic.states[i] = intern(row)

    for i, inst in enumerate(instances, len(names)):
        mode, idx = inst.get("CollsionMode", 0), -1
        if mode == 3:
            idx = inst.get("PhysicsIndex", -1)
            if not 0 <= idx < len(logic.physics):
                mode, idx = 2, -1
        elif mode == 1:
            parts = [nc_ssfgen.load_collision_obj(str(child(root / "Collision", p)))
                     for p in inst.get("CollsionModelPaths") or [] if p]
            parts = nc_ssfgen.repair(parts)
            if parts:
                idx = len(logic.collision)
                logic.collision.append(parts)
            else:
                mode = 2
        slot, scroll = wiring.get(i, (-1, False))
        surface = inst.get("SurfaceType", 0)
        if surface == -1 and i in surfaces and surfaces[i][0] == mode:
            surface = surfaces[i][1]
        flags = nc_ssfgen._flags(inst.get("Visable"), inst.get("Unknown241"), scroll or inst.get("UVScroll"),
                                  inst.get("PlayerBounce"), inst.get("PlayerCollision"))
        logic.states.append(intern([inst.get("U0", 0), inst.get("PlayerBounceAmmount", 0),
                                    inst.get("U2", 0) & 65535, flags, surface,
                                    mode, idx, slot, inst.get("U8", 0)]))

    logic.splines = [struct.pack("<hhI", s.get("U0") or 1, s.get("U1") or 1,
                                s.get("SplineStyle", 0) & 0xffffffff) for s in splines]
    if not revision:
        compact_references(logic)
    data, _ = sanitize_collision(convert_ssf(logic.write(), retail[8:12]))
    data, _ = sanitize_object_properties(data)
    return share_collision_shapes(data)
