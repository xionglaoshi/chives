"""ChivesMCP public market. SQLite ledger of public simulation events only."""
from __future__ import annotations

import argparse, base64, unicodedata
from contextlib import closing
from datetime import datetime, timezone, date, timedelta
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import os
import shutil
from pathlib import Path
import re
import sqlite3
import time
import threading
import zlib
from urllib.parse import urlsplit, parse_qs

import sys
# The isolated Hub process loads only sibling code from its deployment directory.
sys.path.insert(0,str(Path(__file__).resolve().parent))
import rating

MAX_BYTES = 1_500_000
MAX_EXPANDED = 8_000_000
compressed_slots = threading.BoundedSemaphore(4)
VERSION = "0.1.1"
UID = re.compile(r"u_[a-f0-9]{32}")
BOT = re.compile(r"[a-z][a-z0-9_]{0,31}")
KEY = re.compile(r"[0-9a-f]{64}")
HASH = KEY
SCHEMA = """
CREATE TABLE IF NOT EXISTS portal_honors(uid TEXT,bot TEXT,day TEXT,title TEXT,PRIMARY KEY(uid,bot,day,title));
CREATE TABLE IF NOT EXISTS portal_follows(viewer TEXT,uid TEXT,bot TEXT,PRIMARY KEY(viewer,uid,bot));
CREATE INDEX IF NOT EXISTS portal_target ON portal_follows(uid,bot);
CREATE TABLE IF NOT EXISTS profiles(uid TEXT PRIMARY KEY,nick TEXT UNIQUE,name TEXT,email TEXT UNIQUE,phone TEXT UNIQUE,avatar TEXT);
CREATE TABLE IF NOT EXISTS removed(uid TEXT,bot TEXT,seq INTEGER,PRIMARY KEY(uid,bot));
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS identities(
  uid TEXT PRIMARY KEY, device TEXT NOT NULL, recovery TEXT NOT NULL, created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events(
  cursor INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT, bot TEXT, seq INTEGER, digest TEXT NOT NULL,
  stamp TEXT NOT NULL, received TEXT NOT NULL, payload TEXT NOT NULL,
  UNIQUE(uid,bot,seq));
CREATE TABLE IF NOT EXISTS bots(
  uid TEXT, bot TEXT, seq INTEGER, cursor INTEGER, summary TEXT NOT NULL, state TEXT NOT NULL,
  PRIMARY KEY(uid,bot));
CREATE TABLE IF NOT EXISTS market_positions(
  uid TEXT,bot TEXT,code TEXT,name TEXT,PRIMARY KEY(uid,bot,code)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS market_positions_code ON market_positions(code,uid);
CREATE TABLE IF NOT EXISTS market_position_heads(
  uid TEXT,bot TEXT,cursor INTEGER,PRIMARY KEY(uid,bot)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS market_trade_days(
  uid TEXT,bot TEXT,day TEXT,code TEXT,side TEXT,PRIMARY KEY(uid,bot,day,code,side)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS market_trade_day_code ON market_trade_days(day,code,side);
CREATE TABLE IF NOT EXISTS market_trade_heads(
  uid TEXT,bot TEXT,cursor INTEGER,PRIMARY KEY(uid,bot)) WITHOUT ROWID;
CREATE VIRTUAL TABLE IF NOT EXISTS market_search USING fts5(terms,tokenize=trigram);
CREATE TABLE IF NOT EXISTS ranking_inputs(
  uid TEXT, bot TEXT, cursor INTEGER NOT NULL, summary TEXT NOT NULL, recent TEXT NOT NULL,
  PRIMARY KEY(uid,bot)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS market_page_history(
  cursor INTEGER PRIMARY KEY, uid TEXT NOT NULL, bot TEXT NOT NULL,
  replaced INTEGER NOT NULL, expires INTEGER NOT NULL, summary TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS market_history_owner ON market_page_history(uid,bot);
CREATE INDEX IF NOT EXISTS market_history_expiry ON market_page_history(expires);
CREATE INDEX IF NOT EXISTS bots_parent_latest ON bots(
  json_extract(summary,'$.parent.uid'),json_extract(summary,'$.parent.bot'),cursor DESC);
CREATE INDEX IF NOT EXISTS bots_owner_latest ON bots(uid,cursor DESC);
CREATE INDEX IF NOT EXISTS bots_latest ON bots(cursor DESC);
CREATE INDEX IF NOT EXISTS bots_sort_daily ON bots((json_extract(summary,'$.metrics.daily') IS NOT NULL) DESC,coalesce(json_extract(summary,'$.metrics.daily'),0) DESC,cursor DESC);
CREATE INDEX IF NOT EXISTS bots_sort_ytd ON bots((json_extract(summary,'$.metrics.ytd') IS NOT NULL) DESC,coalesce(json_extract(summary,'$.metrics.ytd'),0) DESC,cursor DESC);
CREATE INDEX IF NOT EXISTS bots_sort_annual ON bots((json_extract(summary,'$.metrics.annual') IS NOT NULL) DESC,coalesce(json_extract(summary,'$.metrics.annual'),0) DESC,cursor DESC);
CREATE INDEX IF NOT EXISTS bots_sort_nav ON bots((json_extract(summary,'$.metrics.nav') IS NOT NULL) DESC,coalesce(json_extract(summary,'$.metrics.nav'),0) DESC,cursor DESC);
CREATE TABLE IF NOT EXISTS idea_cards(
  uid TEXT, bot TEXT, version TEXT, payload TEXT NOT NULL, PRIMARY KEY(uid,bot,version));
CREATE TABLE IF NOT EXISTS discussions(
  author TEXT, bot TEXT, version TEXT, topic TEXT, participant TEXT, choice TEXT NOT NULL,
  PRIMARY KEY(author,bot,version,topic,participant)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS packages(
  uid TEXT, bot TEXT, digest TEXT, payload TEXT NOT NULL, PRIMARY KEY(uid,bot,digest));
"""


class DetailParts(tuple):
    """Already validated JSON fragments from one consistent SQLite snapshot."""


class Invalid(Exception):
    def __init__(self, status, code):
        self.status, self.code = status, code


def check(test, code="invalid_record", status=400):
    if not test:
        raise Invalid(status, code)


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False)


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def fits(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value)


def fields(x, required, optional=""):
    keys = set(required.split())
    check(isinstance(x, dict) and keys <= x.keys() and x.keys() <= keys | set(optional.split()), "invalid_fields")


def text(s, length=160):
    return isinstance(s, str) and 0 < len(s) <= length and "\x00" not in s


def amount(x):
    return type(x) in (int, float) and abs(x) <= 1e16 and math.isfinite(x)


def ledger_text(value, length=160):
    if not text(value, length):
        return False
    check(not PRIVATE_CONTENT.search(value), "private_value")
    return True


def activity_page(c,uid,bot,seq,before,size,term,side):
    # Fetch only the requested outcomes and their immutable fills. Search both
    # lists once instead of scanning the trade ledger for every attempt.
    def read(section,indices):
        if not indices:return []
        paths=[f"$.{section}[{i}]" for i in indices]
        columns=",".join("json_extract(state,?)" for _ in paths)
        values=c.execute(f"SELECT {columns} FROM bots WHERE uid=? AND bot=?",(*paths,uid,bot)).fetchone()
        return [json.loads(x) for x in values]
    if term or side:
        match="""(?='' OR json_extract(t.value,'$.side')=?) AND instr(lower(json_extract(t.value,'$.name')||' '||
               json_extract(t.value,'$.code')||' '||json_extract(t.value,'$.date')),lower(?))>0"""
        indices=[x[0] for x in c.execute(f"""
          WITH matches AS (SELECT t.key FROM bots b,json_each(b.state,'$.trades') t
                            WHERE b.uid=? AND b.bot=? AND {match})
          SELECT t.key FROM bots b,json_each(b.state,'$.outcomes') t WHERE b.uid=? AND b.bot=? AND t.key<?
          AND (json_extract(t.value,'$.fill') IN matches OR ({match}))
          ORDER BY t.key DESC LIMIT ?""",(uid,bot,side,side,term,uid,bot,before,side,side,term,size+1))]
    else:
        indices=list(range(before-1,max(-1,before-size-2),-1))
    items=read("outcomes",indices[:size])
    fills=iter(read("trades",[r["fill"] for r in items if "fill" in r]))
    for item in items:
        if "fill" in item:
            item.pop("fill")
            item.update(next(fills))
        else:
            item.update(shares=0,price=None,cost=0)
    return dict(seq=seq,items=items,next=indices[size-1] if len(indices)>size else None)


def verify_exposure(point):
    if "weight" in point or "count" in point:
        check("weight" in point and type(point.get("count")) is int and 0<=point["count"]<=10000)
        check(point["weight"] is None or amount(point["weight"]) and point["weight"]>=0)
    if point.get("benchmark") is not None:
        check(amount(point["benchmark"]) and point["benchmark"]>0)


def verify_state(v):
    fields(v, "name version model status initial cash equity research positions trades curve parent", "provider modelTokens hits modelUsage researchPhase valuation metrics journal introduction portrait installedAt replayThrough plans researchReady touch gap studyIndex revisions outcomes")
    if "studyIndex" in v:
        prices=v["studyIndex"]
        check(isinstance(prices,list) and len(prices)<=10000 and all(amount(n) and n>=0 for n in prices))
    if "revisions" in v:
        check(isinstance(v["revisions"],list) and len(v["revisions"])<=10000)
        for rev in v["revisions"]:
            fields(rev,"digest base at release source","day")
            check(fits(HASH,rev["digest"]) and fits(HASH,rev["base"]) and ledger_text(rev["at"],32))
            check(ledger_text(rev["source"],48) and ledger_text(rev["release"],64))
            if "day" in rev:check(ledger_text(rev["day"],10))
    if "outcomes" in v:
        check(isinstance(v["outcomes"],list) and len(v["outcomes"])<=200000)
        filled=0
        for outcome in v["outcomes"]:
            if isinstance(outcome,dict) and "fill" in outcome:
                fields(outcome,"fill status realizedPnl")
                check(type(outcome["fill"]) is int and outcome["fill"]==filled)
                check(outcome["realizedPnl"] is None or amount(outcome["realizedPnl"]))
                filled+=1
            else:
                fields(outcome,"code name side date at status")
                check(ledger_text(outcome["code"],28) and ledger_text(outcome["name"],64))
                check(ledger_text(outcome["date"],10) and ledger_text(outcome["at"],48) and outcome["side"] in ("买入","卖出"))
            check(ledger_text(outcome["status"],220))
    for key in ("researchReady","touch"):
        if key in v:check(type(v[key]) is bool)
    if "gap" in v:
        gap=v["gap"]
        fields(gap,"from to count","resume")
        check(type(gap["count"]) is int and 0<gap["count"]<=10000)
        for key in ("from","to","resume"):
            if key in gap:check(ledger_text(gap[key],10) and date.fromisoformat(gap[key]).isoformat()==gap[key])
        check(gap["from"]<=gap["to"] and ("resume" not in gap or gap["resume"]>gap["to"]))
    if "replayThrough" in v:
        check(isinstance(v["curve"],list),"invalid_replay")
        check(isinstance(v["replayThrough"],str) and re.fullmatch(r"\d{4}-\d\d-\d\d",v["replayThrough"]) and any(isinstance(p,dict) and p.get("date")==v["replayThrough"] for p in v.get("curve") or []),"invalid_replay")
    if "installedAt" in v:
        check(isinstance(v["installedAt"],str) and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z",v["installedAt"]),"invalid_creation_date")
        datetime.fromisoformat(v["installedAt"][:-1])
    if "introduction" in v:check(text(v["introduction"],100))
    if "portrait" in v:check(isinstance(v["portrait"],str) and re.fullmatch(r"[a-z][a-z0-9-]{0,79}",v["portrait"]))
    if "metrics" in v:
        fields(v["metrics"],"daily ytd annual nav drawdown marketValue")
        check(all(x is None or type(x) in (float,int) and math.isfinite(x) for x in v["metrics"].values()))
    if "journal" in v:
        fields(v["journal"],"orders reviews assessment transitions","selection experiments")
        for part,items in v["journal"].items():
            allowed={"experiments":"date start end stage result base candidate baseLoss candidateLoss sales","orders":"code name side budget signal reason","reviews":"date lines","assessment":"phase signalDate outcome batches candidateCount","transitions":"from to effectiveDay at","selection":"code name round price change volumeRatio category reason"}
            check(isinstance(items,list))
            for item in items:
                fields(item,"",allowed[part])
                check(all(x is None or type(x) in (str,int,float,bool) for x in item.values()))
        check(len(encode(v["journal"]))<=500000)
    if "valuation" in v:
        mark=v["valuation"]
        fields(mark,"day phase generated","weight count benchmark")
        verify_exposure(mark)
        check(mark["phase"] in ("live","settled") and ledger_text(mark["day"],10)
              and ledger_text(mark["generated"],24) and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z",mark["generated"]),"invalid_valuation")
        try:
            check(date.fromisoformat(mark["day"]).isoformat()==mark["day"],"invalid_valuation")
            datetime.fromisoformat(mark["generated"][:-1])
        except ValueError:
            check(False,"invalid_valuation")
    if "researchPhase" in v:
        check(v["researchPhase"] in ("opening","close") and v["research"],"invalid_research_phase")
    check(ledger_text(v["name"], 64) and fits(HASH, v["version"]) and ledger_text(v["model"]) and ledger_text(v["status"],40))
    check(amount(v["initial"]) and v["initial"]>0 and amount(v["cash"]) and
          (v["equity"] is None or amount(v["equity"])))
    if v["parent"] is not None:
        fields(v["parent"],"uid bot version")
        check(fits(UID,v["parent"]["uid"]) and fits(BOT,v["parent"]["bot"]) and fits(HASH,v["parent"]["version"]))
    for k in ("research","plans","positions","trades","curve","hits"):
        check(isinstance(v.get(k,[]),list) and len(v.get(k,[]))<=(100000 if k=='trades' else 10000))
    for k in ("research","plans","positions","trades","hits"):
        seen=set()
        for r in v.get(k,[]):
            fields(r, {"research":"code name","plans":"code name category price hits total","positions":"code name shares cost close",
                       "trades":"code name shares price side date at cost","hits":"code name date at"}[k],
                   {"research":"date category price","plans":"date signal budget"}.get(k,""))
            check(ledger_text(r["name"],64) and ledger_text(r["code"],28))
            if k in ("research","plans"):
                if "plans" in v:
                    check(r["code"] not in seen)
                    seen.add(r["code"])
                if "category" in r:check(ledger_text(r["category"],64))
                if "date" in r:check(ledger_text(r["date"],10) and date.fromisoformat(r["date"]).isoformat()==r["date"])
                if r.get("price") is not None:check(amount(r["price"]))
            if k=="plans":
                check(type(r["hits"]) is int and type(r["total"]) is int and 0<=r["hits"]<=r["total"])
                if "signal" in r:check(ledger_text(r["signal"],48))
                if "budget" in r:check(amount(r["budget"]) and r["budget"]>=0)
            if k in ("positions","trades"):
                check(amount(r["shares"]) and r["shares"]>0 and amount(r["cost"]))
                check(amount(r["price" if k=="trades" else "close"]))
            if k in ("trades","hits"):
                check(ledger_text(r["date"],10) and ledger_text(r["at"],48))
            if k=="trades":
                check(r["side"] in ("买入","卖出") and r["price"]>0)
    previous=""
    for point in v["curve"]:
        fields(point,"date equity","benchmark weight count")
        verify_exposure(point)
        check(ledger_text(point["date"],10) and previous < point["date"] and
              date.fromisoformat(point["date"]).isoformat()==point["date"])
        previous=point["date"]
        check(point["equity"] is None or amount(point["equity"]))
    if "modelTokens" in v:
        check(v["modelTokens"] is None or (type(v["modelTokens"]) is int and v["modelTokens"]>=0))
    if "modelUsage" in v:
        groups=v["modelUsage"]
        check(isinstance(groups,list) and len(groups)<=32)
        seen=set()
        for g in groups:
            fields(g,"model calls measured tokens")
            check(ledger_text(g["model"]) and g["model"] not in seen)
            seen.add(g["model"])
            check(type(g["calls"]) is int and type(g["measured"]) is int and
                  0<=g["measured"]<=g["calls"]<=2**53-1 and g["calls"]>0)
            check((g["tokens"] is None and not g["measured"]) or
                  (type(g["tokens"]) is int and 0<=g["tokens"]<=2**53-1 and g["measured"]>0))
        total=sum(g["tokens"] or 0 for g in groups) if any(g["measured"] for g in groups) else None
        check(total==v.get("modelTokens"))
    if "provider" in v:
        check(ledger_text(v["provider"]))


PRIVATE_FIELD=re.compile(r"^(?:(?:x[_-]?)?api[_-]?key|password|(?:access[_-]?|refresh[_-]?)?token|(?:client[_-]?)?secret|private[_-]?key|authorization|credentials?|env|command|__proto__|prototype)$",re.I)
PRIVATE_CONTENT=re.compile(r"""["](?:api_?key|password|token|secret|authorization|credentials?|env|command|__proto__|prototype)["]\s*:|bearer\s+[\w.-]{12,}|sk-[\w-]{20,}|(?:access[_-]?token|refresh[_-]?token|token|api[_-]?key|password|client[_-]?secret)\s*["']?\s*[:=]\s*\S+|[\\/](?:Users|home)[\\/][^\\/\r\n]+[\\/]|(?:^|[^a-zA-Z0-9])(?:[A-Za-z]:[\\/]|~[\\/]|%USERPROFILE%[\\/]|file://)|\\\\[^\\\s]+\\|-----BEGIN .*PRIVATE KEY""",re.I)


def verify_package(pkg):
    fields(pkg, "format id name release portrait introduction persona duties review guide strategy",
           "introVideo cards ruleCases historyCases research")
    if "research" in pkg:
        study=pkg["research"]
        fields(study,"format primary dates benchmark symbols trials checks qualified grids","benchmarkCode")
        check(study.get("benchmarkCode","H00985")=="H00985")
        check(study["format"]==1 and isinstance(study["dates"],list) and 2<=len(study["dates"])<=1500)
        check(isinstance(study["trials"],list) and 1<=len(study["trials"])<=32)
        check(len(encode(study))<=950000 and all(isinstance(t,dict) and isinstance(t.get("nav"),list)
              and len(t["nav"])==len(study["dates"]) for t in study["trials"]))
        def vector(a,limit,width=None):
            return isinstance(a,list) and len(a)<=limit and (width is None or all(isinstance(x,list) and len(x)==width for x in a))
        days=study["dates"]
        check(all(isinstance(x,str) and re.fullmatch(r"\d{4}-\d\d-\d\d",x) for x in days) and sorted(set(days))==days)
        check(vector(study["symbols"],1000,2) and all(text(x,100) for pair in study["symbols"] for x in pair))
        check(vector(study["benchmark"],1500) and len(study["benchmark"])==len(days) and all(amount(x) for x in study["benchmark"]))
        ids=set()
        for trial in study["trials"]:
            fields(trial,"id nav fills pnl locked")
            check(text(trial["id"],24) and trial["id"] not in ids and all(amount(x) for x in trial["nav"]))
            ids.add(trial["id"])
            check(vector(trial["fills"],3000,7) and vector(trial["pnl"],1000,2))
        check(text(study["primary"],24) and study["primary"] in ids)
        check(vector(study["checks"],1000,5) and vector(study["qualified"],5000,7) and vector(study["grids"],8))
        for grid in study["grids"]:
            fields(grid,"stage left right rows")
            check(text(grid["stage"],100) and vector(grid["left"],10000) and vector(grid["right"],10000))
            check(all(text(x,100) for x in grid["left"]+grid["right"]))
            check(text(grid["rows"],600000) and len(grid["rows"])%12==0 and re.fullmatch("[0-9a-z]+",grid["rows"]))
    check(fits(BOT,pkg["id"]) and pkg["format"] in (1,2,3) and isinstance(pkg["strategy"],dict))
    spec=pkg["strategy"]
    check((pkg["format"]==3)==("assessment" in spec))
    if pkg["format"]==3:
        assessment=spec["assessment"]
        check(isinstance(assessment,dict))
        fields(assessment, "mode thesis entry invalidation")
        check(assessment["mode"]=="veto-v1" and all(text(assessment[k],1800) for k in ("thesis","entry","invalidation")))
        check(spec.get("executor")=="fscore" or isinstance(spec.get("mechanical"),dict))
        check(isinstance(spec.get("execution"),dict) and bool(spec["execution"].get("fixedAllocationPct")))
    for k in ("name","release","portrait","introduction","persona","duties","review","guide"):
        check(text(pkg[k],250000))
    check(pkg["strategy"].get("botId")==pkg["id"] and text(pkg["strategy"].get("title"),250))
    def safe(x,depth=0):
        check(depth<22)
        if isinstance(x,dict):
            for key,value in x.items():
                check(not PRIVATE_FIELD.search(key) and not PRIVATE_CONTENT.search(key),"private_field")
                safe(value,depth+1)
        elif isinstance(x,list):
            for item in x:
                safe(item,depth+1)
        elif isinstance(x,str):
            check(not PRIVATE_CONTENT.search(x),"private_value")
    safe(pkg)


def advance(c):
    c.execute("UPDATE sqlite_sequence SET seq=seq+1 WHERE name='events'")

def withdraw(c,uid,bot,seq):
    c.execute("DELETE FROM market_search WHERE rowid IN (SELECT cursor FROM bots WHERE uid=? AND bot=?)",(uid,bot))
    key=(uid,bot)
    c.execute("DELETE FROM portal_follows WHERE uid=? AND bot=?",(uid,bot))
    rating.parent(c,key)
    for table in ("rating_exposure","rating_current","rating_jobs","rating_history","portal_honors","events","bots","market_positions","market_position_heads","market_trade_days","market_trade_heads","market_page_history","ranking_inputs","idea_cards","version_changes","packages"):
        c.execute(f"DELETE FROM {table} WHERE uid=? AND bot=?",key)
    c.execute("DELETE FROM discussions WHERE author=? AND bot=?",key)
    c.execute("INSERT OR REPLACE INTO removed VALUES(?,?,?)",(*key,seq))
    advance(c)

def profile(c,uid,data):
    fields(data,"uid name email phone avatar")
    check(all(isinstance(data[k],str) and len(data[k])<=200 for k in ("name","email","phone")))
    name=unicodedata.normalize("NFKC",data["name"]).strip() or "无名老韭菜"+uid[-4:]
    email=unicodedata.normalize("NFKC",data["email"]).strip().casefold() or None
    phone=re.sub(r"[\s()-]","",unicodedata.normalize("NFKC",data["phone"])) or None
    if phone and re.fullmatch(r"(?:\+86|0086)1[0-9]{10}",phone):phone=phone[-11:]
    check(not phone or re.fullmatch(r"\+?[0-9]{5,20}",phone),"phone_invalid")
    check(not email or re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+",email),"email_invalid")
    avatar=data["avatar"]
    check(isinstance(avatar,str) and len(avatar)<=80000)
    if avatar:
        check(avatar.startswith("data:image/png;base64,"))
        raw=base64.b64decode(avatar.split(",",1)[1],validate=True)
        check(raw.startswith(b"\x89PNG\r\n\x1a\n") and all(0<int.from_bytes(raw[i:i+4],"big")<=100 for i in (16,20)),"avatar_invalid")
    for field,value in (("nick",name.casefold()),("email",email),("phone",phone)):
        check(not c.execute(f"SELECT 1 FROM profiles WHERE {field}=? AND uid<>?",(value,uid)).fetchone(),field+"_taken",409)
    c.execute("INSERT OR REPLACE INTO profiles VALUES(?,?,?,?,?,?)",(uid,name.casefold(),name,email,phone,avatar))
    advance(c)
    return {"registered":True,"name":name}

def index_market_search(c,summary):
    terms=" ".join(str(summary.get(key,"")) for key in ("name","bot","uid","model"))
    terms+=" 无名老韭菜"+summary["uid"][-4:]
    c.execute("INSERT INTO market_search(rowid,terms) VALUES(?,?)",(summary["cursor"],terms))

def reconcile_market_search(c):
    c.execute("DELETE FROM market_search WHERE rowid NOT IN (SELECT cursor FROM bots)")
    for row in c.execute("SELECT summary FROM bots WHERE cursor NOT IN (SELECT rowid FROM market_search)"):
        index_market_search(c,json.loads(row["summary"]))

def project_positions(c,uid,bot,cursor,state):
    c.execute("DELETE FROM market_positions WHERE uid=? AND bot=?",(uid,bot))
    c.executemany("INSERT OR REPLACE INTO market_positions VALUES(?,?,?,?)",
                  ((uid,bot,row["code"],row["name"]) for row in state["positions"] if row["shares"]>0))
    c.execute("INSERT OR REPLACE INTO market_position_heads VALUES(?,?,?)",(uid,bot,cursor))

def project_trade_days(c,uid,bot,cursor,trades):
    c.executemany("INSERT OR IGNORE INTO market_trade_days VALUES(?,?,?,?,?)",
                  ((uid,bot,t["date"],t["code"],t["side"]) for t in trades if t["shares"]>0))
    c.execute("INSERT OR REPLACE INTO market_trade_heads VALUES(?,?,?)",(uid,bot,cursor))

def public_owner(c,row):
    p=c.execute("SELECT name,avatar FROM profiles WHERE uid=?",(row["uid"],)).fetchone()
    return dict(row,nickname=p[0] if p else "无名老韭菜"+row["uid"][-4:],avatar=p[1] if p else "")

class Market:
    def __init__(self,path):
        self.path=path
        self.buckets={}
        self.market_revisions={}
        self.lock=threading.Lock()
        with closing(self.open()) as c:
            c.executescript(SCHEMA+rating.SCHEMA)
            self.prepare_versions(c)
            for key in ("metrics.annual","metrics.nav","month","quarter","metrics.drawdown"):
                col=f"json_extract(summary,'$.{key}')"
                if key=="metrics.drawdown":col=f"-abs({col})"
                c.execute(f"""CREATE INDEX IF NOT EXISTS portal_{key.split('.')[-1]} ON bots(
                    ({col} IS NULL),-coalesce({col},0),coalesce(json_extract(summary,'$.created'),''),
                    json_extract(summary,'$.uid'),json_extract(summary,'$.bot'))""")
            # An older writer may have run during rollback. Rebuild only changed rows.
            with c:
                c.execute("BEGIN IMMEDIATE")
                reconcile_market_search(c)
                for row in c.execute("SELECT * FROM bots WHERE json_extract(summary,'$.created') IS NULL"):
                    info=json.loads(row["summary"])
                    first=c.execute("SELECT stamp FROM events WHERE uid=? AND bot=? ORDER BY seq LIMIT 1",(row["uid"],row["bot"])).fetchone()
                    portal_summary(json.loads(row["state"]),info,first[0] if first else info.get("stamp",""))
                    c.execute("UPDATE bots SET summary=? WHERE cursor=?",(encode(info),row["cursor"]))
                for table in ("market_positions","market_position_heads","market_trade_days","market_trade_heads"):
                    c.execute(f"""DELETE FROM {table} WHERE NOT EXISTS (
                        SELECT 1 FROM bots b WHERE b.uid={table}.uid AND b.bot={table}.bot)""")
                for row in c.execute("""SELECT b.uid,b.bot,b.cursor,b.state FROM bots b
                    LEFT JOIN market_position_heads h ON h.uid=b.uid AND h.bot=b.bot
                    WHERE h.cursor IS NULL OR h.cursor<>b.cursor"""):
                    project_positions(c,row["uid"],row["bot"],row["cursor"],json.loads(row["state"]))
                for row in c.execute("""SELECT b.uid,b.bot,b.cursor,b.state FROM bots b
                    LEFT JOIN market_trade_heads h ON h.uid=b.uid AND h.bot=b.bot
                    WHERE h.cursor IS NULL OR h.cursor<>b.cursor"""):
                    c.execute("DELETE FROM market_trade_days WHERE uid=? AND bot=?",(row["uid"],row["bot"]))
                    project_trade_days(c,row["uid"],row["bot"],row["cursor"],json.loads(row["state"])["trades"])
                c.execute("""DELETE FROM ranking_inputs WHERE CASE WHEN json_valid(recent)
                    THEN json_extract(recent,'$.clock') IS NOT 2 ELSE 1 END
                    OR NOT EXISTS
                    (SELECT 1 FROM bots b WHERE b.uid=ranking_inputs.uid AND b.bot=ranking_inputs.bot
                     AND b.cursor=ranking_inputs.cursor)""")
                missing=c.execute("""SELECT uid,bot FROM bots b
                    WHERE NOT EXISTS (SELECT 1 FROM ranking_inputs r WHERE r.uid=b.uid AND r.bot=b.bot)""").fetchall()
                for uid,bot in missing:
                    cursor,summary,state=c.execute("SELECT cursor,summary,state FROM bots WHERE uid=? AND bot=?",(uid,bot)).fetchone()
                    save_ranking(c,uid,bot,cursor,summary,json.loads(state))

    @staticmethod
    def prepare_versions(c):
        # Old and new writers share the same append-only ledger. Install the
        # projection and its trigger atomically before serving the first read.
        with c:
            c.execute("BEGIN IMMEDIATE")
            if c.execute("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='record_version'").fetchone():
                return
            c.execute("""CREATE TABLE IF NOT EXISTS version_changes(
                uid TEXT, bot TEXT, seq INTEGER, stamp TEXT NOT NULL, version TEXT NOT NULL,
                PRIMARY KEY(uid,bot,seq)) WITHOUT ROWID""")
            c.execute("DELETE FROM version_changes")
            c.execute("""INSERT INTO version_changes(uid,bot,seq,stamp,version)
                SELECT uid,bot,seq,stamp,version FROM (
                  SELECT uid,bot,seq,stamp,json_extract(payload,'$.version') AS version,
                    lag(json_extract(payload,'$.version')) OVER (PARTITION BY uid,bot ORDER BY seq) AS previous
                  FROM events
                ) WHERE previous IS NULL OR previous<>version""")
            c.execute("""CREATE TRIGGER record_version AFTER INSERT ON events
                WHEN json_extract(NEW.payload,'$.version') IS NOT
                    (SELECT version FROM version_changes WHERE uid=NEW.uid AND bot=NEW.bot
                     ORDER BY seq DESC LIMIT 1)
                BEGIN
                    INSERT INTO version_changes(uid,bot,seq,stamp,version)
                    VALUES(NEW.uid,NEW.bot,NEW.seq,NEW.stamp,json_extract(NEW.payload,'$.version'));
                END""")

    def limit(self,peer,route):
        window=int(time.monotonic()//60)
        kind="devices" if route in ("/v1/devices","/v1/recovery") else "discussion" if route=="/v1/discussion" else "write" if route=="/v1/events" else "read"
        key=(peer,kind)
        with self.lock:
            if len(self.buckets)>10000:
                self.buckets={k:v for k,v in self.buckets.items() if v[0]==window}
            start,count=self.buckets.get(key,(window,0))
            count=count+1 if start==window else 1
            self.buckets[key]=(window,count)
            check(count<=dict(devices=180,discussion=120,write=1500,read=3600)[kind],"slow_down",429)

    def open(self):
        db=sqlite3.connect(self.path,timeout=12)
        db.row_factory=sqlite3.Row
        return db

    def write(self,route,auth,data):
        check(auth.startswith("Bearer ") and fits(KEY,auth[7:]),"unauthorized",401)
        check(isinstance(data,dict) and fits(UID,data.get("uid")))
        uid=data["uid"]
        with closing(self.open()) as c,c:
            c.execute("BEGIN IMMEDIATE")
            owner=c.execute("SELECT * FROM identities WHERE uid=?",(uid,)).fetchone()
            if shutil.disk_usage(self.path).free < 2_000_000_000:
                raise Invalid(507,"storage_full")
            if route=="/v1/devices":
                fields(data,"uid recoveryHash")
                check(fits(HASH,data["recoveryHash"]))
                if not owner:
                    c.execute("INSERT INTO identities VALUES(?,?,?,?)",(uid,digest(auth[7:]),data["recoveryHash"],now()))
                    return {"registered":True,"tradeAppend":True,"tradeRows":1,"delta":1,"withdrawn":dict(c.execute("SELECT bot,seq FROM removed WHERE uid=?",(uid,)))}
            field="recovery" if route=="/v1/recovery" else "device"
            check(owner and hmac.compare_digest(owner[field],digest(auth[7:])),"unauthorized",403)
            if route=="/v1/devices":
                return {"registered":True,"tradeAppend":True,"tradeRows":1,"delta":1,"withdrawn":dict(c.execute("SELECT bot,seq FROM removed WHERE uid=?",(uid,)))}
            if route=="/v1/recovery":
                fields(data,"uid deviceHash recoveryHash","headsHash")
                if "headsHash" in data:
                    heads=c.execute("SELECT bot,seq FROM bots WHERE uid=? ORDER BY bot",(uid,))
                    check(data["headsHash"]==digest(json.dumps([list(row) for row in heads])),"backup_outdated",409)
                check(fits(HASH,data["deviceHash"]) and fits(HASH,data["recoveryHash"]))
                c.execute("UPDATE identities SET device=?,recovery=? WHERE uid=?",(data["deviceHash"],data["recoveryHash"],uid))
                return {"rotated":True}
            if route=="/v1/follow":
                fields(data,"uid author bot enabled")
                target=(data["author"],data["bot"])
                check(fits(UID,target[0]) and fits(BOT,target[1]) and type(data["enabled"]) is bool)
                check(c.execute("SELECT 1 FROM bots WHERE uid=? AND bot=?",target).fetchone(),"not_found",404)
                c.execute("INSERT OR IGNORE INTO portal_follows VALUES(?,?,?)" if data["enabled"] else
                          "DELETE FROM portal_follows WHERE viewer=? AND uid=? AND bot=?",(uid,*target))
                if c.execute("SELECT changes()").fetchone()[0]:
                    advance(c)
                    rating.enqueue(c,target,0)
                return {"count":c.execute("SELECT count(*) FROM portal_follows WHERE uid=? AND bot=?",target).fetchone()[0]}
            if route=="/v1/profile":return profile(c,uid,data)
            if route=="/v1/withdraw":
                fields(data,"uid bot seq")
                bot,seq=data["bot"],data["seq"]
                check(fits(BOT,bot) and type(seq) is int and 1<=seq<=2**53)
                old=c.execute("SELECT seq FROM bots WHERE uid=? AND bot=?",(uid,bot)).fetchone()
                prior=c.execute("SELECT seq FROM removed WHERE uid=? AND bot=?",(uid,bot)).fetchone()
                if prior and prior[0]==seq:return {"ack":seq}
                check(seq==(old[0] if old else prior[0] if prior else 0)+1,"missing_sequence",409)
                withdraw(c,uid,bot,seq)
                return {"ack":seq}
            if route=="/v1/ideas":
                fields(data,"uid bot version card")
                target=(uid,data["bot"],data["version"])
                self.check_topic_target(c,target)
                card=data["card"]
                fields(card,"start end window digest mode all included excluded","snapshot")
                if "snapshot" in card:check(fits(HASH,card["snapshot"]))
                for day in (card["start"],card["end"]):
                    check(isinstance(day,str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}",day))
                    datetime.strptime(day,"%Y-%m-%d")
                check(card["start"]<=card["end"] and fits(HASH,card["digest"]))
                check(type(card["window"]) is int and card["window"] in (1,5,10,20) and card["mode"] in ("estimate","strict"))
                for key in ("all","included","excluded"):
                    row=card[key]
                    fields(row,"count valid up average")
                    check(all(type(row[k]) is int for k in ("count","valid","up")))
                    check(0<=row["up"]<=row["valid"]<=row["count"]<=30000)
                    avg=row["average"]
                    check((avg is None and not row["valid"]) or (row["valid"] and type(avg) in (float,int) and -100<=avg<=1000000))
                check(card["included"]["count"]+card["excluded"]["count"]<=card["all"]["count"])
                payload=encode(card)
                prior=c.execute("SELECT payload FROM idea_cards WHERE uid=? AND bot=? AND version=?",target).fetchone()
                check(not prior or prior[0]==payload,"version_conflict",409)
                c.execute("INSERT OR IGNORE INTO idea_cards VALUES(?,?,?,?)",(*target,payload))
                return {"recorded":card["digest"]}
            if route=="/v1/discussion":
                fields(data,"uid author bot version topic choice")
                target=(data["author"],data["bot"],data["version"])
                topic,choice=data["topic"],data["choice"]
                check(topic in ("risk","entry","exit","frequency","sources"))
                allowed=("review","planned","keep") if uid==target[0] else ("ask",)
                check(choice=="remove" or choice in allowed,"invalid_choice")
                self.check_topic_target(c,target)
                key=(*target,topic,uid)
                if choice=="remove":
                    c.execute("DELETE FROM discussions WHERE author=? AND bot=? AND version=? AND topic=? AND participant=?",key)
                else:
                    c.execute("INSERT OR REPLACE INTO discussions VALUES(?,?,?,?,?,?)",(*key,choice))
                return self.discussion(c,target)
            check(route=="/v1/events","not_found",404)
            fields(data,"uid bot seq stamp state","package tradeBase tradeRows unchanged")
            bot,seq,state=data["bot"],data["seq"],data["state"]
            check(fits(BOT,bot) and type(seq) is int and 1<=seq<=2**53 and text(data["stamp"],48))
            check(datetime.fromisoformat(data["stamp"].replace("Z","+00:00")).tzinfo is not None)
            if "tradeRows" in data:
                rows=data["tradeRows"]
                check(isinstance(state,dict) and state.get("trades")==[] and
                      isinstance(rows,list) and rows,"invalid_trade_rows")
                check(len(rows)<=100000,"too_many_trades",413)
                keys=("code","name","shares","price","cost","date","at","side")
                check(all(isinstance(row,list) and len(row)==len(keys) for row in rows),"invalid_trade_rows")
                state={**state,"trades":[dict(zip(keys,row)) for row in rows]}
                data={k:v for k,v in data.items() if k!="tradeRows"}
                data["state"]=state
            old=c.execute("SELECT seq,state FROM bots WHERE uid=? AND bot=?",(uid,bot)).fetchone()
            prev=json.loads(old["state"]) if old else None
            retired=c.execute("SELECT seq FROM removed WHERE uid=? AND bot=?",(uid,bot)).fetchone()
            if isinstance(state,dict) and state.get("status") in ("archived","stopped"):
                if retired and retired[0]==seq:return {"ack":seq}
                check(seq==(old["seq"] if old else retired[0] if retired else 0)+1,"missing_sequence",409)
                withdraw(c,uid,bot,seq)
                return {"ack":seq}
            if "unchanged" in data:
                same=data.pop("unchanged")
                check(prev and seq in (old["seq"],old["seq"]+1) and isinstance(same,list) and isinstance(state,dict),"base_changed",409)
                for k in same:
                    check(isinstance(k,str) and k in prev and k not in state)
                    state[k]=prev[k]
            verify_state(state)
            if "tradeBase" in data:
                base=data["tradeBase"]
                check(type(base) is int and base>0 and seq>1 and prev is not None and
                      (base==len(prev["trades"]) if seq>old["seq"] else base<=len(prev["trades"])),
                      "trade_base_changed",409)
                check(base+len(state["trades"])<=100000,"too_many_trades",413)
                # Hash the reconstructed event so a retry may use either representation.
                state={**state,"trades":prev["trades"][:base]+state["trades"]}
                data={k:v for k,v in data.items() if k!="tradeBase"}
                data["state"]=state
            if "outcomes" in state:
                check(sum("fill" in r for r in state["outcomes"])==len(state["trades"]),"invalid_fill_links")
            if prev and isinstance(state,dict) and "replayThrough" in prev:
                check(state.get("replayThrough")==prev["replayThrough"],"replay_changed",409)
            if prev and isinstance(state,dict) and "installedAt" in prev:
                check(state.get("installedAt",prev["installedAt"])==prev["installedAt"],"identity_changed",409)
                state.setdefault("installedAt",prev["installedAt"])
            canonical=encode(data)
            check(len(canonical.encode())<=24_000_000,"too_large",413)
            stamp=digest(canonical)
            prior=c.execute("SELECT cursor,digest FROM events WHERE uid=? AND bot=? AND seq=?",(uid,bot,seq)).fetchone()
            if prior:
                check(prior["digest"]==stamp,"conflict",409)
                return {"ack":seq,"cursor":prior["cursor"],"duplicate":True}
            if not old:
                check(c.execute("SELECT count(*) FROM bots WHERE uid=?",(uid,)).fetchone()[0]<500,"too_many",429)
            check(seq==(old["seq"] if old else retired[0] if retired else 0)+1,"missing_sequence",409)
            if old:
                check(prev["initial"]==state["initial"] and prev["parent"]==state["parent"],"identity_changed",409)
                count=len(prev["trades"])
                check(state["trades"][:count]==prev["trades"],"trade_history_changed",409)
            if retired:c.execute("DELETE FROM removed WHERE uid=? AND bot=?",(uid,bot))
            key=(uid,bot,state["version"])
            package=c.execute("SELECT payload FROM packages WHERE uid=? AND bot=? AND digest=?",key).fetchone()
            if "package" in data:
                verify_package(data["package"])
                payload=encode(data["package"])
                check(not package or package["payload"]==payload,"version_conflict",409)
                if not package:
                    c.execute("INSERT INTO packages VALUES(?,?,?,?)",(*key,payload))
            else:
                check(package,"missing_package",409)
            received=now()
            # The public history endpoint consumes ledger deltas, not full detail-only lists.
            delta={k:v for k,v in state.items() if k not in ("trades","curve","outcomes","studyIndex","revisions","plans")}
            delta["trades"]=state["trades"][len(prev["trades"]) if old else 0:]
            delta["curve"]=state["curve"] if not old or state["curve"]!=prev["curve"] else None
            cursor=c.execute("INSERT INTO events(uid,bot,seq,digest,stamp,received,payload) VALUES(?,?,?,?,?,?,?)",
                             (uid,bot,seq,stamp,data["stamp"],received,encode(delta))).lastrowid
            summary={k:state[k] for k in ("name","version","model","status","initial","cash","equity","parent")}
            for k in ("provider","metrics","portrait","introduction"):
                if k in state:summary[k]=state[k]
            if "outcomes" in state:summary["activityCount"]=len(state["outcomes"])
            if "plans" in state:summary["planCount"]=len(state["plans"])
            summary.update(uid=uid,bot=bot,seq=seq,cursor=cursor,stamp=data["stamp"],received=received,
                           researching=len(state["research"]),holdings=len(state["positions"]),fills=len(state["trades"]))
            first=c.execute("SELECT stamp FROM events WHERE uid=? AND bot=? ORDER BY seq LIMIT 1",(uid,bot)).fetchone()
            portal_summary(state,summary,state.get("installedAt",first[0]))
            c.execute("DELETE FROM market_page_history WHERE expires<=?",(int(time.time()),))
            c.execute("""INSERT INTO market_page_history
                SELECT cursor,uid,bot,?,?,summary FROM bots WHERE uid=? AND bot=?""",
                (cursor,int(time.time())+310,uid,bot))
            c.execute("DELETE FROM market_search WHERE rowid IN (SELECT cursor FROM bots WHERE uid=? AND bot=?)",(uid,bot))
            rating.parent(c,(uid,bot))
            c.execute("INSERT OR REPLACE INTO bots VALUES(?,?,?,?,?,?)",(uid,bot,seq,cursor,encode(summary),encode(state)))
            rating.record_exposure(c,(uid,bot),state)
            rating.enqueue(c,(uid,bot))
            rating.parent(c,(uid,bot))
            index_market_search(c,summary)
            project_positions(c,uid,bot,cursor,state)
            project_trade_days(c,uid,bot,cursor,delta["trades"])
            save_ranking(c,uid,bot,cursor,encode(summary),state)
            return {"ack":seq,"cursor":cursor,"duplicate":False}

    @staticmethod
    def check_topic_target(c,target):
        check(all(fits(p,v) for p,v in zip((UID,BOT,HASH),target)))
        check(c.execute("SELECT 1 FROM packages WHERE uid=? AND bot=? AND digest=?",target).fetchone(),"not_found",404)

    @staticmethod
    def discussion(c,target):
        rows=c.execute("""SELECT topic,sum(choice='ask'),max(CASE WHEN participant=author THEN choice END)
            FROM discussions WHERE author=? AND bot=? AND version=? GROUP BY topic""",target)
        return {"topics":{topic:{"requests":count,"reply":reply} for topic,count,reply in rows}}

    def read(self,path,query,*,wire=False,auth=""):
        with closing(self.open()) as c:
            c.execute("BEGIN")
            cursor=c.execute("SELECT coalesce(max(seq),0) FROM sqlite_sequence WHERE name='events'").fetchone()[0]
            if path=="/v1/benchmark/H00985":
                fields(query,"viewer")
                viewer=query["viewer"]
                check(fits(UID,viewer) and auth.startswith("Bearer ") and fits(KEY,auth[7:]),"unauthorized",401)
                device=c.execute("SELECT device FROM identities WHERE uid=?",(viewer,)).fetchone()
                check(device and hmac.compare_digest(device[0],digest(auth[7:])),"unauthorized",401)
                try:
                    snapshot=json.loads(Path("/var/lib/chives-index/H00985.json").read_bytes())
                except (OSError,ValueError):
                    raise Invalid(503,"pending")
                check(snapshot.get("code")=="H00985" and isinstance(snapshot.get("closes"),dict),"pending",503)
                return snapshot
            if path=="/v2/market/creator-updates":
                fields(query,"author")
                author=query["author"]
                check(re.fullmatch(r"u_[a-f0-9]{32}",author),"invalid_author")
                rows=c.execute("""SELECT v.bot,v.version,v.seq,v.stamp,json_extract(b.summary,'$.name'),
                           json_extract(p.payload,'$.strategy.title')
                    FROM version_changes v JOIN bots b ON b.uid=v.uid AND b.bot=v.bot
                    JOIN packages p ON p.uid=v.uid AND p.bot=v.bot AND p.digest=v.version
                    JOIN events e ON e.uid=v.uid AND e.bot=v.bot AND e.seq=v.seq
                    WHERE v.uid=? ORDER BY e.cursor DESC LIMIT 24""",(author,))
                return {"updates":[dict(uid=author,bot=bot,version=version,seq=seq,stamp=stamp,name=name,title=title)
                                   for bot,version,seq,stamp,name,title in rows]}
            if path=="/v2/market/ideas":
                fields(query,"","before")
                before=query.get("before","9223372036854775807")
                check(re.fullmatch(r"[1-9][0-9]{0,18}",before) and int(before)<2**63,"invalid_page")
                rows=list(c.execute("""SELECT a.rowid,a.uid,a.bot,a.version,json_extract(b.summary,'$.name'),a.payload
                    FROM idea_cards a JOIN bots b ON b.uid=a.uid AND b.bot=a.bot
                    AND json_extract(b.summary,'$.version')=a.version
                    WHERE a.rowid<? ORDER BY a.rowid DESC LIMIT 25""",(int(before),)))
                return {"ideas":[dict(uid=uid,bot=bot,version=version,name=name,card=json.loads(payload))
                                 for _,uid,bot,version,name,payload in rows[:24]],
                        "next":str(rows[23][0]) if len(rows)>24 else None}
            if path=="/v1/ideas":
                fields(query,"author bot version")
                target=(query["author"],query["bot"],query["version"])
                self.check_topic_target(c,target)
                record=c.execute("SELECT payload FROM idea_cards WHERE uid=? AND bot=? AND version=?",target).fetchone()
                return {"card":json.loads(record[0]) if record else None}
            if path=="/v1/discussion":
                fields(query,"author bot version")
                target=(query["author"],query["bot"],query["version"])
                self.check_topic_target(c,target)
                return self.discussion(c,target)
            if path=="/v1/health":
                return {"product":"ChivesMCP Hub","version":VERSION,"cursor":cursor}
            portal=re.fullmatch(r"/v2/market/bots/(u_[a-f0-9]{32})/([a-z][a-z0-9_]{0,31})/(rating|report|archive|info|timeline|honors)",path)
            if portal:
                uid,bot,part=portal.groups()
                pair=(uid,bot)
                row=c.execute("SELECT summary FROM bots WHERE uid=? AND bot=?",pair).fetchone()
                check(row,"not_found",404)
                info=json.loads(row[0])
                if part=="rating":
                    current=c.execute("SELECT body FROM rating_current WHERE uid=? AND bot=?",pair).fetchone()
                    pending=c.execute("SELECT 1 FROM rating_jobs WHERE uid=? AND bot=?",pair).fetchone()
                    return dict(pending=bool(pending or not current),rating=json.loads(current[0]) if current else None)
                if part in ("timeline","honors"):
                    offset=int(query.get("before",0))
                    check(0<=offset<2**31)
                    if part=="honors":
                        records=[dict(x) for x in c.execute("SELECT day,title FROM portal_honors WHERE uid=? AND bot=? ORDER BY day DESC,title LIMIT 21 OFFSET ?",(*pair,offset))]
                    else:
                        revisions=c.execute("SELECT json_extract(state,'$.revisions'),json_extract(state,'$.installedAt') FROM bots WHERE uid=? AND bot=?",pair).fetchone()
                        if revisions[0] is not None:
                            history=json.loads(revisions[0])
                            items=[dict(stamp=rev["at"],version=rev["digest"],title=f"修订 {n} · "+rev["release"],
                                      changes=[rev["base"][:8]+" → "+rev["digest"][:8]]+
                                      ([rev["day"]+" 生效"] if rev.get("day") else [])) for n,rev in enumerate(history,1)]
                            items.reverse()
                            items.append(dict(stamp=revisions[1] or info.get("created"),title="初版 · 创建 Bot"))
                            return dict(items=items[offset:offset+20],next=offset+20 if offset+20<len(items) else None)
                        records=[dict(x) for x in c.execute("""SELECT v.seq,v.stamp,v.version,p.payload
                             FROM version_changes v JOIN packages p ON p.uid=v.uid AND p.bot=v.bot AND p.digest=v.version
                             WHERE v.uid=? AND v.bot=? ORDER BY v.seq DESC LIMIT 21 OFFSET ?""",(*pair,offset))]
                        for i,item in enumerate(records[:20]):
                            pkg=json.loads(item.pop("payload"))
                            changes=[]
                            if i+1<len(records):
                                previous=json.loads(records[i+1]["payload"])
                                for key,label in [("title","名称"),("rules","交易规则"),("execution","仓位与风控"),("cadence","调仓周期"),("nativeParameters","选股参数"),("composite","复合策略"),("mechanical","交易信号")]:
                                    old=previous["strategy"].get(key)
                                    new=pkg["strategy"].get(key)
                                    if old!=new:changes.append(label+" · "+encode(old)+" → "+encode(new))
                                for key,label in [("guide","策略说明"),("cards","工作台布局"),("persona","人格"),("introduction","简介")]:
                                    if previous.get(key)!=pkg.get(key):changes.append("更新"+label)
                            item["title"]=("创建 Bot" if i+1==len(records) else "更新策略")+" · "+pkg["strategy"]["title"]
                            item["changes"]=changes
                    return {"items":records[:20],"next":offset+20 if len(records)>20 else None}
                if part=="info":
                    return {**public_owner(c,info),"created":info.get("created"),
                        "clones":c.execute("SELECT count(*) FROM bots WHERE json_extract(summary,'$.parent.uid')=? AND json_extract(summary,'$.parent.bot')=?",pair).fetchone()[0],
                        "followers":c.execute("SELECT count(*) FROM portal_follows WHERE uid=? AND bot=?",pair).fetchone()[0]}
                if part=="archive":
                    import io,zipfile
                    out=io.BytesIO()
                    with zipfile.ZipFile(out,"w",zipfile.ZIP_DEFLATED) as z:
                        rating_row=c.execute("SELECT body FROM rating_current WHERE uid=? AND bot=?",pair).fetchone()
                        if rating_row:
                            z.writestr("evaluation/current.json",rating_row[0])
                            for day,version,body in c.execute("SELECT day,version,body FROM rating_history WHERE uid=? AND bot=?",pair):
                                z.writestr(f"evaluation/history/{day}-{version}.json",body)
                        z.writestr("summary.json",row[0])
                        z.writestr("state.json",c.execute("SELECT state FROM bots WHERE uid=? AND bot=?",pair).fetchone()[0])
                        for item in c.execute("SELECT digest,payload FROM packages WHERE uid=? AND bot=?",pair):
                            z.writestr("versions/"+item[0]+".json",item[1])
                        with z.open("events.jsonl","w") as f:
                            for event in c.execute("SELECT seq,stamp,received,digest,payload FROM events WHERE uid=? AND bot=? ORDER BY seq",pair):
                                f.write((encode(dict(event))+"\n").encode())
                        z.writestr("honors.json",encode([dict(x) for x in c.execute("SELECT day,title FROM portal_honors WHERE uid=? AND bot=?",pair)]))
                        z.writestr("versions.json",encode([dict(x) for x in c.execute("SELECT seq,stamp,version FROM version_changes WHERE uid=? AND bot=? ORDER BY seq",pair)]))
                        z.writestr("manifest.json",encode(dict(uid=uid,bot=bot,version=info["version"],files=z.namelist())))
                    return {"zip":base64.b64encode(out.getvalue()).decode()}
                # Count strictly worse scores in one snapshot. Missing scores tie for last.
                values={}
                counts=[]
                args=[]
                for k in ("nav","annual","ytd","daily","week","month","drawdown"):
                    period=k in ("week","month")
                    n=(info if period else info.get("metrics",{})).get(k)
                    values[k]=n
                    col="json_extract(summary,'$."+("" if period else "metrics.")+k+"')"
                    if n is None:
                        counts.append("0")
                    else:
                        worse=f"abs({col})>abs(?)" if k=="drawdown" else f"{col}<?"
                        counts.append(f"count(CASE WHEN {col} IS NULL OR {worse} THEN 1 END)")
                        args.append(n)
                total,*wins=c.execute("SELECT count(*),"+",".join(counts)+" FROM bots",args).fetchone()
                return {k:dict(value=n,total=total,wins=w) for (k,n),w in zip(values.items(),wins)}
            market_detail=re.fullmatch(
                r"/v2/market/bots/(u_[a-f0-9]{32})/([a-z][a-z0-9_]{0,31})/(overview|trades|activity|hits|research|plans|positions)",path)
            if market_detail:
                uid,bot,section=market_detail.groups()
                size=20 if query.pop("size",None)=="20" else 40
                fields(query,"","before seq q side" if section in ("trades","activity") else
                       "before seq" if section in ("research","plans","positions") else "")
                if section in ("research","plans","positions"):
                    state_path="$."+section
                    snapshot=c.execute("""SELECT seq,json_array_length(state,?),json_extract(state,'$.researchPhase')
                        FROM bots WHERE uid=? AND bot=?""",(state_path,uid,bot)).fetchone()
                    check(snapshot,"not_found",404)
                    check("before" not in query or "seq" in query,"revision_required")
                    seq=int(query.get("seq",snapshot[0]))
                    check(seq==snapshot[0],"market_page_changed",409)
                    start=int(query.get("before",0))
                    total=snapshot[1]
                    check(total is not None,"not_found",404)
                    check(0<=start<=total,"invalid_page")
                    end=min(start+size,total)
                    paths=[f"{state_path}[{i}]" for i in range(start,end)]
                    items=[]
                    if paths:
                        columns=",".join("json_extract(state,?)" for _ in paths)
                        values=c.execute(f"SELECT {columns} FROM bots WHERE uid=? AND bot=?",(*paths,uid,bot)).fetchone()
                        items=[json.loads(item) for item in values]
                    return {"seq":seq,"items":items,"total":total,"phase":snapshot[2],
                            "next":end if end<total else None}

                path_key="$.outcomes" if section=="activity" else "$.trades"
                row=c.execute("SELECT summary,seq,json_array_length(state,?) AS fills FROM bots WHERE uid=? AND bot=?",
                              (path_key,uid,bot)).fetchone()
                check(row,"not_found",404)
                if section=="overview":
                    return {"summary":public_owner(c,json.loads(row["summary"]))}
                if section=="hits":
                    evidence=c.execute("""SELECT json_extract(state,'$.hits') FROM bots
                        WHERE uid=? AND bot=?""",(uid,bot)).fetchone()[0]
                    if evidence is None:return {"trades":[]}
                    trades=c.execute("""
                        WITH codes AS (
                            SELECT DISTINCT json_extract(value,'$.code') AS code FROM json_each(?)
                        )
                        SELECT t.value FROM bots b,json_each(b.state,'$.trades') t
                        WHERE b.uid=? AND b.bot=? AND json_extract(t.value,'$.code') IN (SELECT code FROM codes)
                    """,(evidence,uid,bot))
                    return {"hits":json.loads(evidence),"trades":[json.loads(t[0]) for t in trades]}
                try:
                    before=int(query.get("before",row["fills"] or 0))
                    seq=int(query.get("seq",row["seq"]))
                except ValueError:
                    raise Invalid(400,"invalid_page")
                check("before" not in query or "seq" in query,"revision_required")
                check(seq==row["seq"],"market_page_changed",409)
                check(0<=before<=(row["fills"] or 0),"invalid_page")
                term=query.get("q","").strip()
                side=query.get("side","")
                check(len(term)<=100 and side in ("","买入","卖出"))
                if section=="activity":
                    check(row["fills"] is not None,"not_found",404)
                    return activity_page(c,uid,bot,seq,before,size,term,side)
                if term or side:
                    rows=c.execute("""
                        SELECT t.key,t.value FROM bots b,json_each(b.state,'$.trades') t
                        WHERE b.uid=? AND b.bot=? AND t.key<?
                        AND (?='' OR json_extract(t.value,'$.side')=?)
                        AND instr(lower(json_extract(t.value,'$.name')||' '||
                            json_extract(t.value,'$.code')||' '||json_extract(t.value,'$.date')),lower(?))>0
                        ORDER BY t.key DESC LIMIT 41
                    """,(uid,bot,before,side,side,term)).fetchall()
                    return {"seq":seq,"items":[json.loads(r[1]) for r in rows[:size]],
                            "next":rows[size-1][0] if len(rows)>size else None}
                start=max(0,before-size)
                paths=["$.trades["+str(index)+"]" for index in range(before-1,start-1,-1)]
                if paths:
                    columns=",".join("json_extract(state,?)" for _ in paths)
                    value=c.execute(f"SELECT {columns} FROM bots WHERE uid=? AND bot=?",
                                    (*paths,uid,bot)).fetchone()
                    items=[json.loads(item) for item in value]
                else:
                    items=[]
                return {"seq":seq,"items":items,"next":start or None}
            avatar=re.fullmatch(r"/v2/market/avatar/(u_[a-f0-9]{32})/([0-9a-f]{64})",path)
            if avatar:
                fields(query,"")
                uid,version=avatar.groups()
                row=c.execute("""SELECT avatar FROM profiles
                    WHERE uid=? AND EXISTS (SELECT 1 FROM bots WHERE uid=?)""",(uid,uid)).fetchone()
                check(row and row[0] and digest(row[0])==version,"not_found",404)
                return {"avatar":row[0]}
            if path=="/v2/market/holdings":
                fields(query,"","q")
                term=query.get("q","").strip()
                check(len(term)<=100,"invalid_search")
                rows=c.execute("""SELECT code,min(name) AS name,count(*) AS bots,count(DISTINCT uid) AS creators
                    FROM market_positions GROUP BY code
                    HAVING instr(lower(code||' '||min(name)),lower(?))>0
                    ORDER BY creators DESC,bots DESC,code LIMIT 24""",(term,))
                stocks=[dict(row,buyBots=0,sellBots=0) for row in rows]
                trade_day=c.execute("SELECT max(day) FROM market_trade_days WHERE day<=?",
                                    (datetime.now(BEIJING).date().isoformat(),)).fetchone()[0]
                if stocks and trade_day:
                    by_code={row["code"]:row for row in stocks}
                    placeholders=",".join("?" for _ in stocks)
                    counts=c.execute(f"""SELECT code,side,count(*) FROM market_trade_days
                        WHERE day=? AND code IN ({placeholders}) GROUP BY code,side""",(trade_day,*by_code))
                    for code,side,count in counts:
                        by_code[code]["buyBots" if side=="买入" else "sellBots"]=count
                return {"revision":cursor,"tradeDay":trade_day,"stocks":stocks}
            if path=="/v2/market/bots":
                fields(query,"","before revision limit q author follows model host min_ytd sort parent holding avatar_refs known strategy strategy_kind family band viewer")
                try:
                    before=int(query.get("before",cursor+1))
                    revision=int(query.get("revision",cursor))
                    limit=int(query.get("limit",24))
                except ValueError:
                    raise Invalid(400,"invalid_page")
                check(1<=limit<=100 and 0<before<2**63 and revision>=0,"invalid_page")
                check("before" not in query or "revision" in query,"revision_required")
                holding=query.get("holding")
                if holding is not None:
                    check(re.fullmatch(r"[A-Za-z0-9._:-]{1,28}",holding),"invalid_holding")
                    check(revision==cursor,"market_page_changed",409)
                if revision!=cursor:
                    with self.lock:
                        check(self.market_revisions.get(revision,0)>time.monotonic(),"market_page_changed",409)
                elif "before" not in query:
                    with self.lock:
                        instant=time.monotonic()
                        self.market_revisions={k:v for k,v in self.market_revisions.items() if v>instant}
                        self.market_revisions[revision]=instant+300
                        if len(self.market_revisions)>4096:self.market_revisions.pop(next(iter(self.market_revisions)))
                if query.get("sort") in ("followers","clones"):check(revision==cursor,"market_page_changed",409)
                history=revision!=cursor
                source=("""
                    (SELECT cursor,uid,bot,summary FROM bots WHERE cursor<=?
                     UNION ALL SELECT cursor,uid,bot,summary FROM market_page_history
                     WHERE cursor<=? AND replaced>?)
                """ if history else "bots")
                prefix=(revision,revision,revision) if history else ()
                term=query.get("q","").strip()
                author=query.get("author")
                check(len(term)<=100,"invalid_search")
                check(author is None or fits(UID,author),"invalid_author")
                sort=query.get("sort","latest")
                check(sort in ("latest","daily","ytd","annual","nav","month","quarter","limits","drawdown","clones","followers"),"invalid_sort")
                args=[]
                today=datetime.now(BEIJING).date()
                start=(today-timedelta(days=89)).isoformat()
                counts={
                    "limits":f"(SELECT sum(value) FROM json_each(b.summary,'$.limitDays') WHERE key BETWEEN '{start}' AND '{today}')",
                    "clones":"(SELECT count(*) FROM bots x WHERE json_extract(x.summary,'$.parent.uid')=json_extract(b.summary,'$.uid') AND json_extract(x.summary,'$.parent.bot')=json_extract(b.summary,'$.bot'))",
                    "followers":"(SELECT count(*) FROM portal_follows f WHERE f.uid=json_extract(b.summary,'$.uid') AND f.bot=json_extract(b.summary,'$.bot'))"}
                if sort=="latest":
                    filters=["b.cursor<?"]
                    args.append(before)
                    ordering="b.cursor DESC"
                else:
                    path=sort if sort in ("month","quarter") else "metrics."+sort
                    value=counts.get(sort,f"json_extract(b.summary,'$.{path}')")
                    if sort=="limits":value=f"coalesce({value},0)"
                    if sort=="drawdown":value=f"-abs({value})"
                    keys=f"({value} IS NULL),-coalesce({value},0),coalesce(json_extract(b.summary,'$.created'),''),json_extract(b.summary,'$.uid'),json_extract(b.summary,'$.bot')"
                    ordering=keys
                    filters=["json_extract(b.summary,'$.days')>180" if sort=="drawdown" else "1"]
                    if "before" in query:
                        anchor=c.execute(f"SELECT {keys} FROM {source} b WHERE b.cursor=?",(*prefix,before)).fetchone()
                        check(anchor,"market_page_changed",409)
                        filters.append(f"({keys})>(?,?,?,?,?)")
                        args.extend(anchor)
                if "family" in query:
                    filters.append("json_extract(b.summary,'$.family')=?")
                    args.append(query["family"])
                if "band" in query:
                    check(re.fullmatch("([0-9]|10)",query["band"]),"invalid_filter")
                    n=int(query["band"])
                    nav="json_extract(b.summary,'$.metrics.nav')"
                    filters.append(f"{nav}>2" if n==10 else f"{nav}>={n/5} AND {nav}{'<=' if n==9 else '<'}{(n+1)/5}")
                owner_join=""
                if author:
                    filters.append("b.uid=?")
                    args.append(author)
                if holding:
                    filters.append("""EXISTS (SELECT 1 FROM market_positions p0
                        WHERE p0.uid=b.uid AND p0.bot=b.bot AND p0.code=?)""")
                    args.append(holding)
                parent=query.get("parent")
                if parent is not None:
                    check(re.fullmatch(r"u_[a-f0-9]{32}/[a-z][a-z0-9_]{0,31}",parent),"invalid_parent")
                    filters.append("json_extract(b.summary,'$.parent.uid')=? AND json_extract(b.summary,'$.parent.bot')=?")
                    args.extend(parent.split("/"))
                if "viewer" in query:
                    viewer=query["viewer"]
                    check(fits(UID,viewer) and auth.startswith("Bearer ") and fits(KEY,auth[7:]),"unauthorized",401)
                    device=c.execute("SELECT device FROM identities WHERE uid=?",(viewer,)).fetchone()
                    check(device and hmac.compare_digest(device[0],digest(auth[7:])),"unauthorized",401)
                    check(revision==cursor,"market_page_changed",409)
                    filters.append("EXISTS (SELECT 1 FROM portal_follows f WHERE f.viewer=? AND f.uid=b.uid AND f.bot=b.bot)")
                    args.append(viewer)
                if "follows" in query:
                    keys=query["follows"].split(",")
                    check(len(keys)<=60 and all(re.fullmatch(r"u_[a-f0-9]{32}/[a-z][a-z0-9_]{0,31}",key) for key in keys),
                          "invalid_follows")
                    pairs=[key.split("/") for key in keys]
                    placeholders=",".join("(?,?)" for _ in pairs)
                    filters.append(f"(b.uid,b.bot) IN (VALUES {placeholders})")
                    args.extend(value for pair in pairs for value in pair)
                for parameter,column in (("model","model"),("host","provider")):
                    value=query.get(parameter,"").strip()
                    check(len(value)<=64,"invalid_filter")
                    if value:
                        filters.append(f"instr(lower(coalesce(json_extract(b.summary,'$.{column}'),'')),lower(?))>0")
                        args.append(value)
                strategy=query.get("strategy","").strip()
                check(len(strategy)<=100,"invalid_filter")
                kind=query.get("strategy_kind")
                check(kind in (None,"single","composite"),"invalid_filter")
                if strategy or kind:
                    package_filters=["p.uid=b.uid","p.bot=b.bot","p.digest=json_extract(b.summary,'$.version')"]
                    if strategy:
                        package_filters.append("instr(lower(json_extract(p.payload,'$.strategy.title')),lower(?))>0")
                        args.append(strategy)
                    if kind:
                        package_filters.append("(json_type(p.payload,'$.strategy.composite') IS 'object')=?")
                        args.append(int(kind=="composite"))
                    filters.append("EXISTS (SELECT 1 FROM packages p WHERE "+" AND ".join(package_filters)+")")
                if "min_ytd" in query:
                    raw=query["min_ytd"]
                    check(isinstance(raw,str) and re.fullmatch(r"-?[0-9]{1,6}(?:\.[0-9]{1,4})?",raw),"invalid_filter")
                    filters.append("json_type(b.summary,'$.metrics.ytd') IN ('integer','real') AND json_extract(b.summary,'$.metrics.ytd')>=?")
                    args.append(float(raw)/100)
                if term:
                    owner_join="LEFT JOIN profiles p ON p.uid=b.uid"
                    filters.append("""instr(lower(
                          coalesce(json_extract(b.summary,'$.name'),'') || ' ' ||
                          b.bot || ' ' || b.uid || ' ' || coalesce(p.name,'无名老韭菜'||substr(b.uid,-4)) || ' ' ||
                          coalesce(json_extract(b.summary,'$.model'),'')
                        ),lower(?))>0""")
                    args.append(term)
                known=query.get("known")
                if known is not None:
                    check(re.fullmatch(r"[0-9]{1,16}",known),"invalid_page")
                    if int(known)==revision==cursor:
                        return {"unchanged":cursor}
                where=' AND '.join(filters)
                if history:
                    # Each branch can use its own index. Merge at most two pages.
                    current=f"""SELECT b.cursor,b.summary FROM bots b {owner_join}
                        WHERE b.cursor<=? AND {where} ORDER BY {ordering} LIMIT ?"""
                    archived=f"""SELECT b.cursor,b.summary FROM market_page_history b {owner_join}
                        WHERE b.cursor<=? AND b.replaced>? AND {where} ORDER BY {ordering} LIMIT ?"""
                    records=c.execute(f"""SELECT b.summary FROM (
                        SELECT * FROM ({current}) UNION ALL SELECT * FROM ({archived})
                    ) b ORDER BY {ordering} LIMIT ?""",
                    (revision,*args,limit+1,revision,revision,*args,limit+1,limit+1))
                elif len(term)>=3 and not re.search(r"\s",term):
                    # Keep literal matching semantics while the trigram index narrows candidates.
                    literal='"'+term.replace('"','""')+'"'
                    records=c.execute(f"""WITH matches AS (
                        SELECT rowid AS cursor FROM market_search WHERE terms MATCH ?
                        UNION
                        SELECT b0.cursor FROM profiles p0 JOIN bots b0 ON b0.uid=p0.uid
                        WHERE instr(lower(p0.name),lower(?))>0
                    ) SELECT b.summary FROM matches m JOIN bots b ON b.cursor=m.cursor {owner_join}
                    WHERE {where} ORDER BY {ordering} LIMIT ?""",(literal,term,*args,limit+1))
                else:
                    records=c.execute(f"""SELECT b.summary FROM bots b {owner_join}
                        WHERE {where} ORDER BY {ordering} LIMIT ?""",(*args,limit+1))
                rows=[json.loads(row[0]) for row in records]
                owners={}
                for row in rows[:limit]:
                    uid=row["uid"]
                    row["limits"]=sum(v for d,v in row.pop("limitDays",{}).items() if start<=d<=today.isoformat())
                    row["clones"],row["followers"]=c.execute(f"SELECT {counts['clones']},{counts['followers']} FROM (SELECT ? AS summary) b",(encode(row),)).fetchone()
                    package=c.execute("""SELECT json_extract(payload,'$.strategy.title'),
                        json_type(payload,'$.strategy.composite'),json_extract(payload,'$.portrait'),substr(json_extract(payload,'$.introduction'),1,100) FROM packages
                        WHERE uid=? AND bot=? AND digest=?""",(uid,row["bot"],row["version"])).fetchone()
                    if package and package[0]:
                        row.setdefault("portrait",package[2])
                        row.setdefault("introduction",package[3])
                        row["strategyTitle"]=package[0]
                        row["strategyKind"]="composite" if package[1]=="object" else "single"
                    if uid in owners:continue
                    owner=public_owner(c,{"uid":uid})
                    if query.get("avatar_refs")=="1":
                        data=owner.pop("avatar")
                        if data:owner["avatarVersion"]=digest(data)
                    owners[uid]=owner
                return {"revision":revision,"bots":rows[:limit],"owners":owners,
                        "next":rows[limit-1]["cursor"] if len(rows)>limit else None}
            if path=="/v1/bots":
                before=int(query.get("before",cursor+1))
                limit=min(150,max(1,int(query.get("limit",100))))
                check(0<before<2**63)
                rows=[json.loads(x[0]) for x in c.execute("SELECT summary FROM bots WHERE cursor<? ORDER BY cursor DESC LIMIT ?",(before,limit+1))]
                owners={}
                for r in rows[:limit]:
                    if r["uid"] not in owners:owners[r["uid"]]=public_owner(c,{"uid":r["uid"]})
                compact=query.get("compact")=="1"
                return {"cursor":cursor,"bots":rows[:limit] if compact else [dict(r,**owners[r["uid"]]) for r in rows[:limit]],"owners":owners if compact else {},"mutable":True,"next":rows[limit-1]["cursor"] if len(rows)>limit else None}
            if path=="/v1/rankings":
                return ranks(c,cursor)
            history=re.fullmatch(r"/v1/bots/(u_[a-f0-9]{32})/([a-z][a-z0-9_]{0,31})/history",path)
            if history:
                uid,bot=history.groups()
                before=int(query.get("before",2**53+1))
                check(0<before<=2**53+1)
                size=min(20,max(1,int(query.get("limit",10))))
                items=[]
                length=0
                next_page=None
                for row in c.execute("SELECT seq,stamp,received,payload FROM events WHERE uid=? AND bot=? AND seq<? ORDER BY seq DESC LIMIT ?",
                                     (uid,bot,before,size+1)):
                    if len(items)>=size or (items and length+len(row["payload"])>500000):
                        next_page=items[-1]["seq"]
                        break
                    delta=json.loads(row["payload"])
                    item={k:delta.get(k) for k in ("cash","equity","model","modelTokens","modelUsage","version","status","positions","research","researchPhase","trades","valuation")}
                    item.update(seq=row["seq"],stamp=row["stamp"],received=row["received"])
                    items.append(item)
                    length+=len(row["payload"])
                return {"cursor":cursor,"items":items,"next":next_page}
            match=re.fullmatch(r"/v1/bots/(u_[a-f0-9]{32})/([a-z][a-z0-9_]{0,31})(?:/([a-f0-9]{64}))?",path)
            check(match,"not_found",404)
            uid,bot,version=match.groups()
            if not version and "known" in query:
                known=int(query["known"])
                check(0<known<2**63)
                current=c.execute("SELECT cursor FROM bots WHERE uid=? AND bot=?",(uid,bot)).fetchone()
                check(current,"not_found",404)
                if current["cursor"]==known:
                    return {"unchanged":known,"uid":uid,"bot":bot}
            compact=query.get("compact") in ("1","2")
            if query.get("compact")=="2":
                record=c.execute("""SELECT summary,CAST(json_set(json_remove(state,'$.plans','$.outcomes'),'$.trades',json('[]'),
                    '$.positions',json('[]'),'$.research',json('[]')) AS BLOB) AS state
                    FROM bots WHERE uid=? AND bot=?""",(uid,bot)).fetchone()
            elif compact:
                record=c.execute("""SELECT summary,CAST(json_set(state,'$.trades',json('[]')) AS BLOB) AS state
                    FROM bots WHERE uid=? AND bot=?""",(uid,bot)).fetchone()
            else:
                record=c.execute("SELECT summary,CAST(state AS BLOB) AS state FROM bots WHERE uid=? AND bot=?",(uid,bot)).fetchone()
            check(record,"not_found",404)
            summary=json.loads(record["summary"])
            pkg=c.execute("SELECT payload FROM packages WHERE uid=? AND bot=? AND digest=?",(uid,bot,version or summary["version"])).fetchone()
            check(pkg,"version_missing",404)
            versions=[dict(row) for row in c.execute(
                "SELECT seq,stamp,version FROM version_changes WHERE uid=? AND bot=? ORDER BY seq",(uid,bot))]
            # Full detail already exists in canonical JSON. Avoid expanding every
            # trade into Python objects and re-encoding it for each anonymous read.
            if wire and (version or "known" not in query or "fills" not in query):
                return DetailParts((b'{"package":',pkg[0].encode(),b',"state":',record["state"],
                                    b',"summary":',record["summary"].encode(),
                                    b',"versions":',encode(versions).encode(),b'}'))
            state=json.loads(record["state"])
            result={"summary":summary,"state":state,"versions":versions}
            if not compact and not version and "known" in query and "fills" in query:
                # Reuse a confirmed immutable prefix only for this exact ledger.
                fills=int(query["fills"])
                base=c.execute("SELECT seq FROM events WHERE cursor=? AND uid=? AND bot=?",
                               (known,uid,bot)).fetchone()
                if base and 0<summary["seq"]-base[0]<=64 and 0<fills<=len(state["trades"]):
                    rows,added=c.execute("""SELECT count(*),sum(json_array_length(payload,'$.trades'))
                        FROM events WHERE uid=? AND bot=? AND seq>?""",(uid,bot,base[0])).fetchone()
                    if rows==summary["seq"]-base[0] and added==len(state["trades"])-fills:
                        result["appendTo"]=known
                        state["trades"]=state["trades"][fills:]
                        if query.get("version")==state["version"]:
                            return result
            result["package"]=json.loads(pkg[0])
            return result


def exchange_instant(row):
    day,stamp=row["date"],row["at"]
    # Legacy time-only records are exchange wall times. New clients use UTC.
    if re.fullmatch(r"\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?",stamp):
        stamp=day+"T"+stamp
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?",stamp):
        raise ValueError("bad event time")
    at=datetime.fromisoformat(stamp.replace("Z","+00:00"))
    if at.tzinfo is None:
        at=at.replace(tzinfo=BEIJING)
    local=at.astimezone(BEIJING)
    if local.date().isoformat()!=day:
        raise ValueError("event date mismatch")
    return local


def portal_summary(state,summary,created):
    model=state.get("model","").lower()
    groups={"chatgpt":"gpt|openai|codex","claude":"claude|opus|sonnet|haiku|fable|anthropic",
            "gemini":"gemini","deepseek":"deepseek","qwen":"qwen|通义","minimax":"minimax"}
    family=next((k for k,v in groups.items() if re.search(v,model)),"other")
    curve=[r for r in state.get("curve",[]) if r["equity"] is not None]
    if state.get("replayThrough"):summary["replayThrough"]=state["replayThrough"]
    summary.update(created=created,family=family,days=len({r["date"] for r in curve if r["date"] in SESSION_INDEX}))
    if curve:
        end=date.fromisoformat(curve[-1]["date"])
        for n,key in [(7,"week"),(30,"month"),(90,"quarter")]:
            start=(end-timedelta(days=n)).isoformat()
            base=next((r["equity"] for r in reversed(curve) if r["date"]<=start),None)
            summary[key]=curve[-1]["equity"]/base-1 if base and base>0 else None
    if "hits" in state:
        cutoff=(date.fromisoformat(max((x["date"] for x in state["hits"] if x["date"] in SESSION_INDEX),default="2000-01-01"))-timedelta(days=89)).isoformat()
        days={x["date"] for x in state["hits"] if x["date"] in SESSION_INDEX and x["date"]>=cutoff}
        summary["limitDays"]={}
        for d in days:
            try:summary["limitDays"][d]=held_hits(state,{d})
            except (ValueError,OverflowError,KeyError):continue
    return summary


def held_hits(state,dates):
    by_code={}
    for hit in state["hits"]:
        if hit["date"] in dates:
            at=exchange_instant(hit)
            clock=at.strftime("%H:%M:%S")
            if "09:25:00"<=clock<="11:30:00" or "13:00:00"<=clock<="15:00:00":
                by_code.setdefault(hit["code"],[]).append(at)
    fills={}
    for trade in state["trades"]:
        if trade["code"] in by_code:
            change=trade["shares"] if trade["side"]=="买入" else -trade["shares"]
            fills.setdefault(trade["code"],[]).append((exchange_instant(trade),change))
    hits=0
    for code,checks in by_code.items():
        trades=sorted(fills.get(code,[]),key=lambda x:x[0])
        shares=index=0
        for at in sorted(checks):
            while index<len(trades) and trades[index][0]<at:
                shares+=trades[index][1]
                index+=1
            if shares>0:
                hits+=1
                break
    return hits


def save_ranking(c,uid,bot,cursor,summary,state):
    # A bot qualifies only if it has every date in the global six-close window.
    # In that case its own six most recent closes are exactly that window.
    curve=state["curve"][-6:]
    if state.get("replayThrough"):
        curve=[point for point in curve if point["date"]>=state["replayThrough"]]
    hits=None
    if len(curve)==6 and "hits" in state:
        dates={r["date"] for r in curve[1:]}
        try:
            hits=held_hits(state,dates)
        except (ValueError,OverflowError):
            # The original ledger and the independent return ranking remain valid.
            hits=None
    c.execute("INSERT OR REPLACE INTO ranking_inputs VALUES(?,?,?,?,?)",
              (uid,bot,cursor,summary,encode(dict(curve=curve,hits=hits,clock=2))))


def ranking_calendar():
    path=Path(__file__).resolve().with_name("trade_calendar.json")
    if not path.exists():
        path=path.parent.parent/"config"/path.name
    days=json.loads(path.read_text(encoding="utf-8"))
    if not days or days!=sorted(set(days)) or any(date.fromisoformat(d).isoformat()!=d for d in days):
        raise ValueError("invalid trade calendar")
    return days


SESSIONS=ranking_calendar()
SESSION_INDEX={day:i for i,day in enumerate(SESSIONS)}
BEIJING=timezone(timedelta(hours=8))


def ranks(c,cursor):
    owners={}
    entries=[]
    for summary,recent in c.execute("SELECT summary,recent FROM ranking_inputs"):
        row=json.loads(summary)
        uid=row["uid"]
        if uid not in owners:owners[uid]=public_owner(c,{"uid":uid})
        entries.append((dict(row,**owners[uid]),json.loads(recent)))
    # A client clock must never advance the shared window. Eligibility is
    # fixed at receipt, even when an early snapshot is read after the close.
    reported=set()
    for summary,v in entries:
        received=datetime.fromisoformat(summary["received"].replace("Z","+00:00")).astimezone(BEIJING)
        cutoff=(received if received.hour>=15 else received-timedelta(days=1)).date().isoformat()
        v["curve"]=[r for r in v["curve"] if r["date"] in SESSION_INDEX and r["date"]<=cutoff]
        reported.update(r["date"] for r in v["curve"] if r["equity"] is not None)
    end=SESSION_INDEX[max(reported)]+1 if reported else 0
    dates=[d for d in SESSIONS[max(0,end-6):end] if d in reported]
    board=[]
    for summary,v in entries:
        curve={row["date"]:row["equity"] for row in v["curve"]}
        ret=hits=None
        reason={}
        missing=[d for d in dates if curve.get(d) is None]
        if len(dates)!=6:
            reason={"rankingIssue":"window"}
        elif missing:
            reason={"rankingIssue":"missing","missingCloses":missing}
        elif curve[dates[0]]<=0:
            reason={"rankingIssue":"base"}
        else:
            ret=round(curve[dates[-1]]/curve[dates[0]]-1,10)
            hits=v["hits"]
            if hits is None:
                reason={"rankingIssue":"hits"}
        board.append({**summary,"return5":ret,"hits":hits,**reason})
    for metric in ("return5","hits"):
        valid=sorted((row for row in board if row[metric] is not None),key=lambda x:-x[metric])
        rank=0
        for i,r in enumerate(valid):
            if not i or r[metric]!=valid[i-1][metric]:
                rank=i+1
            r[metric+"Rank"]=rank
    return {"cursor":cursor,"dates":dates,"calendarThrough":SESSIONS[-1],"bots":sorted(board,key=lambda x:(x.get("return5Rank",1e9),x["uid"],x["bot"]))}

class Handler(BaseHTTPRequestHandler):
    server_version="ChivesMCP/"+VERSION
    protocol_version="HTTP/1.1"

    def setup(self):
        super().setup()
        self.connection.settimeout(12)

    def log_message(self,*args):
        pass

    def reply(self,status,obj,cache=False):
        parts=obj if isinstance(obj,DetailParts) else (encode(obj).encode(),)
        self.send_response(status)
        self.send_header("Content-Type","application/json; charset=utf-8")
        self.send_header("Content-Length",str(sum(map(len,parts))))
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Cache-Control","public, max-age=2" if cache else "no-store")
        self.send_header("Connection","close")
        self.end_headers()
        self.close_connection=True
        for part in parts:
            self.wfile.write(part)

    def handle_request(self,write):
        try:
            url=urlsplit(self.path)
            self.server.market.limit(self.headers.get("X-Forwarded-For",self.client_address[0]).split(",")[-1].strip(),url.path)
            if write:
                check(url.path in {"/v1/devices","/v1/recovery","/v1/events","/v1/discussion","/v1/ideas","/v1/withdraw","/v1/profile","/v1/follow"},"not_found",404)
                check(not self.headers.get("Transfer-Encoding") and self.headers.get_content_type()=="application/json")
                length=int(self.headers.get("Content-Length","0"))
                check(0<length<=(1024 if url.path=="/v1/discussion" else MAX_BYTES),"too_large",413)
                coding=self.headers.get_all("Content-Encoding",[])
                auth=self.headers.get("Authorization","")
                raw=self.rfile.read(length)
                check(len(raw)==length)
                if coding and coding!=["identity"]:
                    check(url.path=="/v1/events" and coding==["gzip"],"invalid_encoding")
                    check(auth.startswith("Bearer ") and fits(KEY,auth[7:]),"unauthorized",401)
                    check(compressed_slots.acquire(blocking=False),"busy",503)
                    try:
                        decoder=zlib.decompressobj(16+zlib.MAX_WBITS)
                        expanded=decoder.decompress(raw,MAX_EXPANDED+1)
                        check(len(expanded)<=MAX_EXPANDED,"too_large",413)
                        check(decoder.eof and not decoder.unused_data,"invalid_encoding")
                        result=self.server.market.write(url.path,auth,json.loads(expanded))
                    finally:
                        compressed_slots.release()
                else:
                    result=self.server.market.write(url.path,auth,json.loads(raw))
            else:
                query={k:v[0] for k,v in parse_qs(url.query,max_num_fields=14).items()}
                if url.path=="/v1/bots" and self.headers.get("X-Chives-Compact")=="1":query["compact"]="1"
                if url.path.startswith("/v1/bots/"):
                    # Bound resident response memory through the last socket write.
                    heavy=url.path.endswith("/history") or ("known" in query and "fills" in query)
                    gate=self.server.expanded_reads if heavy else self.server.detail_reads
                    check(gate.acquire(timeout=3),"busy",503)
                    try:
                        self.reply(200,self.server.market.read(url.path,query,wire=True),True)
                    finally:
                        gate.release()
                    return
                result=self.server.market.read(url.path,query,auth=self.headers.get("Authorization",""))
            self.reply(200,result,not write and "viewer" not in query and url.path not in ("/v1/health","/v1/discussion"))
        except Invalid as exc:
            self.reply(exc.status,{"error":exc.code})
        except (ValueError,KeyError,TypeError,RecursionError,OverflowError,zlib.error):
            self.reply(400,{"error":"invalid_record"})
        except sqlite3.Error:
            self.reply(503,{"error":"storage_unavailable"})

    def do_POST(self):
        self.handle_request(True)

    def do_GET(self):
        self.handle_request(False)


class Server(ThreadingHTTPServer):
    request_queue_size=192
    def __init__(self,port,path):
        self.market=Market(path)
        self.detail_reads=threading.BoundedSemaphore(4)
        self.expanded_reads=threading.BoundedSemaphore(1)
        super().__init__(("127.0.0.1",port),Handler)


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--port",type=int,default=18973)
    p.add_argument("--db",type=Path,required=True)
    args=p.parse_args()
    os.umask(0o077)
    args.db.parent.mkdir(exist_ok=True,parents=True)
    with Server(args.port,args.db) as httpd:
        print("ChivesMCP Hub",VERSION,httpd.server_address,flush=True)
        threading.Thread(target=rating.worker,daemon=True,args=(httpd.market,SESSIONS,SESSION_INDEX,
            Path("/var/lib/chives-index/H00985.json"))).start()
        httpd.serve_forever()
