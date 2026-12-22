"""Full local ZIP upgrade with real builds. Requires a populated pnpm store and pnpm 10.33.0."""
import argparse,hashlib,json,os,shutil,subprocess,sys,tempfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from scripts.release import pack

def sha(data):
    return hashlib.sha256(data).hexdigest()

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--running",action="store_true")
    parser.add_argument("--interrupt",action="store_true")
    for flag in ("--previous","--candidate"):
        parser.add_argument(flag,nargs=2,metavar=("TRUSTED_ZIP","SHA256"))
    args=parser.parse_args()
    if args.interrupt and not args.running:
        parser.error("--interrupt requires --running")
    node=Path(shutil.which("node")).resolve()
    pnpm=ROOT/"runtime/builder/node_modules/pnpm"
    if not (pnpm/"bin/pnpm.cjs").is_file():
        from install import package_command
        command=package_command(str(node),"pnpm")
        if not command:
            parser.error("Please build once with pnpm 10.33.0 before testing offline upgrades")
        pnpm=Path(command[-1]).resolve().parent.parent
    assert (pnpm/"bin/pnpm.cjs").is_file()
    with tempfile.TemporaryDirectory(prefix="升级 100% & ") as folder:
        base=Path(folder).resolve()
        from update import verify
        if args.candidate:
            archive=Path(args.candidate[0]).resolve(strict=True)
            digest=args.candidate[1]
        else:
            archive=pack(base)
            digest=sha(archive.read_bytes())
        root=base/"chivesmcp"
        manifest=root/"FILES.json"
        new=verify(archive,digest,base/"incoming" if args.previous else root)
        if args.previous:
            old=verify(Path(args.previous[0]).resolve(strict=True),args.previous[1],root)
        else:
            old=json.loads(manifest.read_bytes())
        a,b=old["files"],new["files"]
        print("Archive differences before version fixture:",sum(a[k]!=b[k] for k in a.keys()&b.keys()),
              "changed,",len(b.keys()-a.keys()),"added,",len(a.keys()-b.keys()),"removed")
        source_version=old["version"]
        old["version"]="0.0.0"
        for name in ("VERSION","package.json"):
            file=root/name
            file.write_bytes(file.read_bytes().replace(source_version.encode(),b"0.0.0",1))
            old["files"][name]=sha(file.read_bytes())
        manifest.write_text(json.dumps(old),encoding="utf8")
        for part in ("files","index"):
            cache=Path(".pnpm-store/v10")/part
            shutil.copytree(ROOT/cache,root/cache,symlinks=True)
        shutil.copytree(pnpm,root/"runtime/builder/node_modules/pnpm")
        tools=base/"tools"
        tools.mkdir()
        if os.name=="nt":
            shutil.copy2(node,tools/"node.exe")
            extra=[str(Path(os.environ["SystemRoot"])/"System32")]
        else:
            (tools/"node").symlink_to(node)
            extra=["/usr/bin","/bin"]
        path=os.pathsep.join([str(tools),*extra])
        assert not any(shutil.which(name,path=path) for name in ("npm","pnpm"))
        env=dict(os.environ,PATH=path,CHIVESMCP_HOME=str(root),npm_config_offline="true",
                 npm_config_update_notifier="false",PIP_NO_INDEX="1",CI="true")
        if args.running:
            from upgrade_instance import exercise
            exercise(root,env,archive,digest,new,interrupt_build=args.interrupt)
            return
        protected=["user-data/secrets/market/device.json","bots/test_fund/fund/account.json",
                   "user-data/secrets/market/outbox.sqlite","runtime/http-connector.json"]
        markers={name:os.urandom(50) for name in protected}
        for name,data in markers.items():
            dest=root/name
            dest.parent.mkdir(parents=True,exist_ok=True)
            dest.write_bytes(data)
        subprocess.run([sys.executable,"-B","update.py",archive,digest],
                       cwd=root,env=env,timeout=420,check=True)
        assert json.loads(manifest.read_bytes())==new
        assert all(sha((root/name).read_bytes())==digest for name,digest in new["files"].items())
        assert all((root/name).read_bytes()==data for name,data in markers.items())
        assert not (root/"runtime/update-pending.json").exists()
        assert (root/"apps/server/dist/main.js").is_file() and (root/"apps/web/dist/index.html").is_file()
        print("ZIP upgrade verified",new["version"],len(new["files"]),"source files and",len(markers),"private markers")

if __name__=="__main__":
    if not __debug__:raise SystemExit("Run without -O")
    main()
