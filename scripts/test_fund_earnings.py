import hashlib
import json
import unittest
from datetime import date, datetime
from pathlib import Path
from statistics import pstdev
from tempfile import TemporaryDirectory

from fund_conditions import Conditions
from fund_earnings import (CHINA, FILING_SOURCE, earnings_flags, parse_filing, quarter_ends,
                           read_filing_coverage, research_filing_summary, standardized_surprise)


class EarningsTest(unittest.TestCase):
    captured = datetime(2026, 10, 30, 19, tzinfo=CHINA)

    def report(self):
        return {
            "art_code": "AN202610301831245500", "title": "贵州茅台:贵州茅台2026年第三季度报告",
            "display_time": "2026-10-30 18:31:35:467", "eiTime": "2026-10-30 18:32:09:000",
            "notice_date": "2026-10-31 00:00:00",
            "codes": [{"stock_code":"600519","market_code":"1","ann_type":"A,SHA"}],
        }

    def test_uses_public_time_and_rejects_date_only_future_or_report_summary(self):
        row = self.report()
        ((code, period, evidence),) = parse_filing(row, self.captured)
        self.assertEqual((code, period), ("600519.SH", "2026-09-30"))
        self.assertEqual(evidence["publishedAt"], "2026-10-30T18:31:35.467+08:00")
        self.assertEqual(evidence["firstKnownAt"], "2026-10-30T18:32:09.000+08:00")
        for changes in ({"eiTime": None}, {"display_time":"2026-10-30 00:00:00:000"},
                        {"eiTime":"2026-10-30 20:00:00:000"}, {"title":row["title"]+"摘要"}):
            self.assertEqual(parse_filing(dict(row,**changes),self.captured),())
        ((_,_,correction),) = parse_filing(dict(row,title=row["title"]+"（更正后）"),self.captured)
        self.assertTrue(correction["revision"])

    def test_restated_statements_certify_each_explicit_period_as_a_correction(self):
        original = self.report()
        restated = dict(original, title="贵州茅台:更正后的2024年度、2025年一季度、2025年半年度财务报表及附注")
        result = parse_filing(restated,self.captured)
        self.assertEqual([period for _,period,_ in result], ["2024-12-31","2025-03-31","2025-06-30"])
        self.assertTrue(all(row["revision"] for _,_,row in result))
        self.assertEqual(parse_filing(dict(restated,title="贵州茅台:更正后的部分历史财务报表及附注"),self.captured),())

    def test_uses_eight_leading_year_on_year_quarter_changes(self):
        values = [float(x) for x in (16,8,3,7,3,5,6,0,5,4,5,1,8)]
        self.assertAlmostEqual(standardized_surprise(values),13/pstdev([3,-3,7,-2,1,1,-1,-3]))
        self.assertIsNone(standardized_surprise(values[1:]))
        self.assertIsNone(standardized_surprise([2]*13))
        self.assertEqual(quarter_ends(date(2026,9,30),4),["2026-06-30","2026-03-31","2025-12-31","2025-09-30"])

    def test_buy_requires_proven_cohort_and_positive_earnings(self):
        self.assertEqual(earnings_flags(dict(sue=2.1,quarterEps=.5)),(True,False,False))
        self.assertEqual(earnings_flags(dict(sue=2,quarterEps=.5,announcementRank=.1)),(True,True,False))
        self.assertEqual(earnings_flags(dict(sue=2,quarterEps=-.5,announcementRank=.1)),(True,False,False))
        self.assertEqual(earnings_flags(dict(sue=-1,quarterEps=-.5,correctionPeriod="2026-09-30")),(False,False,True))

    def test_old_filing_and_unknown_new_filing_rank_have_distinct_evidence(self):
        for fresh, expected in ((False,False),(True,None)):
            with self.subTest(fresh=fresh):
                trace = Conditions()
                self.assertEqual(earnings_flags(dict(sue=3,quarterEps=.5,newFiling=fresh),trace),(True,False,False))
                checks = {check['label']:check for check in trace.entry_evidence(0,float)}
                self.assertIs(checks['本次窗口出现可核验的原始财报']['passed'],fresh)
                self.assertIs(checks['已核验新公告的当批排名分位']['passed'],expected)

    def test_captures_cannot_be_backdated_or_corrupted(self):
        with TemporaryDirectory() as temp:
            directory = Path(temp)/"capture"
            directory.mkdir()
            raw = json.dumps({"data":{"total_hits":1,"list":[self.report()]}}).encode()
            page = directory/"page-001.json"
            page.write_bytes(raw)
            receipt = dict(version=1,begin="2026-10-29",end="2026-10-31",rows=1,
                           capturedAt=self.captured.isoformat(),pages=[{"file":page.name,"sha256":hashlib.sha256(raw).hexdigest()}])
            (directory/"manifest.json").write_text(json.dumps(receipt))
            start = datetime(2026,10,29,tzinfo=CHINA)
            self.assertEqual(read_filing_coverage(Path(temp),start,self.captured.replace(hour=18),"2026-10-31"),({},False))
            evidence, covered = read_filing_coverage(Path(temp),start,self.captured,"2026-10-31")
            self.assertTrue(covered)
            self.assertIn(("600519.SH","2026-09-30",self.report()["art_code"]),evidence)
            page.write_bytes(raw+b" ")
            with self.assertRaisesRegex(ValueError,"校验失败"):
                read_filing_coverage(Path(temp),start,self.captured,"2026-10-31")

    def test_later_full_archive_only_produces_research_evidence(self):
        open_day = datetime(2026,10,29,23,59,59,tzinfo=CHINA)
        cutoff = datetime(2026,10,30,23,59,59,tzinfo=CHINA)
        retrieved = datetime(2026,10,31,7,tzinfo=CHINA)
        with TemporaryDirectory() as temp:
            directory = Path(temp)/"capture"
            directory.mkdir()
            raw = json.dumps({"data":{"total_hits":1,"list":[self.report()]}}).encode()
            page = directory/"page-001.json"
            page.write_bytes(raw)
            receipt = dict(version=1,source=FILING_SOURCE,feed="all",begin="2026-10-29",end="2026-10-31",rows=1,
                           capturedAt=retrieved.isoformat(),pages=[{"file":page.name,"sha256":hashlib.sha256(raw).hexdigest()}])
            manifest = directory/"manifest.json"
            manifest.write_text(json.dumps(receipt))
            self.assertEqual(read_filing_coverage(Path(temp),open_day,cutoff,"2026-10-31"),({},False))
            self.assertEqual(research_filing_summary(Path(temp),open_day,cutoff,cutoff),{})
            evidence = research_filing_summary(Path(temp),open_day,cutoff,retrieved)
            self.assertEqual(evidence["firstFilingIds"],[self.report()["art_code"]])
            self.assertEqual(evidence["observedAt"],retrieved.isoformat())
            page.write_bytes(raw+b" ")
            with self.assertRaisesRegex(ValueError,"校验失败"):
                research_filing_summary(Path(temp),open_day,cutoff,retrieved)
