# Portable installation

This distribution snapshots the source-built Pi runtime and the installed
extensions. No npm install or build is needed on the destination machine.

The 2026-12-31 snapshot uses Pi 1.12.0 with local security patches for
`ws` and `minimatch`, Node 26.15.1 and the Pi 1.12.0 model catalog.
It includes `pi-subagents` 0.91.0, `pi-token-speed` 0.14.0,
`pi-ste-writing-local` 0.2.0 and `@juicesharp/rpiv-ask-user-question` 2.16.0.
Bigpowers is excluded. Existing installations keep their own profiles.
Check custom tool permissions when upgrading because Subagents now uses
separate tools for launching, inspecting and controlling agents.

The builder tests and packages the [STE writing extension](../extensions/pi-ste-writing/README.md)
from this checkout. Its README explains how to load the source directly during development.

Install Python 3.11 or newer. Clone this repository or extract the
[GitHub source ZIP](https://github.com/AlessandroAU/pi/archive/refs/heads/main.zip).
Run the following command from the repository root on Windows.

```text
python install.py
```

On Linux x86-64 or AArch64, run `python3 install.py`. The installer selects the
matching pinned bundle automatically. It creates `~/.local/bin/pi`, preserving
any existing unrelated command. If that directory is outside PATH, it prints
the line to add to your shell startup file. `--no-path` skips launcher registration.
Linux uses `bundle-linux-x64.json` or `bundle-linux-arm64.json`; Windows uses
`bundle.json`. A downloaded matching ZIP also works with `--bundle`.

On Windows, the installer adds the runtime directory to your **user PATH**, without admin
rights or changing the machine PATH. Open a new CMD window and run `pi` from
any directory. Restart Windows Terminal if it retains the old environment.
Existing terminal processes cannot have their PATH changed by the installer.
Use `--no-path` to skip registration, or `--destination C:\Tools\pi` to choose
a permanent location. Keep that directory: the PATH entry points to its `pi.cmd`.
If another machine-wide Pi takes precedence, use `where pi` to identify it.

The installer downloads the pinned asset from the public
[GitHub releases](https://github.com/AlessandroAU/pi/releases) without reading Git
credentials or using a token. For an offline installation, download the matching
ZIP separately and pass its path to the installer.

```powershell
python install.py --bundle C:\Downloads\pi-windows-x64.zip
```

The installer verifies the ZIP against the SHA256 pinned in its platform manifest, checks
archive paths, extracts to a new directory, verifies every packaged file, and
checks Pi's version. It refuses to overwrite an existing installation. A checksum
detects corruption but does not protect against a compromised repository and
release being replaced together.

The bundle contains Node, an embedded Python interpreter for the writing tools,
Pi's compiled packages, installed npm runtime dependencies, extension resources,
and the writing extension from the recorded source revision. Package licenses are
retained. `inventory.json` identifies the source revision and package versions.
New installations retain the tokens-per-second display and use Pi's built-in model catalog and default selection.
The builder skips the source profile's `models.json`, provider, model and
thinking-level defaults. To add private endpoints, configure
`profile/models.json` only in your installed runtime. Keep this file local.
The archiver rejects profiles containing it or custom model defaults.

The launcher uses an isolated `profile` beside the runtime, leaves your normal
`~/.pi` profile untouched, disables Pi telemetry, and disables automatic startup
downloads. Model requests still work when you select a reachable model. Configure
credentials locally for any authenticated providers. Sessions and newly supplied
credentials stay under this bundle's profile: never publish a used profile.

Supported platforms are Windows x64 and glibc-based Linux x86-64/AArch64.
Linux verification uses Ubuntu 22.04 in WSL with QEMU for AArch64.
The Linux Node binary requires glibc 2.28 or newer, a compatible system C++
runtime and libatomic. Native clipboard support
also needs the host's X11 libraries or external clipboard utilities.
Git and a working shell remain host prerequisites for
coding tasks; optional extension integrations such as tmux, browsers, external
editors, Codex, or Claude require their own installations. Bundled fd/rg and native
modules retain their existing provenance limitations; packaging and checksums do
not constitute a new malware audit or independent binary rebuild.

The Windows desktop VM's UI test launcher is omitted from this source snapshot. The VM's UI, package and update test commands depend on it. This does not affect CLI installation. Google AI Ultra sign-in requires [your own OAuth client](../README.md#forks-and-the-google-ai-ultra-plan-sign-in).

For updates, follow `.pi/skills/safe-update/SKILL.md`, rebuild the source, then use
`portable/build-bundle.py` against the reviewed installation. It copies the
installed dependency versions without executing lifecycle hooks and refuses an
existing output directory. Supply an official, verified Windows x64 embedded Python
ZIP. Review the resulting inventory and scan the payload for secrets. Test startup,
extension registration, and relocation before publishing a new release and pinned
manifest. Keep the previous release for rollback. Do not run upstream publishing
scripts to publish portable bundles.

For Linux builds, use WSL with Python 3.11+, Git and the pinned Node/npm. Hydrate
source and extension locks using `npm ci --ignore-scripts`, then build and check
the source. `python3 portable/fetch-linux-runtimes.py --out /path/to/new/runtimes`
downloads Node 26.15.1, Python 3.13.18, ripgrep 15.1.0 and fd 10.4.2 for both
architectures, verifying `linux-runtime-sources.json` hashes before extraction.
Stage matching `rg` and `fd` files in each agent profile's `bin` directory.
Use `build-bundle.py --platform linux-x64` or `--platform linux-arm64`, with
`--python-root` pointing to the extracted Python directory and `--node` to the
matching executable. The remaining `--repo`, `--agent`, and `--out` options are
the same as Windows. Review architecture-specific native dependencies before
reusing a JavaScript dependency tree. Bundled runtime binaries are publisher
builds, not locally rebuilt from their C/C++/Rust source.
