import hashlib
import json
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from fund_conditions import Conditions
from fund_quality import pe_percentile, quality_flags, rolling_roe


class QualitySignalTest(unittest.TestCase):
    def test_rolling_roe_uses_same_period_attributable_equity(self):
        code = "600519.SH"
        income = {date: ({code: {"PARENTNETPROFIT": profit}}, None) for date,profit in
                  [("2026-09-30",45),("2025-09-30",35),("2025-12-31",55)]}
        balances = {date: ({code: {"TOTAL_PARENT_EQUITY": equity}}, None) for date,equity in
                    [("2026-09-30",200),("2025-09-30",180)]}
        self.assertAlmostEqual(rolling_roe(income,balances,"2026-09-30",code),65/190)
        balances["2025-09-30"] = ({code:{"TOTAL_PARENT_EQUITY":0}},None)
        self.assertIsNone(rolling_roe(income,balances,"2026-09-30",code))

    def test_financial_and_valuation_criteria_both_apply(self):
        row = {"profitableYears":5,"roeMean":.15,"roeMin":.10,"cashConversion":1,"debtPct":.69,
               "rollingRoe":.11,"previousRollingRoe":.09,"latestAnnualProfit":1}
        self.assertEqual(quality_flags(row,True,.40),(True,True,True,False))
        self.assertEqual(quality_flags(row,False,.40),(True,True,False,False))
        self.assertFalse(quality_flags(row,True,None)[2])
        self.assertFalse(quality_flags(row | {"debtPct":.70},True,.40)[2])
        self.assertTrue(quality_flags(row | {"rollingRoe":.09},True,.40)[3])

    def test_diagnosis_distinguishes_unmet_threshold_missing_input_and_schedule(self):
        row = {"profitableYears":5,"roeMean":.3,"roeMin":.12,"cashConversion":.9,"debtPct":.5,
               "rollingRoe":.2,"previousRollingRoe":.2,"latestAnnualProfit":1}
        trace=Conditions()
        self.assertEqual(quality_flags(row,False,None,trace=trace),(True,False,False,False))
        number=lambda value: None if value != value else value
        values={r["label"]:v for r,v in zip(trace.criteria,trace.row(0,number))}
        self.assertEqual(values["五年经营现金流与归母利润比值"],(False,.9,1))
        self.assertEqual(values["自身 PE-TTM 历史分位"],(None,None,.4))
        self.assertEqual(values["日历确认月末调仓"],(False,None,None))

    def test_pe_percentile_uses_only_own_observed_active_sessions(self):
        code = "600519.SH"
        sessions = ["2021-12-09","2025-12-08","2025-12-09"]
        captured = "2026-12-09T16:00:00+08:00"
        data = [{"SECUCODE":code,"TRADE_DATE":session,"PE_TTM":pe} for session,pe in
                zip(sessions + ["2026-12-09"],[8,20,10,10])]
        data.append({"SECUCODE":code,"TRADE_DATE":"2025-12-10","PE_TTM":1})
        raw = json.dumps({"result":{"data":data}}).encode()
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            directory = root/"pe-history"/"2026-12-09"/code
            directory.mkdir(parents=True)
            (directory/"page-01.json").write_bytes(raw)
            (directory/"manifest.json").write_text(json.dumps({"kind":"pe-history","period":"2026-12-09",
               "symbol":code,"fromDate":"2021-12-09","capturedAt":captured,"rows":len(data),
               "pages":[{"file":"page-01.json","sha256":hashlib.sha256(raw).hexdigest()}]}))
            self.assertEqual(pe_percentile(root,code,datetime.fromisoformat("2026-12-09T15:00:00+08:00"),sessions,10),{})
            stance = datetime.fromisoformat(captured)
            self.assertEqual(pe_percentile(root,code,stance,sessions,10)["pePct"],2/3)
            self.assertEqual(pe_percentile(root,code,stance,sessions,11),{})
