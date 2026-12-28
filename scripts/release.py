"""Build a source-only candidate from the reviewed Git index."""
from pathlib import Path,PurePosixPath
import hashlib,json,os,re,subprocess,sys,zipfile,unicodedata

ROOT=Path(__file__).resolve().parents[1]
DIRS=set("apps bots config deploy docs fixtures gateways hub overlays packages presets scripts skills tests".split())
FILES=set(""".gitattributes .gitignore CHANGELOG.md INSTALL.md LICENSE README.md VERSION eslint.config.js identity.py
install.py package.json pnpm-lock.yaml pnpm-workspace.yaml requirements.txt start.py update.py tsconfig.base.json""".split())


def portable_names(names):
    seen={}
    for name in names:
        for part in (PurePosixPath(name),*PurePosixPath(name).parents):
            key=unicodedata.normalize("NFC",str(part)).casefold()
            if seen.setdefault(key,part)!=part:
                raise ValueError("跨平台路径冲突 "+name)


def allowed(name):
    p=PurePosixPath(name)
    if p.is_absolute() or str(p)!=name or any(i in ("..",".git","node_modules","runtime","logs","user-data","workspace",".venv",
        ".pnpm-store","__pycache__","secrets","credentials",".env","dist") for i in p.parts):
        return False
    if re.search(r"[:\\\x00-\x1f]|\.(?:db|sqlite\d?|pem|pyc|key|log|zip|env|recovery\.json)$",name,re.I):
        return False
    if any(i.endswith((" ",".")) or re.search(r'[<>"|?*]',i) or
           re.fullmatch(r"CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³]",i.split(".")[0].rstrip(),re.I)
           for i in p.parts):
        return False
    if name.startswith("bots/") and name!="bots/README.md" and not name.startswith(("bots/advisor/","bots/_shared/")):
        return False
    return name in FILES or (len(p.parts)>1 and p.parts[0] in DIRS)


def target(root,name):
    p=root/name
    if not allowed(name) or p.resolve()!=p or not p.is_relative_to(root):
        raise ValueError("拒绝范围外路径 "+name)
    return p


def pack(folder):
    folder=folder.resolve(strict=True)
    version=(ROOT/"VERSION").read_text(encoding="utf-8").strip()
    assert re.fullmatch(r"\d+\.\d+\.\d+",version) and version==json.loads((ROOT/"package.json").read_text(encoding="utf-8"))["version"]
    assert not folder.is_relative_to(ROOT)
    def git(*args):
        return subprocess.check_output(["git",*args],cwd=ROOT)
    entries=git("ls-files","--stage","-z").decode().rstrip("\0").split("\0")
    files={}
    for line in entries:
        meta,name=line.split("\t",1)
        if name==".github/workflows/platform-instance.yml":
            continue  # repository-only test runner, never installed by ZIP
        mode,index_hash,stage=meta.split()
        path=target(ROOT,name)
        if stage!="0" or mode not in {"100644","100755"} or path.stat().st_size>15_000_000:
            raise ValueError(name)
        content=path.read_bytes()
        if hashlib.sha1(b"blob "+str(len(content)).encode()+b"\0"+content).hexdigest()!=index_hash:
            raise ValueError("请先复核索引和工作树差异 "+name)
        if (str(Path.home())+os.sep).encode() in content and len(str(Path.home()))>3 or re.search(rb"-----BEGIN (?:RSA |OPENSSH )?PRIVATE KEY-----\r?\n",content):
            raise ValueError("命中私人内容 "+name)
        files[name]=content
    portable_names(files)
    if FILES-set(files):
        raise ValueError("缺少发行文件 "+str(FILES-set(files)))
    if len({k.casefold() for k in files})!=len(files):
        raise ValueError("文件路径存在大小写冲突")
    if __package__:
        from .version import validate
    else:
        from version import validate
    version,_=validate(lambda name:files[name].decode('utf8'))
    desc=dict(version=version,files={k:hashlib.sha256(v).hexdigest() for k,v in files.items()})
    files["FILES.json"]=json.dumps(desc,ensure_ascii=False,separators=(",",":")).encode()
    path=folder/("ChivesMCP-"+version+".zip")
    with zipfile.ZipFile(path,"x",compression=zipfile.ZIP_DEFLATED) as z:
        for name,content in sorted(files.items()):
            item=zipfile.ZipInfo("chivesmcp/"+name,(2026,1,1,0,0,0))
            item.compress_type=zipfile.ZIP_DEFLATED
            item.external_attr=0o100644<<16
            z.writestr(item,content)
    with zipfile.ZipFile(path) as z:
        assert z.testzip() is None and len(z.namelist())==len(files)
    digest=hashlib.sha256(path.read_bytes()).hexdigest()
    path.with_suffix(".zip.sha256").write_text(digest+"  "+path.name+"\n", encoding="utf-8")
    print(len(files),path.stat().st_size,digest)
    return path


def channel(archive):
    """Build the three public files in a new, unpublished directory."""
    with zipfile.ZipFile(archive) as z:
        version=z.read("chivesmcp/VERSION").decode().strip()
    data=archive.read_bytes()
    digest=hashlib.sha256(data).hexdigest()
    if archive.name!="ChivesMCP-"+version+".zip" or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+",version):
        raise ValueError("版本文件名不一致")
    if archive.with_suffix(".zip.sha256").read_text(encoding="utf8").strip()!=digest+"  "+archive.name:
        raise ValueError("发行摘要不一致")
    dest=archive.parent/"channel"
    dest.mkdir()
    name="ChivesMCP-latest.zip"
    (dest/name).write_bytes(data)
    (dest/(name+".sha256")).write_bytes((digest+"  "+name+"\n").encode())
    info=dict(version=version,filename=name,size=len(data),sha256=digest)
    (dest/"latest.json").write_bytes((json.dumps(info,sort_keys=True)+"\n").encode())
    return dest


if __name__=="__main__":
    import argparse
    parser=argparse.ArgumentParser()
    parser.add_argument("folder",type=Path)
    parser.add_argument("--channel",action="store_true")
    args=parser.parse_args()
    archive=pack(args.folder)
    if args.channel:
        print(channel(archive))
