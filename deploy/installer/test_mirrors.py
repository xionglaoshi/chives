"""Exercise actual fallback control flow without relying on a mirror outage."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import source
from pack_source import PLATFORMS, PYTHON_HASHES


class Mirrors(unittest.TestCase):
    def test_two_outages_and_exhaustion(self):
        for sources in (source.PYTHON_SOURCES, source.NPM_SOURCES, source.NODE_SOURCES, source.APT_SOURCES):
            self.assertGreaterEqual(len({source.urlsplit(url).hostname for url in sources}), 3)
            seen = []
            def flaky(host):
                seen.append(host)
                if len(seen) <= 2:
                    raise RuntimeError("simulated timeout")
                return "ok"
            self.assertEqual(source.try_sources("test", sources, flaky), "ok")
            self.assertEqual(seen, list(sources[:3]))
            seen.clear()
            with self.assertRaisesRegex(RuntimeError, "所有来源均失败"):
                source.try_sources("test", sources[:2], flaky)

    def test_npm_registry_switch(self):
        with patch.object(source, "run", side_effect=[RuntimeError(), RuntimeError(), None]) as command:
            source.npm_run(["npm", "install"], Path.cwd(), {}, "npm")
            self.assertEqual([c.args[2]["npm_config_registry"] for c in command.call_args_list],
                             [url + "/" for url in source.NPM_SOURCES])

    def test_digest_mismatch(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "data"
            path.write_bytes(b"expected")
            digest = source.core.file_hash(path)
            responses = iter([b"wrong", b"html", b"expected"])
            def transfer(args):
                path.write_bytes(next(responses))
                return source.subprocess.CompletedProcess(args, 0)
            with patch.object(source.subprocess, "run", side_effect=transfer):
                source.fetch_asset(source.NODE_SOURCES, "/test", path, digest)
            self.assertEqual(path.read_bytes(), b"expected")

    def test_platforms_and_apt(self):
        self.assertEqual(set(PLATFORMS), set(PYTHON_HASHES))
        for _, chrome, ffmpeg in PLATFORMS.values():
            for name in ("chrome-" + chrome, "chrome-headless-shell-" + chrome, "ffmpeg-" + ffmpeg):
                self.assertRegex(source.BROWSER_HASHES[name + ".zip"], "^[0-9a-f]{64}$")
        for host in source.APT_SOURCES:
            self.assertIn("/ubuntu-ports noble", source.apt_lines(host, "ubuntu", "noble", "arm64"))
            self.assertIn("debian-security bookworm-security", source.apt_lines(host, "debian", "bookworm", "amd64"))


if __name__ == "__main__":
    unittest.main()
