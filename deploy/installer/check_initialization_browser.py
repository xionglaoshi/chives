"""Check the installed Chives UI in Chromium from an isolated browser profile."""
import json
import os
from pathlib import Path
from urllib.parse import urlsplit
import sys
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

from playwright.sync_api import expect, sync_playwright

STEPS = (
    "添加模型", "填写用户画像", "填写用户基本信息", "添加持仓股票",
    "添加关注股票", "连接微信", "创建盯盘任务",
)

def numbered(labels):
    return [f"待办项{index}：{label}" for index, label in enumerate(labels, 1)]


def desk(page, method, section, data=None, status=200):
    response = page.request.fetch(
        f"/api/settings/desk/{section}", method=method, data=data,
        headers={"X-Chives-Kernel-Manager": "local"},
    )
    assert response.status == status, (section, response.status, response.text())
    return response.json()


@contextmanager
def model_provider():
    class Handler(BaseHTTPRequestHandler):
        def respond(self, expected_path, body):
            if self.path != expected_path or self.headers.get("Authorization") != "Bearer ci-mock-key":
                self.send_error(403)
                return
            raw = json.dumps(body).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            self.respond("/v1/models", {"data": [{"id": "ci-model"}]})

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if body.get("model") != "ci-model":
                self.send_error(400)
                return
            self.respond("/v1/chat/completions", {"choices": [{"message": {"content": "OK"}}]})

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/v1"
        finally:
            server.shutdown()
            thread.join()


with model_provider() as model_url, sync_playwright() as playwright:
    browser = playwright.chromium.launch()
    out = Path(os.environ["CHIVES_CI_REPORT"]) if os.environ.get("CHIVES_CI_REPORT") else None
    size = {"width": 1440, "height": 960}
    if out:
        out.mkdir(parents=True, exist_ok=True)
    context = browser.new_context(base_url=sys.argv[1], viewport=size, locale="zh-CN",
                                  **({"record_video_dir": str(out), "record_video_size": size} if out else {}))
    if out:
        context.tracing.start(screenshots=True, snapshots=True, sources=False)
    page = context.new_page()
    errors, events = [], []
    page.on("pageerror", lambda error: errors.append(error.name))
    page.on("response", lambda r: events.append({"status": r.status, "path": urlsplit(r.url).path})
            if r.status >= 400 else None)

    def capture(name):
        if out:
            page.evaluate("document.fonts.ready.then(() => true)")
            page.screenshot(path=out / (name + ".png"), animations="disabled", timeout=8000)
            events.append({"checkpoint": name})
            print("Captured", name, flush=True)

    try:
        page.goto(sys.argv[1], wait_until="domcontentloaded")
        dock = page.locator('header[aria-label="启动台"]')
        initialize = dock.get_by_role("button", name="请先完成初始化")
        expect(initialize).to_be_visible(timeout=30000)
        capture("01-home")
        initialize.click()
        panel = dock.get_by_role("dialog", name="请先完成初始化")
        expect(panel.get_by_role("button")).to_have_text(numbered(STEPS))
        print("Chromium shows all seven initialization actions in order.")
        capture("02-setup")
        # Save through the same APIs as the UI. The Dock must refresh from persisted backend state.
        desk(page, "PATCH", "prefs", {
            "name": "CI User", "email": "ci@example.invalid", "phone": "13500000000",
            "avatar": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGMsAAAAASUVORK5CYII=",
        })
        desk(page, "POST", "holdings", {
            "action": "add", "row": {"code": "600519.SH", "name": "贵州茅台", "quantity": 100, "cost": 1000},
        })
        desk(page, "POST", "watchlist", {"action": "add", "code": "600519.SH"})
        state = desk(page, "GET", "initialization")
        assert all(state[key] for key in ("profile", "holdings", "watchlist"))
        expect(panel.get_by_role("button")).to_have_text(numbered(STEPS[i] for i in (0, 1, 5, 6)), timeout=25000)
        print("Profile, holdings and watchlist disappear from the Dock after saving.")
        panel.get_by_role("button", name=numbered(STEPS[:1])[0]).click()
        expect(page.get_by_role("button", name="＋ 添加自定义模型", exact=True)).to_be_attached()
        capture("03-models")
        page.get_by_role("button", name="＋ 添加自定义模型", exact=True).click()
        model_dialog = page.get_by_role("dialog", name="模型连接")
        model_dialog.get_by_label("API 请求地址", exact=True).fill(model_url)
        model_dialog.get_by_role("combobox").select_option("openai-completions")
        model_dialog.get_by_label("API Key", exact=True).fill("ci-mock-key")
        with page.expect_response(lambda response: response.url.endswith("/api/settings/desk/models")
                                  and response.request.method == "POST"
                                  and response.request.post_data_json.get("action") == "initialize-save") as saved:
            model_dialog.get_by_role("button", name="验证并保存").click()
        assert saved.value.ok, (saved.value.status, saved.value.text())
        expect(model_dialog).to_have_count(0, timeout=40000)
        assert desk(page, "GET", "initialization")["model"]
        initialize.click()
        expect(panel.get_by_role("button")).to_have_text(numbered(STEPS[i] for i in (1, 5, 6)), timeout=25000)
        print("Model discovery, API probe, and activation complete through the installed UI.")

        capture("04-progress")
        initialize.click()
        expect(panel).to_be_hidden()
        page.goto(sys.argv[1] + "#/bots/market")
        expect(page.get_by_role("heading", name="Bot市场", exact=True)).to_be_visible()
        filters = page.get_by_role("group", name="策略类型")
        expect(filters).to_be_visible(timeout=20000)
        cards = page.locator(".hub-card")
        expect(cards.first).to_be_visible(timeout=20000)
        expect(cards.first.locator(".hub-score small")).to_be_visible()
        if "参考排名" in page.locator(".hub-reference").inner_text():
            assert cards.count() >= 20
        expect(page.get_by_text("ma_fund@chives", exact=True).first).to_be_visible()
        expect(panel).to_be_hidden()
        capture("05-market")
        short = filters.get_by_role("button", name="短线偏好")
        short.click()
        expect(short).to_have_attribute("aria-pressed", "true")
        expect(cards).to_have_count(10, timeout=15000)
        capture("06-filter")
        page.goto(sys.argv[1] + "#/settings")
        expect(page.get_by_text("手机号码", exact=True).first).to_be_visible(timeout=15000)
        expect(page.locator('input[aria-label="名称"]')).to_have_value("CI User")
        capture("07-profile")
        assert not errors, errors
    except BaseException:
        if out and not page.is_closed():
            page.screenshot(path=out / "failure.png", timeout=5000)
        raise
    finally:
        try:
            if out:
                (out / "diagnostics.json").write_text(json.dumps({
                    "commit": os.getenv("GITHUB_SHA"), "platform": sys.platform,
                    "browser": browser.version, "errors": errors, "events": events,
                }, ensure_ascii=False, indent=2), encoding="utf-8")
                context.tracing.stop(path=out / "trace.zip")
        finally:
            context.close()
            browser.close()
