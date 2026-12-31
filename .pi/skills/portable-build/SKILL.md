---
name: portable-build
description: Generate and verify Windows x64 and Linux x64/AArch64 portable Pi distributions from a reviewed source build and installed extensions, with an isolated profile, checksums, and the root Python installer. Publish source and runtime assets to the public GitHub repository when requested. Use for portable snapshots, not upstream npm releases.
---

# Portable Pi distribution

Use the existing tooling in `portable/` and the root `install.py`. Run repository commands from the repository root. Read AGENTS.md and the relevant scripts in full before modifying or executing them. Creating a skill or preparing a bundle does not itself authorize a new upload; use the user's requested scope and existing session authorization.

This workflow snapshots an installed version. If the user also requests updates or a security audit, first follow [safe-update](../safe-update/SKILL.md). Packaging must not silently upgrade dependencies or execute npm lifecycle hooks. Do not run the upstream release/version/publish scripts for a portable snapshot.

## Establish inputs

Inspect Git status, remotes, source revision, compiled version, Node version/architecture, and the configured Pi agent directory. Discover the actual paths rather than assuming the previous machine's username or directory layout.

Read these files:

- `portable/build-bundle.py`: selects package files, copies installed dependencies, generates the profile and launcher, then calls the archiver.
- `portable/writing.py` tests and selects the single STE extension from `extensions/pi-ste-writing`. Run its focused Node tests with Python 3 on the build host even when reusing previously verified platform files. Check the package version and both MIT notices in each archive.
- `portable/archive_bundle.py`: generates per-file SHA256 hashes, the ZIP, and its checksum sidecar.
- `portable/verify-bundle.mjs`: checks extension loading from inside an extracted bundle.
- `install.py`, `portable/test_install.py`, `portable/bundle.json`, and `portable/README.md`: installation, tests, pinned release metadata, and user instructions.
- Source and extension manifests/locks and agent settings. Keep private model definitions out of the build inputs and logs.

Use a source checkout whose compiled output matches its recorded revision. Build with `npm.cmd run build` and run `npm.cmd run check` when a fresh build is required. Existing verified output can be reused when unchanged. Record any intentional local source or extension edits: `inventory.json` records HEAD, not a complete dirty-tree diff. Never imply that HEAD alone reproduces modified inputs.

On Windows, the packaging host needs Python 3.11+, Node, npm, and Git. Obtain a Windows x64 embedded Python ZIP from python.org; verify its publisher signature/checksum before using it and record its version and origin. The current builder copies Node's sibling `LICENSE`, and expects `rg.exe` and `fd.exe` in the agent's `bin` directory. Preserve licenses for bundled executables and native libraries; supply applicable notices with the distribution.

## Prepare the package sources and profile

The builder copies the installed dependency graph, not a newly resolved registry graph. Confirm the core and extension dependencies are hydrated and reviewed, including optional native packages for Windows x64. Missing required packages are an error; do not fix them by enabling install scripts or downloading arbitrary replacements.

The current builder supports simple unversioned `npm:package-name` sources and local package paths. Filtered source objects, pinned source syntax, and other source types need an explicit supported mapping before packaging. Do not remove filters or change enabled functionality merely to satisfy the builder. Pi's extension loader supplies host-package aliases; extension loading must be tested rather than inferred from copied files.

Use Pi's built-in model catalog and default selection. Never copy the source profile's `models.json` or its provider, model or thinking-level defaults into staging. Check that the finished ZIP omits `profile/models.json` and that `profile/settings.json` omits `defaultProvider`, `defaultModel` and `defaultThinkingLevel`. Preserve the live profile. Exclude private endpoints, auth files, sessions, caches, environment files, Git credentials and backups of private configuration.

The generated launcher uses its own adjacent `profile`, disables telemetry, and sets `PI_OFFLINE=1` to suppress startup downloads. It uses relative runtime paths and does not change the user's regular Pi profile. Model inference still needs reachable endpoints. Git, a shell, and optional integrations such as browsers, tmux, or external coding CLIs remain host prerequisites; do not claim these are bundled.

## Generate the pristine artifact

Choose a new output directory and archive name. The builder and archiver refuse existing output; do not delete an old release or installation to reuse its name. Example PowerShell, with paths populated from discovery:

```powershell
python portable/build-bundle.py --repo $repo --agent $agent --node $node --python-zip $pythonZip --out $output
```

The output consists of the runtime directory, a sibling `.zip`, and a `.zip.sha256` file. `inventory.json` records package versions and source revision. `files.sha256.json` pins payload bytes. Review the actual inventory against the requested extension list, inspect the ZIP paths, and scan exported custom content/configuration for secrets. A package file allowlist is not proof that secrets are absent.

For Linux, build in Linux/WSL using a supported Node version. Hydrate the same
reviewed source and extension locks with `npm ci --ignore-scripts` (preserve the
extension root's peer-resolution flags). Read `fetch-linux-runtimes.py` and
`linux-runtime-sources.json`, verify the pinned publishers and checksums, then
download to a fresh directory. Stage the matching architecture's `rg` and `fd`.
Use `--platform linux-x64` or `linux-arm64`, `--python-root` for the extracted
Python root, and `--node` for that architecture's Node executable. Do not copy
Windows native dependencies into a Linux bundle. Sharing a JavaScript tree across
Linux architectures requires inspecting all optional/native dependencies and
confirming the required prebuilds are present. Preserve runtime licenses.

Keep the artifact profile pristine. Pi startup can create `auth.json` and `models-store.json` even without a login. Run smoke checks against a separate extraction, never the directory being archived. The archiver refuses known used-profile files. If staging becomes contaminated, prefer fresh staging; remove only verified generated test data, never a real profile's state.

If a payload file changes after hashing, regenerate the archive and all hashes and repeat affected verification. Do not edit a ZIP after pinning its checksum. Hashes establish byte integrity, not benign intent or source/binary equivalence.

## Pin and verify installation

Update `portable/bundle.json` with a unique release tag, exact ZIP asset name, SHA256, platform, Pi version, source commit, and Node/Python versions. Use values from the completed artifact, not earlier reports. Preserve existing releases for rollback.

Linux uses `portable/bundle-linux-x64.json` and `bundle-linux-arm64.json`. Keep the
Windows manifest intact when publishing only Linux. Test each Linux archive with
the root installer, outside the source tree and with a path containing spaces.
Use the extracted `pi`, `runtime/node`, and `runtime/python/bin/python3` paths.
Check `rg`, `fd`, extension registration and the writing extension's Python entry
point as well as Pi version/help. Verify executable permissions survive extraction.
Run installer tests on Windows and Linux; use `--no-path` for smoke installations.
The Linux launcher registration creates a user symlink and prints PATH setup when
needed; it must not replace an unrelated existing command.

For AArch64 on x64 WSL, QEMU user-mode binfmt and an AArch64 library sysroot allow
running the actual target executables. Set `QEMU_LD_PREFIX` to that sysroot when
needed. Run installation under the target Python so platform detection is tested.
Record QEMU testing explicitly as emulated; do not claim native ARM validation.
Inspect ELF library requirements and document the tested distribution and host
prerequisites. Do not call model endpoints for these checks.

Test the root installer against the local archive in a fresh directory outside the checkout, preferably with spaces in its path:

```powershell
python -B portable/test_install.py
python install.py --bundle $zip --destination $testInstall --no-path
& "$testInstall\pi.cmd" --version
& "$testInstall\pi.cmd" --help
& "$testInstall\runtime\node.exe" "$testInstall\portable\verify-bundle.mjs"
```

Run `verify-bundle.mjs` from the extracted bundle: its imports are relative to the packaged application, not the source checkout. Its expected tool list reflects the configured extension set; review it when that set intentionally changes. Exercise bundled Python against an extension's real Python entry point where applicable. Run checks from outside the source tree so accidental workspace resolution cannot conceal missing dependencies. Do not use model inference for routine packaging verification.

`--no-path` prevents a smoke test from registering a temporary directory in the user's real PATH. Test PATH preservation through the installer tests, and test CMD lookup with a temporary process PATH. A real installation edits only the user PATH and broadcasts the environment change; new CMD windows pick it up. Existing terminals may need restarting, and a machine-wide `pi` can take precedence. Do not replace unrelated launchers or rewrite machine PATH during testing.

Follow AGENTS.md for source changes and tests. Run `npm.cmd run check` after code changes, and run any changed test files. A docs-only skill change does not require rebuilding the runtime.

## Publish to GitHub when authorized

The installer downloads public assets from https://github.com/AlessandroAU/pi/releases.
Confirm the repository and the exact branch and tag before publishing. Never upload
a local profile, private remote configuration or unreviewed history. Inspect tracked
files, commit metadata, release notes and all extracted archives for credentials,
personal endpoints and local paths. Check the token speed settings and absence of
model overrides. Use a separate checkout outside the source tree for any export.

1. Follow AGENTS.md. Stage explicit distribution files and preserve existing history. Never force-push.
2. Use a new portable tag pointing to the reviewed commit. Avoid upstream version tags and npm release automation.
3. Create a draft with the three ZIPs, SHA256 files and applicable third-party notices.
4. Verify names, sizes and hashes before publishing. Keep the release draft on failure.
5. Test anonymous downloads using the root installer and check the remote commit and release state.

Save a dated report under `.artifacts/` with source/build identity, runtime and extension versions, archive hash/size, checks performed, remote commit/release URLs, and material limitations. Distinguish a tested dependency snapshot from a reproducible independent rebuild, and a scoped security review from proof that every native binary is benign.
