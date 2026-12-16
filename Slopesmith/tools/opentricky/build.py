"""Local bridge from an editor export to the stock Xbox converter libraries."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile, ZIP_DEFLATED

from PIL import Image
import atlas
from geometry import child, read, prepare_models


REPO = Path(__file__).resolve().parents[3]
SLOTS = {"GARI", "MESA", "ELYSIUM", "SNOW", "ALASKA", "ALOHA", "MEGAPLE", "MERQUER", "PIPE", "UNTRACK", "TRICK"}


def setting(name, fallback):
    return Path(os.environ.get(name) or fallback).expanduser().resolve()


def settings():
    tools = setting("OPENTRICKY_TOOLS", REPO.parent / "OpenTricky-Tools" / "Custom-Maps-Converter")
    if (tools / "Custom-Maps-Converter").is_dir():
        tools /= "Custom-Maps-Converter"
    xbox = setting("OPENTRICKY_XBOX", tools / "xbox")
    if not os.getenv("OPENTRICKY_XBOX") and not (xbox / "gari.big").is_file():
        candidates = [p for root in (REPO / "discs", REPO.parent / "OpenSlope-private" / "discs")
                      for p in root.glob("*Tricky*.xiso.iso")]
        if len(candidates) == 1:
            xbox = candidates[0]
    snow = setting("OPENTRICKY_SNOWKNIFE", REPO / "Snowknife/Snowknife/bin/Debug/net10.0/snowknife.dll")
    ps2 = setting("OPENTRICKY_PS2", REPO / "discs/ssx-tricky-usa.iso")
    for path, hint in [(tools / "lib/nc_package.py", "set OPENTRICKY_TOOLS to Custom-Maps-Converter"),
                       (tools / "converter/build_course.py", "install the OpenTricky map converter"),
                       (snow, "build Snowknife in Debug or set OPENTRICKY_SNOWKNIFE"),
                       (ps2, "set OPENTRICKY_PS2 to the USA Tricky disc"),
                       (xbox, "set OPENTRICKY_XBOX to your Xbox Tricky disc or extracted game")]:
        if not path.exists():
            raise ValueError(f"Missing {path.name}. Please {hint}.")
    return tools, xbox, snow, ps2


def source_folder(src, work):
    if src.is_dir():
        return src
    into = work / "source"
    with ZipFile(src) as archive:
        rows = archive.infolist()
        if len(rows) > 50000 or sum(row.file_size for row in rows) > 2 * 1024**3:
            raise ValueError("Snowknife export is too large")
        for row in rows:
            name = row.filename.rstrip("/")
            if not name or "\\" in name or ":" in name or any(
                part in ("", ".", "..") or part.endswith((" ", ".")) for part in name.split("/")
            ):
                raise ValueError("Invalid path in the map ZIP")
            if row.is_dir():
                continue
            path = into / name
            path.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(row) as entry, path.open("xb") as out:
                shutil.copyfileobj(entry, out)
    manifests = list(into.glob("*/Slopesmith.json")) + list(into.glob("Slopesmith.json"))
    if len(manifests) != 1:
        raise ValueError("Expected a Slopesmith Snowknife export with one map")
    return manifests[0].parent


def prepare(root, work, budget):
    dest = work / "compact"
    dest.mkdir()
    for path in root.iterdir():
        if path.name in {"Meshes", "Props.obj", "PropsCollision.obj", "Textures", "Music"}:
            continue
        if path.is_dir():
            shutil.copytree(path, dest / path.name)
        else:
            shutil.copyfile(path, dest / path.name)
    prepare_models(root, dest, budget)
    pairs = atlas.pair_pages(root, dest)
    (work / "pairs.json").write_text(json.dumps(pairs), encoding="utf8")
    for path, pair in pairs.items():
        target = dest / "Textures" / path
        target.parent.mkdir(parents=True, exist_ok=True)
        Image.fromarray(atlas.pixels(root, pair)).resize((128, 64), Image.Resampling.LANCZOS).save(target)
    # The intermediate PS2 pages determine material/terrain slot assignments. The final
    # Xbox pages and HD mips are both generated directly from the unmodified PNGs.
    for file in (root / "Textures").rglob("*.png"):
        target = dest / file.relative_to(root)
        target.parent.mkdir(parents=True, exist_ok=True)
        with Image.open(file) as im:
            image = im.convert("RGBA")
            image.thumbnail((128, 128), Image.Resampling.LANCZOS)
            image.save(target)
    return dest


def compile_course(snow, ps2, root, work, slot, budget, revision):
    donor = setting("OPENTRICKY_MAPS", REPO / "Maps") / slot
    if not (donor / "Instances.json").is_file():
        raise ValueError(f"Import the {slot} slot with Snowknife first or set OPENTRICKY_MAPS")
    src = prepare(root, work, budget)
    print(f"Compiling gameplay in the {slot} slot", flush=True)
    cmd = (["dotnet", snow] if snow.suffix.lower() == ".dll" else [snow])
    output = work / "compiled.zip"
    cmd += ["repack", ps2, slot, donor, src, output, "--mod-manager", "--texture-type2"]
    if not revision:
        cmd.append("--bare-slot")
    run = subprocess.run(cmd, cwd=REPO, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if run.returncode:
        raise ValueError(run.stdout.decode("utf8", errors="replace")[-1800:])
    with ZipFile(output) as z:
        prefix = "payload/course/data/models/"
        return {Path(n).name.lower(): z.read(n) for n in z.namelist() if n.lower().startswith(prefix)}


def write_package(root, target, big, detail):
    meta = read(root, "Slopesmith")
    folder = re.sub("[^a-zA-Z0-9_-]+", "_", meta["level"]).strip("_")[:48] or "Mountain"
    # OpenTricky reads this small manifest before loading course files. Editor-only asset lists
    # point into the source tree and don't belong in the playable package.
    fields = ("schema", "kind", "level", "title", "author", "description", "projectId", "version", "exportDate", "provenance")
    info = {k: meta[k] for k in fields if k in meta}
    for field in ("title", "description"):
        if isinstance(info.get(field), str):
            info[field] = info[field].replace("\u2022", "-")
    with ZipFile(target, "x", compression=ZIP_DEFLATED, compresslevel=3) as archive:
        archive.writestr(folder+"/custom.big", big)
        if detail:
            archive.writestr(folder+"/MapDetail.bin", detail.encode(big))
        if meta.get("titleImage"):
            img = child(root, meta["titleImage"])
            info["preview"] = "preview.png"
            archive.write(img, folder+"/preview.png")
        archive.writestr(folder+"/Slopesmith.json", json.dumps(info, indent=2, ensure_ascii=False))


def main():
    parser = argparse.ArgumentParser(description="Build a playable OpenTricky custom map from a Slopesmith export")
    parser.add_argument("source", type=Path, help="Snowknife export folder or .snowknife.zip")
    parser.add_argument("output", type=Path, help="New ZIP to extract under mods/maps")
    parser.add_argument("--compact-only", action="store_true", help="Omit the optional HD sidecar")
    parser.add_argument("--vertices", type=int, default=35400, help="Target compact authored vertex count")
    args = parser.parse_args()
    target = args.output.resolve()
    if target.exists():
        raise ValueError(f"Output already exists: {target.name}")
    tools, disc, snow, ps2 = settings()
    sys.path.extend([str(tools / "lib"), str(tools / "converter")])
    import xbox

    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="ot-map-", dir=target.parent) as tmp:
        work = Path(tmp)
        root = source_folder(args.source.resolve(), work)
        if root in work.parents:
            raise ValueError("Choose an output outside the input folder")
        if not read(root, "Slopesmith"):
            raise ValueError("Expected Slopesmith.json in the source export")
        revision = read(root, "ReferenceRevision", {})
        slot = revision.get("slot", "GARI").upper()
        if slot not in SLOTS:
            raise ValueError(f"Unsupported course slot: {slot}")
        files = compile_course(snow, ps2, root, work, slot, args.vertices, bool(revision))
        parts, detail = xbox.convert(root, work, files, slot, disc, not args.compact_only)
        big = xbox.pack(parts)
        print(f"Verified all 13 members of custom.big ({len(big):,} bytes)", flush=True)
        archive = work / "ready.zip"
        write_package(root, archive, big, detail)
        os.link(archive, target)
    print(f"Wrote {target} ({target.stat().st_size:,} bytes)", flush=True)


if __name__ == "__main__":
    main()
