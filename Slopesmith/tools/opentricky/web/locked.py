"""Resolve the private browser target independently of OpenSlope's public submodules."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile

LOCK = Path(__file__).with_name("versions.json")


def read_lock():
    text = LOCK.read_text(encoding="utf8")
    pins = json.loads(text)
    if set(pins) != {"player", "converter", "emsdk"} or not re.fullmatch(r"\d+\.\d+\.\d+", pins["emsdk"]):
        raise ValueError("Invalid OpenTricky versions.json")
    for name in ("player", "converter"):
        source = pins[name]
        if (set(source) != {"repository", "commit"}
                or not re.fullmatch(r"https://github\.com/[\w.-]+/[\w.-]+\.git", source["repository"])
                or not re.fullmatch(r"[0-9a-f]{40}", source["commit"])):
            raise ValueError(f"Expected a GitHub HTTPS URL and full {name} commit in versions.json")
    return pins, hashlib.sha256(text.encode("utf8")).hexdigest()


def snapshot(cache, work, name, source):
    """Cache Git objects only. Build from a fresh tree without local edits or generated files."""
    repo = cache / (name + ".git")
    commit = source["commit"]
    print(f"Using {name} {commit}", flush=True)
    if not repo.is_dir():
        subprocess.run(["git", "init", "--bare", "--quiet", repo], check=True)
    git = ["git", "--no-replace-objects", "-c", "core.autocrlf=false", "-C", repo]
    check = [*git, "rev-parse", "--verify", "--quiet", commit + "^{commit}"]
    if subprocess.run(check, stdout=subprocess.DEVNULL).returncode:
        subprocess.run([*git, "fetch", "--no-tags", "--depth=1", source["repository"],
                        f"{commit}:refs/pins/{commit}"], check=True)
    if subprocess.check_output(check, text=True).strip() != commit:
        raise ValueError(f"Unable to resolve the exact {name} commit")
    out = work / name
    archive = work / (name + ".tar")
    subprocess.run([*git, "archive", "--format=tar", "-o", archive, commit], check=True)
    with tarfile.open(archive) as files:
        if any(not (p.isfile() or p.isdir()) for p in files):
            raise ValueError(f"Unexpected link in {name} archive")
        files.extractall(out, filter="data")
    return out


@contextmanager
def build(cache, sdk, jobs):
    pins, stamp = read_lock()
    version = sdk / "upstream/emscripten/emscripten-version.txt" if sdk else None
    if (not version or not version.is_file()
            or version.read_text().strip().strip('"') != pins["emsdk"]):
        raise SystemExit(f'Activate emsdk {pins["emsdk"]} and set EMSDK or supply --sdk')
    cache.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="build-", dir=cache) as folder:
        work = Path(folder)
        player = snapshot(cache, work, "player", pins["player"])
        tools = snapshot(cache, work, "converter", pins["converter"]) / "Custom-Maps-Converter"
        cmd = [sys.executable, "-B", "port/web/builder/pack.py", "--sdk", sdk.resolve(), "--jobs", str(jobs)]
        subprocess.run(cmd, cwd=player, check=True,
                       env={**os.environ, "OPENTRICKY_DOWNLOAD_CACHE": str(cache / "downloads")})
        tests = sorted((player / "port/web/test").glob("*.test.mjs"))
        subprocess.run(["node", "--test", *tests], cwd=player, check=True)
        subprocess.run(["node", "port/web/test/platform.mjs"], cwd=player, check=True)
        yield player, tools, stamp
