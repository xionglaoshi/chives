import runpy
from pathlib import Path
import unittest
import numpy as np

study = runpy.run_path(str(Path(__file__).with_name("fund-research-history.py")))
from fund_history import blocked, book, fee, lot


class Research(unittest.TestCase):
    def sample(self):
        days = ["2025-12-31", "2026-01-02", "2026-01-05", "2026-01-06"]
        ok = np.ones((4, 1), bool)
        a = {
            k: np.full((4, 1), v, float)
            for k, v in dict(open=10, prev=10, close=10, factor=1, liquid=1e8).items()
        }
        return (
            days,
            ["600000.SH"],
            ok.astype(int),
            ok,
            a,
            {"ma": np.array([[0], [1], [0], [0]])},
            {("ma", 0): [(-1.6, 0, 0, 0)]},
            ok,
            {},
        )

    def test_accounting(self):
        x = self.sample()
        ledger = []
        r = book(x, "ma", ledger=ledger)
        self.assertEqual(ledger[0][0], x[0][1])
        self.assertEqual(ledger[1][0], x[0][2])
        self.assertEqual(ledger[0][5], 9900)
        self.assertAlmostEqual(
            r["gain"], -(fee(99000, False) + fee(99000, True) + 99) / 1e6
        )
        self.assertEqual(r["years"]["2025"]["gain"], 0)
        self.assertLess(book(x, "ma", stress=True)["gain"], r["gain"])
        self.assertEqual(book(x, "ma", "strict")["entries"], 0)

    def test_bad_open(self):
        x = self.sample()
        x[4]["open"][1] = 11
        self.assertEqual(book(x, "ma")["limitBuy"], 1)
        x[4]["open"][1] = np.nan
        self.assertEqual(book(x, "ma")["entries"], 0)
        x[4]["open"][1] = 10
        x[4]["open"][2] = 9
        r = book(x, "ma")
        self.assertEqual((r["limitSell"], r["exits"]), (1, 1))
        x[4]["open"][2] = np.nan
        self.assertEqual(book(x, "ma")["missingOpen"], 1)

    def test_risk_and_corporate_action(self):
        x = self.sample()
        x[2][1] = 0
        self.assertEqual(book(x, "ma")["entries"], 0)
        x[2][1] = 1
        original = book(x, "ma")
        x[4]["factor"][2] = 2
        x[4]["open"][2] = 5
        x[4]["prev"][2] = 5
        self.assertEqual(original, book(x, "ma"))
        x[3][2] = False
        self.assertEqual(book(x, "ma")["delisted"], 1)

    def test_lots_and_limit(self):
        self.assertEqual(lot("688001.SH", 1990, 10, 1e6), 0)
        self.assertEqual(lot("688001.SH", 2020, 10, 1e6), 201)
        self.assertEqual(lot("000001.SZ", 11000, 10, 1500), 100)
        self.assertTrue(blocked("300001.SZ", "2019-01-02", False, 11, 10, False))
        self.assertFalse(blocked("300001.SZ", "2025-01-02", False, 11, 10, False))

    def test_missing_is_not_cash(self):
        pairs = study["pairs"]
        self.assertIsNone(pairs([(None, False)]))
        self.assertIsNone(pairs([(None, True), (0.2, False)]))
        self.assertEqual(pairs([(0.2, False)]), (0.2, 0))
        self.assertEqual(study["study"](self.sample())["study"]["ma"], {})

    def test_exit_takes_precedence(self):
        x = self.sample()
        x[5]["ma"][0] = True
        self.assertEqual(book(x, "ma")["entries"], 0)

    def test_no_backfill_with_future_cash(self):
        x = self.sample()
        x[4]["liquid"][0] = 5e7
        ledger = []
        book(x, "ma", ledger=ledger)
        self.assertLessEqual(-ledger[0][4], 50000)
        self.assertEqual(book(x, "ma", "liquid")["entries"], 0)

    def test_missing_exit_carries_mark(self):
        x = self.sample()
        x[4]["open"][2:] = np.nan
        x[4]["close"][2:] = np.nan
        r = book(x, "ma")
        self.assertEqual((r["missingOpen"], r["carriedMarks"], r["open"]), (2, 2, 1))

    def test_verified_history(self):
        from fund_history import verify_flag

        row = (10, 11, 123456, True, 2, 10)
        self.assertEqual(verify_flag(row, 10, 11, 123500, 0), 2)
        self.assertEqual(verify_flag(row, 10, 11, 123500, 1), 4)
        self.assertEqual(verify_flag(row, 10, 11, 123400, 0), 4)
        self.assertEqual(verify_flag(row, 10, 11, 123457, 0), 4)
        self.assertEqual(verify_flag(row, 9, 11, 123456, 0), 4)
        self.assertEqual(verify_flag(row, 10, 11, 123456, 3), 3)
        self.assertEqual(
            verify_flag((10, 11, 123456, False, 1, 10), 10, 11, 123456, 0), 4
        )

    def test_observed_execution(self):
        x = self.sample()

        def quote(i, j, sell, n, price):
            if sell and i == 2:
                return None, "insufficient"
            return (10.5 if sell else price), "observed"

        r = book(x, "ma", execution=quote)
        self.assertEqual((r["exits"], r["insufficient"], r["observed"]), (1, 1, 2))
        self.assertGreater(r["gain"], 0)

    def test_panel_alignment_and_conflict(self):
        from fund_history import risk_panel, merge_panel
        import tempfile, hashlib

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            file = root / "daily-risk.npz"
            np.savez(file, days=["2020-01-02"], codes=["600001.SH"],
                     risk=[[1]], refOpen=[[10.0]], refClose=[[11.0]])
            (root / "daily-risk.sha256").write_text(hashlib.sha256(file.read_bytes()).hexdigest())
            panel = risk_panel(root, ["2020-01-02", "2020-01-03"], ["600001.SH"])
            def aligned(price, prior):
                return merge_panel(panel["600001.SH"], np.arange(2),
                                   np.array([price, 10]), np.array([11, 11]),
                                   np.array([prior, 0])).tolist()
            self.assertEqual(aligned(10, 0), [1, 0])
            self.assertEqual(aligned(10, 2), [4, 0])
            self.assertEqual(aligned(9, 0), [4, 0])
            file.write_bytes(b"bad")
            with self.assertRaises(ValueError):
                risk_panel(root, [], [])

    def test_research_filters(self):
        from fund_candidates import filters, candidate
        close = np.ones((24, 2)) * 10
        a = dict(close=close, ma20=close.copy(), ma60=close.copy() - 1)
        ok = np.ones_like(close, dtype=bool)
        ok[0] = False
        before = filters(a, ok)
        self.assertFalse(before["breadth"][0].any())
        self.assertFalse(before["calm"][:20].any())
        self.assertTrue(before["calm"][20].all())
        self.assertFalse(before["persist"][:4].any())
        close[22, 0] = 12
        after = filters(a, ok)
        for key in before:
            np.testing.assert_array_equal(before[key][:22], after[key][:22])
        self.assertFalse(after["cool"][22, 0])
        self.assertFalse(after["stable"][22, 0])
        x = self.sample()
        y = candidate(x, "ma", np.zeros_like(x[7], dtype=bool))
        self.assertIs(x[5], y[5])
        self.assertTrue(any(x[6].values()))
        self.assertFalse(any(y[6].values()))
