from datetime import date, datetime, timedelta
import gzip
import hashlib
import json
from math import exp, sin
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import numpy as np
import pandas as pd
from cn_daily_store.db import init_schema
from cn_daily_store.session_status import read_archive, store_archive

from fund_conditions import Conditions
from fund_composite import calculate as calculate_composite, reference_session
from fund_cashflow import cashflow_flags
from fund_distributions import dividend_flags
from fund_earnings import earnings_flags
from fund_fscore import fscore_flags
from fund_industry import SHENWAN_WORKBOOK, load_membership, sector_flags, sector_history
from fund_mechanical import calculate
from fund_quality import quality_flags
from fund_value import value_flags


class MechanicalRulesTest(unittest.TestCase):
    def test_financial_native_parameters_change_entry_without_rewriting_watch_or_exit(self):
        cases=[
            (cashflow_flags,({'fcfYield':.08,'positiveYears':4,'freshReport':True,'sectorPct':.1,
                              'conversion':2,'previousFcfTtm':1,'fcfTtm':1},True,.08),
             {'minimum_fcf_yield':.12},1),
            (dividend_flags,({'cashYield':.06,'dividendYears':5,'latestAnnualProfit':1,'cashFlowCoverage':2,
                              'annualDividendCut':0,'cancelledAt':None},True,.06),{'entry_yield':.09},1),
            (earnings_flags,({'sue':2.5,'quarterEps':1,'announcementRank':.05},),{'minimum_sue':3},1),
            (earnings_flags,({'sue':2.5,'quarterEps':1,'announcementRank':.05},),
             {'maximum_announcement_rank':.03},1),
            (fscore_flags,({'fscore':8,'netAssets':1,'pbSectorPct':.2,'freshReport':True},),{'minimum_score':9},1),
            (quality_flags,({'profitableYears':5,'roeMean':.2,'roeMin':.15,'cashConversion':2,'debtPct':.5,
                             'latestAnnualProfit':1,'rollingRoe':.2,'previousRollingRoe':.2},True,.35),
             {'maximum_pe_percentile':.2},2),
            (sector_flags,({'sectorPct':.12,'stockPct':.1,'breadth':.7},True,11,10),{'minimum_breadth':.8},1),
            (sector_flags,({'sectorPct':.12,'stockPct':.1,'breadth':.7},True,11,10),
             {'maximum_sector_percentile':.1},1),
            (value_flags,({'valueProfitableYears':3,'valueBook':1,'valueAnnualFlow':1,'valueAnnualProfit':1,
                           'valueProfitChange':0},{'pePct':.09,'pbPct':.08},True,True),
             {'maximum_valuation_percentile':.04},1),
        ]
        for evaluate,inputs,parameters,entry in cases:
            with self.subTest(executor=evaluate.__name__):
                original=evaluate(*inputs)
                trace=Conditions()
                strict=evaluate(*inputs,trace=trace,**parameters)
                self.assertTrue(original[entry])
                self.assertFalse(strict[entry])
                self.assertEqual((original[0],original[entry+1]),(strict[0],strict[entry+1]))
                self.assertTrue(any(row[0] is False and row[2] in parameters.values()
                                    for check,row in zip(trace.criteria,trace.row(0,float)) if check['stage']=='买入'))

    def test_late_membership_workbook_needs_explicit_research_and_a_valid_historical_version(self):
        cutoff = datetime.fromisoformat("2026-12-08T23:59:59+08:00")
        received = datetime.fromisoformat("2026-12-09T21:25:38+08:00")
        content = b"official workbook fixture"
        payload = {"version": 1, "taxonomy": "SW2021", "source": SHENWAN_WORKBOOK,
                   "sha256": hashlib.sha256(content).hexdigest(), "observedAt": received.isoformat(),
                   "history": [{"symbol": "altered JSON is not used"}]}
        rows = pd.DataFrame([{"symbol": "600000", "industry": "480101",
                              "effectiveDate": "2026-12-04", "updatedAt": "2026-12-04T12:44:00+08:00"}])
        with TemporaryDirectory() as temp:
            path = Path(temp) / "sw2021-2026-12-09.json"
            path.write_text(json.dumps(payload))
            path.with_suffix(".xls").write_bytes(content)
            day = cutoff.date().isoformat()
            self.assertEqual(load_membership(temp, day, cutoff), (None, None))
            self.assertEqual(load_membership(temp, day, cutoff, research_as_of=received-timedelta(seconds=1)), (None, None))
            with patch("fund_industry.workbook_history", return_value=rows) as decode:
                observed, membership = load_membership(temp, day, cutoff, research_as_of=received)
                decode.assert_called_once_with(content)
                self.assertEqual(membership.iloc[0].symbol, "600000")
                self.assertEqual(observed["observedAt"], received.isoformat())
                self.assertTrue(observed["reconstructedForResearch"])
                rows.loc[0, "updatedAt"] = "2026-12-09T09:00:00+08:00"
                self.assertEqual(load_membership(temp, day, cutoff, research_as_of=received), (None, None))
                rows.loc[0, "updatedAt"] = "2026-12-04T12:44:00+08:00"
                path.with_suffix(".xls").write_bytes(content + b"changed")
                self.assertEqual(load_membership(temp, day, cutoff, research_as_of=received), (None, None))

    def test_industry_history_uses_active_listing_each_day(self):
        sessions = ["2026-12-07", "2026-12-08", "2026-12-09"]
        older, newcomer, suspended = "600001.SH", "600002.SH", "600003.SH"
        with sqlite3.connect(":memory:") as db:
            db.executescript("""
                CREATE TABLE securities(code TEXT PRIMARY KEY, board TEXT, list_date TEXT, delist_date TEXT);
                CREATE TABLE bars(code TEXT,date TEXT,open REAL,high REAL,low REAL,close REAL,
                                  adj_factor REAL,volume INTEGER,PRIMARY KEY(code,date));
            """)
            db.executemany("INSERT INTO securities VALUES (?,?,?,?)", [
                (older, "sh_main", "2010-01-01", sessions[-1]),
                (newcomer, "sh_main", sessions[-1], None),
                (suspended, "sh_main", "2010-01-01", None),
            ])
            db.executemany("INSERT INTO bars VALUES (?,?,10,10,10,10,1,?)", [
                (code, day, 0 if code==suspended and day==sessions[1] else 100)
                for day in sessions for code in (older,newcomer,suspended)
            ])
            prices, episodes = sector_history(db, sessions, datetime.fromisoformat(sessions[-1]+"T23:59:59+08:00"))
        self.assertEqual(prices[older].iloc[:2].tolist(), [10,10])
        self.assertTrue(pd.isna(prices[older].iloc[-1]))
        self.assertTrue(prices[newcomer].iloc[:2].isna().all())
        self.assertEqual(prices[newcomer].iloc[-1], 10)
        self.assertTrue(pd.isna(prices[suspended].iloc[1]))
        self.assertEqual(episodes[suspended].iloc[1], "2010-01-01")

    def test_scan_withholds_buys_until_market_coverage_is_verified(self):
        scanner = Path(__file__).with_name('fund-strategy-scan.py')
        code, missing, suspended = '600000.SH', '600001.SH', '600002.SH'
        day = date(2026, 6, 30)
        sessions = [(day - timedelta(days=i)).isoformat() for i in range(100, -1, -1)
                    if (day - timedelta(days=i)).weekday() < 5]
        terms = {'version': 'v1', 'metrics': {'close': {'kind': 'close'}},
                 'observe': [{'left': 'close', 'op': 'gte', 'right': 10}],
                 'buy': [{'left': 'close', 'op': 'gt', 'right': 15}],
                 'sell': [{'left': 'close', 'op': 'lt', 'right': 8}],
                 'rank': {'metric': 'close', 'order': 'descending'}}
        with TemporaryDirectory() as temp:
            root = Path(temp)
            catalog, dbpath = root/'fund-strategies.json', root/'daily.sqlite'
            catalog.write_text(json.dumps([
                {'id': 'test_rule', 'cadence': 'daily', 'mechanical': terms},
                {'id': 'fixture_fund2', 'executor': 'volume'},
                {'id': 'earnings_fund2', 'executor': 'earnings'},
            ]))
            with sqlite3.connect(dbpath) as db:
                db.executescript('''
                    CREATE TABLE calendar(date TEXT PRIMARY KEY);
                    CREATE TABLE securities(code TEXT PRIMARY KEY,board TEXT,list_date TEXT,delist_date TEXT);
                    CREATE TABLE names(code TEXT,start_date TEXT,name TEXT);
                    CREATE TABLE bars(code TEXT,date TEXT,open REAL,high REAL,low REAL,close REAL,volume INTEGER,
                                      amount REAL,adj_factor REAL,PRIMARY KEY(code,date));
                ''')
                db.executemany('INSERT INTO calendar VALUES(?)', [(d,) for d in sessions])
                for symbol in [code, missing, suspended]:
                    db.execute('INSERT INTO securities VALUES(?,?,?,NULL)', (symbol,'sh_main','2023-01-01'))
                    db.execute('INSERT INTO names VALUES(?,?,?)', (symbol,'2023-01-01','样本股'))
                    for d in sessions:
                        if symbol == missing and d == day.isoformat():
                            continue
                        volume = 0 if symbol == suspended and d == day.isoformat() else 4_000_000
                        db.execute('INSERT INTO bars VALUES(?,?,?,?,?,?,?,?,?)', (symbol,d,20,21,19,20,volume,volume*20,1))

            def scan(*flags, earnings_fixture=False):
                command = [sys.executable, str(scanner), str(dbpath), str(day), str(catalog), str(root), *flags]
                if earnings_fixture:
                    command[1:1] = ['-c', '''
import runpy
import sys
from datetime import datetime
from pathlib import Path
sys.argv = sys.argv[1:]
sys.path.insert(0, str(Path(sys.argv[0]).parent))
import fund_earnings
def archived_evidence(_statements, _filings, listing, cutoff, _start, _end):
    stock = '600000.SH'
    filing = '2026-07-01T08:30:00+08:00'
    details = {'sue': 3, 'quarterEps': 0.5, 'reportPeriod': '2026-03-31'}
    if cutoff >= datetime.fromisoformat(filing):
        details.update(announcementId='fixture-filing', publishedAt=filing,
                       firstKnownAt=filing, announcementRank=0.1)
    return {stock: details}, set(listing), True
fund_earnings.earnings_evidence = archived_evidence
runpy.run_path(sys.argv[0], run_name='__main__')
''']
                return json.loads(subprocess.check_output(command, text=True))

            boards = scan()
            self.assertEqual(set(boards), {'test_rule', 'volume', 'earnings'})
            self.assertEqual(boards['earnings']['picks'], [])
            next_day = root / 'trade_calendar.json'
            next_day.write_text(json.dumps(sessions + ['2026-07-01']))
            opening = ('--opening-session', '2026-07-01', '--as-of', '2026-07-01T08:30:00+08:00')
            partial = scan(*opening, earnings_fixture=True)['earnings']
            self.assertEqual(partial['coverage']['status'], 'missing')
            self.assertEqual(partial['coverage']['expected'], 3)
            self.assertEqual(partial['picks'], [])
            self.assertNotIn('可买入', partial['stocks'][0]['events'])
            board = boards['test_rule']
            self.assertEqual(board['coverage'], {'valid': 2, 'expected': 3, 'status': 'missing'})
            self.assertEqual(board['picks'], [])
            diagnosis = scan('--diagnose', 'test_rule', code)
            self.assertEqual(diagnosis['coverage'], board['coverage'])
            self.assertNotIn('可买入', diagnosis['stocks'][0]['events'])
            self.assertIn([True, 20, 15], diagnosis['stocks'][0]['conditionValues'])
            absent = scan('--diagnose', 'test_rule', missing+',999999.SH')
            self.assertEqual(absent['stocks'], [])
            self.assertEqual(absent['dataGaps'], [{'code':missing,'name':'样本股','reason':'missing-daily-bar'}])

            with sqlite3.connect(dbpath) as db:
                db.execute('INSERT INTO bars VALUES(?,?,?,?,?,?,?,?,?)', (missing,str(day),20,21,19,20,4_000_000,80_000_000,1))
            complete = scan(*opening, earnings_fixture=True)['earnings']
            self.assertEqual(complete['coverage']['status'], 'complete')
            self.assertEqual(complete['picks'], [code])
            next_day.unlink()
            repaired = scan()['test_rule']
            self.assertEqual(repaired['coverage'], {'valid': 3, 'expected': 3, 'status': 'complete'})
            self.assertEqual(repaired['picks'], [code,missing])
            pinned = root / 'replay-valuation.json'
            original = [{"code":code,"close":20,"adj_factor":1,"volume":4_000_000},
                        {"code":suspended,"close":20,"adj_factor":1,"volume":0}]
            pinned.write_text(json.dumps({str(day):original}))
            replayed = scan('--replay-valuation',str(pinned))['test_rule']
            self.assertEqual(replayed['coverage'], board['coverage'])
            self.assertEqual(replayed['stocks'], board['stocks'])
            self.assertEqual(scan()['test_rule']['picks'], [code,missing])
            original[0]["volume"] -= 1
            pinned.write_text(json.dumps({str(day):original}))
            changed = subprocess.run([sys.executable,str(scanner),str(dbpath),str(day),str(catalog),str(root),
                                      '--replay-valuation',str(pinned)],capture_output=True,text=True)
            self.assertNotEqual(changed.returncode,0)
            self.assertIn('原始收盘字段与日线不一致',changed.stderr)
            fscore_row={'source':'隔离财报样例','revision':'example','knownAt':f'{day}T15:30:00+08:00',
                        'book':100,'pbSectorPct':.2,'freshReport':True,
                        'positiveRoa':True,'positiveCfo':True,'roaImproved':True,'cfoExceedsProfit':True,
                        'leverageReduced':True,'liquidityImproved':True,'noEquityIssuance':True,
                        'marginImproved':True,'turnoverImproved':False}
            (root/f'{day}.json').write_text(json.dumps({
                '_meta':{'version':1,'sourceHash':'fixture','asOf':f'{day}T16:00:00+08:00'},
                'fscore':{'expected':2,'rows':{symbol:fscore_row for symbol in (code,missing)}},
            }))
            catalog.write_text(json.dumps([
                {'id':'fscore'},
                {'id':'fscore_fork_fund','executor':'fscore','nativeParameters':{'minimumScore':9}},
            ]))
            financial=scan()
            self.assertEqual(financial['fscore']['picks'],[code,missing])
            self.assertEqual(financial['fscore_fork_fund']['picks'],[])
            check=scan('--diagnose','fscore_fork_fund',code)
            self.assertIn([False,8,9],check['stocks'][0]['conditionValues'])
            def fundamental_composite(minimum, exits=False):
                trend=terms | ({"sell":[{"left":"close","op":"gt","right":10}]} if exits else {})
                return {"version":"v1","components":[
                    {"id":"quality","label":"财务评分","weight":60,"cadence":"financial","source":{
                        "executor":"fscore","version":"v1","parameters":{"minimumScore":minimum}}},
                    {"id":"trend","label":"价格","weight":40,"cadence":"daily","rule":trend},
                ],"buy":{"mode":"weighted","points":100,"matches":2},"sell":{"mode":"any"},"veto":[]}
            catalog.write_text(json.dumps([
                {"id":"combo_f8","cadence":"daily","composite":fundamental_composite(8)},
                {"id":"combo_f9","cadence":"daily","composite":fundamental_composite(9)},
                {"id":"combo_exit","cadence":"daily","composite":fundamental_composite(8,True)},
            ]))
            composite_finance=scan()
            self.assertEqual(composite_finance["combo_f8"]["picks"],[code,missing])
            self.assertEqual(composite_finance["combo_f9"]["picks"],[])
            self.assertEqual(set(composite_finance),{"combo_f8","combo_f9","combo_exit"})
            why=scan("--diagnose","combo_f9",code)
            self.assertIn([False,8,9],why["stocks"][0]["conditionValues"])
            dated=root/f"{day}.json"
            dated.unlink()
            no_finance=scan()
            self.assertEqual(no_finance["combo_f8"]["coverage"]["componentIssues"],["财务评分当日数据待核"])
            self.assertEqual(no_finance["combo_f8"]["picks"],[])
            self.assertIn("策略退出",next(row for row in no_finance["combo_exit"]["stocks"] if row["code"]==code)["events"])
            calendar_file=root/'trade_calendar.json'
            calendar_file.write_text(json.dumps(sessions+['2026-07-01']))
            filing_rule={"id":"disclosure","label":"公告","weight":60,"cadence":"financial","source":{
                "executor":"earnings","version":"v1","parameters":{"minimumSue":2,"maximumAnnouncementRank":.1}}}
            catalog.write_text(json.dumps([
                {'id':'test_rule','cadence':'daily','mechanical':terms},
                {'id':'earnings_combo','cadence':'daily','composite':fundamental_composite(8) |
                    {"components":[filing_rule,{"id":"trend","label":"收盘确认","weight":40,"cadence":"daily","rule":terms}]}},
            ]))
            self.assertEqual(scan(earnings_fixture=True)['earnings_combo']['picks'],[])
            before=scan('--opening-session','2026-07-01','--as-of','2026-07-01T08:29:59+08:00',earnings_fixture=True)
            self.assertEqual(before['earnings_combo']['picks'],[])
            after=scan('--opening-session','2026-07-01','--as-of','2026-07-01T08:30:00+08:00',earnings_fixture=True)
            self.assertEqual(set(after),{'earnings_combo'})
            self.assertEqual(after['earnings_combo']['picks'],[code])
            self.assertEqual(after['earnings_combo']['generated'],'2026-07-01T08:30:00+08:00')
            self.assertEqual(after['earnings_combo']['stocks'][0]['evidence']['announcementId'],'fixture-filing')
            calendar_file.unlink()
            combined={'version':'v2','components':[
                {'id':'first','label':'突破','weight':60,'cadence':'daily','rule':terms},
                {'id':'second','label':'确认','weight':40,'cadence':'daily','rule':terms},
            ],'buy':{'mode':'weighted','points':70,'matches':2},'sell':{'mode':'any'},'veto':['first']}
            catalog.write_text(json.dumps([
                {'id':'test_rule','cadence':'daily','mechanical':terms},
                {'id':'test_composite','cadence':'daily','composite':combined},
            ]))
            composite = scan()['test_composite']
            self.assertEqual(composite['version'],'test_composite-v2')
            self.assertEqual(composite['picks'],[code,missing])
            composite_diagnosis = scan('--diagnose','test_composite',code)
            self.assertIn('可买入',composite_diagnosis['stocks'][0]['events'])
            self.assertIn('突破 · close',[row['label'] for row in composite_diagnosis['criteria']])
            self.assertEqual(composite_diagnosis['stocks'][0]['evidence']['mechanicalMetrics']['composite_buy_points'],100)

            weekly=combined["components"][1] | {"cadence":"weekly","validSessions":4}
            calendar=sessions+[str(day+timedelta(days=1))]
            friday=reference_session(calendar,len(sessions)-1,"weekly",4)
            friday_day=calendar[friday]
            with sqlite3.connect(dbpath) as db:
                # The previous Friday qualifies only for the first symbol.
                db.execute("UPDATE bars SET open=10,high=11,low=9,close=10 WHERE code=? AND date>=? AND date<=?",
                           (missing,friday_day,friday_day))
            catalog.write_text(json.dumps([{"id":"test_retained","cadence":"daily","composite":combined |
                {"components":[combined["components"][0],weekly]}}]))
            retained=scan()["test_retained"]
            self.assertEqual(retained["picks"],[code])
            retained_detail=scan("--diagnose","test_retained",missing)
            self.assertEqual(retained_detail["stocks"][0]["evidence"]["mechanicalMetrics"]["composite_buy_points"],60)
            self.assertTrue(any(friday_day in rule["label"] for rule in retained_detail["criteria"]))

            wave={"id":"wave","label":"主升浪","weight":60,"cadence":"daily","source":{
                "executor":"zhushenglang","version":"v1","parameters":{"minimumEntryVolumeRatio":0,"minimumTrendScore":0}}}
            moving={"id":"volume","label":"量能","weight":40,"cadence":"daily","source":{
                "executor":"volume","version":"v1","parameters":{"volumeRatio":1,"closingRange":.5,"minimumGain":0}}}
            native=combined | {"components":[wave,moving],"buy":{"mode":"confirmation","primary":"wave","matches":1},"veto":["wave"]}
            catalog.write_text(json.dumps([{"id":"test_native","cadence":"daily","composite":native}]))
            wave_path=root/"wave.json"
            def wave_board(generated):
                return {"date":str(day),"version":"v1","generated":generated,
                        "coverage":{"expected":2,"valid":2,"status":"complete"},"stocks":[
                    {"code":code,"price":20,"events":["启动"]},
                    {"code":missing,"price":20,"events":["启动","主升浪移出"]},
                ]}
            wave_path.write_text(json.dumps(wave_board(str(day)+"T16:00:00+08:00")))
            sources=scan("--wave-board",str(wave_path))["test_native"]
            self.assertEqual(sources["picks"],[code])
            self.assertIn("策略退出",next(row for row in sources["stocks"] if row["code"]==missing)["events"])
            votes=next(row for row in sources["stocks"] if row["code"]==missing)["evidence"]["mechanicalMetrics"]
            self.assertEqual(votes["__exit_0"],1)
            self.assertIn("__exit_1",votes)
            missing_wave=scan()["test_native"]
            self.assertEqual(missing_wave["picks"],[])
            self.assertEqual(missing_wave["coverage"]["componentIssues"],["主升浪当日快照待核"])
            wave_path.write_text(json.dumps(wave_board(str(day+timedelta(days=1))+"T16:00:00+08:00")))
            self.assertEqual(scan("--wave-board",str(wave_path))["test_native"]["picks"],[])

            catalog.write_text(json.dumps([{"id":"test_rule","cadence":"daily","mechanical":terms}]))
            state = root/'status.json.gz'
            state.write_bytes(gzip.compress(json.dumps({
                'day': str(day), 'observedAt': f'{day}T15:40:00+08:00',
                'fields': ['date','code','adjustflag','tradestatus','isST','close','preclose'],
                'rows': [[str(day),'sh.600000','3','1','1','20','20'],
                         [str(day),'sh.600001','3','1','0','20','20'],
                         [str(day),'sh.600002','3','0','0','20','20']],
            }).encode()))
            with sqlite3.connect(dbpath) as db:
                init_schema(db)
                store_archive(db, read_archive(state))
            contradicted = scan()['test_rule']
            self.assertEqual(contradicted['coverage']['securityStatus']['conflicts'], 1)
            self.assertEqual(contradicted['coverage']['valid'], 2)
            self.assertEqual(contradicted['picks'], [])
            with sqlite3.connect(dbpath) as db:
                db.execute('UPDATE bars SET open=25 WHERE code=? AND date=?', (code,str(day)))
            self.assertEqual(scan()['test_rule']['picks'], [])
            with sqlite3.connect(dbpath) as db:
                db.execute('DELETE FROM names')
            names_missing = scan()['test_rule']
            self.assertEqual(names_missing['coverage']['valid'], 0)
            self.assertIn('ST', names_missing['coverage']['reason'])
            self.assertEqual(names_missing['picks'], [])
            self.assertEqual(names_missing['stocks'][0]['name'], names_missing['stocks'][0]['code'])

    def test_native_monthly_variants_use_full_market_for_entry_and_diagnosis(self):
        scanner=Path(__file__).with_name('fund-strategy-scan.py')
        month_end=date(2026,6,30)
        dates=[(month_end-timedelta(days=i)).isoformat() for i in range(380,-1,-1)
               if (month_end-timedelta(days=i)).weekday()<5]
        with TemporaryDirectory() as temp:
            directory=Path(temp)
            dbpath=directory/'daily.sqlite'
            catalog=directory/'catalog.json'
            (directory/'trade_calendar.json').write_text(json.dumps([*dates,'2026-07-01']))
            default_exit={'momentum':.3,'lowvol':.4}
            catalog.write_text(json.dumps([
                {'id': key} for key in default_exit
            ]+[
                {'id': key+suffix, 'executor':key,'nativeParameters':parameters}
                for key,limit in default_exit.items()
                for suffix,parameters in (
                    ('_fork_fund',{'entryPercentile':.2,'exitPercentile':limit}),
                    ('_exit_fund',{'entryPercentile':.1,'exitPercentile':.6}),
                )
            ]))
            with sqlite3.connect(dbpath) as db:
                init_schema(db)
                db.executemany('INSERT INTO calendar VALUES (?)',[(day,) for day in dates])
                for index in range(20):
                    code=f'600{index:03d}.SH'
                    db.execute('INSERT INTO securities(code,name,board,list_date,updated_at) VALUES (?,?,?,?,?)',
                               (code,'样本股','sh_main','2023-01-01','2023-01-01T00:00:00+08:00'))
                    db.execute('INSERT INTO names(code,start_date,name) VALUES (?,?,?)',(code,'2023-01-01','样本股'))
                    prices=[(day,20*exp((.001+index*.0001)*offset + index*.0001*sin(offset)))
                            for offset,day in enumerate(dates)]
                    db.executemany('INSERT INTO bars (code,date,open,high,low,close,volume,amount,adj_factor) VALUES (?,?,?,?,?,?,?,?,1)',
                                   [(code,day,price,price,price,price,10_000_000,price*10_000_000) for day,price in prices])
            command=[sys.executable,str(scanner),str(dbpath),str(month_end),str(catalog),str(directory)]
            boards=json.loads(subprocess.check_output(command,text=True))
            for key in ('momentum','lowvol'):
                with self.subTest(key=key):
                    variant=key+'_fork_fund'
                    self.assertEqual(boards[key]['coverage']['status'],'complete')
                    self.assertEqual(len(boards[key]['picks']),2)
                    self.assertEqual(len(boards[variant]['picks']),4)
                    exit_variant=boards[key+'_exit_fund']
                    self.assertEqual(exit_variant['picks'],boards[key]['picks'])
                    exits=lambda board:{row['code'] for row in board['stocks'] if '策略退出' in row['events']}
                    self.assertEqual(exits(boards[variant]),exits(boards[key]))
                    self.assertLess(len(exits(exit_variant)),len(exits(boards[key])))
                    code=next(code for code in boards[variant]['picks'] if code not in boards[key]['picks'])
                    diagnosis=json.loads(subprocess.check_output([*command,'--diagnose',variant,code],text=True))
                    self.assertIn('可买入',diagnosis['stocks'][0]['events'])
                    self.assertIn([True,.15,.2],diagnosis['stocks'][0]['conditionValues'])

            monthly=[{
                "id":executor,"label":executor,"weight":50,"cadence":"monthly","source":{
                    "executor":executor,"version":"v1","parameters":{"entryPercentile":.2,"exitPercentile":.6},
                }
            } for executor in ("momentum","lowvol")]
            catalog.write_text(json.dumps([{"id":"monthly_mix","cadence":"monthly","composite":{
                "version":"v1","components":monthly,"buy":{"mode":"any"},"sell":{"mode":"all"},"veto":[],
            }}]))
            sample=boards["momentum_fork_fund"]["picks"][2]
            diagnosis=json.loads(subprocess.check_output([*command,"--diagnose","monthly_mix",sample],text=True))
            self.assertIn([True,.15,.2],diagnosis["stocks"][0]["conditionValues"])

    def test_composite_preserves_exits_and_suppresses_conflict_unknown_and_early_buys(self):
        def rule(*, buy, sell, lag):
            return {'metrics':{'price':{'kind':'close','lag':lag}},
                    'observe':[{'left':'price','op':'gt','right':8}],
                    'buy':[{'left':'price','op':'gt','right':buy}],
                    'sell':[{'left':'price','op':'lt','right':sell}],
                    'rank':{'metric':'price','order':'descending'}}
        close=np.array([[12.,12.],[np.nan,12.],[6.,12.]])
        parts=[{'id':'fast','label':'快线','weight':60,'cadence':'daily','rule':rule(buy=10,sell=8,lag=0)},
               {'id':'slow','label':'慢线','weight':40,'cadence':'weekly','rule':rule(buy=10,sell=8,lag=1)}]
        spec={'components':parts,'buy':{'mode':'any'},'sell':{'mode':'all'},'veto':['slow']}
        def run(weekly):
            trace=Conditions()
            watch,buy,sell,score,_=calculate_composite(spec,'weekly',close,close,close,close,
                                                       weekly=weekly,monthly=False,conditions=trace)
            return watch.tolist(),buy.tolist(),sell.tolist(),score.tolist(),trace
        watch,buy,sell,score,trace=run(True)
        self.assertEqual(watch,[True,True,True])
        self.assertEqual(buy,[True,False,False])
        self.assertEqual(sell,[False,False,True])
        self.assertEqual(score,[100,60,60])
        self.assertIn((None,None,None),trace.row(1,float))
        self.assertEqual(run(False)[1:3],([False,False,False],[False,False,True]))

    def test_retention_uses_only_known_previous_period_boundaries(self):
        calendar=["2026-11-27","2026-11-30","2026-12-01","2026-12-04","2026-12-07","2026-12-08"]
        self.assertEqual(reference_session(calendar,4,"monthly",4),1)
        self.assertIsNone(reference_session(calendar,4,"monthly",3))
        self.assertEqual(reference_session(calendar,4,"weekly",2),3)
        self.assertIsNone(reference_session(calendar,5,"weekly",2))
        self.assertEqual(reference_session(calendar,5,"daily",1),5)

    def test_known_native_exit_survives_missing_optional_exit_input(self):
        prices=np.array([[12.], [13.]])
        yes=np.array([True,True])
        no=~yes
        trace=Conditions()
        def native(source):
            if source["executor"]=="first":
                return yes,yes,np.array([True,False]),yes,no,trace,{}
            return yes,yes,no,yes,yes,trace,{}
        parts=[{"id":key,"label":key,"weight":50,"cadence":"daily","source":{"executor":key}}
               for key in ("first","second")]
        spec={"components":parts,"buy":{"mode":"any"},"sell":{"mode":"any"},"veto":[]}
        _,buy,sell,_,_=calculate_composite(spec,"daily",prices,prices,prices,prices,
                                           weekly=False,monthly=False,conditions=Conditions(),native=native)
        self.assertEqual(sell.tolist(),[True,False])
        self.assertEqual(buy.tolist(),[False,False])

    def test_inputs_stop_at_signal_session_and_due_date_only_gates_buys(self):
        close = np.array([[8., 9., 10., 12.], [8., 9., 10., 9.], [8., np.nan, 10., 12.]])
        volume = np.array([[100., 100., 100., 300.], [100., 100., 100., 200.], [100., 0., 0., 300.]])
        rule = {
            "metrics": {
                "price": {"kind": "close"},
                "prior_range": {"kind": "prior_high", "sessions": 2},
                "prior_average": {"kind": "sma", "sessions": 2, "lag": 1},
                "rel_volume": {"kind": "volume_ratio", "sessions": 2},
            },
            "observe": [{"left": "price", "op": "gte", "right": "prior_average"}],
            "buy": [
                {"left": "price", "op": "gt", "right": "prior_range"},
                {"left": "rel_volume", "op": "gte", "right": 2},
            ],
            "sell": [{"left": "price", "op": "lt", "right": "prior_average"}],
            "rank": {"metric": "rel_volume", "order": "ascending"},
        }
        inputs = (rule, "weekly", close, close + 1, close - 1, volume)
        watch, buy, sell, rank, data = calculate(*inputs, weekly=True, monthly=False)
        self.assertEqual(watch.tolist(), [True, False, False])
        self.assertEqual(buy.tolist(), [True, False, False])
        self.assertEqual(sell.tolist(), [False, True, False])
        self.assertEqual(rank[:2].tolist(), [-3, -2])
        self.assertEqual(data["prior_range"].tolist()[:2], [11, 11])
        self.assertEqual(data["prior_average"].tolist()[:2], [9.5, 9.5])
        still_watch, no_buys, still_sell, *_ = calculate(*inputs, weekly=False, monthly=True)
        np.testing.assert_array_equal(still_watch, watch)
        np.testing.assert_array_equal(still_sell, sell)
        self.assertFalse(no_buys.any())

        diagnostics = Conditions()
        with_diagnostics = calculate(*inputs, weekly=True, monthly=False, conditions=diagnostics)
        np.testing.assert_array_equal(with_diagnostics[1], buy)
        entries = diagnostics.row(0, lambda value: float(value) if np.isfinite(value) else None)
        self.assertIn((True, 12, 11), entries)
        self.assertIn((False, 12, 9.5), entries)
        incomplete = diagnostics.row(2, lambda value: float(value) if np.isfinite(value) else None)
        self.assertIn((None, 12, None), incomplete)
        evidence = diagnostics.entry_evidence(0, lambda value: float(value) if np.isfinite(value) else None)
        self.assertIn({"stage": "买入", "label": "price 对照 prior_range", "operator": "gt",
                       "passed": True, "actual": 12, "threshold": 11}, evidence)
        self.assertNotIn("退出", [condition["stage"] for condition in evidence])
