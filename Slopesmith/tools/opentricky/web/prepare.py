"""Assemble the client-side OpenTricky builder and converter next to the editor."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import urllib.request
import zipfile

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
CACHE = REPO / "temp/opentricky-web"
PYODIDE = "0.28.3"
CORE = {
    "pyodide-lock.json": "f6e6f42f451f42affbbcddb00e8c9a3278dcbf399f57aab9f3f568839a7ff4a6",
    "pyodide.mjs": "635a6da3218fe4e5668da595acfe8b5ce77453d597d602f19a423dd250653441",
    "pyodide.asm.js": "b22e5831eade9ff10e6fe2c811c68688cd91f10154377b4f80debcf5bafa1e56",
    "pyodide.asm.wasm": "5effb6a1a6cc4a1a85bec4622701aa797c031e1de923cbbaf2ad47abdc4ab325",
    "python_stdlib.zip": "71fee17f88a6260ec8c9c7c063533ee59c021fdc88a1ce76247378d3c4a35f4c",
}


def dependency(name, digest, url=None):
    dest = CACHE / "pyodide" / name
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.is_file() and hashlib.sha256(dest.read_bytes()).hexdigest() == digest:
        return dest
    print(f"Fetching {name}", flush=True)
    url = url or f"https://cdn.jsdelivr.net/pyodide/v{PYODIDE}/full/{name}"
    with urllib.request.urlopen(url, timeout=120) as r:
        data = r.read()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Checksum mismatch for {name}")
    dest.write_bytes(data)
    return dest


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    source = cli.add_mutually_exclusive_group(required=True)
    source.add_argument("--locked", action="store_true", help="Build the pinned OpenTricky submodule with the converter and SDK in versions.json")
    source.add_argument("--opentricky", type=Path, help="Local development checkout after port/web/builder/pack.py")
    cli.add_argument("--sdk", type=Path, default=os.environ.get("EMSDK"))
    cli.add_argument("--jobs", type=int, default=4)
    cli.add_argument("--tools", type=Path, help="Development Custom-Maps-Converter checkout")
    cli.add_argument("--prebuilt", action="store_true", help="Legacy private development build only")
    args = cli.parse_args()
    if args.locked:
        if args.tools or args.prebuilt or args.jobs < 1:
            cli.error("--locked requires positive --jobs and cannot use --tools or --prebuilt")
        from locked import build
        with build(CACHE / "sources", args.sdk, args.jobs) as (player, tools, stamp):
            assemble(player, tools, stamp=stamp)
    else:
        tools = args.tools or Path(os.environ.get("OPENTRICKY_TOOLS", REPO.parent/"OpenTricky-Tools/Custom-Maps-Converter"))
        assemble(args.opentricky.resolve(), tools.resolve(), prebuilt=args.prebuilt)


def assemble(ot, tools, *, prebuilt=False, stamp=None):
    dest = CACHE / ("site" if prebuilt else "client")
    if (tools / "Custom-Maps-Converter").is_dir():
        tools /= "Custom-Maps-Converter"
    if not (tools/"lib/nc_course.py").is_file():
        raise SystemExit("Select the local Custom-Maps-Converter checkout with --tools")
    home = ot / ("build/web/runtime" if prebuilt else "build/web/client")
    if not (home/"manifest.json").is_file():
        script = "build.py" if prebuilt else "builder/pack.py"
        raise SystemExit(f"Run port/web/{script} in the OpenTricky checkout first")
    manifest = json.loads((home/"manifest.json").read_text())
    player = ["xiso.mjs", "webgl.mjs", "vertex.mjs", "audio.worklet.mjs", "course.mjs", "play.worker.mjs"]
    if prebuilt:
        if manifest["protocol"] != 1:
            raise SystemExit("Incompatible prebuilt runtime")
        sources = [home/name for name in ("opentricky.wasm", "opentricky.mjs")]
        sources += [ot/"port/web"/name for name in player]
    else:
        assets = manifest.get("assets", {})
        allowed = set(json.loads((HERE / "builder.json").read_text())) | {"opentricky.mjs"}
        if (manifest["protocol"] != 2 or set(assets) != allowed
                or set(manifest["files"]) != allowed | set(player)
                or (dest / "opentricky.wasm").exists()):
            raise SystemExit("Expected a client builder without any prebuilt game")
        sources = []
        for name in [*assets, *player]:
            path = home/name
            if name in assets and hashlib.sha256(path.read_bytes()).hexdigest() != assets[name]:
                raise SystemExit(f"Incomplete builder package ({name})")
            sources.append(path)
    sources += [HERE/name for name in ("fast.mjs", "convert.worker.mjs")]
    sources += [dependency(name, digest) for name, digest in CORE.items()]
    packages = json.loads((CACHE/"pyodide/pyodide-lock.json").read_text())["packages"]
    for name in ("pillow", "numpy"):
        package = packages[name]
        sources.append(dependency(package["file_name"], package["sha256"]))
    dest.mkdir(parents=True, exist_ok=True)
    for path in sources:
        shutil.copyfile(path, dest/path.name)
    with zipfile.ZipFile(dest/"converter.zip", "w", zipfile.ZIP_DEFLATED) as bundle:
        scripts = [*sorted((tools/"lib").glob("*.py")), tools/"converter/build_course.py"]
        scripts += [HERE.parent/name for name in ("atlas.py", "detail.py", "geometry.py", "images.py", "sky.py", "xbox.py")]
        # Ship only runtime imports. Keep the Git and packaging scripts off the host.
        scripts += [HERE/name for name in ("course_logic.py", "play_effects.py", "play_export.py",
                    "play_lighting.py", "play_reference.py", "play_terrain.py", "practice.py", "web_banks.py", "world.py")]
        for path in scripts:
            # Stable contents across fresh checkouts, checkout times and CRLF settings.
            bundle.writestr(zipfile.ZipInfo(path.name), path.read_bytes().replace(b"\r\n", b"\n"),
                            compress_type=zipfile.ZIP_DEFLATED)
    manifest["files"] = [p.name for p in sources] + ["converter.zip"]
    manifest.pop("sourceLock", None)
    if stamp:
        from notices import write_notices
        manifest["sourceLock"] = stamp
        manifest["slopesmith"] = write_notices(dest, ot, PYODIDE, dependency)
        manifest["files"].append("licenses.html")
    if not prebuilt:
        manifest["integrity"] = {name: hashlib.sha256((dest/name).read_bytes()).hexdigest()
                                 for name in manifest["files"]}
    (dest/"manifest.json").write_text(json.dumps(manifest, indent=2)+"\n")
    print(f"OpenTricky files ready in {dest}. Restart npm run dev in Slopesmith.")


if __name__ == "__main__":
    main()
