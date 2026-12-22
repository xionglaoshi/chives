"""ChivesMCP public market. SQLite ledger of public simulation events only."""
from __future__ import annotations

import argparse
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

MAX_BYTES = 1_500_000
MAX_EXPANDED = 8_000_000
compressed_slots = threading.BoundedSemaphore(4)
VERSION = "0.1.1"
UID = re.compile(r"u_[a-f0-9]{32}")
BOT = re.compile(r"[a-z][a-z0-9_]{0,31}")
KEY = re.compile(r"[0-9a-f]{64}")
HASH = KEY
SCHEMA = """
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
CREATE TABLE IF NOT EXISTS ranking_inputs(
  uid TEXT, bot TEXT, cursor INTEGER NOT NULL, summary TEXT NOT NULL, recent TEXT NOT NULL,
  PRIMARY KEY(uid,bot)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS bots_latest ON bots(cursor DESC);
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


def verify_state(v):
    fields(v, "name version model status initial cash equity research positions trades curve parent", "provider modelTokens hits modelUsage researchPhase valuation")
    if "valuation" in v:
        mark=v["valuation"]
        fields(mark,"day phase generated")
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
    for k in ("research","positions","trades","curve","hits"):
        check(isinstance(v.get(k,[]),list) and len(v.get(k,[]))<=(100000 if k=='trades' else 10000))
    for k in ("research","positions","trades","hits"):
        for r in v.get(k,[]):
            fields(r, {"research":"code name","positions":"code name shares cost close",
                       "trades":"code name shares price side date at cost","hits":"code name date at"}[k])
            check(ledger_text(r["name"],64) and ledger_text(r["code"],28))
            if k in ("positions","trades"):
                check(amount(r["shares"]) and r["shares"]>0 and amount(r["cost"]))
                check(amount(r["price" if k=="trades" else "close"]))
            if k in ("trades","hits"):
                check(ledger_text(r["date"],10) and ledger_text(r["at"],48))
            if k=="trades":
                check(r["side"] in ("买入","卖出") and r["price"]>0)
    previous=""
    for point in v["curve"]:
        fields(point,"date equity")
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
           "introVideo cards ruleCases historyCases")
    check(fits(BOT,pkg["id"]) and pkg["format"] in (1,2) and isinstance(pkg["strategy"],dict))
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


class Market:
    def __init__(self,path):
        self.path=path
        self.buckets={}
        self.lock=threading.Lock()
        with closing(self.open()) as c:
            c.executescript(SCHEMA)
            self.prepare_versions(c)
            # An older writer may have run during rollback. Rebuild only changed rows.
            with c:
                c.execute("BEGIN IMMEDIATE")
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
                    return {"registered":True,"tradeAppend":True,"tradeRows":1}
            field="recovery" if route=="/v1/recovery" else "device"
            check(owner and hmac.compare_digest(owner[field],digest(auth[7:])),"unauthorized",403)
            if route=="/v1/devices":
                return {"registered":True,"tradeAppend":True,"tradeRows":1}
            if route=="/v1/recovery":
                fields(data,"uid deviceHash recoveryHash","headsHash")
                if "headsHash" in data:
                    heads=c.execute("SELECT bot,seq FROM bots WHERE uid=? ORDER BY bot",(uid,))
                    check(data["headsHash"]==digest(json.dumps([list(row) for row in heads])),"backup_outdated",409)
                check(fits(HASH,data["deviceHash"]) and fits(HASH,data["recoveryHash"]))
                c.execute("UPDATE identities SET device=?,recovery=? WHERE uid=?",(data["deviceHash"],data["recoveryHash"],uid))
                return {"rotated":True}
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
            fields(data,"uid bot seq stamp state","package tradeBase tradeRows")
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
            verify_state(state)
            old=c.execute("SELECT seq,state FROM bots WHERE uid=? AND bot=?",(uid,bot)).fetchone()
            prev=json.loads(old["state"]) if old else None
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
            canonical=encode(data)
            check(len(canonical.encode())<=24_000_000,"too_large",413)
            stamp=digest(canonical)
            prior=c.execute("SELECT cursor,digest FROM events WHERE uid=? AND bot=? AND seq=?",(uid,bot,seq)).fetchone()
            if prior:
                check(prior["digest"]==stamp,"conflict",409)
                return {"ack":seq,"cursor":prior["cursor"],"duplicate":True}
            if seq==1:
                check(c.execute("SELECT count(*) FROM bots WHERE uid=?",(uid,)).fetchone()[0]<500,"too_many",429)
            check(seq==(old["seq"] if old else 0)+1,"missing_sequence",409)
            if old:
                check(prev["initial"]==state["initial"] and prev["parent"]==state["parent"],"identity_changed",409)
                count=len(prev["trades"])
                check(state["trades"][:count]==prev["trades"],"trade_history_changed",409)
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
            delta={k:v for k,v in state.items() if k not in ("trades","curve")}
            delta["trades"]=state["trades"][len(prev["trades"]) if old else 0:]
            delta["curve"]=state["curve"] if not old or state["curve"]!=prev["curve"] else None
            cursor=c.execute("INSERT INTO events(uid,bot,seq,digest,stamp,received,payload) VALUES(?,?,?,?,?,?,?)",
                             (uid,bot,seq,stamp,data["stamp"],received,encode(delta))).lastrowid
            summary={k:state[k] for k in ("name","version","model","status","initial","cash","equity","parent")}
            summary.update(uid=uid,bot=bot,seq=seq,cursor=cursor,stamp=data["stamp"],received=received,
                           researching=len(state["research"]),holdings=len(state["positions"]),fills=len(state["trades"]))
            c.execute("INSERT OR REPLACE INTO bots VALUES(?,?,?,?,?,?)",(uid,bot,seq,cursor,encode(summary),encode(state)))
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

    def read(self,path,query,*,wire=False):
        with closing(self.open()) as c:
            c.execute("BEGIN")
            cursor=c.execute("SELECT coalesce(max(cursor),0) FROM events").fetchone()[0]
            if path=="/v1/discussion":
                fields(query,"author bot version")
                target=(query["author"],query["bot"],query["version"])
                self.check_topic_target(c,target)
                return self.discussion(c,target)
            if path=="/v1/health":
                return {"product":"ChivesMCP Hub","version":VERSION,"cursor":cursor}
            if path=="/v1/bots":
                before=int(query.get("before",cursor+1))
                limit=min(150,max(1,int(query.get("limit",100))))
                check(0<before<2**63)
                rows=[json.loads(x[0]) for x in c.execute("SELECT summary FROM bots WHERE cursor<? ORDER BY cursor DESC LIMIT ?",(before,limit+1))]
                return {"cursor":cursor,"bots":rows[:limit],"next":rows[limit-1]["cursor"] if len(rows)>limit else None}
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
            if not version and "known" in query and "fills" in query:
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
    entries=[(json.loads(x[0]),json.loads(x[1])) for x in c.execute("SELECT summary,recent FROM ranking_inputs")]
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
                check(url.path in {"/v1/devices","/v1/recovery","/v1/events","/v1/discussion"},"not_found",404)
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
                query={k:v[0] for k,v in parse_qs(url.query,max_num_fields=8).items()}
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
                result=self.server.market.read(url.path,query)
            self.reply(200,result,not write and url.path not in ("/v1/health","/v1/discussion"))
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
        httpd.serve_forever()
