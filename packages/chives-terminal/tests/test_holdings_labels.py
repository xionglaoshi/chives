import unittest
import asyncio
from chives_terminal.actions import PAGES
from chives_terminal.pages import browse, holdings, watchlist_page


class WorkbenchLabels(unittest.TestCase):
    def test_surge_text_in_both_widths(self):
        assert ("主升浪", "surge") in PAGES
        async def api(path):
            assert path.endswith("/surge")
            return {"board": {"date": "2026-12-04", "picks": ["000001.SZ"], "stocks": [
                {"code": "000001.SZ", "name": "样本", "price": 12, "category": "启动关注", "reason": "二板入池"}]}}
        async def view(title, paper):
            assert title == "主升浪"
            for width in (26, 100):
                text = "".join(span for line in paper.lines(width) for _, span in line)
                assert "二板入池" in text and "000001.SZ" in text
        asyncio.run(browse(api, view, "surge", replace_page=None))

    def test_watchlist_menu_and_title_match(self):
        assert ("自选股", "watchlist") in PAGES
        async def api(path):
            assert path.endswith("/watchlist")
            return []
        async def view(title, paper):
            assert title == "自选股"
            return title
        assert asyncio.run(browse(api, view, "watchlist", replace_page=None)) == "自选股"


    def test_holdings_summary_starts_with_security_count(self):
        for width in [26, 100]:
            lines = holdings({"positions": []}).lines(width)
            text = "".join(span for line in lines for _, span in line).strip()
            assert text.startswith("证券数量") and "按您登记的真实持仓统计" not in text

    def test_estimates_are_independent_and_local(self):
        rows = [{"code":"600001.SH", "name":"样本", "publicEstimate":{"low":999,"high":1001,"score":5}}]
        render = lambda: "".join(s for line in watchlist_page(rows, {}).lines(100) for _,s in line)
        assert render().count("尚未执行测算") == 2
        rows[0]["estimate"] = {"low":12,"high":14,"value":{"state":"done","asOf":"2026-12-04"}, "outlook":{"state":"queued"}}
        assert "12–14" in render() and "2026-12-04" not in render() and "已排队" in render()
        rows[0]["estimate"] = {"value":{"state":"done"}, "outlook":{"state":"error"}}
        assert "Chives现有能力无法得出测算结果" in render() and "测算失败，可重新测算" in render()
        assert "尚未执行测算" not in render()

    def test_all_opportunity_boards_use_five_session_price_change(self):
        from chives_terminal.pages import board_page
        for key in ['emerging','private','in','out','rating','popular','authors','global']:
            board={'title':'样本榜单','columns':['指标','五日涨跌'],'rows':[
                dict(code='测试',name='样本',metric='20',r5=-2.35,r30=86.90,shareChange=78.34)]}
            _,paper=board_page({'boards':{key:board},'retained':[key]},key)
            text=''.join(s for row in paper.lines(100) for _,s in row)
            assert '沿用上期' not in text
            assert '五日涨跌' in text and '-2.35%' in text
            assert '86.90%' not in text and '78.34%' not in text
