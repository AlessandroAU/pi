"""Create a checksummed portable ZIP from a prepared, unused runtime directory."""

from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import sys
import zipfile


def archive_bundle(root):
    root = root.resolve()
    profile = root / "profile"
    if (profile / "models.json").exists():
        raise RuntimeError("Do not distribute a profile with models.json")
    settings = profile / "settings.json"
    if settings.exists() and {"defaultProvider", "defaultModel", "defaultThinkingLevel"}.intersection(
        json.loads(settings.read_text(encoding="utf-8-sig"))
    ):
        raise RuntimeError("Do not distribute local model defaults")
    # Startup creates these files even without a login; never distribute them.
    for name in ("auth.json", "models-store.json"):
        path = profile / name
        if path.exists():
            raise RuntimeError(f"Use a fresh profile; remove generated {name} after checking it contains no needed data")
    if (profile / "sessions").exists():
        raise RuntimeError("Do not archive a used session profile")
    archive_path = root.with_suffix(".zip")
    if archive_path.exists():
        raise RuntimeError(f"Archive already exists: {archive_path}")
    files = sorted(p for p in root.rglob("*") if p.is_file()
                   and p.name != "files.sha256.json" and p.suffix != ".pyc"
                   and not {"__pycache__", ".cache"}.intersection(p.relative_to(root).parts))

    def digest(path):
        return path.relative_to(root).as_posix(), hashlib.sha256(path.read_bytes()).hexdigest()

    with ThreadPoolExecutor(max_workers=16) as pool:
        hashes = dict(pool.map(digest, files))
    manifest = root / "files.sha256.json"
    manifest.write_text(json.dumps(hashes, indent=2) + "\n", encoding="utf-8")
    print(f"Hashed {len(files)} files", flush=True)
    with zipfile.ZipFile(archive_path, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=3) as archive:
        for path in [*files, manifest]:
            archive.write(path, path.relative_to(root).as_posix())
    with archive_path.open("rb") as stream:
        checksum = hashlib.file_digest(stream, "sha256").hexdigest()
    archive_path.with_suffix(".zip.sha256").write_text(f"{checksum}  {archive_path.name}\n", encoding="ascii")
    print(f"{archive_path}: {archive_path.stat().st_size} bytes; SHA256 {checksum}", flush=True)


if __name__ == "__main__":
    archive_bundle(Path(sys.argv[1]))
