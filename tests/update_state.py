"""Exercise the actual ZIP updater on a disposable install with a stub build."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

SOURCE = Path(__file__).resolve().parents[1]


def digest(data):
    return hashlib.sha256(data).hexdigest()


def package(version, fail=False):
    files = {name: (SOURCE/name).read_bytes() for name in ("start.py", "scripts/release.py", "update.py")}
    files["VERSION"] = version.encode()
    # Simulate failure only during the second build, after the actual swap.
    files["install.py"] = (b"from pathlib import Path\nraise SystemExit(int(Path.cwd().name=='chivesmcp'))\n"
                           if fail else b"raise SystemExit(0)\n")
    files["install.py"] = (b"import os,pathlib\n"
                           b"assert pathlib.Path(os.environ['CHIVESMCP_HOME']).resolve()==pathlib.Path.cwd()\n"
                           + files["install.py"])
    if fail=="crash":
        files["README.md"]=b"new file"
    else:
        files["LICENSE"]=b"old file"
    files["FILES.json"] = json.dumps(dict(version=version, files={k:digest(v) for k,v in files.items()})).encode()
    return files


def run(base):
    root = base/"chivesmcp"
    private = {key:os.urandom(48) for key in ("runtime/http-connector.json", "user-data/secrets/market/device.json",
               "user-data/secrets/market/outbox.sqlite", "user-data/host-runs/assistant-key", "bots/demo_fund/fund/account.json")}
    first = package("0.1.1")
    for name,data in {**first, **private}.items():
        path = root/name
        path.parent.mkdir(parents=True,exist_ok=True)
        path.write_bytes(data)
    for fail in ("partial","crash", True, False):
        files = package("0.1.2",fail)
        archive = base/"candidate.zip"
        with zipfile.ZipFile(archive,"w") as z:
            for name,content in files.items():
                z.writestr("chivesmcp/"+name,content)
        if fail in ("partial","crash"):
            script="""import update,os
real=update.build
update.build=lambda cwd: os._exit(51) if cwd==update.ROOT else real(cwd)
update.upgrade(update.Path({!r}),{!r})""".format(str(archive),digest(archive.read_bytes()))
            def call(*args):
                return subprocess.run([sys.executable,"-B",*args],cwd=root,
                    env=dict(os.environ,CHIVESMCP_HOME=str(root)),capture_output=True,timeout=45)
            if fail=="partial":
                script=script.replace("real=update.build", """replace=os.replace
def interrupt(src,dest):
    replace(src,dest)
    if dest==update.ROOT/"VERSION":
        os._exit(51)
os.replace=interrupt
real=update.build""")
            assert call("-c",script).returncode==51
            assert b"--recover" in call("start.py").stderr
            (root/"VERSION").write_bytes(b"0.1.9")
            assert call("update.py","--recover").returncode and (root/"VERSION").read_bytes()==b"0.1.9"
            (root/"VERSION").write_bytes(files["VERSION"])
            result=call("update.py","--recover")
            assert not result.returncode,result.stderr
            assert not (root/"README.md").exists() and not (root/"runtime/update-pending.json").exists()
            assert all((root/n).read_bytes()==d for n,d in {**first,**private}.items())
            for stage in root.glob(".update-*"):
                import shutil
                shutil.rmtree(stage)
            print("hard interruption, edit protection and recovery passed")
            continue
        proc = subprocess.run([sys.executable,"-B","update.py",str(archive),digest(archive.read_bytes())],
                              cwd=root,env=dict(os.environ,CHIVESMCP_HOME=str(root)),capture_output=True,timeout=45)
        assert (proc.returncode!=0)==fail,proc.stderr[-250:]
        if fail:
            assert b"CalledProcessError" in proc.stderr and b"AssertionError" not in proc.stderr
        expected = first if fail else files
        for name,data in {**expected, **private}.items():
            assert (root/name).read_bytes()==data,name
        for item in (root/"backups").rglob("*"):
            if item.is_file():
                assert all(marker not in item.read_bytes() for marker in private.values())
        assert not list(root.glob(".update-*"))
        print("rollback" if fail else "upgrade","preserved all five private files")


if __name__=="__main__":
    if not __debug__:
        raise SystemExit("Run without -O")
    with tempfile.TemporaryDirectory(prefix="升级 & 100% ") as temp:
        run(Path(temp).resolve())
