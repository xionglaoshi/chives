"""Compare a Windows-style Git checkout to the distributable source ZIP."""
from pathlib import Path
import hashlib
import json
import subprocess
import sys
import tempfile
import zipfile

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
from scripts.release import pack,channel
import update
from functools import partial
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from threading import Thread
from unittest.mock import patch


class LocalChannel(SimpleHTTPRequestHandler):
    def log_message(self,*args):
        pass


def verify_channel(stage,archive):
    folder=channel(archive)
    handler=partial(LocalChannel,directory=str(folder))
    with ThreadingHTTPServer(("127.0.0.1",0),handler) as server:
        worker=Thread(target=server.serve_forever,daemon=True)
        worker.start()
        try:
            url=f"http://127.0.0.1:{server.server_port}/"
            with patch.object(update,"RELEASES",url),patch.dict("os.environ",NO_PROXY="127.0.0.1",no_proxy="127.0.0.1"):
                assert update.latest(stage)["status"]=="current"
                with patch.object(update,"VERSION","0.0.1"):
                    assert update.latest()["status"]=="available"
                    result=update.latest(stage)
                    assert result["status"]=="downloaded"
                    output=Path(result["archive"])
                    assert output.read_bytes()==archive.read_bytes()
                    assert output.with_suffix(".zip.sha256").read_bytes()==archive.with_suffix(".zip.sha256").read_text(encoding="utf8").encode()
                    manifest=folder/"latest.json"
                    info=json.loads(manifest.read_bytes())
                    original=set(stage.iterdir())
                    for change in (dict(filename="../bad.zip"),dict(size=True),dict(sha256="0"*64),
                                   dict(version="1.0.0.1"),dict(size=info["size"]-1),dict(version="9.9.9")):
                        manifest.write_text(json.dumps(info|change),encoding="utf8")
                        try:
                            update.latest(stage)
                        except ValueError:
                            pass
                        else:
                            raise AssertionError(change)
                        assert set(stage.iterdir())==original
                    manifest.unlink()
                    assert update.latest(stage)["status"]=="unpublished"
                print("local release check, download, six invalid candidates and unpublished channel verified")
        finally:
            server.shutdown()
            worker.join()



def main():
    if not __debug__ or not (root / ".git").exists():
        raise SystemExit("Run in the Git checkout with Python assertions enabled")
    with tempfile.TemporaryDirectory() as tmp:
        stage = Path(tmp).resolve()
        checkout = stage / "checkout"
        subprocess.run(["git", "-c", "core.autocrlf=true", "checkout-index", "--all",
                        "--prefix=" + checkout.as_posix() + "/"], cwd=root, check=True)
        candidate=pack(stage)
        with zipfile.ZipFile(next(stage.glob("*.zip"))) as archive:
            files = json.loads(archive.read("chivesmcp/FILES.json"))["files"]
            entries = {f.relative_to(checkout).as_posix() for f in checkout.rglob("*") if f.is_file()}
            assert entries - set(files) == {".github/workflows/platform-instance.yml"}
            assert set(archive.namelist()) == {"chivesmcp/" + name for name in files} | {"chivesmcp/FILES.json"}
            for name, expected in files.items():
                body = (checkout / name).read_bytes()
                assert body == archive.read("chivesmcp/" + name), name
                assert hashlib.sha256(body).hexdigest() == expected, name
            print("Verified Git and ZIP byte parity:", len(files), "files")
        verify_channel(stage,candidate)


if __name__ == "__main__":
    main()
