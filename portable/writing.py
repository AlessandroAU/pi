"""Select the in-tree STE package and run its offline release checks."""

import json
import os
import subprocess


def extension_sources(repo, agent, packages):
    writing = repo / "extensions" / "pi-ste-writing"
    included = False
    for package in packages:
        if not isinstance(package, str):
            raise RuntimeError("Filtered extension sources need an explicit portable mapping")
        if package.startswith("npm:"):
            source = agent / "npm" / "node_modules" / package[4:]
        else:
            source = (agent / package).resolve()
        name = json.loads((source / "package.json").read_text(encoding="utf-8-sig"))["name"]
        if name in {"pi-ste-writing", "pi-ste-writing-local"}:
            if not included:
                yield writing
                included = True
        else:
            yield source
    if not included:
        yield writing


def check_writing(repo):
    # Use the host Node when cross-packaging for a different architecture.
    subprocess.run(
        ["node", "--test", "test/extension.test.mjs", "test/sweep.test.mjs"],
        cwd=repo / "extensions" / "pi-ste-writing", check=True,
        env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"},
    )
