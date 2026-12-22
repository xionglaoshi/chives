"""Terminal settings and commands backed by the workbench API."""
import asyncio
import json
import os
from pathlib import Path
import tempfile
import webbrowser
from urllib.parse import quote, urlencode
from uuid import uuid4

from .screen import clean, context_label

PAGES = (("机会榜单", "trends"), ("主升浪", "surge"), ("行情看板", "market"),
         ("用户持仓", "holdings"), ("自选股", "watchlist"), ("用户画像", "portrait"))
CHANNEL_NAMES = dict(weixin="微信", wecom="企业微信", feishu="飞书", telegram="Telegram", slack="Slack", discord="Discord")
COMMANDS = json.loads(Path(__file__).with_name("command-reference.json").read_text(encoding="utf-8"))["chat"]
PREFS = Path.home() / ".config/chives/terminal.json"
APPEARANCE = {
    "contrast": ("高对比", False), "compact": ("紧凑排版", False),
    "reasoning": ("展开思考摘要", True), "tools": ("详细工具记录", True),
    "timestamps": ("显示时间戳", True),
}


def open_page(fragment=""):
    url = "http://127.0.0.1:8888/" + fragment
    if os.environ.get("SSH_CONNECTION") or not webbrowser.open(url):
        print(f"工作台地址 {url}", flush=True)
        return False
    return True


def preferences():
    try:
        saved = json.loads(PREFS.read_text())
    except (OSError, ValueError):
        saved = {}
    return {key: saved.get(key, default) if isinstance(saved, dict) else default
            for key, (_, default) in APPEARANCE.items()}


def fund_performance(bot):
    nav, annualized = bot.get("fundNetAssetValue"), bot.get("fundAnnualizedReturn")
    return (f"{nav:.4f}" if nav is not None else "—") + " · " + (f"{annualized:.2%}" if annualized is not None else "—")


def order_explanation(order):
    signal, reason = order["signal"], order["reason"]
    if order["side"] == "卖出":
        return [f"  退出依据 · {signal} · {reason}"]
    basis = order.get("strategyBasis") or {}
    events = "、".join(basis.get("events", []))
    lines = [f"  策略信号 · {signal} · {events}" if events else f"  {signal} · 未找到对应的原始策略信号"]
    checks = basis.get("checks", [])
    comparisons = dict(gt=">", gte="≥", lt="<", lte="≤", eq="=")
    for check in checks:
        operator = comparisons.get(check.get("operator"))
        actual, threshold = check["actual"], check["threshold"]
        comparison = f" · {actual:g} {operator} {threshold:g}" if operator and actual is not None and threshold is not None else ""
        status = {True: "", False: " · 未满足", None: " · 待核"}[check["passed"]]
        lines.append(f"  {check['label']}{comparison}{status}")
    if basis and not checks:
        lines.append("  原记录未保存条件明细")
    model_reason = basis.get("modelReason")
    lines.append(f"  模型配置理由 · {model_reason}" if model_reason else f"  原始委托理由 · {reason}")
    return lines


class Actions:
    def __init__(self, desk, stop_service):
        self.desk = desk
        self.ui = desk.panels
        self.stop_service = stop_service
        self.prefs = preferences()
        self.market_requests = {}

    async def api(self, path, body=None, method=None):
        return await asyncio.to_thread(self.desk.api.json, path, body, method)

    async def browse(self, page):
        from .pages import browse
        await browse(self.api, self.ui.view, page, replace_page=self.ui.replace_page)

    async def page(self, fragment):
        opened = await asyncio.to_thread(open_page, fragment)
        if not opened:
            await self.ui.info("网页工作台", "从客户端建立 SSH 转发（本地 8888 → 服务器 127.0.0.1:8888）后访问\nhttp://127.0.0.1:8888/" + fragment)

    async def model(self, bot=None):
        if bot:
            path = "/api/bots/" + quote(bot["id"], safe="") + "/model"
            data = await self.api(path)
            choices = [("", "跟随全局默认 · " + (data.get("defaultModel") or "待配置"))]
            choices += [(item["id"], item["label"] + (" · 当前" if item["id"] == data.get("connection") else ""))
                        for item in data["models"]]
            value = await self.ui.select("切换 " + bot["name"] + " 的模型", choices)
            if value is not None:
                await self.api(path, {"connection": value}, "PUT")
                fresh = await self.api("/api/bots")
                bot.update(next(item for item in fresh if item["id"] == bot["id"]))
        else:
            path = "/api/settings/desk/models"
            data = await self.api(path)
            if not data:
                return await self.ui.info("全局默认模型", "请先添加模型连接")
            items = [(item["id"], clean(item.get("displayName") or item["model"]) +
                       (" · 当前" if item.get("active") else "")) for item in data]
            value = await self.ui.select("全局默认模型", items, next((m["id"] for m in data if m.get("active")), None))
            if value is not None:
                saved = await self.api(path, {"action": "activate", "id": value})
                active = next((m for m in saved if m.get("active") and m["id"] == value), None)
                if not active:
                    raise RuntimeError("服务未确认默认模型变更")
                self.desk.default_model = active.get("displayName") or active["model"]
                self.desk.saved("默认模型已设为 " + self.desk.default_model)

    async def tune_model(self):
        path = "/api/settings/desk/models"
        entries = await self.api(path)
        if not entries:
            return await self.ui.info("思考强度与速度", "请先添加模型连接")
        selected = await self.ui.select("选择要调整的模型连接", [
            (e["id"], clean(e["model"]) + (" · 默认" if e.get("active") else "")) for e in entries
        ], next((e["id"] for e in entries if e.get("active")), None))
        if selected is None:
            return
        entry = next(e for e in entries if e["id"] == selected)
        caps = await self.api(path, {"action":"capabilities", "id":selected})
        specs = []
        names = {"minimal":"极低","low":"低","medium":"中","high":"高","xhigh":"很高","max":"最高"}
        if caps["efforts"]:
            options = [("", "跟随模型")] + [(v, names.get(v,v) + " (" + v + ")") for v in caps["efforts"]]
            specs.append(("effort","思考强度",entry.get("reasoningEffort",""),options))
        if caps["fast"]:
            specs.append(("speed","处理速度","fast" if entry.get("fastMode") else "standard",
                          [("standard","标准"),("fast","快速 · 优先处理，可能消耗更多额度")]))
        if not specs:
            return await self.ui.info("思考强度与速度", "此连接未提供可调档位")
        values = await self.ui.form(entry["model"], specs)
        if values is not None:
            body = {"action":"tune", "id":selected, "fastMode":values.get("speed") == "fast"}
            if values.get("effort"):
                body["reasoningEffort"] = values["effort"]
            await self.api(path, body)
            self.desk.saved("模型设置已保存，下轮对话生效")

    def toggle_label(self, key):
        return APPEARANCE[key][0] + (" · 开" if self.prefs[key] else " · 关")

    async def fund_market(self):
        selected = await self.ui.select("Bot市场", [("installed", "本机基金经理"), ("offers", "市场发行")])
        if selected == "offers":
            return await self.fund_market_offers()
        if selected != "installed":
            return
        catalog = await self.api("/api/settings/desk/strategy-catalog")
        strategies = {row["botId"]: row for row in catalog}
        selected = await self.ui.select("本机基金经理", [
            (bot_id, f"{row['name']} · {row['title']}") for bot_id, row in strategies.items()
        ])
        if selected is None:
            return
        await self.fund_details(strategies[selected])

    async def fund_market_offers(self):
        path = "/api/settings/desk/fund-market"
        market = await self.api(path)
        offers = {offer["offerId"]: offer for offer in market.get("offers", [])}
        if market["status"] != "available" and not offers:
            return await self.ui.info("市场发行", "基金市场尚未接入" if market["status"] == "unconfigured" else "暂时无法读取市场目录")
        selected = await self.ui.select("市场发行", [
            (key, f"{offer['name']} · @{offer['source']['publisherId']} · {offer['amount']:,} 韭菜币")
            for key, offer in offers.items()
        ])
        if selected is None:
            return
        offer = offers[selected]
        source = offer["source"]
        label = f"{offer['name']} · {source['id']}@{source['publisherId']}"
        await self.ui.info(label, offer["summary"] + f"\n\n作品版本 {source['release']} · {offer['amount']:,} 韭菜币")
        if market["status"] != "available":
            return await self.ui.info("市场发行", "以上为上次取得的目录，市场离线期间暂停克隆。")
        form = await self.ui.form(label, [("name", "本机中文名（3～10 个汉字，留空沿用发行名）", "", None)],
                                  save_label=f"确认克隆 · {offer['amount']:,} 韭菜币")
        if form is None:
            return
        name = form.get("name", "").strip()
        key = (selected, offer["pricingVersion"], name)
        body = {"requestId": self.market_requests.setdefault(key, str(uuid4())),
                "offerId": selected, "pricingVersion": offer["pricingVersion"]}
        if name:
            body["name"] = name
        identity = await self.api(path, body, "POST")
        self.market_requests.pop(key, None)
        await self.desk.reload_bots()
        self.desk.saved(identity["name"] + "已激活")

    async def fund_details(self, strategy):
        selected = strategy["botId"]
        name = strategy["name"]
        path = "/api/settings/desk/funds/" + quote(selected, safe="")
        data = await self.api(path + "?view=workbench")
        states = {"new": ("clone", "启动本机模拟账户"), "archived": ("restore", "恢复模拟账户"),
                  "paused": ("resume", "继续经营"), "running": ("pause", "暂停经营")}
        action, label = states[data["status"]]
        choice = await self.ui.select(f"{name} · {strategy['title']}", [
            ("account", "业绩与账本"), ("details", "Bot简介与策略详解"), ("signals", "策略选股"), (action, label),
        ])
        if choice is None:
            return
        if choice == "details":
            query = urlencode({"botId": selected})
            guide = await self.api("/api/settings/desk/bot-guide?" + query)
            profile = await self.api("/api/bots/" + quote(selected, safe="") + "/profile")
            identity = profile.get("fundIdentity") or {}
            lines = [identity.get("fullId") or selected, identity.get("parent") or "", guide.get("role") or "",
                     guide.get("introduction") or strategy["summary"], "",
                     (guide.get("strategyGuide") or {}).get("markdown") or strategy["rules"]]
            return await self.ui.info(f"{name} · Bot简介与策略详解", "\n".join(lines))
        if choice == "signals":
            return await self.fund_signals(strategy)
        if choice == action:
            await self.api(path, {"action": action}, "PUT")
            await self.desk.reload_bots()
            self.desk.saved(name + " · " + label)
            return
        last = data.get("last") or {}
        total = last.get("equity", data.get("initial"))
        equity = f"{total:,.2f} 元" if total is not None else "待结算"
        lines = [strategy["summary"], "", f"{name} · 模拟账户   {last.get('date', '')}",
                 f"初始资金 {data['initial']:,.0f} 元    总资产 {equity}",
                 f"基金净值及年化 {fund_performance(data)}"]
        if last and data.get("curve"):
            def rate(value, base):
                return f"{value / base - 1:.2%}" if value is not None and base and base > 0 else "—"

            prices = {row["date"]: row["close"] for row in data.get("benchmark", [])}
            start = data.get("benchmarkBaseDate") or data["curve"][0]["date"]
            end = last["date"]
            history = [row for row in data["curve"] if row["date"] < end]
            prior_year = next((row for row in reversed(history) if row["date"][:4] < end[:4]), None)
            year = rate(total, prior_year["equity"] if prior_year else data["initial"])
            daily = rate(total, history[-1]["equity"] if history else data["initial"])
            lines.extend([f"历史以来 {rate(total, data['initial'])} · 沪深300 {rate(prices.get(end), prices.get(start))}",
                          f"今年累计收益 {year} · 当日涨跌 {daily}"])
        research = data.get("research")
        if research:
            lines.extend(["策略研究", f"最近十次结算中有效复盘 {research['eligible']} 次",
                          f"五日组合对照 {research['completed']} 次，跑赢沪深300 {research['leading']} 次，区间可能重叠"])
            if data.get("pilot"):
                lines.append(data["pilot"]["message"])
            study = (data.get("study") or {}).get("study", {}).get(selected.removesuffix("_fund"))
            simulations = (data.get("study") or {}).get("portfolio", {}).get(selected.removesuffix("_fund"), {})
            if simulations:
                lines.append("组合估算 · 单边千一，压力千二，未核历史风险标记、涨跌停和盘口")
                for key, row in simulations.items():
                    label = "原版" if key.startswith("base") else "候选"
                    if key.endswith("Stress"):
                        label += "压力测试"
                    lines.append(f"{label} · 累计 {row['gain']:.2%} · 最大回撤 {row['drawdown']:.2%}")
            if study:
                lines.append("历史信号对照 · 次日开盘至第五日收盘，未核交易成本、历史风险标记及可成交性")
                for year, row in study.items():
                    lines.append(f"{year} · 原 {row['base']:.2%} · 新 {row['candidate']:.2%} · 缺数 {row['missing']}")
            for row in reversed(research["entries"][-30:]):
                lines.append(f"{row['date']} · {row['status']} · {row['hypothesis']}")
                if row.get("excess") is not None:
                    lines.append(f"五日超额 {row['excess']:.2%}")
                lines.extend(row["questions"])
        lines.append("当前持仓")
        for position in last.get("positions", []):
            shares, cost, close = position["shares"], position.get("cost"), position.get("close")
            average = f"{cost / shares:.2f}" if cost is not None and shares else "—"
            market = f"{close:.2f}" if close is not None else "—"
            value = close * shares if close is not None else None
            weight = f"{value / total:.2%}" if value is not None and total else "—"
            profit = f"{value / cost - 1:+.2%}" if value is not None and cost else "—"
            lines.append(f"{position['name']} {position['code']}  持股数 {shares:,} 股  仓位 {weight}")
            lines.append(f"  持仓平均成本 {average}  现价 {market}  盈亏 {profit}")
            for lock in position.get("lockedDistributions", []):
                lines.append(f"  {lock['shares']} 股待上市 · {lock['action']['listingDate']}")
        lines.append("调仓记录")
        for side in ("买入", "卖出"):
            lines.append(side)
            orders = [order for order in data["trades"] if order["side"] == side][:20]
            for order in orders:
                lines.append(f"{order['date']} {order['name']}  {order['status']}")
                lines.extend(order_explanation(order))
        lines.append("次日计划")
        for order in last.get("pending", []):
            lines.append(f"{order['side']} {order['name']}")
            lines.extend(order_explanation(order))
        lines.append("评估记录")
        for record in last.get("omissions", []):
            lines.append(f"{record.get('name', '')} {record['code']}  {record['reason']}")
        for review in data.get("reviews", [])[:1]:
            lines.extend(review["lines"])
            for finding in (review.get("details") or {}).get("thinking", []):
                lines.append(f"{finding['title']} · {finding['detail']}")
        await self.ui.info(f"{name} · {strategy['title']}", "\n".join(lines))

    async def fund_signals(self, strategy):
        state = await self.ui.select("选择策略信号", [("观察", "观察"), ("可买入", "满足入场规则"), ("策略退出", "退出信号")])
        if state is None:
            return
        path = "/api/settings/desk/strategy-board/" + quote(strategy["id"], safe="")
        latest = await self.api(path + "?" + urlencode({"state": state}))
        if latest.get("waiting") in ("daily", "calendar"):
            source = "收盘日线" if latest["waiting"] == "daily" else "交易日历"
            await self.ui.view(f"{strategy['name']}策略选股", f"本机尚无可用的{source}，请等待同步后再查看。")
            return
        date = await self.ui.select("选择交易日", [(d, d) for d in latest["dates"]], latest["date"])
        if date is None:
            return
        page = 0
        data = latest if date == latest["date"] else None
        while True:
            if data is None:
                data = await self.api(path + "?" + urlencode({"state": state, "date": date, "page": page}))
            coverage = data["coverage"]
            lines = [f"{data['date']} · {data['version']} · 数据 {coverage['valid']}/{coverage['expected']}"]
            if coverage["status"] != "complete":
                lines.append(coverage.get("reason") or "策略证据待核")
                lines.append("数据尚未通过校验，暂不展示选股信号。")
                await self.ui.view(f"{strategy['name']}策略选股 · {state}", "\n".join(lines), paging=False)
                return
            lines += [f"{row['name']} {row['code']} · {'、'.join(row['events'])}" for row in data["stocks"]]
            pages = max(1, (data["total"] + 39) // 40)
            lines.append(f"共 {data['total']} 只 · 第 {page+1}/{pages} 页" if data["total"] else "该条件下暂无证券")
            change = await self.ui.view(f"{strategy['name']}策略选股 · {state}", "\n".join(lines), paging=pages > 1)
            if change not in (-1, 1):
                return
            next_page = min(max(0, page + change), pages - 1)
            if next_page != page:
                page, data = next_page, None

    def primary_settings(self):
        name = self.desk.default_model
        return [("default", "默认模型" + (" · " + name if name else "")),
                ("tune", "思考强度与速度"),
                *((k, self.toggle_label(k)) for k in ("compact", "reasoning", "tools")),
                ("more", "更多设置…")]

    def toggle(self, key):
        # Read current preferences first so other terminals' unrelated changes survive.
        updated = preferences()
        updated[key] = not self.prefs[key]
        PREFS.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=PREFS.parent, mode="w", delete=False) as stream:
            json.dump(updated, stream)
        os.replace(stream.name, PREFS)
        self.prefs = updated
        self.desk.dirty = True
        self.desk.saved(self.toggle_label(key))

    async def add_model(self):
        types = [("openai-completions", "OpenAI 兼容"), ("openai-responses", "OpenAI Responses"),
                 ("anthropic-messages", "Anthropic Messages")]
        values = await self.ui.form("添加模型连接", [
            ("api", "接口类型", types[0][0], types),
            ("baseURL", "服务地址", "", None), ("model", "模型 ID", "", None),
            ("key", "API Key", "", "password")], "验证并保存")
        if values is None:
            return
        key = values.pop("key")
        body = {"config": {**values, "deepseekThinking":False}, "key":key}
        path = "/api/settings/desk/models"
        await self.api(path, {"action":"probe", **body})
        saved = await self.api(path, {"action":"save", **body})
        self.desk.default_model = next((m.get("displayName") or m["model"] for m in saved if m.get("active")), "待配置")
        self.desk.saved("已验证并保存 " + values["model"])

    async def channel(self, item):
        key = item["id"]
        fields = []
        if key in ("weixin", "wecom", "feishu"):
            fields.append(("account", "App ID" if key == "feishu" else "Bot ID", item.get("account") or "", None))
        fields.extend([("key", "密钥（留空沿用）", "", "password"),
                       ("target", "接收会话 ID", item.get("target") or "", None),
                       ("enabled", "主动提醒", bool(item.get("enabled")), [(False,"关闭"),(True,"启用")])])
        values = await self.ui.form(CHANNEL_NAMES.get(key,key) + " · 通讯频道", fields)
        if values is not None:
            await self.api("/api/settings/desk/channels", {"action":"save", "id":key, "account":item.get("account") or "", **values})
            self.desk.saved(CHANNEL_NAMES.get(key,key) + " 配置已保存")

    async def more(self):
        current = None
        while True:
            # A failing channel service must not hide local settings.
            error = None
            try:
                channels = {r["id"]:r for r in await self.api("/api/settings/desk/channels")}
            except (RuntimeError, OSError, ValueError) as exc:
                channels, error = {}, exc
            options = [(k,self.toggle_label(k)) for k in ("contrast","timestamps")]
            options += [("add","添加模型连接"), ("auth","模型授权与连接管理 ↗ 网页")]
            for key,item in channels.items():
                state = "已启用" if item.get("enabled") else "已配置" if item.get("configured") else "待接入"
                options.append(("channel/"+key, CHANNEL_NAMES.get(key,key) + " · " + state))
            if error:
                options.append(("retry","频道读取失败 · 重试"))
            options += [("pair","频道扫码配对 ↗ 网页"), ("web","打开网页版"),
                        ("logs","查看服务日志")]
            if self.stop_service:
                options.append(("stop","停止本地服务并退出"))
            current = await self.ui.select("更多设置", options, current)
            if current is None:
                return
            try:
                if current in APPEARANCE:
                    self.toggle(current)
                elif current == "add":
                    await self.add_model()
                elif current.startswith("channel/"):
                    await self.channel(channels[current.partition("/")[2]])
                elif current in ("auth","pair","web"):
                    await self.page({"auth":"#/settings?tab=models", "pair":"#/settings?tab=channels", "web":""}[current])
                elif current == "logs":
                    await self.ui.view("本地服务日志", await asyncio.to_thread(self.read_log))
                elif current == "stop":
                    bots = await self.api("/api/bots")
                    busy = "、".join(b["name"] for b in bots if b.get("runningTaskId"))
                    title = "确认停止本地服务" + (" · 正在运行 " + busy if busy else "")
                    if await self.ui.view(title, "停止后，网页和终端对话都会中断。Esc 返回。", "确认停止"):
                        await asyncio.to_thread(self.stop_service)
                        self.desk.leave()
                        return
            except (OSError, ValueError, RuntimeError) as exc:
                await self.ui.info("设置未保存" if current != "logs" else "服务日志", str(exc))

    @staticmethod
    def read_log():
        root = Path.home() / ".chives"
        for path in (root / "logs/supervisor.log", root / "runtime/workbench.log"):
            if path.is_file():
                with path.open("rb") as stream:
                    stream.seek(max(0, path.stat().st_size-32768))
                    return stream.read().decode("utf-8", errors="replace")
        return "当前安装未找到服务日志。"

    async def settings(self, key=None):
        if key is None:
            key = await self.ui.select("设置", self.primary_settings())
        if key in APPEARANCE:
            self.toggle(key)
        elif key == "default":
            await self.model()
        elif key == "tune":
            await self.tune_model()
        elif key == "more":
            await self.more()

    async def history(self):
        query = await self.ui.field("查找研究 · 输入关键词，留空查看近期研究")
        if query is None:
            return
        bot = self.desk.bot
        path = "/api/bots/" + quote(bot["id"], safe="")
        tasks = {}
        cursor = None
        for _ in range(5 if query.strip() else 1):
            page = await self.api(path + "/timeline?limit=80" + (f"&beforeSeq={cursor}" if cursor else ""))
            for task in reversed(page["tasks"]):
                key = task["id"]
                if not query.strip() or query.casefold() in " ".join(
                    str(m["content"]) for m in page["messages"] if m["taskId"] == key
                ).casefold():
                    tasks[key] = task
            cursor = page.get("nextBeforeSeq")
            if not cursor:
                break
        if not tasks:
            return await self.ui.info("历史研究", "没有找到匹配的记录")
        key = await self.ui.select("历史研究", [(k, t["startedAt"][:10] + "  " + clean(t.get("title") or "未命名"))
                                       for k, t in tasks.items()])
        if key is None:
            return
        task_path = "/api/tasks/" + quote(key, safe="")
        detail = await self.api(task_path)
        content = "\n\n".join(f"{'你' if m['role'] == 'user' else bot['name']}\n{clean(m['content'])}"
                               for m in detail["messages"] if m["role"] in ("user", "bot"))
        if await self.ui.view("原问答", content, "继续研究"):
            await self.api(task_path + "/reopen", {})
            self.desk.task_id = key
            self.desk.new_topic = False
            self.desk.note("下一问将续接选中的研究")

    async def command(self, command):
        desk = self.desk
        if command == "/model":
            await self.model(desk.bot)
        elif command == "/history":
            await self.history()
        elif command == "/settings":
            await self.settings()
        elif command == "/context":
            await self.ui.info("上下文", desk.model(desk.bot) + "\n" + context_label(desk.used, desk.size))
        elif command == "/stop":
            if desk.busy and desk.active_task:
                path = "/api/bots/" + quote(desk.bot["id"], safe="")
                active = desk.active_task
                bots = await self.api("/api/bots")
                if not any(item["id"] == desk.bot["id"] and item["runningTaskId"] == active
                           for item in bots):
                    return desk.note("本轮已结束")
                await self.api(path + "/cancel", {})
                desk.note("已请求停止本轮")
            else:
                desk.note("当前没有可停止的任务")
        elif command == "/files":
            path = "/api/bots/" + quote(desk.bot["id"], safe="")
            files = await self.api(path + "/deliverables?limit=30")
            if desk.task_id:
                files = [item for item in files if item["taskId"] == desk.task_id]
            if not files:
                return await self.ui.info("交付文件", "当前研究还没有交付文件")
            key = await self.ui.select("交付文件", [(i, clean(item["path"])) for i, item in enumerate(files)])
            if key is not None:
                item = files[key]
                if item["kind"] in ("markdown", "md", "text"):
                    def read():
                        path = "/api/deliverables/" + quote(item["id"], safe="") + "/content"
                        with desk.api.open(path) as response:
                            return response.read(1024 * 1024).decode("utf-8", errors="replace")
                    await self.ui.view(item["path"], await asyncio.to_thread(read))
                else:
                    await self.ui.info("交付文件", item["kind"] + "\n" + item["path"])
        elif command == "/help":
            await self.ui.info("命令与快捷键", "\n".join(k + "  " + v for k, v in COMMANDS.items()))
