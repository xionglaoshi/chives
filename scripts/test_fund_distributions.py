import unittest

from fund_distributions import dividend_flags


class DividendSignalTest(unittest.TestCase):
    def setUp(self):
        self.stock = {"dividendYears": 5, "cashYield": .05, "cashFlowCoverage": 1,
                      "latestAnnualProfit": 1, "cancelledAt": None}

    def test_only_qualified_month_end_candidates_can_buy(self):
        self.assertEqual(dividend_flags(self.stock, True, None), (True, True, False))
        self.assertEqual(dividend_flags(self.stock, False, None), (True, False, False))
        for missing in ({"cashFlowCoverage": .99}, {"cashFlowCoverage": None},
                        {"latestAnnualProfit": None}, {"cashYield": .049}):
            with self.subTest(missing=missing):
                self.assertEqual(dividend_flags(self.stock | missing, True, None), (True, False, False))

    def test_exit_requires_positive_evidence(self):
        low_yield = self.stock | {"cashYield": .024}
        self.assertEqual(dividend_flags(low_yield, True, None), (False, False, False))
        self.assertEqual(dividend_flags(low_yield, True, .025), (False, False, False))
        self.assertEqual(dividend_flags(low_yield, True, .024), (False, False, True))
        self.assertEqual(dividend_flags(low_yield, False, .024), (False, False, False))
        for change in ({"annualDividendCut": .301}, {"latestAnnualProfit": -1},
                       {"cancelledAt": "2026-11-05"}):
            with self.subTest(change=change):
                self.assertTrue(dividend_flags(self.stock | change, False, None)[2])
