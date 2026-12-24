"""Create a browser link for the current user. Never start a second workbench."""
import os
from pathlib import Path
import plistlib
import struct
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
NAME = "Chives.老韭菜"
ICON = ROOT / "apps/web/public/chives-desktop.png"
MAC_ICON = """
ObjC.import('AppKit')
function run(args) {
 const icon = $.NSImage.alloc.initWithContentsOfFile(args[0])
 if (!$.NSWorkspace.sharedWorkspace.setIconForFileOptions(icon, args[1], 0))
   throw Error('icon')
 const file = $.NSURL.fileURLWithPath(args[1])
 if (!file.setResourceValueForKeyError($.NSNumber.numberWithBool(true), $.NSURLHasHiddenExtensionKey, null))
   throw Error('hide extension')
}
"""


def desktop():
    if sys.platform == "win32":
        import ctypes
        location = ctypes.create_unicode_buffer(260)
        if ctypes.windll.shell32.SHGetFolderPathW(None, 0x10, None, 0, location):
            raise OSError("desktop")
        return Path(location.value)
    if sys.platform.startswith("linux"):
        try:
            folder = subprocess.check_output(["xdg-user-dir", "DESKTOP"], text=True, timeout=3).strip()
            if Path(folder).is_absolute() and Path(folder) != Path.home():
                return Path(folder)
        except (OSError, subprocess.SubprocessError):
            pass
    return Path.home() / "Desktop"


def create(port, folder=None):
    if not 1 <= port <= 65535:
        raise ValueError("port")
    folder = folder or desktop()
    if not folder.is_dir():
        raise FileNotFoundError("desktop")
    url = f"http://127.0.0.1:{port}/"
    if sys.platform == "darwin":
        link = folder / f"{NAME}.webloc"
        body = plistlib.dumps({"URL": url, "ChivesShortcut": 1})
    elif sys.platform == "win32":
        link = folder / f"{NAME}.url"
        icon = ROOT / "runtime/chives-desktop.ico"
        png = ICON.read_bytes()
        icon.write_bytes(struct.pack("<HHHBBBBHHII", 0, 1, 1, 0, 0, 0, 0, 1, 32, len(png), 22) + png)
        body = (f"[InternetShortcut]\r\nURL={url}\r\nIconFile={icon}\r\nIconIndex=0\r\n").encode("utf-16")
    else:
        link = folder / f"{NAME}.desktop"
        body = (f"[Desktop Entry]\nType=Link\nName={NAME}\nURL={url}\nIcon={ICON}\n").encode()
    try:
        with link.open("xb") as out:
            out.write(body)
    except FileExistsError:
        if link.is_symlink() or not link.is_file() or link.stat().st_size != len(body) or link.read_bytes() != body:
            raise FileExistsError("conflict") from None
    if sys.platform == "darwin":
        subprocess.run(["/usr/bin/osascript","-l","JavaScript","-e",MAC_ICON,str(ICON),str(link)],
                       check=True,timeout=10)
    elif sys.platform != "win32":
        link.chmod(0o755)
    return link


if __name__ == "__main__":
    try:
        print(create(int(sys.argv[1])))
    except FileExistsError:
        sys.exit(3)
