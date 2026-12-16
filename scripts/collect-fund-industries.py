"""Archive the official Shenwan classification workbook and normalize its history."""
import argparse
import hashlib
import json
import os
import ssl
import subprocess
import sys
from urllib.error import URLError
from datetime import datetime
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import ProxyHandler, Request, build_opener

from fund_industry import MAX_WORKBOOK_BYTES, SHANGHAI, SHENWAN_WORKBOOK, workbook_history


def normalize(content, observed):
    history=workbook_history(content)
    digest=hashlib.sha256(content).hexdigest()
    return {"version":1,"taxonomy":"SW2021","source":SHENWAN_WORKBOOK,"observedAt":observed.isoformat(timespec="seconds"),
            "sha256":digest,"history":history.to_dict("records")}


def commit(target,content):
    target.parent.mkdir(parents=True,exist_ok=True)
    with NamedTemporaryFile(dir=target.parent,delete=False) as temporary:
        temporary.write(content)
    try:
        os.link(temporary.name,target)
    except FileExistsError:
        if target.read_bytes()!=content:
            raise
    finally:
        Path(temporary.name).unlink(missing_ok=True)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--output",type=Path,required=True,help="已验证行业档案目录")
    p.add_argument("--source-file",type=Path,help="本次已取得的原始xlsx/xls")
    args=p.parse_args()
    if args.source_file:
        content=args.source_file.read_bytes()
    else:
        # Direct connection to the onshore source using the system TLS trust.
        opener=build_opener(ProxyHandler({}))
        request=Request(SHENWAN_WORKBOOK,headers={"User-Agent":"Mozilla/5.0"})
        try:
            with opener.open(request,timeout=15) as response:
                content=response.read(MAX_WORKBOOK_BYTES+1)
        except URLError as exc:
            # macOS Keychain can resolve intermediate CAs absent from Python's PEM file.
            if sys.platform != "darwin" or not isinstance(exc.reason, ssl.SSLCertVerificationError):
                raise
            content = subprocess.check_output([
                "/usr/bin/curl", "-q", "--proto", "=https", "--noproxy", "*", "--fail",
                "--silent", "--show-error", "--max-time", "15", "--max-filesize", str(MAX_WORKBOOK_BYTES),
                "--user-agent", "Mozilla/5.0", SHENWAN_WORKBOOK,
            ], timeout=17)
    observed=datetime.now(SHANGHAI)
    snapshot=normalize(content,observed)
    prefix="sw2021-"+observed.strftime("%Y-%m-%d_%H%M%S")+"-"+snapshot["sha256"][:12]
    commit(args.output/(prefix+".xls"),content)
    commit(args.output/(prefix+".json"),json.dumps(snapshot,ensure_ascii=False,separators=(",",":")).encode())
    print(json.dumps({key:value for key,value in snapshot.items() if key!="history"},ensure_ascii=False))


if __name__=="__main__":
    main()
