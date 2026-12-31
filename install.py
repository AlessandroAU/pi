"""Install the pinned platform runtime and register its user launcher."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import ctypes
from ctypes import wintypes
import hashlib
import json
import os
from pathlib import Path, PureWindowsPath
import platform
import shutil
import stat
import subprocess
import tempfile
from urllib.parse import quote
from urllib.request import urlopen
import zipfile

if os.name == "nt":
    import winreg


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def download_bundle(release, destination):
    # Public GitHub downloads redirect to signed asset URLs and need no credentials.
    tag = quote(release["tag"], safe="")
    asset = quote(release["asset"], safe="")
    url = f"https://github.com/AlessandroAU/pi/releases/download/{tag}/{asset}"
    with urlopen(url, timeout=120) as response, destination.open("wb") as stream:
        shutil.copyfileobj(response, stream)


def safe_target(root, name):
    # ZIP names and the checksum manifest are untrusted archive inputs.
    relative = Path(name)
    windows = PureWindowsPath(name)
    if relative.is_absolute() or windows.root or windows.drive or ".." in windows.parts or ":" in name:
        raise RuntimeError(f"Unsafe archive path: {name}")
    target = (root / relative).resolve()
    if target == root or not target.is_relative_to(root):
        raise RuntimeError(f"Unsafe archive path: {name}")
    return target


def extract_bundle(bundle, destination, expected_hash):
    if sha256(bundle) != expected_hash:
        raise RuntimeError("Bundle SHA256 does not match the pinned manifest")
    with zipfile.ZipFile(bundle) as archive:
        seen = set()
        for entry in archive.infolist():
            target = safe_target(destination, entry.filename)
            if target in seen or stat.S_ISLNK(entry.external_attr >> 16):
                raise RuntimeError(f"Duplicate path or symlink in archive: {entry.filename}")
            seen.add(target)
        destination.mkdir(parents=True, exist_ok=False)
        archive.extractall(destination)
        if os.name != "nt":
            for entry in archive.infolist():
                if not entry.is_dir():
                    safe_target(destination, entry.filename).chmod(0o755 if entry.external_attr >> 16 & 0o111 else 0o644)
    hashes = json.loads((destination / "files.sha256.json").read_text(encoding="utf-8"))
    def verify_file(item):
        name, expected = item
        if sha256(safe_target(destination, name)) != expected:
            raise RuntimeError(f"Extracted file failed verification: {name}")

    with ThreadPoolExecutor(max_workers=16) as pool:
        for _ in pool.map(verify_file, hashes.items()):
            pass


def path_with_launcher(current, destination):
    launcher = str(destination)
    normalized = os.path.normcase(os.path.normpath(launcher))
    entries = current.split(";") if current else []
    others = [entry for entry in entries if os.path.normcase(os.path.normpath(
        os.path.expandvars(entry.strip().strip('"'))
    )) != normalized]
    return ";".join([launcher, *others])


def register_path(destination):
    # Edit only HKCU's PATH, not the merged process PATH or the machine PATH.
    with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, "Environment", 0,
                            winreg.KEY_QUERY_VALUE | winreg.KEY_SET_VALUE) as key:
        try:
            current, value_type = winreg.QueryValueEx(key, "Path")
        except FileNotFoundError:
            current, value_type = "", winreg.REG_EXPAND_SZ
        updated = path_with_launcher(current, destination)
        if updated != current:
            winreg.SetValueEx(key, "Path", 0, value_type, updated)
    send = ctypes.windll.user32.SendMessageTimeoutW
    send.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPCWSTR,
                     wintypes.UINT, wintypes.UINT, ctypes.POINTER(ctypes.c_size_t)]
    send.restype = wintypes.LPARAM
    result = ctypes.c_size_t()
    send(0xFFFF, 0x001A, 0, "Environment", 0x0002, 5000, ctypes.byref(result))
    print("Added to your user PATH. Open a new CMD window and run: pi")
    print("If an older machine-wide pi takes precedence, check: where pi")


def platform_manifest():
    system, machine = platform.system(), platform.machine().lower()
    if system == "Windows" and machine in {"amd64", "x86_64"}:
        return "bundle.json", "pi.cmd"
    if system == "Linux" and machine in {"amd64", "x86_64", "aarch64", "arm64"}:
        architecture = "arm64" if machine in {"aarch64", "arm64"} else "x64"
        return f"bundle-linux-{architecture}.json", "pi"
    raise RuntimeError("Supported platforms: Windows x64, Linux x64 and Linux AArch64")


def register_linux_launcher(destination, home):
    directory = home / ".local" / "bin"
    directory.mkdir(parents=True, exist_ok=True)
    link = directory / "pi"
    target = destination / "pi"
    if link.exists() or link.is_symlink():
        if not link.is_symlink() or link.resolve() != target.resolve():
            raise RuntimeError(f"Existing launcher preserved: {link}. Installed runtime: {target}")
    else:
        link.symlink_to(target)
    print(f"Launcher: {link}")
    if str(directory) not in os.environ.get("PATH", "").split(os.pathsep):
        print('Add this to your shell startup file, then open a new shell: export PATH="$HOME/.local/bin:$PATH"')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, help="Use a downloaded ZIP instead of GitHub")
    parser.add_argument("--destination", type=Path, help="Install directory (default: repository/.runtime)")
    parser.add_argument("--no-path", action="store_true", help="Do not change the user PATH")
    args = parser.parse_args()
    manifest, launcher = platform_manifest()
    repo = Path(__file__).resolve().parent
    release = json.loads((repo / "portable" / manifest).read_text(encoding="utf-8"))
    destination = (args.destination or repo / ".runtime").resolve()
    if destination.exists():
        raise RuntimeError(f"Destination exists: {destination}. Choose a new directory to preserve sessions")
    with tempfile.TemporaryDirectory(prefix="pi-install-") as temporary:
        bundle = args.bundle.resolve() if args.bundle else Path(temporary) / "bundle.zip"
        if not args.bundle:
            print("Downloading the pinned runtime from GitHub...", flush=True)
            download_bundle(release, bundle)
        print("Verifying and extracting the runtime...", flush=True)
        extract_bundle(bundle, destination, release["sha256"])
    subprocess.run([str(destination / launcher), "--version"], check=True)
    if not args.no_path:
        if os.name == "nt":
            register_path(destination)
        else:
            register_linux_launcher(destination, Path.home())
    print(f"Installed: {destination / launcher}")


if __name__ == "__main__":
    main()
