"""Opt-in Windows dependency check from any development OS. Needs uv, pip and PyYAML."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import urlopen
from urllib.parse import urlparse
import base64
import hashlib
import io
import json
import subprocess
import sys
import tarfile
import tempfile
import zipfile
import yaml

ROOT=Path(__file__).resolve().parents[1]


def machine(file):
    header=file.read(64)
    assert header[:2]==b"MZ"
    file.seek(int.from_bytes(header[60:64],"little"))
    pe=file.read(6)
    assert pe[:4]==b"PE\0\0"
    return int.from_bytes(pe[4:],"little")


def fetch(url):
    parsed=urlparse(url)
    assert parsed.scheme=="https" and parsed.hostname in {"files.pythonhosted.org","registry.npmjs.org"}
    with urlopen(url,timeout=60) as response:
        return response.read()


def wheel(item):
    info=item["download_info"]
    url=info["url"]
    data=fetch(url)
    assert hashlib.sha256(data).hexdigest()==info["archive_info"]["hashes"]["sha256"]
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        assert archive.testzip() is None
        assert any(name.endswith(".dist-info/METADATA") for name in archive.namelist())
        for name in archive.namelist():
            if name.lower().endswith((".dll",".pyd")):
                with archive.open(name) as file:
                    yield name,machine(file)


def check_wheel(item):
    return list(wheel(item))


def npm(cpu,expected):
    lock=yaml.safe_load((ROOT/"pnpm-lock.yaml").read_text(encoding="utf8"))
    found=[]
    for key,meta in lock["packages"].items():
        if "win32" not in meta.get("os",[]) or cpu not in meta.get("cpu",[]):
            continue
        name,version=key.rsplit("@",1)
        file=name.split("/")[-1]+"-"+version+".tgz"
        data=fetch("https://registry.npmjs.org/"+name+"/-/"+file)
        digest=base64.b64encode(hashlib.sha512(data).digest()).decode()
        assert meta["resolution"]["integrity"]=="sha512-"+digest
        with tarfile.open(fileobj=io.BytesIO(data),mode="r:gz") as archive:
            matches=[m for m in archive if m.isfile() and m.name.endswith((".node",".exe"))]
            assert matches,name
            for member in matches:
                with archive.extractfile(member) as stream:
                    assert machine(stream)==expected,member.name
        found.append(name)
    assert len(found)>=3,found
    return found


def check(platform,arch,cpu,expected):
    with tempfile.TemporaryDirectory() as tmp:
        req=Path(tmp)/"resolved.txt"
        report=Path(tmp)/"report.json"
        subprocess.run(["uv","pip","compile","requirements.txt","--no-python-downloads","--python-version","3.12",
                        "--python-platform",platform+"-pc-windows-msvc","--no-build","--default-index",
                        "https://pypi.org/simple","--output-file",req],cwd=ROOT,stdout=subprocess.DEVNULL,check=True)
        subprocess.run([sys.executable,"-m","pip","install","--dry-run","--report",report,"--ignore-installed",
                        "--platform","win_"+arch,"--implementation","cp","--python-version","3.12","--abi","cp312",
                        "--only-binary=:all:","--no-deps","--disable-pip-version-check","--index-url",
                        "https://pypi.org/simple","-r",req],cwd=ROOT,stdout=subprocess.DEVNULL,check=True)
        items=json.loads(report.read_text(encoding="utf8"))["install"]
        assert {"tzdata","pywin32","mcp","akshare"} <= {i["metadata"]["name"].lower() for i in items}
        count=0
        with ThreadPoolExecutor(5) as pool:
            for files in pool.map(check_wheel,items):
                for name,code in files:
                    assert code==expected,(name,hex(code))
                    count+=1
        assert count>0
        print(arch,len(items),"wheels",count,"DLL/PYD",npm(cpu,expected),flush=True)


if __name__=="__main__":
    if not __debug__:
        raise SystemExit("Run without -O")
    check("x86_64","amd64","x64",0x8664)
    check("aarch64","arm64","arm64",0xaa64)
