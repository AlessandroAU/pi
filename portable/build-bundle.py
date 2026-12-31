"""Snapshot installed Pi packages and platform runtimes without npm lifecycle scripts."""

import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile
from archive_bundle import archive_bundle


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")


def resolve_package(source, name):
    for parent in [source, *source.parents]:
        candidate = parent / "node_modules" / name
        if (candidate / "package.json").is_file():
            return candidate.resolve()
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--agent", type=Path, required=True)
    parser.add_argument("--node", type=Path, required=True)
    parser.add_argument("--python-zip", type=Path)
    parser.add_argument("--python-root", type=Path)
    parser.add_argument("--platform", choices=("win32-x64", "linux-x64", "linux-arm64"), default="win32-x64")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.platform == "win32-x64" and not args.python_zip:
        parser.error("--python-zip is required for Windows")
    if args.platform.startswith("linux-") and not args.python_root:
        parser.error("--python-root is required for Linux")
    root = args.out.resolve()
    root.mkdir(parents=True, exist_ok=False)
    repo = args.repo.resolve()
    agent = args.agent.resolve()
    inventory = []
    copies = {}
    host_modules = root / "app" / "node_modules"

    def copy_package(source, modules, ancestry=None):
        source = source.resolve()
        manifest = read_json(source / "package.json")
        name = manifest["name"]
        ancestry = dict(ancestry or {})
        # A dependency cycle resolves to its already copied ancestor.
        if ancestry.get(name) == source:
            return
        destination = modules / name
        if destination in copies:
            if copies[destination] != source:
                raise RuntimeError(f"Conflicting destination: {destination}")
            return
        copies[destination] = source
        destination.mkdir(parents=True)
        if source.is_relative_to(repo / "packages") or "node_modules" not in source.parts:
            # npm's pack list keeps local checkout secrets and unrelated work out.
            result = subprocess.run(
                ["npm.cmd" if sys.platform == "win32" else "npm", "pack", "--dry-run", "--ignore-scripts", "--json"],
                cwd=source, check=True, capture_output=True, text=True,
            )
            packed = json.loads(result.stdout)[0]
            for item in packed["files"]:
                relative = Path(item["path"])
                if "__pycache__" in relative.parts or relative.suffix == ".pyc":
                    continue
                if relative.is_absolute() or ".." in relative.parts:
                    raise RuntimeError("Unsafe npm pack path")
                target = destination / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source / relative, target)
        else:
            for entry in source.iterdir():
                if entry.name in {"node_modules", ".git", ".cache", "__pycache__"}:
                    continue
                if entry.is_symlink() or getattr(entry.lstat(), "st_file_attributes", 0) & 0x400:
                    raise RuntimeError(f"Unexpected package link: {entry}")
                if entry.is_dir():
                    shutil.copytree(entry, destination / entry.name, ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".cache"))
                else:
                    shutil.copy2(entry, destination / entry.name)
        inventory.append({"name": name, "version": manifest["version"], "path": destination.relative_to(root).as_posix()})
        ancestry[name] = source
        dependencies = {**manifest.get("dependencies", {}), **manifest.get("optionalDependencies", {})}
        for dependency in dependencies:
            resolved = resolve_package(source, dependency)
            if resolved is None:
                if dependency in manifest.get("optionalDependencies", {}):
                    continue
                raise RuntimeError(f"Missing {dependency} required by {name}")
            # Hoist identical installed packages; nest conflicting versions.
            hoisted = modules / dependency
            if hoisted in copies and copies[hoisted] != resolved:
                copy_package(resolved, destination / "node_modules", ancestry)
            else:
                copy_package(resolved, modules, ancestry)
        for peer in manifest.get("peerDependencies", {}):
            if peer.startswith("@earendil-works/") or peer == "typebox":
                continue  # Pi's extension loader supplies host package aliases.
            resolved = resolve_package(source, peer)
            if resolved and (modules / peer) not in copies:
                copy_package(resolved, modules, ancestry)

    copy_package(repo / "packages" / "coding-agent", host_modules)
    settings = read_json(agent / "settings.json")
    package_paths = []
    for package in settings.get("packages", []):
        if not isinstance(package, str):
            raise RuntimeError("Filtered extension sources need an explicit portable mapping")
        if package.startswith("npm:"):
            name = package[4:]
            source = agent / "npm" / "node_modules" / name
        else:
            source = (agent / package).resolve()
            name = read_json(source / "package.json")["name"]
        copy_package(source, root / "profile" / "npm" / "node_modules")
        package_paths.append("./npm/node_modules/" + name)
    # Leave model selection and provider configuration to the receiving installation.
    portable_settings = {key: settings[key] for key in ("theme", "tokenSpeed") if key in settings}
    portable_settings.update(packages=package_paths, enableInstallTelemetry=False, enableAnalytics=False)
    write_json(root / "profile" / "settings.json", portable_settings)
    for name in (("rg.exe", "fd.exe") if args.platform == "win32-x64" else ("rg", "fd")):
        target = root / "profile" / "bin" / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(agent / "bin" / name, target)
    (root / "runtime").mkdir()
    if args.platform == "win32-x64":
        shutil.copy2(args.node, root / "runtime" / "node.exe")
        shutil.copy2(args.node.parent / "LICENSE", root / "runtime" / "NODE-LICENSE.txt")
        with zipfile.ZipFile(args.python_zip) as archive:
            for name in archive.namelist():
                if Path(name).is_absolute() or ".." in Path(name).parts:
                    raise RuntimeError("Unsafe Python archive path")
            archive.extractall(root / "runtime" / "python")
        shutil.copy2(root / "runtime" / "python" / "python.exe", root / "runtime" / "python" / "python3.exe")
    else:
        shutil.copy2(args.node, root / "runtime" / "node")
        shutil.copy2(args.node.parent.parent / "LICENSE", root / "runtime" / "NODE-LICENSE.txt")
        shutil.copytree(args.python_root, root / "runtime" / "python")
    shutil.copytree(repo / ".pi" / "skills" / "safe-update", root / "profile" / "skills" / "safe-update")
    (root / "portable").mkdir()
    shutil.copy2(repo / "portable" / "verify-bundle.mjs", root / "portable" / "verify-bundle.mjs")
    launcher = '\r\n'.join([
        '@echo off', 'setlocal',
        'set "PI_CODING_AGENT_DIR=%~dp0profile"',
        'set "PI_TELEMETRY=0"', 'set "PI_OFFLINE=1"',
        'set "PATH=%~dp0runtime;%~dp0runtime\\python;%~dp0profile\\bin;%~dp0;%PATH%"',
        '"%~dp0runtime\\node.exe" "%~dp0app\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\cli.js" %*',
        'exit /b %ERRORLEVEL%', '',
    ])
    if args.platform == "win32-x64":
        (root / "pi.cmd").write_bytes(launcher.encode())
    else:
        launcher = '''#!/bin/sh
set -eu
PI_ROOT=$(CDPATH= cd -- "$(dirname -- "$(readlink -f -- "$0")")" && pwd)
export PI_CODING_AGENT_DIR="$PI_ROOT/profile"
export PI_TELEMETRY=0
export PI_OFFLINE=1
export PATH="$PI_ROOT/runtime:$PI_ROOT/runtime/python/bin:$PI_ROOT/profile/bin:$PI_ROOT:$PATH"
exec "$PI_ROOT/runtime/node" "$PI_ROOT/app/node_modules/@earendil-works/pi-coding-agent/dist/cli.js" "$@"
'''
        (root / "pi").write_text(launcher, encoding="utf-8")
        (root / "pi").chmod(0o755)
    shutil.copytree(repo / "portable" / "licenses", root / "licenses")
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, text=True).strip()
    write_json(root / "inventory.json", {"sourceCommit": commit, "platform": args.platform, "packages": inventory})
    archive_bundle(root)
    print(f"Packaged {len(inventory)} package instances in {root}")


if __name__ == "__main__":
    main()
