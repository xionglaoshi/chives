"""Read-only projections of live workbench snapshots, using the web content contract."""
import asyncio
import json
import math
import sys
from datetime import datetime, timedelta, timezone
from importlib.resources import files

from .reader import Paper, cell
from .screen import one

CONTENT = json.loads(files(__package__).joinpath("workbench-content.json").read_text(encoding="utf-8"))
DESK = "/api/settings/desk/"
MARKET = "/api/dashboard/"
SESSIONS = dict(pre_open="盘前", auction="集合竞价", trading="交易中",
                lunch_break="午间休市", closed="已收盘", holiday="休市")
INSIGHTS = dict(philosophy="投资理念", style="决策风格", industries="偏好行业",
                analogy="相似投资人", riskBehavior="实际风险偏好", evidence="判断依据")


def number(value, unit="", digits=2, signed=False):
    if value is None:
        return "—"
    if not isinstance(value, (int, float)):
        return one(value)
    prefix = "+" if signed and value > 0 else ""
    text = f"{value:,.{digits}f}"
    if digits:
        text = text.rstrip("0").rstrip(".")
    return prefix + text + unit


def delta(value, unit="%"):
    style = "ink" if not value else "up" if value > 0 else "down"
    return cell(number(value, unit, signed=True), style)


def stamp(value):
    if not value:
        return "时间待更新"
    try:
        date = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if date.tzinfo:
            return date.astimezone(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M 北京时间")
    except ValueError:
        pass
    return one(value).replace("T", " ")


def board_page(snapshot, key):
    paper = Paper()
    board = (snapshot.get("boards") or {}).get(key)
    if not board:
        paper.text("当前版本没有这个榜单。返回后可重新选择。")
        return "机会榜单", paper
    title = one(board["title"])
    if key in (snapshot.get("retained") or []):
        paper.text("沿用上期", "dim")
    paper.text(board.get("note"))
    paper.heading("榜单明细")
    config = CONTENT["hotspots"]
    field = config["changeField"]
    cols = board.get("columns") or ["指标", "涨跌幅"]
    rows = []
    for i, item in enumerate(board.get("rows") or [], 1):
        metric_style = {"in":"up", "out":"down", "private":"up"}.get(key, "ink")
        change = item.get(field)
        rows.append([cell(str(i), "dim"), cell(one(item["name"]), "strong"), cell(one(item.get("code") or "—")),
                     cell(one(item.get("metric") or "—"), metric_style),
                     delta(change) if change is not None else cell("暂无数据", "dim")])
    if rows:
        paper.table(["排名", "板块" if key == "global" else "股票", "代码", *cols[:2]], rows)
    else:
        paper.text("尚无本地榜单数据。", "dim")
    return title, paper


def market_page(key, data):
    paper = Paper()
    if key in ("domestic", "global"):
        edition = data.get(key) or {}
        entries = (edition.get("entries") or [])[:20]
        for n, item in enumerate(entries, 1):
            paper.heading(f"{n:02}  {one(item['title'])}")
            paper.text(" · ".join(filter(None, (item.get("source"), item.get("region"),
                                                 stamp(item.get("publishedAt") or item.get("day"))))), "dim")
        if not entries:
            paper.text("暂无已发布资讯。")
        return paper
    if key == "portfolio":
        portfolio(paper, data)
        return paper
    if data.get("stale"):
        paper.text("缓存快照", "dim")
    if key in ("market", "breadth"):
        paper.text(SESSIONS.get(data.get("session"), "交易状态待更新"), "accent")
        if key == "breadth":
            breadth, limit = data.get("breadth") or {}, data.get("limit") or {}
            paper.table(["指标", "数值"], [[cell(label), cell(number(value, unit), style)] for label, value, unit, style in (
                ("沪深成交额", data.get("amountYuan"), " 元", "strong"), ("上涨家数", breadth.get("up"), " 家", "up"),
                ("下跌家数", breadth.get("down"), " 家", "down"), ("上涨占比", breadth.get("upRatioPct"), "%", "ink"),
                ("涨停", limit.get("limitUp"), " 家", "up"), ("跌停", limit.get("limitDown"), " 家", "down"))])
        else:
            rows = [[cell(one(r["name"]), "strong"), cell(one(r.get("code") or "—")),
                     cell(number(r.get("price"))), delta(r.get("changePct"))] for r in data.get("indexes") or []]
            paper.table(["指数", "代码", "点位", "涨跌幅"], rows)
            if not rows:
                paper.text("暂无指数报价。")
        return paper
    rows = []
    for r in data.get("rows") or []:
        row = [cell(one(r["name"]), "strong")]
        if key == "world":
            row += [cell(one(r.get("market") or "—")), cell(number(r.get("price"))),
                    delta(r.get("changePct"))]
        else:
            row += [delta(r.get("change_pct")), cell(number(r.get("amount_yuan"), " 元"))]
            if key == "sectors":
                leader = r.get("leader") or {}
                row += [cell(one(leader.get("name") or "—")), delta(leader.get("change_pct"))]
            else:
                row.insert(1, cell(one(r.get("code") or "—"), "dim"))
        rows.append(row)
    cols = {"world":["指数", "市场", "点位", "涨跌幅"],
            "sectors":["行业", "涨跌幅", "成交额", "领涨股", "领涨股涨幅"]}
    paper.table(cols.get(key, ["股票", "代码", "涨跌幅", "成交额"]), rows)
    if not rows:
        paper.text("本期暂无行情记录。")
    return paper


def portfolio(paper, quotes):
    summary = quotes.get("summary") or {}
    if quotes.get("empty"):
        paper.text("账本暂无持仓。")
        return
    paper.table(["估值指标", "金额"], [
        [cell("持仓市值"), cell(number(summary.get("totalMarketValue"), " 元"))],
        [cell("今日估算盈亏"), delta(summary.get("todayPnl"), " 元")],
        [cell("累计浮盈亏"), delta(summary.get("totalPnl"), " 元")]])
    if summary.get("unpricedCount"):
        paper.text(f"缺少报价  {summary['unpricedCount']} 只", "dim")
    rows = sorted(quotes.get("positions") or [], key=lambda r: abs(r.get("todayPnl") or 0), reverse=True)
    if rows:
        paper.heading("持仓贡献")
    paper.table(["证券", "代码", "现价", "今日涨跌", "今日贡献", "累计浮盈亏"], [
        [cell(one(r["name"]), "strong"), cell(one(r["code"]), "dim"), cell(number(r.get("price"))),
         delta(r.get("changePct")), delta(r.get("todayPnl"), " 元"), delta(r.get("pnl"), " 元")] for r in rows])


def valuation_position(price, low, high):
    if not isinstance(price, (int, float)) or not math.isfinite(price) or price <= 0:
        return "ink", None
    if price < low:
        style, reference, label = "up", low, "估值下限"
    elif price > high:
        style, reference, label = "down", high, "估值上限"
    else:
        style, reference, label = "ink", low + (high - low) / 2, "估值中位数"
        if math.isclose(price, reference, rel_tol=sys.float_info.epsilon):
            return style, "现价与估值中位数持平"
    percent = number(abs((price-reference)/reference)*100)
    return style, f"现价{'低于' if price < reference else '高于'}{label} {'<0.01' if percent == '0' else percent}%"


INSUFFICIENT_ESTIMATE = "Chives现有能力无法得出测算结果"
NO_ESTIMATE = "尚未执行测算"


def empty_estimate(estimate, kind):
    meta = (estimate or {}).get(kind) or {}
    return INSUFFICIENT_ESTIMATE if meta.get("asOf") or meta.get("state") == "done" else NO_ESTIMATE


def estimate_status(label, estimate, kind):
    meta = (estimate or {}).get(kind) or {}
    state = meta.get("state")
    if state == "error":
        if (meta.get("error") or "").startswith("本期依据不足，保留上次结果。"):
            return INSUFFICIENT_ESTIMATE
        return "测算失败，可重新测算"
    return {"working": "测算中…", "queued": "已排队"}.get(state, label)


def valuation_outlook(estimate):
    score = (estimate or {}).get("score")
    if score is None:
        direction, color = empty_estimate(estimate, "outlook"), "ink"
    elif score == 0:
        direction, color = "中性 😐︎", "neutral"
    elif score > 0:
        direction, color = "看涨 " + "☺" * score, "up"
    else:
        direction, color = "看跌 " + "☹" * -score, "down"
    return direction, color


def holdings(book, quotes=None, valuations=None):
    paper = Paper()
    rows = book.get("positions") or []
    paper.text("按您登记的真实持仓统计")
    paper.text(f"证券数量  {len(rows)} 只", "accent")
    paper.text("持仓成本合计  " + number(sum(r["qty"]*r["cost_price"] for r in rows), " 元"))
    paper.text("账本现金  " + number(book.get("cash"), " 元"))
    if not rows:
        paper.text("账本暂无持仓。")
        return paper
    paper.heading("持仓明细")
    prices = {row["code"]: row.get("price") for row in quotes.get("positions", [])} if isinstance(quotes, dict) else {}
    detail = []
    for row in rows:
        code = row["code"]
        estimate = (valuations or {}).get(code)
        price = prices.get(code)
        low, high = (estimate.get("low"), estimate.get("high")) if estimate else (None, None)
        value, tone = empty_estimate(estimate, "value"), "ink"
        if isinstance(low, (int, float)) and isinstance(high, (int, float)) and 0 < low <= high:
            value = f"{number(low)}–{number(high)}"
            tone, comparison = valuation_position(price, low, high)
            if comparison:
                value += " · " + comparison
        price_text, price_tone = number(price), "ink"
        if isinstance(price, (int, float)) and price > 0:
            pnl = round(price - row["cost_price"], 2)
            price_tone = "up" if pnl > 0 else "down" if pnl < 0 else "ink"
            outcome = ("每股浮盈 " if pnl > 0 else "每股浮亏 ") + f"{abs(pnl):,.2f}元" if pnl else "每股持平 0.00元"
            price_text += " · " + outcome
        outlook, outlook_tone = valuation_outlook(estimate)
        detail.append([cell(one(row["name"]), "strong"), cell(one(code), "dim"), cell(number(row["qty"])),
                       cell(number(row["cost_price"], digits=4)), cell(price_text, price_tone), cell(estimate_status(value, estimate, "value"), tone),
                       cell(estimate_status(outlook, estimate, "outlook"), outlook_tone)])
    paper.table(["证券", "代码", "持股数", "成本价", "现价", "AI估算的合理股价", "后市AI预测"], detail)
    for r in rows:
        note = r.get("note")
        if note and "模拟持仓" not in note:
            paper.text(one(r["name"]) + " · " + one(note), "dim")
    paper.heading("持仓估值")
    if isinstance(quotes, Exception):
        paper.text("暂时取不到报价，账本明细见上。", "dim")
    elif quotes is not None:
        portfolio(paper, quotes)
    else:
        paper.text("正在读取行情估值…", "dim")
    return paper


def scale(paper, item):
    paper.text(item.get("label"), "accent")
    if item.get("value") is not None:
        paper.text("问卷量表  " + number(item["value"]) + " / 100    " +
                   " → ".join(filter(None, [item.get("low"), item.get("high")])), "dim")
    c = item.get("comparison") or {}
    if c:
        paper.text(f"同组比较  {c.get('peerGroup','')} · 第 {number(c.get('percentile'))} 百分位"
                   f" · {c.get('period','')} · {number(c.get('n'))} 人", "dim")
        paper.text(c.get("source"), "dim")


def show_style_cards(paper, cards):
    if cards.get("items"):
        paper.heading("风格解读")
        for card in cards["items"]:
            paper.heading(card["title"])
            review = card.get("review")
            if review:
                paper.text(review["text"])
            paper.text(card.get("reading"))
            if isinstance(card.get("position"), dict):
                scale(paper, card["position"])
            elif "previousUpdated" not in cards:
                paper.text("倾向暂不明确 · 中性位置", "dim")
            if card.get("notes"):
                paper.text("档案记录", "strong")
                for note in card["notes"]:
                    paper.text(note)
            elif not review and not card.get("reading"):
                paper.text("尚无这一情境的记录。", "dim")
            if card.get("id") == "C13":
                paper.text(CONTENT["survey"]["text"], "dim")
                paper.text(CONTENT["survey"]["url"], "dim")
    if cards.get("clarify"):
        paper.heading("待澄清")
        for note in cards["clarify"]:
            paper.text(note)


def show_attribute_gaps(paper, data):
    if "attributeGaps" not in data:
        return
    gaps = data["attributeGaps"]
    paper.heading(f"我们还不了解 · {len(gaps)} 项")
    if not gaps:
        paper.text("当前没有待核实的用户属性。")
    for item in gaps:
        paper.text(f"{item['label']} · {item['status']}", "strong")
        paper.text(item["reason"])


def portrait(data):
    paper = Paper()
    result = data.get("result")
    if not result or result.get("version") != 4:
        show_attribute_gaps(paper, data)
    if not result:
        if data.get("styleCards"):
            show_style_cards(paper, data["styleCards"])
            return paper
        paper.text("尚未保存个人风格评估。完成工作台问卷后，可在这里阅读个人报告。")
        return paper
    if result.get("version") == 4:
        paper.heading("Bot对您的了解：")
        paper.text(result.get("overview"))
        show_attribute_gaps(paper, data)
        for key, title in (("preferences","长期服务约定"),("recent","访谈时交接的近期事项")):
            if result.get(key):
                paper.heading(title)
                for row in result[key]:
                    paper.text(row["text"])
        show_style_cards(paper,result.get("styleCards") or {})
        for status in ("待核实","已采纳"):
            rows = [r for r in result["findings"] if r["status"] == status]
            paper.heading(f"{status} · {len(rows)} 项")
            for row in rows:
                value = row["value"]
                label = ("是" if value else "否") if isinstance(value,bool) else "、".join(value) if isinstance(value,list) else str(value)
                paper.text(row["label"] + (" · " + label if value is not None else ""), "strong")
                paper.text(row["reason"] + "（" + "、".join(row["refs"]) + "）")
        return paper
    report = result.get("report") or {}
    risk = report.get("risk") or {}
    grade = risk.get("grade") or result.get("grade")
    if report.get("answered") is not None:
        paper.text(f"已作答 {report['answered']} 题", "dim")
    paper.heading("综合解读")
    paper.text("风险承受能力（Chives 研究参考）  " + (f"C{grade}" if str(grade).isdigit() else grade or "待补充"), "strong")
    paper.text(CONTENT["risk"]["explanation"], "dim")
    paper.text(report.get("investmentStyle"), "accent")
    paper.text(result.get("overview"))
    for flag in risk.get("flags") or []:
        paper.text(flag, "accent")
    for key, label in INSIGHTS.items():
        value = (result.get("summary") or {}).get(key)
        if value:
            paper.heading(label)
            paper.text(value)
    match = report.get("match") or {}
    if match:
        paper.heading("您像谁")
        paper.text(match.get("reason"))
        for p in match.get("people") or []:
            paper.heading(p["name"])
            for key in ("style","bio","reason"):
                paper.text(p.get(key))
            for evidence in p.get("evidence") or []:
                paper.text(evidence)
            if p.get("difference"):
                paper.text("差异  " + p["difference"])
            paper.text(p.get("baike"), "dim")
    cards = report.get("styleCards") or {}
    show_style_cards(paper, cards or data.get("styleCards") or {})
    if report.get("dimensions"):
        paper.heading("评估维度")
        dims = {d["id"]:d.get("value") for d in report["dimensions"] if d.get("id")}
        will, room = dims.get("riskAppetite"), dims.get("capitalFlexibility")
        if not cards and will is not None and room is not None:
            paper.heading("敢冒的险，和承担得起的险")
            paper.text(f"资金余地  {room}/100    波动接受度  {will}/100")
            relation = "higher" if will-room >= 20 else "lower" if room-will >= 20 else "similar"
            paper.text(CONTENT["risk"][relation])
        for d in report["dimensions"]:
            paper.heading(d["title"])
            paper.text(d.get("reading"))
            scale(paper, d)
            for evidence in d.get("evidence") or []:
                paper.text(evidence, "dim")
        if not cards:
            paper.text(CONTENT["survey"]["text"], "dim")
            paper.text(CONTENT["survey"]["url"], "dim")
    if result.get("materials"):
        paper.heading("本次评估资料")
        for name in result["materials"]:
            paper.text(name)
    paper.heading("风险评估参考文件")
    paper.text(CONTENT["risk"]["url"], "dim")
    return paper


def watchlist_page(entries, prices):
    paper = Paper()
    if not entries:
        paper.text("还没有关注的股票。")
    for entry in entries:
        code = entry["code"]
        paper.text(f"{entry['name']}  {code}", "accent")
        latest = entry.get("estimate")
        latest = latest or {}
        low, high = latest.get("low"), latest.get("high")
        style = "ink"
        comparison = None
        if not (isinstance(low, (int, float)) and isinstance(high, (int, float)) and 0 < low <= high):
            value = empty_estimate(latest, "value")
        else:
            value = f"{number(low)}–{number(high)}"
            price = prices.get(code)
            if isinstance(price, (int, float)) and price > 0:
                style, comparison = valuation_position(price, low, high)
            elif code in prices:
                value += "（暂无行情）"
        paper.text("AI估算的合理股价  " + estimate_status(value, latest, "value"), style)
        if comparison and (latest.get("value") or {}).get("state") not in ("queued", "working", "error"):
            paper.text(comparison, "dim")
        direction, color = valuation_outlook(latest)
        paper.text("后市AI预测  " + estimate_status(direction, latest, "outlook"), color)
        if "version" in latest:
            paper.text(f"第 {latest['version']} 版", "dim")
    return paper


async def browse(api, view, page, *, replace_page):
    if page == "surge":
        payload = await api(DESK + "surge")
        board = payload["board"]
        paper = Paper()
        coverage = board.get("coverage") or {}
        paper.text(f"{board['date']} · {board.get('status', '已计算')} · 日线 {coverage.get('valid', '—')}/{coverage.get('expected', '—')}")
        stocks = {s["code"]: s for s in board.get("stocks", [])}
        if "picks" in board:
            paper.heading(f"今日关注 · {len(board['picks'])} 只")
            for code in board["picks"]:
                s = stocks[code]
                paper.text(f"{s['name']} {code} · {number(s['price'], '元')} · {s['category']}")
                paper.text(s["reason"], "dim")
            if payload.get("comment"):
                paper.heading("盯盘分析员点评")
                paper.text(payload["comment"])
        return await view("主升浪", paper)
    if page.startswith("board/") or page == "trends":
        if page == "trends":
            payload = await api(DESK + "hotspots", {}, "POST")
            return await view("机会榜单", "榜单刷新中" if payload["status"]["state"] == "running" else "已提交本地采集。")
        snapshot = (await api(DESK + "hotspots")).get("snapshot") or {}
        title, paper = board_page(snapshot, page.removeprefix("board/"))
        return await view(title, paper)
    if page == "market":
        sections = list(CONTENT["market"].items())
        i = 0
        while True:
            key, name = sections[i]
            path = "/api/dashboard/market-news" if key in ("domestic", "global") else MARKET + ("market" if key == "breadth" else key)
            try:
                paper = market_page(key, await api(path))
            except (OSError, RuntimeError, ValueError) as err:
                paper = Paper()
                paper.text("暂未取得本栏数据。可以切换其他栏目，稍后再回来。", "accent")
                paper.text(one(err), "dim")
            change = await view(f"行情看板 · {name}  {i+1}/{len(sections)}", paper, paging=True)
            if change not in ("next", "prev"):
                return
            i = (i + (1 if change == "next" else -1)) % len(sections)
    if page == "watchlist":
        entries = await api(DESK+"watchlist")
        prices = {}
        current = watchlist_page(entries, prices)
        codes = [entry["code"] for entry in entries if
                 all((entry.get("estimate") or {}).get(key) is not None for key in ("low", "high"))]
        if not codes:
            return await view("自选股", current)

        # Keep the document usable while individual quotes arrive.
        slots = asyncio.Semaphore(3)

        async def update(code):
            nonlocal current
            async with slots:
                try:
                    quote = await api(DESK+"holdings", {"action": "quote", "code": code})
                    price = (quote or {}).get("price")
                except (OSError, RuntimeError, ValueError):
                    price = None
                if code not in prices or prices[code] != price:
                    prices[code] = price
                    updated = watchlist_page(entries, prices)
                    replace_page(current, updated)
                    current = updated

        async def refresh_quotes():
            while True:
                await asyncio.gather(*(update(code) for code in codes))
                await asyncio.sleep(60)

        refresh = asyncio.create_task(refresh_quotes())
        try:
            return await view("自选股", current)
        finally:
            refresh.cancel()
            await asyncio.gather(refresh, return_exceptions=True)
    if page == "holdings":
        book = await api(DESK+"holdings")
        first = holdings(book)
        if not book.get("positions"):
            return await view("用户持仓", first)

        async def enrich():
            try:
                quotes = await api(MARKET+"portfolio")
            except (OSError, RuntimeError, ValueError) as err:
                quotes = err
            try:
                valuations = await api(DESK+"holdings-valuations")
            except (OSError, RuntimeError, ValueError):
                valuations = None
            replace_page(first, holdings(book, quotes, valuations))

        pending = asyncio.create_task(enrich())
        try:
            return await view("用户持仓", first)
        finally:
            pending.cancel()
            await asyncio.gather(pending, return_exceptions=True)
    if page == "portrait":
        data = await api(DESK+"portrait")
        paper = Paper()
        paper.heading("总经理点评")
        saved = data.get("saved")
        if saved:
            paper.text(saved["comment"]["style"])
            paper.text(saved["comment"]["analogy"])
        else:
            paper.text("在网页用户画像中选择属性并保存后，可在这里阅读总经理点评。")
        paper.heading("属性参数")
        for field in data["fields"]:
            value = field["value"]
            if field.get("legacyScale") is not None:
                text = field["scale"][field["legacyScale"]]["label"]
            elif isinstance(value, list):
                text = "、".join(value) or "无"
            else:
                option = next((o for o in field["options"] if type(o["value"]) is type(value) and o["value"] == value), None)
                text = option["label"] if option else str(value)
            paper.text(field["label"] + " · " + text)
        return await view("用户画像", paper)
