"""Generate the public source and license page from the same inputs as the player."""
from html import escape
import json
from pathlib import Path
import subprocess
import zipfile

from locked import APP, read_lock


def write_notices(dest, player, pyodide, dependency):
    pins, revision, _ = read_lock()
    parent = subprocess.check_output(["git", "-C", APP, "rev-parse", "HEAD"], text=True).strip()
    converter = pins["converter"]
    source = f"https://github.com/swax/OpenTricky/tree/{revision}"
    maps = converter["repository"].removesuffix(".git") + "/tree/" + converter["commit"]
    adapter = f"https://github.com/swax/OpenSlope/tree/{parent}/Slopesmith"
    python = json.loads((dest / "pyodide-lock.json").read_text())["info"]["python"]
    py_source = f"https://github.com/pyodide/pyodide/tree/{pyodide}"
    cpython = f"https://github.com/python/cpython/tree/v{python}"
    sections = []

    def notice(title, text):
        sections.append(f"<details><summary>{escape(title)}</summary><pre>{escape(text)}</pre></details>")

    for title, file in [
        ("OpenTricky · GNU GPL version 3", "LICENSE"),
        ("xboxrecomp · MIT", "xboxrecomp/LICENSE"),
        ("xemu adaptations · LGPL 2.1 or later", "xboxrecomp/LICENSE-LGPL-2.1.txt"),
        ("SMAA · MIT", "xboxrecomp/src/d3d/smaa/LICENSE.txt"),
        ("miniz", "port/third_party/miniz/LICENSE"),
    ]:
        notice(title, (player / file).read_text(encoding="utf8"))
    notice("Slopesmith · Apache 2.0", (APP / "LICENSE").read_text(encoding="utf8"))
    for name, tag, digest in [
        ("pyodide/pyodide", pyodide, "1f256ecad192880510e84ad60474eab7589218784b9a50bc7ceee34c2b91f1d5"),
        ("python/cpython", "v" + python, "78b12c3a81360b357002334f0e70ea0e92eebf7a9b358805c03c48484945f3bb"),
    ]:
        url = f"https://raw.githubusercontent.com/{name}/{tag}/LICENSE"
        path = dependency(f"{name.split('/')[1]}-{tag}-LICENSE", digest, url)
        notice(f"{name} {tag}", path.read_text(encoding="utf8"))
    for pkg in ("numpy", "pillow"):
        file = dest / json.loads((dest / "pyodide-lock.json").read_text())["packages"][pkg]["file_name"]
        with zipfile.ZipFile(file) as wheel:
            names = sorted(n for n in wheel.namelist() if Path(n).name.startswith(("LICENSE", "COPYING")))
            if not names:
                raise ValueError(f"Missing licenses in {file.name}")
            for name in names:
                notice(name, wheel.read(name).decode("utf8"))
    page = f"""<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>OpenTricky licenses and source · Slopesmith</title>
<style>
body {{font:1rem/1.55 system-ui,sans-serif;max-width:48rem;margin:3rem auto;padding:0 1rem;
color:#eaf4ff;background:#101b2b;overflow-wrap:anywhere}}
a {{color:#83deff}} summary {{cursor:pointer;padding:.5rem 0}} pre {{white-space:pre-wrap}}
</style>
<main><h1>OpenTricky licenses and source</h1>
<p>OpenTricky by GiZcesi and contributors is free software under the GNU GPL version 3 only
(GPL-3.0-only), with component exceptions below. You may redistribute and modify it under those terms.
It comes without warranty.</p>
<p>SlawSimulation added custom map support. The swax fork adds HD maps, browser compilation,
display options and runtime fixes. See the <a href="{source}#changes-in-this-fork">dated changes</a>
and <a href="{source}#legal">credits and license exceptions</a>.</p>
<h2>Source for this build</h2>
<ul>
<li><a href="{source}">OpenTricky {revision}</a> · <a href="{source}/port/web">Web player and build scripts</a></li>
<li><a href="{maps}/Custom-Maps-Converter">SlawSimulation custom map converter {converter['commit']}</a>
 · <a href="converter.zip" download>Python source used in this build</a> including Slopesmith adaptations.
The converter credits Snowknife and SSX-Library (GPLv3).</li>
<li><a href="{adapter}/tools/opentricky">Slopesmith integration and build instructions {parent}</a>
 · Copyright 2026 swax. Slopesmith's original code is under Apache 2.0.</li>
<li><a href="{py_source}">Pyodide {pyodide}</a> · <a href="{cpython}">CPython {python}</a></li>
<li><a href="compiler-notices.txt">Compiler and runtime notices</a> including Emscripten {pins['emsdk']},
LLVM, Capstone and browser_wasi_shim</li>
</ul>
<p>SSX Tricky is a trademark of Electronic Arts. This independent project is unaffiliated with Electronic Arts.
The game and disc contents are excluded. Supply your own Xbox disc image to compile and play locally.</p>
<h2>License texts</h2>
{chr(10).join(sections)}
</main></html>
"""
    (dest / "licenses.html").write_text(page, encoding="utf8", newline="\n")
    return parent
