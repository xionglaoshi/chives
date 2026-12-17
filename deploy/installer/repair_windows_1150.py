"""Resume the exact Windows 1.15.0 installation interrupted by EPERM symlink."""
import hashlib
import os
from pathlib import Path
import runpy
import shutil
import sys
import tempfile

REVISION = "main-639eef55904dee6b-windows-x64"
ORIGINAL = "8c29e51840ff73f2ade29ce6ad3d28c9e669a244339946a96d18c0a25835707d"
BEFORE = b"symlinkSync(target, join(dir, name), 'dir');"
AFTER = b"symlinkSync(resolve(target), join(dir, name), process.platform === 'win32' ? 'junction' : 'dir');"


def main():
    if os.name != "nt":
        sys.exit("此修复仅适用 Windows。")
    root = Path.home() / ".chives"
    release = root / "releases" / REVISION
    if not (release / ".installed").is_file() or (release / "VERSION").read_text().strip() != "1.15.0":
        sys.exit("未找到对应的 1.15.0 构建，未做修改。")
    if any((root / name).exists() for name in ("ready", "running", ".uninstall-pending")):
        sys.exit("检测到服务运行标记或卸载任务，未做修改。")
    target = release / "apps/server/src/bots/skill-links.ts"
    data = target.read_bytes()
    original = data.replace(AFTER, BEFORE)
    if hashlib.sha256(original).hexdigest() != ORIGINAL or original.count(BEFORE) != 1:
        sys.exit("技能链接源码与发布版本不一致，保留现有文件。")
    backup = root / "logs" / "skill-links-639eef5.ts.bak"
    if data == original:
        if not backup.exists():
            shutil.copy2(target, backup)
        if backup.read_bytes() != data:
            sys.exit("备份内容不符，未覆盖。")
        with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as tmp:
            tmp.write(original.replace(BEFORE, AFTER))
        Path(tmp.name).replace(target)
        print("已切换到 Windows 目录联接。备份", backup, flush=True)
    os.environ["PYTHONUTF8"] = "1"
    installer = runpy.run_path(str(release / "install.py"))
    try:
        installer["activate"](root, release)
    except Exception:
        for name in ("supervisor", "server"):
            log = root / "logs" / (name + ".log")
            if log.is_file():
                print(log, flush=True)
                with log.open("rb") as file:
                    file.seek(max(0, file.seek(0, os.SEEK_END) - 4096))
                    print(file.read().decode("utf-8", errors="replace"), flush=True)
        raise


if __name__ == "__main__":
    main()
