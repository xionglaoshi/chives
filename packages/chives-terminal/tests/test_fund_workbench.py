import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

from chives_terminal.actions import Actions, fund_performance
from chives_terminal.workbench import ordered_bots


class FundWorkbench(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.ui = SimpleNamespace(select=AsyncMock(), form=AsyncMock(), info=AsyncMock(), view=AsyncMock())
        self.desk = SimpleNamespace(panels=self.ui, reload_bots=AsyncMock(), saved=Mock())
        self.actions = Actions(self.desk, None)
        self.actions.api = AsyncMock()

    def test_roster_sorts_by_current_nav_and_formats_rates(self):
        rows = [{"id": "value_fund2", "fundNetAssetValue": 1.25, "fundAnnualizedReturn": .12},
                {"id": "advisor"}, {"id": "market", "fundNetAssetValue": None},
                {"id": "value_fund", "fundNetAssetValue": 1}]
        self.assertEqual([row["id"] for row in ordered_bots(rows)], ["advisor", "value_fund2", "value_fund", "market"])
        self.assertEqual(fund_performance(rows[0]), "1.2500 · 12.00%")
        self.assertEqual(fund_performance(dict(fundNetAssetValue=.999, fundAnnualizedReturn=-.3061)), "0.9990 · -30.61%")
        self.assertEqual(fund_performance(dict(fundNetAssetValue=1, fundAnnualizedReturn=0)), "1.0000 · 0.00%")

    async def test_market_uses_signed_offer_api_and_reuses_request_on_retry(self):
        offer = {"offerId": "test", "source": {"publisherId": "chives", "id": "value_fund", "release": "1.0.0"},
                 "name": "测试者", "summary": "测试策略", "amount": 10, "pricingVersion": "v1"}
        listing = {"status": "available", "offers": [offer]}
        self.ui.select.return_value = "test"
        self.ui.form.return_value = {"name": "新名字"}
        self.actions.api.side_effect = [listing, RuntimeError("响应未返回"), listing, {"name": "新名字"}]
        with self.assertRaisesRegex(RuntimeError, "响应未返回"):
            await self.actions.fund_market_offers()
        await self.actions.fund_market_offers()
        deliveries = [call.args for call in self.actions.api.call_args_list if len(call.args) > 1]
        self.assertEqual(deliveries[0], deliveries[1])
        self.assertEqual(deliveries[0][0], "/api/settings/desk/fund-market")
        self.assertEqual(deliveries[0][1]["name"], "新名字")
        self.desk.reload_bots.assert_awaited_once()

    async def test_offline_market_does_not_offer_confirmation(self):
        self.actions.api.return_value = {"status": "offline", "offers": []}
        await self.actions.fund_market_offers()
        self.ui.form.assert_not_awaited()
        self.actions.api.assert_awaited_once_with("/api/settings/desk/fund-market")

    async def test_waiting_for_initial_sync_has_no_date_picker(self):
        for key, label in (("daily", "收盘日线"), ("calendar", "交易日历")):
            self.ui.select.side_effect = ["观察"]
            self.actions.api.return_value = {"waiting": key}
            await self.actions.fund_signals({"id": "signal", "name": "测试者"})
            self.assertIn(label, self.ui.view.call_args.args[1])

    async def test_missing_coverage_hides_unverified_exits(self):
        self.ui.select.side_effect = ["策略退出", "2026-12-18"]
        self.actions.api.return_value = {"date": "2026-12-18", "dates": ["2026-12-18"], "version": "v1",
            "coverage": {"status": "missing", "valid": 0, "expected": 5223, "reason": "简称待核"},
            "stocks": [{"name": "样本", "code": "600000.SH", "events": ["策略退出"]}], "total": 3365}
        await self.actions.fund_signals({"id": "signal", "name": "测试者"})
        text = self.ui.view.call_args.args[1]
        self.assertIn("简称待核", text)
        self.assertNotIn("600000.SH", text)
        self.assertNotIn("暂无证券", text)
        self.assertFalse(self.ui.view.call_args.kwargs["paging"])

    async def test_signals_use_registered_strategy_id_and_page_history(self):
        self.ui.select.side_effect = ["可买入", "2026-12-09"]
        self.ui.view.side_effect = [1, None]
        board = {"date": "2026-12-10", "dates": ["2026-12-10", "2026-12-09"], "version": "signal-v1", "total": 41,
                 "coverage": {"valid": 100, "expected": 100, "status": "complete"},
                 "stocks": [{"name": "样本", "code": "600000.SH", "events": ["可买入"]}]}
        self.actions.api.side_effect = [board, {**board, "date": "2026-12-09"}, {**board, "date": "2026-12-09"}]
        await self.actions.fund_signals({"id": "signal", "name": "测试者"})
        self.assertTrue(all("/strategy-board/signal?" in call.args[0] for call in self.actions.api.call_args_list))
        self.assertIn("date=2026-12-09&page=1", self.actions.api.call_args.args[0])
        self.assertIn("第 2/2 页", self.ui.view.call_args.args[1])

    async def test_live_return_and_benchmark_use_the_same_endpoint(self):
        self.ui.select.return_value = "account"
        curve = [{"date": "2026-12-09", "equity": 1000000}, {"date": "2026-12-15", "equity": 1019061.27},
                 {"date": "2026-12-16", "equity": 1010456.48}]
        data = {"status": "running", "initial": 1000000, "curve": curve, "last": curve[-1], "trades": [],
                "benchmark": [{"date": "2026-12-09", "close": 3995.848}, {"date": "2026-12-16", "close": 4003.67}]}
        self.actions.api.return_value = data
        strategy = {"botId": "spring_fund", "name": "假摔王", "title": "测试", "summary": ""}
        await self.actions.fund_details(strategy)
        self.actions.api.assert_awaited_once_with("/api/settings/desk/funds/spring_fund?view=workbench")
        self.assertIn("历史以来 1.05% · 沪深300 0.20%", self.ui.info.call_args.args[1])
        self.assertIn("今年累计收益 1.05% · 当日涨跌 -0.84%", self.ui.info.call_args.args[1])
        data["benchmark"].pop()
        await self.actions.fund_details(strategy)
        self.assertIn("沪深300 —", self.ui.info.call_args.args[1])

    async def test_research_is_separate_from_account_performance(self):
        self.ui.select.return_value = "account"
        self.actions.api.return_value = {"status": "running", "initial": 1000000, "trades": [],
            "research": {"eligible": 3, "completed": 0, "leading": 0, "entries": []},
            "pilot": {"message": "影子盘待核"}}
        await self.actions.fund_details({"botId": "ma_fund", "name": "起航者", "title": "试点", "summary": ""})
        text = self.ui.info.call_args.args[1]
        self.assertIn("有效复盘 3 次", text)
        self.assertIn("影子盘待核", text)
