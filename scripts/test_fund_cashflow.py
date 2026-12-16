import unittest

from fund_cashflow import cashflow_flags, rolling_cash


class CashflowSignalTest(unittest.TestCase):
    def test_rolling_uses_last_annual_and_same_prior_year_period(self):
        def snapshot(cfo, capex, notice):
            return ({"600519.SH": {"NETCASH_OPERATE": cfo, "CONSTRUCT_LONG_ASSET": capex,
                                    "NOTICE_DATE": notice}}, "2026-11-02T17:00:00+08:00")

        tables = {"2026-09-30": snapshot(84, 1.5, "2026-10-31"),
                  "2025-09-30": snapshot(38, 2.3, "2025-10-30"),
                  "2025-12-31": snapshot(62, 3.1, "2026-04-17")}
        cfo, capex, _, notice = rolling_cash(tables, "2026-09-30", "600519.SH")
        self.assertEqual(cfo, 108)
        self.assertAlmostEqual(capex, 2.3)
        self.assertEqual(notice, "2026-10-31")
        tables["2025-09-30"] = ({}, None)
        self.assertIsNone(rolling_cash(tables, "2026-09-30", "600519.SH"))

    def test_buy_requires_an_event_and_all_qualification_checks(self):
        metrics = {"fcfYield": .07, "positiveYears": 3, "freshReport": False,
                   "sectorPct": .2, "conversion": 1.01, "fcfTtm": 8, "previousFcfTtm": 5}
        self.assertEqual(cashflow_flags(metrics, False, None), (True, False, False))
        self.assertEqual(cashflow_flags(metrics, True, None), (True, True, False))
        self.assertEqual(cashflow_flags(metrics | {"freshReport": True}, False, None), (True, True, False))
        for fail in ({"fcfYield": .069}, {"positiveYears": 2}, {"sectorPct": .21}, {"conversion": 1}):
            with self.subTest(fail=fail):
                self.assertFalse(cashflow_flags(metrics | fail, True, None)[1])

    def test_exits_require_two_proven_observations(self):
        metrics = {"fcfYield": .02, "freshReport": False, "fcfTtm": 2, "previousFcfTtm": None}
        self.assertFalse(cashflow_flags(metrics, True, None)[2])
        self.assertFalse(cashflow_flags(metrics, True, .03)[2])
        self.assertTrue(cashflow_flags(metrics, True, .029)[2])
        losses = metrics | {"fcfYield": -.01, "fcfTtm": -2}
        self.assertFalse(cashflow_flags(losses, False, None)[2])
        self.assertTrue(cashflow_flags(losses | {"previousFcfTtm": -1}, False, None)[2])
