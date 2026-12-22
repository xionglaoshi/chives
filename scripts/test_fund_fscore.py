import unittest

from fund_fscore import fscore_flags, parent_equity_proceeds


class FScoreEvidenceTest(unittest.TestCase):
    def test_parent_issuance_excludes_minorities_and_debt(self):
        self.assertEqual(parent_equity_proceeds({"ACCEPT_INVEST_CASH":3712668690,
                                                "SUBSIDIARY_ACCEPT_INVEST":2715038690}),997630000)
        self.assertEqual(parent_equity_proceeds({"ACCEPT_INVEST_CASH":12,"SUBSIDIARY_ACCEPT_INVEST":12}),0)
        self.assertEqual(parent_equity_proceeds({"TOTAL_FINANCE_INFLOW":15,"RECEIVE_LOAN_CASH":10,"ISSUE_BOND":5}),0)
        self.assertEqual(parent_equity_proceeds({"OTHER_FIELDS_PRESENT":True,"NETCASH_FINANCE":-10,
                                                "TOTAL_FINANCE_OUTFLOW":10}),0)
        self.assertIsNone(parent_equity_proceeds({"TOTAL_FINANCE_INFLOW":15,"ISSUE_BOND":5}))
        self.assertIsNone(parent_equity_proceeds({"ACCEPT_INVEST_CASH":4,"SUBSIDIARY_ACCEPT_INVEST":5}))
        self.assertIsNone(parent_equity_proceeds({}))

    def test_signals_require_full_score_for_a_low_pb_stock(self):
        row={"fscore":8,"netAssets":60,"pbSectorPct":.3,"freshReport":True}
        self.assertEqual(fscore_flags(row),(True,True,False))
        self.assertEqual(fscore_flags(row | {"freshReport":False}),(True,False,False))
        self.assertEqual(fscore_flags(row | {"fscore":None}),(False,False,False))
        self.assertEqual(fscore_flags(row | {"fscore":5}),(False,False,True))
        self.assertEqual(fscore_flags(row | {"pbSectorPct":.301}),(False,False,False))
        self.assertEqual(fscore_flags(row | {"fscore":None,"netAssets":0}),(False,False,True))
