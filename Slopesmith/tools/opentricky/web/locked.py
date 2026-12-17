"""Build the player from OpenSlope's gitlink and the converter from versions.json."""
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

LOCK = Path(__file__).resolve().with_name("versions.json")
APP = LOCK.parents[3]


def player_commit():
    # Read the superproject index even when the player checkout is on a different branch.
    entry = subprocess.check_output(
        ["git", "-C", APP, "ls-files", "--stage", "--", "OpenTricky"], text=True)
    match = re.fullmatch(r"160000 ([0-9a-f]{40}) 0\tOpenTricky\n?", entry)
    if not match:
        raise ValueError("Expected the Slopesmith/OpenTricky submodule in the OpenSlope index")
    return match[1]


def read_lock():
    text = LOCK.read_text(encoding="utf8")
    pins = json.loads(text)
    if set(pins) != {"converter", "emsdk"} or not re.fullmatch(r"\d+\.\d+\.\d+", pins["emsdk"]):
        raise ValueError("Invalid OpenTricky versions.json")
    source = pins["converter"]
    if (set(source) != {"repository", "commit"}
            or not re.fullmatch(r"https://github\.com/[\w.-]+/[\w.-]+\.git", source["repository"])
            or not re.fullmatch(r"[0-9a-f]{40}", source["commit"])):
        raise ValueError("Expected a GitHub HTTPS URL and full converter commit in versions.json")
    revision = player_commit()
    stamp = hashlib.sha256((revision + "\n" + text).encode("utf8")).hexdigest()
    return pins, revision, stamp


def archive(repo, work, name, commit):
    """Only export committed files. Never run the build inside a developer checkout."""
    print(f"Using {name} {commit}", flush=True)
    git = ["git", "--no-replace-objects", "-c", "core.autocrlf=false", "-C", repo]
    check = [*git, "rev-parse", "--verify", "--quiet", commit + "^{commit}"]
    result = subprocess.run(check, text=True, stdout=subprocess.PIPE)
    if result.returncode or result.stdout.strip() != commit:
        raise ValueError(f"Missing {name} commit {commit} in {repo}. Fetch the pinned revision and retry.")
    out = work / name
    tar = work / (name + ".tar")
    subprocess.run([*git, "archive", "--format=tar", "-o", tar, commit], check=True)
    with tarfile.open(tar) as files:
        if any(not (p.isfile() or p.isdir()) for p in files):
            raise ValueError(f"Unexpected link in {name} archive")
        files.extractall(out, filter="data")
    return out


def player_snapshot(work, revision):
    repo = APP / "OpenTricky"
    if not (repo / ".git").exists():
        subprocess.run(["git", "-C", APP, "submodule", "update", "--init", "--", "OpenTricky"], check=True)
    return archive(repo, work, "player", revision)


def converter_snapshot(cache, work, source):
    repo = cache / "converter.git"
    commit = source["commit"]
    if not repo.is_dir():
        subprocess.run(["git", "init", "--bare", "--quiet", repo], check=True)
    git = ["git", "--no-replace-objects", "-C", repo]
    check = [*git, "rev-parse", "--verify", "--quiet", commit + "^{commit}"]
    if subprocess.run(check, stdout=subprocess.DEVNULL).returncode:
        subprocess.run([*git, "fetch", "--no-tags", "--depth=1", source["repository"],
                        f"{commit}:refs/pins/{commit}"], check=True)
    return archive(repo, work, "converter", commit)


@contextmanager
def build(cache, sdk, jobs):
    pins, revision, stamp = read_lock()
    version = sdk / "upstream/emscripten/emscripten-version.txt" if sdk else None
    if (not version or not version.is_file()
            or version.read_text().strip().strip('"') != pins["emsdk"]):
        raise SystemExit(f'Activate emsdk {pins["emsdk"]} and set EMSDK or supply --sdk')
    cache.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="build-", dir=cache) as folder:
        work = Path(folder)
        player = player_snapshot(work, revision)
        tools = converter_snapshot(cache, work, pins["converter"]) / "Custom-Maps-Converter"
        cmd = [sys.executable, "-B", "port/web/builder/pack.py", "--sdk", sdk.resolve(), "--jobs", str(jobs)]
        subprocess.run(cmd, cwd=player, check=True,
                       env={**os.environ, "OPENTRICKY_DOWNLOAD_CACHE": str(cache / "downloads")})
        tests = sorted((player / "port/web/test").glob("*.test.mjs"))
        subprocess.run(["node", "--test", *tests], cwd=player, check=True)
        subprocess.run(["node", "port/web/test/platform.mjs"], cwd=player, check=True)
        yield player, tools, stamp
