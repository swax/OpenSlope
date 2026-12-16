"""Prepare Slopesmith effect nodes for the browser's Xbox exporter."""


def export_nodes(group):
    # Custom PS2 HUD indices have no corresponding Xbox string table.
    nodes = [node for node in group.get("nodes", []) if node["mainType"] != 12]

    def field(node, kind):
        return (node.get("payload") or {}).get("type" + str(kind)) or {}

    def mover(node):
        if node["mainType"] != 2:
            return False
        value = field(node, 2)
        return value.get("SubType") == 1 and isinstance(value.get("SplineAnimation"), dict)

    # Match Snowknife/Repack/AuthoredEffects.cs. A persistent spline thread
    # creates the mover when the host is idle, then yields indefinitely.
    # Revisions may already carry these two nodes from the original course.
    guarded = (len(nodes) >= 2 and nodes[0]["mainType"] == 5 and field(nodes[0], 5).get("U0") == 3
               and nodes[1]["mainType"] == 0 and field(nodes[1], 0).get("SubType") == 2)
    if not guarded and any(mover(node) for node in nodes):
        yield {"mainType": 5, "payload": {"type5": {"U0": 3, "U1": 0.0, "U2": 0}}}
        yield {"mainType": 0, "payload": {"type0": {"SubType": 2, "Debounce": -1.0}}}
    yield from nodes
