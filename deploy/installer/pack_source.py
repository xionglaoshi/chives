"""Build a transferable installer from committed public files only."""
from pathlib import Path
import subprocess
import shutil
import os
import sys
import tarfile

ROOT = Path(__file__).resolve().parents[2]


PLATFORMS = {
    "windows-x64": ("x86_64-pc-windows-msvc", "win64", "win64"),
    "macos-x64": ("x86_64-apple-darwin", "mac-x64", "mac"),
    "macos-arm64": ("aarch64-apple-darwin", "mac-arm64", "mac-arm64"),
    "linux-x64": ("x86_64-unknown-linux-gnu", "linux64", "linux"),
    "linux-arm64": ("aarch64-unknown-linux-gnu", "linux-arm64", "linux-arm64"),
}
PYTHON_HASHES = {
    "linux-arm64": "8e2907baca8b08ae43f366e65f09fda6337d3543f322c399d8800cf689c79973",
    "linux-x64": "d480f5d5878910ecbae212bf23bd7c25d7b209eb8cf5e98823c977384d272e88",
    "macos-arm64": "55bc1a5edbc8ac4da0081f4f5731ed2d1ed10c57cb37a820b2a0dbc7cad742e9",
    "macos-x64": "6bab7fa97d4f2ddba86da0e05acff66c53b5edaca1df8edcf00ddca785a9c59b",
    "windows-x64": "24168aff2e7d93784c6a436124c4ebb79b076a4e289bde4902c08333507b71d0"
}


def add_runtime(directory, platform):
    import source
    assets = directory / "assets"
    assets.mkdir()
    target, chrome, ffmpeg = PLATFORMS[platform]
    bases = ("https://registry.npmmirror.com/-/binary", "https://cdn.npmmirror.com/binaries")

    def add(name, suffix, digest, upstream):
        cached = os.environ.get("CHIVES_PACK_CACHE")
        if cached and (local := Path(cached) / name).is_file() and source.core.file_hash(local) == digest:
            shutil.copyfile(local, assets / name)
            return
        urls = [base + suffix for base in bases]
        # A build runner may fetch the exact pinned upstream bytes before distribution.
        if os.environ.get("GITHUB_ACTIONS") == "true":
            urls.insert(0, upstream)
        source.try_sources(name, urls, lambda url: source.download(url, assets / name, digest))

    tail = f"/20260510/cpython-3.12.13%2B20260510-{target}-install_only_stripped.tar.gz"
    add(f"python-{platform}.tar.gz", "/python-build-standalone" + tail, PYTHON_HASHES[platform],
        "https://github.com/astral-sh/python-build-standalone/releases/download" + tail)
    paths = [f"cft/159.0.8154.6/{chrome}/{component}-{chrome}.zip"
             for component in ("chrome", "chrome-headless-shell")]
    paths.append(f"ffmpeg/1013/ffmpeg-{ffmpeg}.zip")
    if platform == "windows-x64":
        paths.append("winldd/1007/winldd-win64.zip")
        node = f"node-v{source.core.NODE_VERSION}-win-x64.zip"
        tail = f"/v{source.core.NODE_VERSION}/{node}"
        add(node, "/node" + tail, source.NODE_HASHES[platform], "https://nodejs.org/dist" + tail)
        cached = Path(os.environ.get("CHIVES_PACK_CACHE", assets)) / source.UV_NAME
        if cached.is_file() and source.core.file_hash(cached) == source.UV_HASH:
            shutil.copyfile(cached, assets / source.UV_NAME)
        else:
            source.fetch_asset(source.PYTHON_SOURCES, source.UV_PATH, assets / source.UV_NAME, source.UV_HASH)
    for path in paths:
        name = path.split("/")[-1]
        add(name, "/playwright/builds/" + path, source.BROWSER_HASHES[name],
            "https://cdn.playwright.dev/builds/" + path)


def pack(directory, platform=None):
    directory.mkdir()
    if platform:
        add_runtime(directory, platform)
    archive = directory / "main.tar.gz"
    subprocess.run(["git", "archive", "--format=tar.gz", "--prefix=chives-main/",
                    "-o", archive, "HEAD"], cwd=ROOT, check=True)
    with tarfile.open(archive) as source:
        for name, path in (("install.sh", "installer.sh"), ("windows.ps1", "installer/windows.ps1")):
            script = source.extractfile("chives-main/deploy/" + path).read()
            if name == "install.sh":
                script = (b'#!/usr/bin/env bash\nset -eu\n'
                          b'export CHIVES_SOURCE_ARCHIVE="$(cd "$(dirname "$0")" && pwd)/main.tar.gz"\n'
                          + script)
            (directory / name).write_bytes(script)
    (directory / "install.cmd").write_text(
        '@echo off\nsetlocal\nset "CHIVES_SOURCE_ARCHIVE=%~dp0main.tar.gz"\n'
        'powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0windows.ps1"\n'
        'exit /b %errorlevel%\n', encoding="ascii", newline="\r\n")


if __name__ == "__main__":
    pack(Path(sys.argv[1]).resolve(), *sys.argv[2:])
