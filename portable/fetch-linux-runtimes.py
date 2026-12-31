"""Download and extract Linux runtime archives pinned in linux-runtime-sources.json."""

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import tarfile
from urllib.request import urlopen


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    root = args.out.resolve()
    root.mkdir(parents=True, exist_ok=False)
    sources = json.loads(Path(__file__).with_name("linux-runtime-sources.json").read_text())
    for arch, runtimes in sources.items():
        for kind, source in runtimes.items():
            archive_path = root / f"{arch}-{kind}.tar"
            with urlopen(source["url"], timeout=120) as response, archive_path.open("wb") as stream:
                shutil.copyfileobj(response, stream)
            with archive_path.open("rb") as stream:
                digest = hashlib.file_digest(stream, "sha256").hexdigest()
            if digest != source["sha256"]:
                raise RuntimeError(f"Checksum mismatch for {arch}/{kind}")
            destination = root / arch / kind
            destination.mkdir(parents=True)
            with tarfile.open(archive_path) as archive:
                for member in archive:
                    # Archive input boundary: permit only files, directories and internal links.
                    target = (destination / member.name).resolve()
                    if Path(member.name).is_absolute() or not target.is_relative_to(destination):
                        raise RuntimeError(f"Unsafe archive path: {member.name}")
                    if member.issym() or member.islnk():
                        base = target.parent if member.issym() else destination
                        if not (base / member.linkname).resolve().is_relative_to(destination):
                            raise RuntimeError(f"Unsafe archive link: {member.name}")
                    elif not (member.isfile() or member.isdir()):
                        raise RuntimeError(f"Unsupported archive entry: {member.name}")
                    archive.extract(member, destination)
            print(f"Verified and extracted {arch}/{kind}: {digest}", flush=True)
    (root / "sources.json").write_text(json.dumps(sources, indent=2) + "\n")


if __name__ == "__main__":
    main()
