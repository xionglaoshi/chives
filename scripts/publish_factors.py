"""Operator only. Rebuild research statistics, send changed months, index last."""
import argparse
import json
import re
import sqlite3
import subprocess
import tempfile
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from chives_factors import ROOT, build, download, verified


def publish(host, uuid, daily):
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.-]*',host) or not re.fullmatch(r'[a-f0-9-]{36}',uuid):
        raise ValueError('host or UUID')
    now = datetime.now(ZoneInfo('Asia/Shanghai'))
    cutoff = now.date() - timedelta(days=int(now.hour < 16))
    with sqlite3.connect(daily.resolve().as_uri()+'?mode=ro',uri=True) as db:
        end = db.execute('SELECT max(date) FROM bars WHERE date<=?',(cutoff.isoformat(),)).fetchone()[0]
        calendar = json.loads((ROOT/'config/trade_calendar.json').read_text())
        expected = max(d for d in calendar if d <= cutoff.isoformat())
        if end != expected or db.execute('SELECT count(*) FROM bars WHERE date=?',(end,)).fetchone()[0] < 4500:
            raise ValueError('latest session incomplete')
    start = (date.fromisoformat(end)-timedelta(days=1095)).replace(day=1).isoformat()
    old = json.loads(download('index.json',65536))
    with tempfile.TemporaryDirectory() as tmp:
        directory = Path(tmp)
        info = build(daily,directory,start,end)
        if info['through'] < old['through'] or len(info['months']) < 36 or old['schema'] != info['schema']:
            raise ValueError('incomplete factors')
        ssh = ['ssh','-oBatchMode=yes','-oStrictHostKeyChecking=yes','-oConnectTimeout=10',host]
        guard = ('set -eu; test "$(findmnt -M /data -no UUID)" = '+uuid+
                 '; cd /data/chives/public/v1; test "$(df -B1 --output=avail .|tail -1)" -gt 10745806848; ')
        changed = []
        for month,item in info['months'].items():
            if old['months'].get(month)==item:
                continue
            if not re.fullmatch(r'\d{4}-\d\d',month):
                raise ValueError('month')
            body = (directory/(month+'.bin')).read_bytes()
            if not verified(body,item):
                raise ValueError('invalid content')
            changed.append((month+'.bin',body))
        import hashlib
        if info != old:
            changed.append(('index.json',(directory/'index.json').read_bytes()))
        for name,body in changed:
            digest = hashlib.sha256(body).hexdigest()
            command = guard + """f=$(mktemp .part.XXXXXXXX)
trap 'rm -f "$f"' EXIT
cat > "$f"
test "$(sha256sum "$f" | cut -d' ' -f1)" = """ + digest + """
chmod 644 "$f"
mv "$f" """ + name
            subprocess.run(ssh+[command],input=body,check=True,timeout=180)
        for m in old['months'].keys()-info['months'].keys():
            if re.fullmatch(r'\d{4}-\d\d',m) and m < start[:7]:
                subprocess.run(ssh+[guard+'rm -f '+m+'.bin'],check=True,timeout=30)
        print(end,'changed',len(changed),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--host',required=True)
    parser.add_argument('--uuid',required=True)
    parser.add_argument('--daily',type=Path,default=ROOT/'runtime/marketdata/daily.sqlite')
    args=parser.parse_args()
    publish(args.host,args.uuid,args.daily)
