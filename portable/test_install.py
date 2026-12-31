"""Exercise installer integrity checks and PATH preservation without changing Windows settings."""

import hashlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import install
from portable.archive_bundle import archive_bundle
from portable.writing import extension_sources


class InstallerTests(unittest.TestCase):
    def test_packaging_uses_the_checkout_writing_extension_exactly_once(self):
        with tempfile.TemporaryDirectory() as temporary:
            repo = Path(temporary).resolve()
            agent = repo / "profile"
            writing = repo / "extensions" / "pi-ste-writing"
            other = agent / "other"
            for folder, name in [(agent / "npm/node_modules/pi-ste-writing", "pi-ste-writing"),
                                 (agent / "local", "pi-ste-writing-local"), (other, "other")]:
                folder.mkdir(parents=True)
                (folder / "package.json").write_text(json.dumps({"name": name}), encoding="utf-8")
            for entries, expected in [(["./other"], [other, writing]),
                                      (["npm:pi-ste-writing", "./other", "./local"], [writing, other]),
                                      (["./local"], [writing])]:
                self.assertEqual(list(extension_sources(repo, agent, entries)), expected)
            with self.assertRaisesRegex(RuntimeError, "Filtered"):
                list(extension_sources(repo, agent, [{"source": "./local"}]))

    def test_public_github_download_needs_no_git_or_token(self):
        with tempfile.TemporaryDirectory() as temporary:
            destination = Path(temporary) / "bundle.zip"
            release = {"tag": "portable-v1", "asset": "pi-linux-x64.zip"}
            with patch.object(install, "urlopen", return_value=io.BytesIO(b"archive")) as request, \
                 patch.object(install.subprocess, "run", side_effect=AssertionError("unexpected Git call")):
                install.download_bundle(release, destination)
            request.assert_called_once_with(
                "https://github.com/AlessandroAU/pi/releases/download/portable-v1/pi-linux-x64.zip", timeout=120,
            )
            self.assertEqual(destination.read_bytes(), b"archive")

    def test_archive_rejects_private_model_configuration(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / "runtime"
            profile = root / "profile"
            profile.mkdir(parents=True)
            models = profile / "models.json"
            models.write_text('{"providers": {}}', encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "models.json"):
                archive_bundle(root)
            models.unlink()
            for key in ("defaultProvider", "defaultModel", "defaultThinkingLevel"):
                (profile / "settings.json").write_text(json.dumps({key: "private"}), encoding="utf-8")
                with self.subTest(key=key), self.assertRaisesRegex(RuntimeError, "local model defaults"):
                    archive_bundle(root)
            self.assertFalse(root.with_suffix(".zip").exists())

    @unittest.skipUnless(os.name == "nt", "Windows registry and path rules")
    def test_user_path_preserves_entries_and_deduplicates_launcher(self):
        target = Path(r"C:\Tools\Pi Runtime")
        current = r"%USERPROFILE%\bin;C:\tools\pi runtime\;C:\Other"
        expected = r"C:\Tools\Pi Runtime;%USERPROFILE%\bin;C:\Other"
        self.assertEqual(install.path_with_launcher(current, target), expected)
        self.assertEqual(install.path_with_launcher(expected, target), expected)

    @unittest.skipUnless(os.name == "nt", "Windows registry")
    def test_registry_update_keeps_original_type_and_only_writes_user_path(self):
        with patch.object(install.winreg, "CreateKeyEx") as opened, \
             patch.object(install.winreg, "QueryValueEx", return_value=(r"%USERPROFILE%\bin", install.winreg.REG_EXPAND_SZ)), \
             patch.object(install.winreg, "SetValueEx") as write, \
             patch.object(install.ctypes, "windll"):
            install.register_path(Path(r"C:\Tools\Pi"))
            self.assertEqual(opened.call_args.args[0], install.winreg.HKEY_CURRENT_USER)
            write.assert_called_once_with(opened.return_value.__enter__.return_value, "Path", 0,
                                          install.winreg.REG_EXPAND_SZ, r"C:\Tools\Pi;%USERPROFILE%\bin")

    def test_archive_paths_cannot_escape_or_use_alternate_streams(self):
        root = Path(tempfile.gettempdir()).resolve() / "pi-test-root"
        for name in ["../secret", r"..\secret", "C:/secret", "data:secret", r"\secret"]:
            with self.subTest(name=name), self.assertRaises(RuntimeError):
                install.safe_target(root, name)

    def test_platform_selection(self):
        for system, machine, expected in [("Windows", "AMD64", "bundle.json"),
                                          ("Linux", "x86_64", "bundle-linux-x64.json"),
                                          ("Linux", "aarch64", "bundle-linux-arm64.json")]:
            with patch.object(install.platform, "system", return_value=system), \
                 patch.object(install.platform, "machine", return_value=machine):
                self.assertEqual(install.platform_manifest()[0], expected)

    @unittest.skipIf(os.name == "nt", "Linux symlinks")
    def test_linux_launcher_preserves_existing_commands(self):
        with tempfile.TemporaryDirectory() as temporary:
            home = Path(temporary)
            target = home / "runtime"
            install.register_linux_launcher(target, home)
            install.register_linux_launcher(target, home)
            self.assertEqual((home / ".local/bin/pi").resolve(), target / "pi")
            with self.assertRaises(RuntimeError):
                install.register_linux_launcher(home / "other", home)

    def test_checksum_and_file_integrity(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            bundle = root / "bundle.zip"
            with zipfile.ZipFile(bundle, "w") as archive:
                entry = zipfile.ZipInfo("pi.cmd")
                entry.external_attr = 0o100755 << 16
                archive.writestr(entry, "sample")
                archive.writestr("files.sha256.json", json.dumps({
                    "pi.cmd": hashlib.sha256(b"sample").hexdigest(),
                }))
            with self.assertRaises(RuntimeError):
                install.extract_bundle(bundle, root / "wrong", "0" * 64)
            self.assertFalse((root / "wrong").exists())
            install.extract_bundle(bundle, root / "valid", install.sha256(bundle))
            self.assertEqual((root / "valid/pi.cmd").read_text(), "sample")
            if os.name != "nt":
                self.assertEqual((root / "valid/pi.cmd").stat().st_mode & 0o777, 0o755)
            with zipfile.ZipFile(bundle, "w") as archive:
                archive.writestr("pi.cmd", "tampered")
                archive.writestr("files.sha256.json", json.dumps({"pi.cmd": "0" * 64}))
            with self.assertRaises(RuntimeError):
                install.extract_bundle(bundle, root / "tampered", install.sha256(bundle))


if __name__ == "__main__":
    unittest.main()
