"""In-memory play export. No Python subprocess, disc path, PS2 repack or server job."""
from pathlib import Path

import build_course
import mapfile
import nc_adl
import nc_hash
import nc_package
import nc_paths
import nc_xbd
import netsort

from geometry import read
from xbox import pack
import course_logic
import web_banks
import world


def sounds(x, adl, instances, hidden):
    native = nc_adl.read(adl)
    rows = [(h, native[h]) for h, i in nc_hash.retail_instance_hashes(x) if i not in hidden and h in native]
    for inst in instances:
        s = inst.get("Sounds")
        if inst.get("IncludeSound") and s:
            rows.append((inst.get("Hash", 0), dict(CollisonSound=s.get("CollisonSound", 0),
                                                     ExternalSounds=s.get("ExternalSounds") or [])))
    return nc_adl.write(netsort.sort(rows, lambda t: t[0]))


def compile_map(root, disc, work, report=print):
    revision = read(root, "ReferenceRevision", {})
    stem = revision.get("slot", "GARI").lower()
    if not stem.isascii() or not stem.isalnum():
        raise ValueError("Invalid course identifier")
    def course(name):
        files = nc_package.big_members((disc / (name+".big")).read_bytes())
        return lambda ext: files[name+ext]
    report(f"Reading {stem.upper()} from your Xbox disc")
    source = course(stem)
    # The browser resolves the editor's source names. A custom sky supplies
    # its own mesh and textures, so its ring label is not an Xbox filename.
    sky_source = source
    for bank in disc.glob("*.big"):
        if bank.stem != stem:
            sky_source = course(bank.stem)
            break
    x = nc_xbd.XBD(source(".xbd"))
    names = mapfile.map_instances(source(".map"))
    if len(names) != x.n["inst"]:
        raise ValueError("Disc model and instance tables disagree")
    hidden, edits = world.apply_revision(x, names, revision)
    instances = read(root, "Instances")["Instances"]
    splines = read(root, "Splines", {"Splines": []})["Splines"]
    report("Linking course objects, collisions and effects")
    parts = {".xsf": course_logic.build(root, source(".xsf"), revision, names, hidden, instances, splines),
             ".adl": sounds(x, source(".adl"), instances, hidden), ".map": source(".map"),
             "_sky.map": build_course.sky_map("custom")}
    for name in ("AIP", "SOP"):
        path = read(root, name)
        ext = "."+name.lower()
        parts[ext] = nc_paths.write(path) if path else source(ext)
    report("Sharing authored geometry")
    built = world.build(root, work, x, source(".ltg"), names, revision, hidden, edits, instances, splines, report)
    xbd, parts[".ltg"], pairs, patches, models, terrain, slots = built
    pages, detail = web_banks.banks(root, source, sky_source, xbd, pairs, patches, models, terrain, slots, report)
    parts.update(pages)
    report("Packing the Xbox course")
    big = pack(parts)
    report("Finishing HD detail")
    return big, detail.encode(big)
