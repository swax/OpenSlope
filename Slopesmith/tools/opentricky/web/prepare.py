"""Assemble a private localhost runtime next to, and outside, the editor.
Only run this on a machine with a local OpenTricky build and converter.
"""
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


def dependency(name, digest):
    dest = CACHE / "pyodide" / name
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.is_file() and hashlib.sha256(dest.read_bytes()).hexdigest() == digest:
        return dest
    print(f"Fetching {name}", flush=True)
    url = f"https://cdn.jsdelivr.net/pyodide/v{PYODIDE}/full/{name}"
    with urllib.request.urlopen(url, timeout=120) as r:
        data = r.read()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Checksum mismatch for {name}")
    dest.write_bytes(data)
    return dest


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--opentricky", required=True, type=Path, help="OpenTricky web checkout after port/web/build.py")
    cli.add_argument("--tools", type=Path, default=os.environ.get(
        "OPENTRICKY_TOOLS", REPO.parent/"OpenTricky-Tools/Custom-Maps-Converter"))
    args = cli.parse_args()
    dest = CACHE / "site"
    ot = args.opentricky.resolve()
    tools = args.tools.resolve()
    if (tools / "Custom-Maps-Converter").is_dir():
        tools /= "Custom-Maps-Converter"
    if not (tools/"lib/nc_course.py").is_file():
        cli.error("Select the local Custom-Maps-Converter checkout with --tools")
    home = ot / "build/web/runtime"
    if not (home/"manifest.json").is_file():
        cli.error("Build the browser runtime from your own disc first")
    manifest = json.loads((home/"manifest.json").read_text())
    if manifest["protocol"] != 1:
        cli.error("Incompatible OpenTricky browser runtime")
    sources = [home/name for name in ("opentricky.wasm", "opentricky.mjs")]
    sources += [ot/"port/web"/name for name in ("xiso.mjs", "webgl.mjs", "vertex.mjs", "audio.worklet.mjs", "course.mjs", "play.worker.mjs")]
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
        scripts += [s for s in sorted(HERE.glob("*.py")) if s != Path(__file__).resolve() and not s.name.startswith("test_")]
        for path in scripts:
            bundle.write(path, path.name)
    manifest["files"] = [p.name for p in sources] + ["converter.zip"]
    (dest/"manifest.json").write_text(json.dumps(manifest, indent=2)+"\n")
    print(f"Private web runtime ready in {dest}. Restart npm run dev in Slopesmith.")


if __name__ == "__main__":
    main()
