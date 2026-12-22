import gzip
import hashlib
import json
import unittest
from datetime import date, datetime
from pathlib import Path
from tempfile import TemporaryDirectory

from fund_statements import VALUATION_SOURCE, research_dated_valuation, statement_input_status, valuation_evidence
from fund_value import dual_percentiles, rolling_profit, value_flags, value_periods


class ValueTest(unittest.TestCase):
    code = "600519.SH"
    core = dict(valueProfitableYears=3,valueBook=42,valueAnnualFlow=11,valueAnnualProfit=9,valueProfitChange=-.2)
    as_of = datetime.fromisoformat("2026-12-09T18:00:00+08:00")

    def test_profit_uses_ttm_ending_on_each_comparable_quarter(self):
        values = {"2026-09-30":7,"2025-09-30":5,"2025-12-31":9,"2024-09-30":4,"2024-12-31":8}
        tables={p:({self.code:{"PARENT_NETPROFIT":value}},None) for p,value in values.items()}
        self.assertEqual(rolling_profit(tables,"2026-09-30",self.code),11)
        self.assertEqual(rolling_profit(tables,"2025-09-30",self.code),9)
        self.assertEqual(rolling_profit(tables,"2025-12-31",self.code),9)
        _,_, needed=value_periods(date(2026,12,9))
        self.assertTrue(values.keys()<=set(needed))

    def test_separates_observation_monthly_confirmation_and_financial_exits(self):
        price={"pePct":.06,"pbPct":.1}
        self.assertEqual(value_flags(self.core,price,True,True),(True,True,False,True,False,False))
        self.assertEqual(value_flags(self.core,price,False,True),(True,False,False,True,False,False))
        self.assertEqual(value_flags(self.core,price,True,False),(True,False,False,False,False,False))
        self.assertFalse(value_flags(self.core,{"pePct":.01,"pbPct":.21},True,True)[0])
        self.assertFalse(value_flags(self.core,{"pePct":.01},True,True)[0])
        self.assertFalse(value_flags({**self.core,"valueProfitChange":-.201},price,True,True)[1])
        self.assertTrue(value_flags({**self.core,"valueProfitChange":-.401},{},False,False)[2])
        self.assertTrue(value_flags({**self.core,"valueBook":-1},{},False,False)[2])
        self.assertTrue(value_flags({**self.core,"valueAnnualProfit":-1},{},False,False)[2])
        self.assertFalse(value_flags(self.core,{"pePct":.8,"pbPct":.499},True,True)[2])
        self.assertTrue(value_flags(self.core,{"pePct":.8,"pbPct":.5},True,True)[2])
        self.assertFalse(value_flags(self.core,{"pePct":.8,"pbPct":.5},False,True)[2])

    def receipt(self, root, date, rows, captured="2026-12-09T16:00:00+08:00"):
        target=root/"dual-history"/date/self.code
        target.mkdir(parents=True,exist_ok=True)
        raw=json.dumps({"result":{"data":[{"SECUCODE":self.code,"TRADE_DATE":day,
                          "PE_TTM":pe,"PB_MRQ":pb} for day,pe,pb in rows]}}).encode()
        page=target/"page-01.json"
        page.write_bytes(raw)
        receipt=dict(kind="dual-history",symbol=self.code,period=date,fromDate="2021"+date[4:],
            capturedAt=captured,rows=len(rows),pages=[{"file":page.name,"sha256":hashlib.sha256(raw).hexdigest()}])
        (target/"manifest.json").write_text(json.dumps(receipt))

    def test_dual_estimates_rank_independently_and_cross_check_the_last_value(self):
        with TemporaryDirectory() as folder:
            root=Path(folder)
            dates=["2026-12-07","2026-12-08"]
            self.receipt(root,"2026-12-09",[(dates[0],5,4),(dates[1],10,5),("2026-12-09",5,6)])
            result=dual_percentiles(root,self.code,self.as_of,dates,{"peTtm":5,"pb":6},{})
            self.assertEqual((result["pePct"],result["pbPct"]),(.5,1))
            self.assertEqual(dual_percentiles(root,self.code,self.as_of,dates,{"peTtm":5,"pb":5},{}),{})
            historical=datetime.fromisoformat("2026-12-09T15:55:00+08:00")
            self.assertEqual(dual_percentiles(root,self.code,historical,dates,{"peTtm":5,"pb":6},{}),{})

    def test_rolling_cache_requires_each_session_after_the_archived_date(self):
        with TemporaryDirectory() as folder:
            root=Path(folder)
            dates=["2026-12-04","2026-12-07","2026-12-08"]
            self.receipt(root,"2026-12-07",[(dates[0],4,1),(dates[1],5,2)],"2026-12-07T16:00:00+08:00")
            observed={"peTtm":5,"pb":2}
            self.assertEqual(dual_percentiles(root,self.code,self.as_of,dates,observed,{}),{})
            actual=dual_percentiles(root,self.code,self.as_of,dates,observed,{dates[2]:(9,4)})
            self.assertEqual((actual["pePct"],actual["pbPct"]),(2/3,2/3))
            self.assertEqual(actual["valuationVerifiedDays"],3)

    def test_later_valuation_matches_dated_close_and_market_cap_only_for_research(self):
        period = "2026-12-08"
        cutoff = datetime.fromisoformat(period+"T23:59:59+08:00")
        sample = dict(SECUCODE=self.code,TRADE_DATE=period,CLOSE_PRICE=10,TOTAL_SHARES=100,
                      TOTAL_MARKET_CAP=1000,PE_TTM=5,PB_MRQ=1)
        other, inconsistent, conflict = "000333.SZ", "600036.SH", "600000.SH"
        rows = [sample,dict(sample,SECUCODE=other,CLOSE_PRICE=11,TOTAL_MARKET_CAP=1100),
                dict(sample,SECUCODE=inconsistent,TOTAL_MARKET_CAP=1100),
                dict(sample,SECUCODE=conflict),dict(sample,SECUCODE=conflict,PE_TTM=6)]
        prices = {code:10 for code in (self.code,other,inconsistent,conflict)}
        with TemporaryDirectory() as folder:
            root = Path(folder)
            directory = root/period/"valuation"
            directory.mkdir(parents=True)
            raw = json.dumps({"result":{"data":rows}}).encode()
            page = directory/"page-01.json"
            page.write_bytes(raw)
            receipt = dict(kind="valuation",period=period,source=VALUATION_SOURCE,capturedAt=self.as_of.isoformat(),
                           rows=len(rows),pages=[{"file":page.name,"sha256":hashlib.sha256(raw).hexdigest()}])
            statement = directory/"manifest.json"
            statement.write_text(json.dumps(receipt))
            later = statement_input_status(root,period,"valuation",cutoff)
            self.assertEqual((later["status"],later["rowsAtCutoff"]),("captured_later",0))
            self.assertEqual(later["firstCaptureAfterCutoff"],self.as_of.isoformat())
            missing = statement_input_status(root/"formal",period,"valuation",cutoff,research_root=root)
            self.assertEqual((missing["status"],missing["rowsAtCutoff"]),("missing",0))
            self.assertEqual(missing["firstResearchCaptureAfterCutoff"],self.as_of.isoformat())
            available = statement_input_status(root,period,"valuation",self.as_of)
            self.assertEqual((available["status"],available["rowsAtCutoff"]),("available",3))
            expired = statement_input_status(root,period,"valuation",self.as_of.replace(day=17))
            self.assertEqual((expired["status"],expired["rowsAtCutoff"]),("expired",0))
            self.assertEqual(valuation_evidence(root,period,prices,cutoff),{})
            self.assertEqual(research_dated_valuation(root,period,prices,cutoff,cutoff),{})
            result = research_dated_valuation(root,period,prices,cutoff,self.as_of,symbols=prices.keys())
            self.assertEqual((result["matched"],result["expected"]),(1,4))
            self.assertEqual(result["observedAt"],self.as_of.isoformat())
            self.assertNotIn("crossSource",result)
            self.assertEqual([row["code"] for row in result["requested"]],[self.code])
            reference = root/"bao-stock"/(period+".json.gz")
            reference.parent.mkdir()
            raw_reference = {
                "day":period,"observedAt":self.as_of.isoformat(),
                "fields":["date","code","adjustflag","tradestatus","isST","close","preclose","peTTM","pbMRQ"],
                "rows":[[period,"sh.600519","3","1","0","10","10","5.000000","1.100000"]],
            }
            reference.write_bytes(gzip.compress(json.dumps(raw_reference).encode()))
            result = research_dated_valuation(root,period,prices,cutoff,self.as_of)
            self.assertEqual(result["crossSource"]["peTtm"],{"compared":1,"agreedAtRounding":1,"disagreeingCodes":[]})
            self.assertEqual(result["crossSource"]["pb"],{"compared":1,"agreedAtRounding":0,"disagreeingCodes":[self.code]})

            directory = root/"capital-changes"
            directory.mkdir()
            notice = directory/"change.pdf"
            notice.write_bytes(b"issuer notice fixture")
            proof = dict(version=1,observedAt=self.as_of.isoformat(),changes=[dict(
                code=self.code,referenceShares=110,effectiveShares=100,effectiveDate=period,
                publishedAt="2026-12-09T15:30:00+08:00",publicationSource="exchange archive",
                documents=[{"file":notice.name,"sha256":hashlib.sha256(notice.read_bytes()).hexdigest()}])])
            (directory/(period+".json")).write_text(json.dumps(proof))
            result = research_dated_valuation(root,period,prices,cutoff,self.as_of)
            self.assertFalse(result["capitalChanges"]["records"][0]["explained"])
            raw_reference["rows"][0][-2] = "5.500000"
            reference.write_bytes(gzip.compress(json.dumps(raw_reference).encode()))
            result = research_dated_valuation(root,period,prices,cutoff,self.as_of)
            evidence = result["capitalChanges"]["records"][0]
            self.assertTrue(evidence["explained"])
            self.assertFalse(evidence["releasedByCutoff"])
            restatements=root/"financial-restatements"/period
            restatements.mkdir(parents=True)
            report=restatements/"report.pdf"
            report.write_bytes(b"issuer financial report fixture")
            original=dict(lastAnnualProfit="200",currentYtdProfit="140",priorYearYtdProfit="140",parentEquity="800")
            revised=dict(original,parentEquity="1000")
            restatement=dict(version=1,tradeDate=period,observedAt=self.as_of.isoformat(),changes=[dict(code=self.code,
                before=original,after=revised,publishedAt="2026-12-09T15:30:00+08:00",publicationSource="exchange archive",
                documents=[dict(file=report.name,sha256=hashlib.sha256(report.read_bytes()).hexdigest())])])
            manifest=restatements/"manifest.json"
            manifest.write_text(json.dumps(restatement))
            raw_reference["rows"][0][-2:]=["5.000000","1.250000"]
            reference.write_bytes(gzip.compress(json.dumps(raw_reference).encode()))
            result=research_dated_valuation(root,period,prices,cutoff,self.as_of)
            proof=result["financialRestatements"]["records"][0]
            self.assertTrue(proof["explained"])
            self.assertFalse(proof["releasedByCutoff"])
            self.assertEqual(proof["ratioChecks"]["pb"]["before"],"1.25")
            self.assertEqual(valuation_evidence(root,period,prices,cutoff),{})
            report.write_bytes(b"changed financial report")
            with self.assertRaisesRegex(ValueError,"财报重述摘要校验失败"):
                research_dated_valuation(root,period,prices,cutoff,self.as_of)
            manifest.unlink()
            notice.write_bytes(b"altered notice fixture")
            with self.assertRaisesRegex(ValueError,"股本公告摘要校验失败"):
                research_dated_valuation(root,period,prices,cutoff,self.as_of)
            page.write_bytes(raw+b" ")
            with self.assertRaisesRegex(ValueError,"校验失败"):
                research_dated_valuation(root,period,prices,cutoff,self.as_of)
