"""Browse and export the owner's local user archive from the authenticated settings page."""
from contextlib import closing
from datetime import datetime, timezone
from difflib import unified_diff
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import csv
import json
import os
import re
import shutil
import sqlite3
import sys
import zipfile

from user_archive import REVIEW_DB, definitions, dump, locked, publish, rebuild_index
from customer_archive import render_recent

GROUPS = dict(memory="短期记忆", index="用户索引", attributes="用户属性与倾向卡", portfolio="持仓与关注",
              wiki="用户知识库", preferences="我提出的要求", sources="来源与归档记录", meetings="会议记录", other="其他用户数据")
NAMES = {"recent-memory.md": "短期记忆", "user-index.md": "用户索引", "attributes/values.json": "用户属性参数",
         "attributes/style-cards.json": "用户倾向卡", "preferences/instructions.md": "长期要求",
         "portfolio/holdings.json": "持仓快照", "portfolio/watchlist.json": "关注股票", "portfolio/trades.sqlite": "成交记录",
         "index/wiki-search.sqlite": "知识库检索索引（派生数据）", "reviews/interview-result.json": "最近评测结果",
         REVIEW_DB: "属性变更记录"}
def now():
    return datetime.now(timezone.utc).isoformat()

def groups(path):
    if path == "recent-memory.md": return ["memory"]
    if path == "user-index.md": return ["index"]
    folder = path.partition("/")[0]
    if folder == "reviews": return ["sources"] if path == REVIEW_DB else ["sources", "attributes"]
    if folder == "index": return ["wiki"]
    return [folder if folder in ("attributes", "portfolio", "wiki", "preferences", "sources", "meetings") else "other"]

def load(path, fallback=None):
    return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else fallback

def inventory(root):
    if root.is_symlink(): raise ValueError("用户库目录不能是符号链接")
    files, dirs = {}, []
    def scan(folder):
        for entry in sorted(folder.iterdir()):
            if entry.name.startswith(".") or entry.is_symlink(): continue
            path = entry.relative_to(root).as_posix()
            if entry.is_dir():
                dirs.append(path)
                scan(entry)
            elif entry.is_file():
                if re.search(r"\.(?:db|sqlite3?)-(?:wal|shm|journal)$",entry.name,re.I):
                    continue
                info = entry.stat()
                label = NAMES.get(path, entry.stem)
                if folder == root/"meetings" and entry.suffix.lower() == ".md":
                    with entry.open(encoding="utf8",errors="replace") as h: label=h.readline(240).lstrip("# ").strip() or label
                ext = entry.suffix.lower()
                kind = {".md":"markdown", ".json":"json", ".sqlite":"sqlite", ".db":"sqlite", ".sqlite3":"sqlite",
                        ".txt":"text", ".csv":"text"}.get(ext,"file")
                files[path] = dict(path=path, label=label, groups=groups(path), kind=kind,
                                   size=info.st_size, modified=datetime.fromtimestamp(info.st_mtime,timezone.utc).isoformat())
    if root.is_dir(): scan(root)
    return files, dirs

def db_read(path):
    db = sqlite3.connect(path.resolve().as_uri()+"?mode=ro", uri=True, timeout=4)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA query_only=ON")
    db.execute("PRAGMA trusted_schema=OFF")
    return db

def safe_entry(root, path, files):
    if not isinstance(path,str) or path not in files: raise ValueError("文件不存在或超出用户库")
    absolute=root/path
    if absolute.resolve()!=absolute or not absolute.is_file(): raise ValueError("文件已变化，请刷新目录")
    return absolute

def as_cell(v):
    if isinstance(v, bytes): return f"[二进制 · {len(v)} 字节]"
    return v

def table_query(db, options):
    tables = {r["name"]:r["type"] for r in db.execute("PRAGMA table_list") if r["schema"]=="main"
              and not r["name"].startswith("sqlite_") and r["type"] in ("table","virtual","shadow")}
    def quote(name): return '"'+name.replace('"','""')+'"'
    name=options.get("table") or next((t for t in sorted(tables) if tables[t]!="shadow"), None)
    if name is not None and name not in tables: raise ValueError("该表不在本文件内")
    counts=[dict(name=t, internal=kind=="shadow", count=db.execute("SELECT COUNT(*) FROM "+quote(t)).fetchone()[0])
            for t,kind in sorted(tables.items())]
    if not name: return counts,None,[], "", [], ""
    columns=[r["name"] for r in db.execute("SELECT * FROM pragma_table_info(?)",(name,))]
    query=" FROM "+quote(name)
    params=[]
    if name=="trades":
        for key, column in (("account","account"),("from","executed_at"),("to","executed_at")):
            if options.get(key) and column not in columns:
                raise ValueError("当前交易表缺少筛选字段，已停止读取，请重新核对表结构")
        checks=[]
        for key, expr in [("account","account = ?"),("from","substr(executed_at,1,10) >= ?"),("to","substr(executed_at,1,10) <= ?")]:
            if options.get(key): checks.append(expr);params.append(str(options[key]))
        if checks: query+=" WHERE "+" AND ".join(checks)
    ordering=' ORDER BY executed_at DESC, id' if name=="trades" and {"executed_at","id"}<=set(columns) else ""
    return counts,name,columns,query,params,ordering

def database(path,opt,output=None):
    with closing(db_read(path)) as db:
        db.execute("BEGIN")
        result=table_query(db,opt)
        tables,name,columns,query,params=result[:5]
        if not name:
            if output: raise ValueError("此数据库没有可导出的数据表")
            return dict(tables=tables,table=None,columns=[],rows=[],page=1,total=0)
        order=result[5]
        total=db.execute("SELECT COUNT(*)"+query,params).fetchone()[0]
        page=min(max(1,int(opt.get("page") or 1)),max(1,(total+29)//30))
        if output:
            with output.open("w",encoding="utf-8-sig",newline="") as f:
                writer=csv.writer(f)
                writer.writerow(columns)
                for r in db.execute("SELECT *"+query+order,params):
                    writer.writerow([csv_cell(as_cell(x)) for x in r])
        rows=[[as_cell(x) for x in r] for r in db.execute("SELECT *"+query+order+" LIMIT 30 OFFSET ?",params+[(page-1)*30])]
        return dict(tables=tables,table=name,columns=columns,rows=rows,total=total,page=page)

def csv_cell(value):
    if isinstance(value,str) and value.lstrip()[:1] in ("=","+","-","@"): return "'"+value
    return value

def snapshot_copy(path,out,kind):
    if kind=="sqlite":
        with closing(db_read(path)) as source, closing(sqlite3.connect(out)) as dest:
            source.backup(dest)
    else: shutil.copyfile(path,out)

def sections(text):
    parts={"档案摘要":[]}; key="档案摘要"
    for line in text.splitlines():
        if line.startswith("## "): key=line[3:].strip();parts.setdefault(key,[])
        parts[key].append(line)
    return parts

def index_receipt(data):
    root=data/"user"
    with locked(data):
        target=root/"user-index.md"
        before=target.read_text(encoding="utf-8") if target.exists() else ""
        if not (root/REVIEW_DB).is_file(): raise ValueError("用户库尚未初始化，请先完成评测")
        with closing(db_read(root/REVIEW_DB)) as db:
            rebuild_index(root,db,definitions())
        after=target.read_text(encoding="utf-8")
        old,new=sections(before),sections(after)
        receipt=dict(at=now(),changed=[s for s in dict.fromkeys([*old,*new]) if old.get(s)!=new.get(s)],
                     diff="\n".join(unified_diff(before.splitlines(),after.splitlines(),fromfile="上版",tofile="本次",lineterm="")))
        state=data/"user-archive-state"/"desk"
        state.mkdir(parents=True,exist_ok=True)
        publish(state/"index-receipt.json",dump(receipt))
        return receipt

def summary(root, files, dirs):
    issues=[]
    def read(name,fallback):
        if name not in files: return fallback
        try:
            record=load(safe_entry(root,name,files),fallback)
            if isinstance(fallback,dict) and not isinstance(record,dict): raise ValueError("应为 JSON 对象")
            return record
        except (ValueError,OSError) as error:
            issues.append(f"{name} · {error}")
            return fallback
    attrs=read("attributes/values.json",{})
    findings=read("reviews/interview-result.json",{})
    cards=read("attributes/style-cards.json",{})
    holdings=read("portfolio/holdings.json",{})
    watch=read("portfolio/watchlist.json",{})
    previews={}
    for name in ["recent-memory.md","user-index.md"]:
        if name in files:
            try:
                body=safe_entry(root,name,files).read_text(encoding="utf-8")
            except (OSError,ValueError) as err:
                issues.append(f"{name} · {err}")
                continue
            clean=re.sub(r"<!--.*?-->", "", body,flags=re.S)
            lines=[line.strip("- #") for line in clean.splitlines() if line.strip() and not line.startswith("#")]
            previews[name]=" ".join(lines)[:240]
    attrrows=[]
    by_id={f["id"]:f for f in findings.get("findings",[]) if "id" in f}
    evidence={}
    if REVIEW_DB in files:
        try:
            with closing(db_read(safe_entry(root,REVIEW_DB,files))) as db:
                for r in db.execute("SELECT d.attribute,d.reason,d.decision,d.evidence,b.source_path,b.effective_at,b.origin FROM decisions d JOIN batches b USING(source_id) ORDER BY seq"):
                    item=evidence.setdefault(r["attribute"],{})
                    item["latest"]=dict(r)
                    if r["decision"]=="applied": item["applied"]=dict(r)
        except (OSError,sqlite3.Error,ValueError) as err:
            issues.append(f"{REVIEW_DB} · {err}")
    catalog=definitions()
    for key,d in catalog.items():
        if key not in attrs: continue
        item=evidence.get(key,{})
        attrrows.append(dict(key=key,definition=d,value=attrs[key],finding=by_id.get(d["id"]),**item))
    for key in attrs.keys()-catalog.keys():
        attrrows.append(dict(key=key,definition={"id":key,"label":key},value=attrs[key]))
    sources=[]
    for name,info in files.items():
        if name.startswith("sources/") and info["kind"]=="json":
            try:
                record=read(name,{})
                sources.append(dict(path=name,at=record.get("effective_at") or info["modified"],origin=record.get("origin",""),
                                    fields=list((record.get("decisions") or {}).keys()),
                                    cards=[c.get("id") for c in (record.get("review") or {}).get("styleCards",[]) if c.get("id")]))
            except (ValueError,AttributeError): sources.append(dict(path=name,at=info["modified"],origin="未知",fields=[]))
    state=root.parent/"user-archive-state"/"desk"
    return dict(files=list(files.values()),directories=dirs,previews=previews,attributes=attrrows,issues=issues,
                cards=cards.get("items",[]),holdings=holdings,watchlist=watch.get("entries",[]),sources=sources,
                reviewedAt=findings.get("updated"),reviewRevision=findings.get("revision"),indexReceipt=load(state/"index-receipt.json"),
                memoryReceipt=load(state/"memory-receipt.json"))

def export_files(root, files, dirs, options, out):
    selection=options.get("groups")
    if selection is not None and (not isinstance(selection,list) or not selection or any(k not in GROUPS for k in selection)):
        raise ValueError("请选择有效栏目")
    chosen={k:v for k,v in files.items() if selection is None or set(selection).intersection(v["groups"])}
    if options.get("paths") is not None and sorted(chosen)!=sorted(options["paths"]):
        raise ValueError("文件清单已变化，请刷新后重新确认导出")
    with TemporaryDirectory(dir=out.parent) as tmp, zipfile.ZipFile(out,"w",zipfile.ZIP_DEFLATED) as archive:
        listing=["# 用户数据导出清单","", "导出时间 "+now(),"","范围 "+("整个用户库" if selection is None else "、".join(GROUPS[g] for g in selection)),
                 f"共 {len(chosen)} 个数据文件。库外引用的聊天记录、Bot 工作区上传原件仅保留引用。",""]
        archive.writestr("user/","")
        for directory in dirs:
            if selection is None or any(path.startswith(directory+"/") for path in chosen):
                archive.writestr("user/"+directory+"/","")
        for name, info in chosen.items():
            try:
                p=safe_entry(root,name,files)
                if info["kind"]=="sqlite":
                    target=Path(tmp)/"snapshot.sqlite"
                    snapshot_copy(p,target,"sqlite");archive.write(target,"user/"+name);target.unlink()
                else: archive.write(p,"user/"+name)
            except (OSError,ValueError,sqlite3.Error) as err: raise ValueError(f"导出失败：{name}（{err}）") from err
            listing.append(f"- {name} · {info['label']}")
        archive.writestr("导出清单.md","\n".join(listing)+"\n")

def run(data,action,opt,out):
    root=data/"user"
    files,dirs=inventory(root)
    if action=="summary": return summary(root,files,dirs)
    if action=="reindex": return index_receipt(data)
    if action.startswith("memory-"): return memory_operation(data,action,opt)
    if action=="search":
        query=str(opt.get("query","")).strip().casefold()
        return [name for name in files if name.startswith("wiki/") and files[name]["kind"]=="markdown"
                and (query in name.casefold() or query in safe_entry(root,name,files).read_text(encoding="utf-8").casefold())]
    if action=="export":
        with locked(data): export_files(root,*inventory(root),opt,out)
        return {"name":"Chives-用户数据-"+now()[:10]+".zip","mime":"application/zip"}
    name=opt.get("path")
    path=safe_entry(root,name,files)
    kind=files[name]["kind"]
    if action=="download":
        if opt.get("csv") and kind=="sqlite":
            database(path,opt,out)
            return {"name":path.stem+".csv","mime":"text/csv; charset=utf-8"}
        snapshot_copy(path,out,kind)
        return {"name":path.name,"mime":"application/octet-stream"}
    if action=="preview":
        if kind=="sqlite": return {"kind":kind,**database(path,opt)}
        if kind in ("json","text","markdown"):
            with path.open(encoding="utf-8-sig") as f:
                raw=f.read()
            offset=max(0,int(opt.get("offset") or 0))
            return {"kind":kind,"raw":raw[offset:offset+600000],"next":min(len(raw),offset+600000),"total":len(raw)}
        return {"kind":"file"}
    raise ValueError("不支持的操作")

def active_items(groups):
    return {f"{source}:{i}":row for source,g in groups.items() for i,row in enumerate(g["items"]) if not row.get("resolved")}

def replay_memory(data):
    state=data/"user-archive-state"/"desk"
    journal=state/"memory-pending.json"
    if not journal.exists(): return
    job=load(journal)
    publish(state/"recent-memory.previous.md",job["before"])
    publish(data/"user"/"sources"/(job["id"]+".json"),dump(job["source"]))
    publish(data/"user-archive-state"/"ceo-recent.json",dump(job["groups"]))
    render_recent(data/"user",job["groups"])
    after=(data/"user"/"recent-memory.md").read_text(encoding="utf-8")
    receipt=job["receipt"]
    receipt["diff"]="\n".join(unified_diff(job["before"].splitlines(),after.splitlines(),fromfile="上版",tofile="本次",lineterm=""))
    publish(state/"memory-receipt.json",dump(receipt))
    journal.unlink()

def evidence_snapshot(root, groups, seen):
    hashes, records = {}, []
    files,_ = inventory(root)
    for name,info in files.items():
        if not (name.startswith("sources/") and info["kind"]=="json"): continue
        path=safe_entry(root,name,files)
        if path.stem.startswith("manual-"): continue
        content=path.read_bytes()
        digest=sha256(content).hexdigest()
        hashes[name]=digest
        if seen.get(name)==digest or (name not in seen and path.stem.removesuffix("-facts") in groups): continue
        try:
            packet=json.loads(content)
        except (ValueError,UnicodeError) as err:
            raise ValueError(f"{name} 无法读取：{err}") from err
        # Registered decisions and corrections are enough; raw account snapshots and uploads stay in their own readers.
        fields={k:packet[k] for k in ("origin","effective_at","decisions") if packet.get(k)}
        review=packet.get("review") or {}
        fields.update({k:review[k] for k in ("recent","closures","overview") if review.get(k)})
        if fields.keys()-{"origin","effective_at"}:
            records.append(dict(id=name,at=packet.get("effective_at",info["modified"]),role="用户库归档",bot="ceo",text=dump(fields)))
    return dict(hashes=hashes,records=records)


def memory_operation(data,action,opt):
    with locked(data):
        replay_memory(data)
        root=data/"user"
        if not (root/"recent-memory.md").exists(): raise ValueError("用户库尚未初始化，请先完成评测")
        before=(root/"recent-memory.md").read_text(encoding="utf-8")
        groups=load(data/"user-archive-state"/"ceo-recent.json",{})
        active=active_items(groups)
        state=data/"user-archive-state"/"desk"
        last=load(state/"memory-receipt.json",{})
        digest=sha256((before+dump(groups)).encode()).hexdigest()
        job=opt["job"]
        if not isinstance(job,str) or not re.fullmatch(r"[a-z0-9-]{1,80}",job): raise ValueError("整理编号无效")
        packet=state/(job+"-input.json")
        if action=="memory-state":
            state.mkdir(parents=True,exist_ok=True)
            if not packet.exists(): publish(packet,dump(evidence_snapshot(root,groups,last.get("hashes",{}))))
            return dict(version=digest,body=before,active=active,through=last.get("through",0),receipt=last or None,
                        sources=load(packet)["records"])
        through=opt["through"]
        if last.get("job")==opt["job"]: return last
        if action=="memory-nochange":
            if digest!=opt["version"] or through<last.get("through",0): raise ValueError("记忆已更新，请重新核对")
            receipt=dict(job=opt["job"],hashes=load(packet)["hashes"],through=max(last.get("through",0),through),at=now(),added=[],closed=[],diff="",
                         retained=[dict(id=k,text=r["text"],refs=r["refs"]) for k,r in active.items()])
            state.mkdir(parents=True,exist_ok=True)
            publish(state/"memory-receipt.json",dump(receipt))
            packet.unlink(missing_ok=True)
            return receipt
        if opt["version"]!=digest or last.get("through",0)>through: raise ValueError("短期记忆已由其他任务更新，请重新整理")
        stamp=now()
        ref="manual-"+opt["job"]
        if not re.fullmatch(r"manual-[a-z0-9-]{1,80}",ref): raise ValueError("整理编号无效")
        evidence=opt["evidence"]; ended=[]; appended=[]
        for item in opt["closed"]:
            if item["id"] not in active or not item["refs"] or not all(r in evidence for r in item["refs"]): raise ValueError("办结事项缺少有效依据")
            original=active.pop(item["id"])
            original.update(resolved=True,closure={"source":ref,**item})
            ended.append(dict(text=original["text"],reason=item["reason"],refs=item["refs"]))
        seen={r["text"].strip() for r in active.values()}
        for item in opt["added"]:
            if not item["refs"] or not all(r in evidence for r in item["refs"]): raise ValueError("新增事项缺少有效依据")
            if item["text"].strip() not in seen:
                appended.append(item);seen.add(item["text"].strip())
        groups[ref]=dict(at=stamp,items=appended,category="总经理手动整理")
        source=dict(source_id=ref,origin="manual-memory",effective_at=stamp,evidence=evidence,added=appended,closed=ended)
        receipt=dict(at=stamp,job=opt["job"],through=through,hashes=load(packet)["hashes"],source=f"sources/{ref}.json",added=appended,
                     retained=[dict(id=k,text=r["text"],refs=r["refs"]) for k,r in active.items()],closed=ended)
        state.mkdir(parents=True,exist_ok=True)
        publish(state/"memory-pending.json",dump(dict(id=ref,groups=groups,source=source,before=before,receipt=receipt)))
        replay_memory(data)
        packet.unlink(missing_ok=True)
        return load(state/"memory-receipt.json")

if __name__=="__main__":
    # Local Agent and Node pipes exchange UTF-8 independently of the console code page.
    for stream in (sys.stdin,sys.stdout,sys.stderr):
        if hasattr(stream,"reconfigure") and not stream.isatty():
            stream.reconfigure(encoding="utf-8")
    os.umask(0o077)
    try:
        print(dump(run(Path(sys.argv[1]).resolve(),sys.argv[2],json.load(sys.stdin),Path(sys.argv[3]) if len(sys.argv)>3 else None)))
    except (OSError,sqlite3.Error,ValueError,KeyError,TypeError) as err:
        sys.exit(str(err))
