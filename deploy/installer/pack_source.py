"""Build a transferable installer from committed public files only."""
from pathlib import Path
import subprocess
import sys
import tarfile

ROOT = Path(__file__).resolve().parents[2]


def pack(directory):
    directory.mkdir()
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
    pack(Path(sys.argv[1]).resolve())
