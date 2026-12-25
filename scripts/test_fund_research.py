import runpy
from pathlib import Path
import unittest
import numpy as np

study = runpy.run_path(str(Path(__file__).with_name("fund-research-history.py")))
from fund_history import blocked, book, fee, lot, sellable_shares


class Research(unittest.TestCase):
    def test_three_year_pressure_periods(self):
        from fund_lab import study_periods
        self.assertEqual(study_periods("2023-12-25","2026-12-24"),
            ("2024-12-25","2024-12-24",[("2024-12-25","2025-12-24"),("2025-12-25","2026-12-24")]))
        with self.assertRaises(ValueError):
            study_periods("2023-12-26","2026-12-24")
        self.assertEqual(study_periods("2021-01-01","2026-12-24")[0],"2024-01-01")
        self.assertEqual(study_periods("2021-03-01","2024-02-29")[2],
            [("2022-03-01","2023-02-28"),("2023-03-01","2024-02-29")])

    def test_mixed_studies_keep_depth_separate(self):
        import fund_lab as lab
        import io,json
        from unittest.mock import patch,Mock
        standard,depth=object(),object()
        reader=Mock(stats={"packs":{"2026-12":"test"},"through":"2026-12-24"})
        reader.risk_days={"2026-12-24"}
        reader.coverage_start.return_value="2023-12-25"
        request=dict(through="2026-12-24",daily="unused",items=[
            dict(id="one",instanceId="first",strategy="ma"),dict(id="two",instanceId="second",strategy="ma",executionMode="depth")])
        stream=io.StringIO()
        with (patch("sys.stdin",io.StringIO(json.dumps(request))),patch("sys.stdout",stream),
              patch("opening_windows.opening_reader",return_value=reader),
              patch.object(lab,"history",return_value=((["2026-12-24"],),standard)),
              patch.object(lab,"ResearchPanel"),patch.object(lab,"observed",return_value=depth) as load,
              patch.object(lab,"run_one",side_effect=lambda *args:{}) as run):
            lab.main()
        reports=list(map(json.loads,stream.getvalue().splitlines()))
        self.assertEqual([(r["id"],r["instanceId"]) for r in reports],[("one","first"),("two","second")])
        self.assertEqual([c.args[1] for c in run.call_args_list],[standard,depth])
        self.assertEqual(load.call_args.kwargs["mode"],"depth")
        self.assertEqual(reports[0]["windowSource"]["packs"],{"2026-12":"test"})
        self.assertEqual(reports[1]["windowSource"]["packs"],{})

        for unavailable in (False,True):
            if unavailable:
                reader.coverage_start.side_effect=ValueError("offline")
            stream=io.StringIO()
            with (patch("sys.stdin",io.StringIO(json.dumps(request))),patch("sys.stdout",stream),
                  patch("sys.stderr",io.StringIO()),patch("opening_windows.opening_reader",return_value=reader),
                  patch.object(lab,"history",return_value=((["2026-12-24"],),standard)),
                  patch.object(lab,"ResearchPanel"),patch.object(lab,"observed",return_value=depth),
                  patch.object(lab,"run_one",side_effect=[{},ValueError("no depth")]) as run):
                lab.main()
            replies=list(map(json.loads,stream.getvalue().splitlines()))
            self.assertEqual([(r["id"],r["instanceId"],"error" in r) for r in replies],
                             [("one","first",unavailable),("two","second",True)])
            self.assertEqual(run.call_count,0 if unavailable else 2)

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

    def test_distribution_settlement_and_no_synthetic_shares(self):
        x = self.sample()
        days,code,a = x[0],x[1][0],x[4]
        a["factor"][2:]=10/9
        a["open"][2:]=a["prev"][2:]=9
        row=dict(recordDate=days[1],cashPerShare=1,paymentDate=days[3])
        orders=[]
        def fill(i,j,sell,n,op):
            orders.append(n)
            return op,"vwap"
        fill.distributions=({(days[2],code):row},set(),{})
        ledger,marks=[],[]
        result=book(x,"ma",execution=fill,execution_includes_slip=True,marks=marks,ledger=ledger)
        self.assertEqual(orders[0],orders[1])
        self.assertEqual(result["unverifiedAction"],0)
        self.assertAlmostEqual(marks[2][1]-marks[2][2],orders[0])
        self.assertAlmostEqual(marks[3][2]-marks[2][2],orders[0])
        self.assertAlmostEqual(marks[3][1]-1e6,ledger[-1][5])
        fill.distributions=({},set(),{})
        result=book(x,"ma",execution=fill,execution_includes_slip=True)
        self.assertEqual(result["unverifiedAction"],2)
        self.assertEqual(result["unverifiedSymbols"],1)
        self.assertEqual(result["unverifiedSessions"],2)
        self.assertEqual(result["unverifiedRepeat"],1)
        self.assertEqual(result["firstActionGap"], {code:(days[2],"复权变动无匹配条款")})
        self.assertEqual(result["exits"],0)

    def test_missing_factor_cannot_hide_entitlement_or_change_other_budget(self):
        days, codes, status, member, bars, exits, signals, eligible, audit = self.sample()
        def two(a):
            return np.repeat(a, 2, axis=1)
        bars = {k: two(v) for k,v in bars.items()}
        # First holding lacks an ex-date factor. A second stock is selected that evening.
        bars["factor"][2,0] = np.nan
        bars["close"][2:,0] = 50
        signals["ma",2] = [(-1.6,1,0,0)]
        x = (days, codes+["600001.SH"], two(status), two(member), bars,
             {"ma":two(exits["ma"])}, signals, two(eligible), audit)
        def fill(i,j,sell,n,op):
            return op,"vwap"
        fill.distributions = ({}, {(days[2],codes[0])}, {})
        marks,ledger=[],[]
        result=book(x,"ma",execution=fill,execution_includes_slip=True,ledger=ledger,marks=marks)
        self.assertEqual([(t[1],t[2]) for t in ledger], [(codes[0],"buy"),("600001.SH","buy")])
        self.assertEqual(marks[2][1:3],marks[1][1:3])
        self.assertLessEqual(-ledger[1][4],marks[1][1]*.1)
        self.assertEqual(result["unverifiedAction"],2)
        self.assertEqual(result["carriedMarks"],2)

    def test_temporary_missing_factor_recovers_without_event(self):
        x = self.sample()
        x[4]["factor"][2,0] = np.nan
        x[4]["close"][2,0] = 99
        def fill(i,j,sell,n,op):
            return op,"vwap"
        fill.distributions=({},set(),{})
        marks,ledger=[],[]
        book(x,"ma",execution=fill,execution_includes_slip=True,marks=marks,ledger=ledger)
        self.assertEqual(marks[1][1:3],marks[2][1:3])
        self.assertEqual(ledger[-1][0],x[0][3])

    def test_partial_book_sells_keep_remainder_and_conserve_cash(self):
        from fund_lab_execution import depth_trade
        x=self.sample()
        def fill(*args):
            self.fail("unexpected fallback")
        def match(i,j,sell,n,held,cash,lower,upper):
            return depth_trade(x[1][j],[(1000,9000)],100 if sell else 200,
                               sell,n,held,cash,lower,upper)
        fill.depth_match=match
        fill.depth_ask=lambda i,j:10
        fill.distributions=({},set(),{})
        marks,ledger=[],[]
        result=book(x,"ma",execution=fill,execution_includes_slip=True,
                    marks=marks,ledger=ledger,reserve=None)
        self.assertEqual(result["partialDepth"],2)
        self.assertEqual(result["partialSales"],1)
        self.assertEqual(ledger[0][5],200)
        self.assertEqual([m[3] for m in marks],[0,1,1,0])
        self.assertAlmostEqual(marks[-1][2],1e6-fee(2000,False)-2*fee(1000,True))
        self.assertAlmostEqual(marks[-1][2]-1e6,sum(t[5] for t in ledger[1:]))

    def test_new_shares_locked_until_listing(self):
        x=self.sample()
        days,code,a=x[0],x[1][0],x[4]
        a["factor"][2:]=2
        a["open"][2:]=a["prev"][2:]=5
        trades=[]
        def fill(i,j,sell,n,op):
            trades.append((i,n))
            return op,"vwap"
        fill.distributions=({(days[2],code):dict(recordDate=days[1],cashPerShare=0,
            stockPerShare=1,listingDate=days[3])},set(),{})
        ledger,marks=[],[]
        result=book(x,"ma",execution=fill,execution_includes_slip=True,ledger=ledger,marks=marks)
        self.assertEqual(result["lockedShares"],1)
        self.assertEqual(result["partialSales"],1)
        self.assertEqual(trades[1:],[(2,trades[0][1]),(3,trades[0][1])])
        self.assertEqual([m[3] for m in marks],[0,1,1,0])
        self.assertAlmostEqual(marks[2][1]-marks[2][2],5*trades[0][1])
        self.assertAlmostEqual(marks[-1][2]-1e6,sum(entry[5] for entry in ledger[1:]))

    def test_locked_odd_lots(self):
        self.assertEqual(sellable_shares("600000.SH",140,100),100)
        self.assertEqual(sellable_shares("600000.SH",40,40),40)
        self.assertEqual(sellable_shares("600000.SH",140,0),0)
        self.assertEqual(sellable_shares("688001.SH",400,150),0)
        self.assertEqual(sellable_shares("688001.SH",150,150),150)
        self.assertEqual(sellable_shares("300001.SZ",400000,400000),300000)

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

    def test_window_fill_rechecks_price_bands_and_unknown_sell_status(self):
        x = self.sample()
        z = book(x, "ma", execution=lambda *args: (11., "vwap"), execution_includes_slip=True)
        self.assertEqual(z["entries"], 0)
        self.assertEqual(z["limitBuy"], 1)
        x[2][2:, 0] = 0
        z = book(x, "ma", execution=lambda *args: (10., "vwap"), execution_includes_slip=True)
        self.assertEqual(z["entries"], 1)
        self.assertEqual(z["exits"], 0)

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

    def test_public_status_before_signal_and_archive_veto(self):
        from fund_history import merge_session_risk
        from fund_lab import guard_archive
        flags = dict(zip("abcdefgh", [1, 2, 2, 0, 1, 2, 1, 0]))
        before = np.array([0, 0, 1, 1, 3, 4, 1, 0], dtype=np.int8)
        actual = merge_session_risk(before, list(flags), "600000.SH", lambda d, c: flags[d])
        np.testing.assert_array_equal(actual, [1, 2, 4, 4, 3, 4, 1, 4])
        x = self.sample()
        guard_archive(x, lambda d, c: 2 if d == x[0][0] else 1)
        self.assertFalse(x[7][0, 0])
        self.assertFalse(x[6]["ma", 0])
        self.assertTrue(x[7][1, 0])

    def test_technical_cache_is_bound_to_risk_source(self):
        import os, tempfile
        from types import SimpleNamespace
        from unittest.mock import patch
        from research_cache import technical_panel
        calls = []
        def build(daily, end, risk_dir, public_risk):
            calls.append(public_risk(end, "600000.SH"))
            return self.sample()
        with tempfile.TemporaryDirectory() as name, patch.dict(os.environ, CHIVES_FACTORS="offline"):
            root = Path(name)
            daily = root / "daily.sqlite"
            daily.touch()
            shared = SimpleNamespace(stats={}, risk=lambda d, c: 1)
            def run():
                return technical_panel(daily, "2026-01-06", None, root, build, shared)
            with self.assertRaises(ValueError):
                run()
            shared.stats["riskHash"] = "a" * 64
            run()
            run()
            shared.stats["riskHash"] = "b" * 64
            shared.risk = lambda d, c: 2
            run()
            self.assertEqual(calls, [1, 2])
