"""Exercise the same input loop that owns the macOS/SSH terminal, including Enter."""
import asyncio
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from prompt_toolkit.input.defaults import create_pipe_input
from prompt_toolkit.output import DummyOutput
from prompt_toolkit.utils import get_cwidth

from chives_terminal import actions
from chives_terminal.pages import CONTENT, board_page, holdings, market_page, portrait, watchlist_page
from chives_terminal.workbench import Workbench


class FixtureAPI:
    def __init__(self):
        self.models = [dict(id="m1", model="first", active=True), dict(id="m2", model="second", active=False)]
        self.writes = []
        self.bots = [dict(id="ceo", name="总经理", role="研究", model="default")]
        self.snapshot = {"boards":{"in":{"title":"资金流入榜","columns":["净流入占市值","五日涨跌"],
                            "rows":[dict(name="中A公司",code="000001",metric="3.2%",r5=-2.08)]}}}
        self.channels = [dict(id="telegram",enabled=False,configured=False)]

    def json(self, path, body=None, method=None):
        if body is not None:
            self.writes.append((path, dict(body)))
        if path.endswith("/models"):
            if body:
                for m in self.models:
                    m["active"] = m["id"] == body["id"]
            return self.models
        if path.endswith("/employment"):
            if body:
                for bot in self.bots:
                    bot["hired"] = bot["id"] in body["hiredIds"]
            return self.bots
        if path == "/api/bots":
            return self.bots
        if path.endswith("/strategy-catalog"):
            return [dict(botId=bot["id"], name=bot["name"], title="均线策略",
                         summary="策略测试说明", rules="只在收盘满足条件时生成信号。")
                    for bot in self.bots if bot["id"] != "ceo"]
        if "/desk/funds/" in path:
            bot = next(bot for bot in self.bots if bot["id"] == path.rsplit("/", 1)[-1])
            if body and method == "PUT" and body["action"] == "clone":
                bot["hired"] = True
            return dict(status="running" if bot.get("hired") else "new",
                        initial=1000000, days=0, trades=[], last=None)
        if path.endswith("/hotspots"):
            return {"snapshot":self.snapshot,"status":{"state":"running" if method=="POST" else "ready"}}
        if path.endswith("/surge"):
            return {"board": {
                "date": "2026-12-04", "status": "已计算",
                "coverage": {"valid": 5014, "expected": 5016},
                "picks": ["000001.SZ"],
                "stocks": [{"code": "000001.SZ", "name": "测试主升浪",
                            "price": 10, "category": "启动关注", "reason": "测试策略依据"}],
            }}
        if path.endswith("/channels"):
            return self.channels if body is None else {"ok":True}
        if path.endswith("/watchlist"):
            return [dict(code="000001.SZ", name="测试关注", estimate=dict(low=10, high=20, score=1))]
        if path.endswith("/holdings-valuations"):
            return {"items": {}}
        if path.endswith("/holdings"):
            if body and body.get("action") == "quote":
                return {"price": 8}
            return {"positions":[dict(code="1",name="测试持仓",qty=30,cost_price=12.5)]}
        if path.endswith("/portfolio"):
            return {"positions":[],"summary":{}}
        if path.endswith("/portrait"):
            return {"saved":{"comment":{"style":"点评正文","analogy":"人物类比"}},
                    "fields":[{"label":"计划持有周期","value":"超过24至60个月","options":[{"value":"超过24至60个月","label":"我通常打算持有超过 24 个月、最多 60 个月。"}]},
                              {"label":"财报解读能力","value":1,"options":[{"value":1,"label":"我需要先有人解释几张报表分别是看什么的。"}]}]}
        if path.endswith("/assessment"):
            return {"result":{"report":{"match":{"people":[dict(name="人物文字",bio="人物生平")]}}}}
        if path.endswith("/market"):
            return {"indexes":[dict(code="001",name="测试指数",price=50.1,changePct=-0.8)]}
        raise AssertionError(path)


class KeyFlow(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.pipe = self.enterContext(create_pipe_input())
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.prefs = Path(folder) / "terminal.json"
        self.enterContext(patch.object(actions, "PREFS", self.prefs))
        self.api = FixtureAPI()
        self.desk = Workbench(self.api, self.api.bots, None, input=self.pipe, output=DummyOutput())
        self.desk.app.ttimeoutlen = .015
        self.desk.app.timeoutlen = .02
        self.task = asyncio.create_task(self.desk.app.run_async())
        await self.until(lambda: self.desk.boards)

    async def asyncTearDown(self):
        if self.desk.app.is_running:
            self.desk.app.exit()
        await self.task

    async def until(self, predicate):
        for _ in range(150):
            if predicate():
                return
            await asyncio.sleep(.01)
        self.fail(f"Unexpected screen {self.desk.column}, {self.desk.section_row}, {self.desk.panels.kind}, {self.desk.panels.title}")

    async def key(self, seq, predicate):
        self.pipe.send_text(seq)
        await self.until(predicate)

    def showing(self, title):
        return self.desk.in_dialog and self.desk.panels.title.startswith(title) and self.desk.panels.kind != "loading"

    def body(self):
        return "".join(t for _,t in self.desk.panels.render())

    async def test_market_keyboard_lists_and_clones_independent_manager(self):
        desk = self.desk
        self.api.bots[0]["hired"] = True
        for n in range(1, 21):
            self.api.bots.append(dict(id=f"b{n}", name=f"同事{n}", role="研究", hired=False))
        await desk.reload_bots()
        self.assertEqual(len(desk.matches()), 1)
        await self.key("\x1b[B\r", lambda: self.showing("Bot市场"))
        self.assertEqual(len(desk.panels.options), 20)
        await self.key("\r", lambda: self.showing("同事1"))
        await self.key("\r", lambda: self.showing("均线策略"))
        self.assertIn("策略测试说明", self.body())
        await self.key("\x1b", lambda: not desk.in_dialog)
        self.assertEqual(self.api.writes, [])
        await self.key("\r", lambda: self.showing("Bot市场"))
        await self.key("\r", lambda: self.showing("同事1"))
        await self.key("\x1b[B\r", lambda: self.showing("同事1") and desk.panels.kind == "reader")
        self.assertIn("1,000,000", self.body())
        await self.key("\x1b", lambda: not desk.in_dialog)
        self.assertEqual(self.api.writes, [("/api/settings/desk/funds/b1", {"action": "clone"})])
        self.assertEqual([b["id"] for b in desk.bots], ["ceo", "b1"])

    async def test_direct_board_market_holdings_full_profile(self):
        desk = self.desk
        await self.key("\t", lambda: desk.column == 1)
        await self.key("\r", lambda: self.showing("资金流入榜"))
        self.assertIn("中A公司", self.body())
        self.assertIn("-2.08%", self.body())
        for expected, text in [("机会榜单","榜单刷新中"),("主升浪","测试主升浪"),("行情看板","测试指数"),("用户持仓","测试持仓"),("自选股","后市AI预测"),("用户画像","人物类比")]:
            await self.key("\x1b", lambda: not desk.in_dialog)
            await self.key("\x1b[B\r", lambda: self.showing(expected))
            self.assertIn(text, self.body())
            if expected == "用户画像":
                self.assertIn("我需要先有人解释几张报表", self.body())
                self.assertIn("最多 60 个月", self.body())
            if expected == "机会榜单":
                self.assertTrue(self.api.writes[-1][0].endswith("/hotspots"))
            if expected == "行情看板":
                await self.key("\x1b[C", lambda: self.showing("行情看板 · 市场宽度"))

    async def test_save_default_quick_switch_and_flat_channel_form(self):
        d = self.desk
        await self.key("\t\t", lambda: d.column == 2)
        await self.key("\r", lambda: self.showing("全局默认模型"))
        await self.key("\x1b[B\r", lambda: d.default_model == "second")
        self.assertTrue(self.api.models[1]["active"])
        await self.until(lambda: not d.in_dialog)
        await self.key("\x1b[B"*2+"\r", lambda: self.prefs.exists())
        self.assertTrue(json.loads(self.prefs.read_text())["compact"])
        await self.key("\x1b[B"*3+"\r", lambda: self.showing("更多设置"))
        self.assertIn("添加模型连接", dict(d.panels.options).values())
        ix = [k for k,_ in d.panels.options].index("channel/telegram")
        await self.key("\x1b[B"*ix+"\r", lambda: d.panels.kind=="form")
        await self.key("test-token\tchat-7\t\x1b[C\t\r", lambda: self.showing("更多设置") and len(self.api.writes)==2)
        body = self.api.writes[-1][1]
        self.assertEqual((body["key"],body["target"],body["enabled"]),("test-token","chat-7",True))
        self.assertEqual(d.panels.options[d.panels.index][0],"channel/telegram")
        await self.key("\x1b", lambda: not d.in_dialog)


class Reader(unittest.TestCase):
    def test_holdings_valuation_boundary(self):
        code = "600001.SH"
        book = {"positions": [dict(code=code, name="示例公司", qty=100, cost_price=10)]}
        valuations = {code: {"low": 10, "high": 20, "score": -2}}
        for price, expected in [(8, "现价低于估值下限 20%"), (25, "现价高于估值上限 25%"),
                                (12, "现价低于估值中位数 20%"), (18, "现价高于估值中位数 20%"),
                                (15, "现价与估值中位数持平"), (None, None)]:
            with self.subTest(price=price):
                quotes = {"positions": [dict(code=code, name="示例公司", price=price)]}
                lines = holdings(book, quotes, valuations).lines(160)
                screen = "\n".join("".join(value for _, value in line) for line in lines)
                self.assertIn("看跌 ☹☹", screen)
                if expected:
                    self.assertIn(expected, screen)
                else:
                    self.assertNotIn("估值下限", screen)
                    self.assertNotIn("估值上限", screen)
                    self.assertNotIn("估值中位数", screen)

    def test_watchlist_band_boundaries_and_outlook(self):
        for price, score, value_style, direction_style, label in [
            (9, 5, "up", "up", "看涨"), (21, -5, "down", "down", "看跌"),
            (10, 0, "ink", "neutral", "中性"), (20, 0, "ink", "neutral", "中性"),
            (15, None, "ink", "ink", "Chives现有能力无法得出测算结果"), (None, None, "ink", "ink", "Chives现有能力无法得出测算结果"),
        ]:
            entry = dict(code="600000.SH", name="测试", estimate=dict(low=10, high=20, score=score,
                outlook=dict(asOf="2026-11-23",state="done")))
            lines = watchlist_page([entry], {entry["code"]: price}).lines(70)
            parts = [part for line in lines for part in line]
            self.assertTrue(any(style=="class:"+value_style and "合理股价  10–20" in txt for style,txt in parts))
            self.assertTrue(any(style=="class:"+direction_style and "后市AI预测  "+label in txt for style,txt in parts))
            comparison = {10:"现价低于估值中位数 33.33%", 20:"现价高于估值中位数 33.33%", 15:"现价与估值中位数持平"}.get(price)
            if comparison:
                self.assertIn(("class:dim",comparison), parts)
            elif price is None:
                self.assertNotIn("估值中位数","".join(txt for _,txt in parts))

    def test_width_direction_and_unknown_personal_report(self):
        api = FixtureAPI()
        _, paper = board_page(api.snapshot, "in")
        for width in (18,36,76,116):
            lines = paper.lines(width)
            self.assertTrue(all(sum(get_cwidth(text) for _,text in line)<=width for line in lines))
            self.assertIn(("class:down","-2.08%"), [part for line in lines for part in line])
        empty = portrait({"sample":{"overview":"虚构画像"}})
        self.assertNotIn("虚构画像", str(empty.lines(80)))

    def test_web_market_sections_follow_the_same_content_definition(self):
        import re
        web = Path(__file__).resolve().parents[2] / "apps/web/src/components"
        src = (web / "MarketBoard.tsx").read_text()
        news = (web / "MarketNews.tsx").read_text()
        observed = set(re.findall(r"content\.market\.(\w+)", src + news))
        self.assertEqual(observed, {"market", "world", "domestic", "global"})
        self.assertTrue(observed <= CONTENT["market"].keys())
        for key in observed:
            self.assertTrue(market_page(key, {}).lines(38))

    def test_unknown_attributes_precede_preferences(self):
        data = {"attributeGaps":[{"label":"持有周期","status":"待核实","reason":"缺少成交记录"}],
                "result":{"version":4,"findings":[],"preferences":[{"text":"先说结论"}]}}
        text = "\n".join("".join(t for _,t in row) for row in portrait(data).lines(80))
        self.assertLess(text.index("我们还不了解"), text.index("长期服务约定"))
        self.assertIn("持有周期", text)
        self.assertIn("缺少成交记录", text)

    def test_customer_cards_read_persisted_values(self):
        data = {"result": {"version":4, "overview":"档案摘要", "findings":[],
                "styleCards":{"previousUpdated":None, "items":[{"id":"C06", "title":"回撤情境",
                   "reading":"", "position":None, "notes":["流动性 · 20%"],
                   "review":{"text":"您更在意短期急跌。","at":"2026-12-02T00:00:00Z","refs":["A24-1"]}}]}}}
        text = "\n".join("".join(t for _,t in row) for row in portrait(data).lines(80))
        for mark in ("Bot对您的了解：", "回撤情境", "短期急跌", "流动性 · 20%"):
            self.assertIn(mark, text)
        self.assertNotIn("中性位置", text)
        self.assertNotIn("A24-1", text)

    def test_all_person_and_style_fields_survive_without_portrait_metadata(self):
        report = {"risk":{"grade":4, "flags":["风险提示甲"]}, "match":{"reason":"匹配依据",
            "people":[dict(name="投资人甲", bio="生平甲", reason="理由甲", evidence=["证据甲"], difference="差异甲", portrait="omit-image-path")]},
            "styleCards":{"clarify":["待澄清甲"], "items":[dict(id="C7",title="风格甲",reading="解读甲",position={"value":37,"label":"尺度甲"})]}}
        paper = portrait({"result":{"report":report,"overview":"综合甲"}})
        text = "\n".join("".join(t for _,t in row) for row in paper.lines(80))
        for fact in ("综合甲","风险提示甲","匹配依据","投资人甲","生平甲","理由甲","证据甲","差异甲","风格甲","解读甲","尺度甲","待澄清甲","37 / 100"):
            self.assertIn(fact, text)
        self.assertNotIn("omit-image-path", text)


class TerminalColors(unittest.TestCase):
    def test_host_theme_owns_background_and_reading_text(self):
        from prompt_toolkit.styles import default_ui_style, merge_styles
        from chives_terminal.screen import STYLE, TerminalTheme

        merged = merge_styles([default_ui_style(), STYLE])
        for contrast in (False, True):
            theme = TerminalTheme(lambda: contrast)

            def rendered(role):
                return theme.transform_attrs(merged.get_attrs_for_style_str("class:" + role))

            for role in ("ink", "dim", "reason", "line", "band", "text-area", "field",
                         "completion-menu", "completion-menu.meta.completion", "scrollbar.background"):
                attrs = rendered(role)
                self.assertFalse(attrs.color, role)
                self.assertFalse(attrs.bgcolor, role)
                self.assertFalse(attrs.reverse, role)
            for role, tone in (("up", "ansired"), ("down", "ansigreen"), ("selected", "ansigreen"),
                               ("completion-menu.completion.current", "ansigreen")):
                attrs = rendered(role)
                self.assertEqual(attrs.color, tone)
                self.assertFalse(attrs.bgcolor)
                self.assertFalse(attrs.reverse)
                self.assertTrue(attrs.bold)
