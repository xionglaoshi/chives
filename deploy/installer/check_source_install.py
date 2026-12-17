"""Install a clean source archive and verify the resulting backend on a separate port."""
import argparse
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import sqlite3
import uuid
import subprocess
import sys
import tempfile
import time
import urllib.request
from urllib.error import HTTPError
from contextlib import closing, contextmanager, suppress

import install as installer

REPO = Path(__file__).resolve().parents[2]



def check_fund_creation(request_json):
    desk = "/api/settings/desk/"
    accounts = {}
    for kind, name, portrait in (("single", "验装员", "woman-20"), ("composite", "验组合", "woman-19")):
        pkg = request_json(desk + "fund-bot-install-template?kind=" + kind)
        assert pkg["format"] == 2
        bot_id = f"install_{kind}_fund"
        pkg.update(id=bot_id, name=name, portrait=portrait,
                   introduction="我观察成交活跃且价格稳步抬高的股票，尝试赚趋势持续带来的收益。我会等待收盘站上突破线并得到量能确认后才考虑买入。若价格跌回保护线以下，说明原有趋势失效，我按规则退出并复盘当时的证据。",
                   persona="依据归档行情与策略条件判断。", duties="经营独立的模拟账户。", review="核对规则、委托与成交。",
                   guide="仅供安装验收。依据收盘及量能条件选择标的，逐一核对入场、拒买、退出和缺数案例。" * 100)
        pkg["strategy"].update(id=f"install_{kind}", botId=bot_id, name=name, title=f"{name}验收策略")
        request = {"requestId": str(uuid.uuid4()), "package": pkg}
        preview = request_json(desk + "fund-bot-install-preview", "POST", request)
        assert all(row["passed"] for row in preview["ruleCases"]) and len(preview["ruleCases"]) == 4
        assert bot_id not in [row["id"] for row in request_json("/api/bots")]
        try:
            request_json(desk + "fund-bot-install", "POST", {**request, "package": {**pkg, "guide": "篇幅不足"}})
        except HTTPError as error:
            assert error.code == 400 and "策略详解至少需要" in error.read().decode(), error
        else:
            raise AssertionError("创建接受了篇幅不符合规范的策略包")
        identity = request_json(desk + "fund-bot-install", "POST", request)
        assert identity["id"] == bot_id and identity["packageDigest"] == preview["digest"]
        assert request_json(desk + "fund-bot-install", "POST", request)["accountId"] == identity["accountId"]
        account = request_json(desk + "funds/" + bot_id)
        assert account["initial"] == 1_000_000 and account["status"] == "running" and not account["trades"]
        accounts[bot_id] = identity["accountId"]
    assert len(set(accounts.values())) == 2
    return accounts


def check_public_entry_tools(release, node, env):
    for relative in (
        "scripts/private-entry-host.py",
        "scripts/private-entry-boot.py",
        "scripts/public-gateway.mjs",
        "deploy/public/login.html",
    ):
        assert (release / relative).is_file(), relative

    subprocess.run(
        [str(node), "--input-type=module", "-e", "await import('ssh2')"],
        cwd=release / "apps/server", env=env, check=True, timeout=15,
    )
    subprocess.run(
        [str(node), "--input-type=module", "-e", """
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const client = new Client({ name: 'source-install-check', version: '1.0.0' });
try {
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ['public-entry-task.mjs'],
  }));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), ['apply_server_request']);
} finally {
  await client.close();
}
"""],
        cwd=release / "packages/chives-mcp", env=env, check=True, timeout=15,
    )


def check(work, target, archive=None):
    root = work / ".chives"
    root.mkdir()
    env = dict(os.environ, CHIVES_INSTALL_BUILD_ONLY="1", CHIVES_INSTALL_HOME=str(root))
    if archive is None:
        from pack_source import pack
        if env.get("CHIVES_CI_PACKAGE"):
            directory = Path(env["CHIVES_CI_PACKAGE"])
        else:
            directory = work / "Chives-CN"
            pack(directory, target)
        command = ["cmd.exe", "/d", "/c", "install.cmd"] if os.name == "nt" else ["bash", "./install.sh"]
        subprocess.run(command, cwd=directory, env=env, check=True)
    else:
        snapshot = work / "source.tar.gz"
        shutil.copyfile(archive, snapshot)
        subprocess.run([sys.executable, "-X", "utf8", "-I", "-u", str(REPO / "deploy/installer/source.py"),
                        str(root), str(snapshot), target], env=env, check=True)
    release, = (root / "releases").iterdir()
    assert (release / ".installed").is_file()
    node, python, env = installer.runtime(root, release)
    check_public_entry_tools(release, node, env)
    assert Path(env["CHIVES_DATA_DIR"]) == root / "user-data"
    assert Path(env["CHIVES_WORKSPACE_DIR"]) == root / "workspace"
    assert Path(env["CN_DAILY_STORE_DB"]).is_relative_to(root / "public-data/mechanical-cache")
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    env["CHIVES_PORT"] = str(port)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def request_json(path, method="GET", data=None):
        request = urllib.request.Request(f"http://127.0.0.1:{port}{path}", method=method,
                                         data=None if data is None else json.dumps(data).encode("utf-8"),
                                         headers={"X-Chives-Kernel-Manager": "local", "Content-Type": "application/json"})
        with opener.open(request, timeout=15) as response:
            return json.load(response)

    read = request_json

    def check_browser():
        web = release / "apps/web"
        # Serve the installed build using the same preview command as the launcher.
        config = (web / "vite.config.ts").read_text(encoding="utf-8")
        old = "const CHIVES_SERVER_PORT = 8880;"
        assert old in config
        isolated = web / "vite.install-check.config.ts"
        isolated.write_text(config.replace(old, f"const CHIVES_SERVER_PORT = {port};"), encoding="utf-8")
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            web_port = listener.getsockname()[1]
        web_url = f"http://127.0.0.1:{web_port}/"
        web_log = work / "web.log"
        with web_log.open("w", encoding="utf-8") as output:
            vite = subprocess.Popen(
                [str(node), "node_modules/vite/bin/vite.js", "preview", "--config", isolated.name,
                 "--host", "127.0.0.1", "--port", str(web_port), "--strictPort"],
                cwd=web, env=env, stdout=output, stderr=output,
            )
            try:
                for _ in range(80):
                    if vite.poll() is not None:
                        raise RuntimeError("Installed frontend exited prematurely")
                    try:
                        with opener.open(web_url, timeout=2):
                            break
                    except OSError:
                        time.sleep(.25)
                else:
                    raise RuntimeError("Installed frontend did not become healthy")
                browser_env = {**env, "PYTHONPATH": str(release / "runtime/ms-playwright/python")}
                subprocess.run(
                    [env["CALENDAR_PYTHON"], "-s", "-u", str(Path(__file__).with_name("check_initialization_browser.py")), web_url],
                    env=browser_env, check=True, timeout=180,
                )
            except BaseException:
                print(web_log.read_text(encoding="utf-8", errors="replace")[-3000:], file=sys.stderr)
                raise
            finally:
                if vite.poll() is None:
                    vite.kill()
                vite.wait()

    log = work / "server.log"
    server_dir, server_command = installer.service_specs(release, node, python, root / "user-data")["server"]
    server_env = env.copy()
    if sys.platform == "darwin":
        # Exercise a normal macOS installation path longer than a Unix socket name can be.
        long_tmp = work / ("service-temp-" + "x" * 100)
        long_tmp.mkdir()
        server_env.update(TMPDIR=str(long_tmp), TMP=str(long_tmp), TEMP=str(long_tmp))

    @contextmanager
    def running_server():
        with log.open("a", encoding="utf-8") as output:
            process = subprocess.Popen(server_command, cwd=server_dir,
                                       env=server_env, stdout=output, stderr=output,
                                       start_new_session=sys.platform != "win32")
            try:
                for _ in range(40):
                    if process.poll() is not None:
                        raise RuntimeError("Installed server exited prematurely")
                    try:
                        read("/api/health")
                        break
                    except OSError:
                        time.sleep(.25)
                else:
                    raise RuntimeError("Installed server did not become healthy")
                yield
            except BaseException:
                print(log.read_text(encoding="utf-8", errors="replace")[-3000:], file=sys.stderr)
                raise
            finally:
                installer.stop_component(process)
                if sys.platform != "win32":
                    # A DSH descendant may still be shutting down after Node exits.
                    with suppress(ProcessLookupError):
                        os.killpg(process.pid, signal.SIGKILL)

    with running_server():
        assert read("/api/public-access") == {"servers": []}
        seats = read("/api/settings/desk/employment")
        assert [s for s in seats if s["hired"]] == [
            {"id": "advisor", "name": "总顾问", "permanent": True, "hired": True}]
        bots = read("/api/bots")
        assert len(seats) == len(bots) == 1 and bots[0]["id"] == "advisor"
        assert read("/api/settings/desk/strategy-catalog") == []
        assert read("/api/settings/desk/fund-market") == {"status": "unconfigured", "offers": [], "asOf": None}
        library = read("/api/settings/desk/strategy-library")
        assert len(library) == 20 and all("persona" not in strategy for strategy in library)
        assert not list((release / "bots").glob("*_fund/bot.yaml"))
        assert all((release / "apps/web/dist/bot-portraits" / (b["portraitId"]+".webp")).is_file() for b in bots)
        assert not list((root / "user-data/funds").glob("*/account.json"))
        assert not list((root / "bots").glob("*/fund/account.json"))
        initial_generation = read("/api/health")["browserState"]["generation"]
        state = read("/api/settings/desk/initialization")
        for key in ("model", "portrait", "profile", "holdings", "watchlist", "weixin", "watch"):
            assert state[key] is False, key
        try:
            assert read("/api/settings/desk/holdings")["positions"] == []
        except OSError:
            portfolio_env = {key: env[key] for key in ("DSH_HOME", "DSH_FINANCE_PROFILE_DIR", "HOME", "PATH",
                                                       "SystemRoot", "PYTHONUTF8") if key in env}
            adapter = subprocess.run(
                [env["CALENDAR_PYTHON"], "-m", "portfolio_mcp.workbench"],
                cwd=release / "packages/portfolio-mcp", env=portfolio_env,
                input='{"action":"get"}', text=True, encoding="utf-8", capture_output=True, timeout=20,
            )
            print(f"Portfolio adapter exit {adapter.returncode}: {adapter.stderr}", file=sys.stderr)
            raise
        assert read("/api/settings/desk/watchlist") == []
        assessment = read("/api/settings/desk/assessment")
        assert assessment["result"] is None and "sample" not in assessment
        user = root / "user-data/user"
        attributes = json.loads((user / "attributes/values.json").read_text(encoding="utf-8"))
        assert attributes and all(value is None for value in attributes.values())
        assert not (user / "recent-memory.md").read_text(encoding="utf-8").strip()
        assert not list((user / "wiki").rglob("*.md"))
        assert not list((root / "user-data/bots").glob("*/memory/*.md"))

        channels = read("/api/settings/desk/channels")
        weixin, = (channel for channel in channels if channel["id"] == "weixin")
        assert weixin["qr"] and not weixin["configured"] and not weixin["enabled"]
        with closing(sqlite3.connect(root / "user-data/chives.sqlite")) as db:
            assert db.execute("SELECT count(*) FROM messages").fetchone() == (0,)
        assert not (root / "data").exists()
        check_browser()
        print("Installed backend shows seven onboarding steps and empty personal records.")
        accounts = check_fund_creation(request_json)

    with running_server():
        state = read("/api/settings/desk/initialization")
        assert all(state[key] for key in ("model", "profile", "holdings", "watchlist"))
        for bot, account_id in accounts.items():
            account = read("/api/settings/desk/funds/"+bot)
            assert account["id"] == account_id and account["status"] == "running", bot
        print("Saved settings and both independently created fund accounts survive restart.")

    bot_workspace = root / "workspace" / "bots" / "advisor"
    bot_workspace.mkdir(parents=True, exist_ok=True)
    (bot_workspace / "prior-report.md").write_text("prior user deliverable", encoding="utf-8")
    cache = root / "public-data" / "mechanical-cache" / "reset-check"
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text("public data", encoding="utf-8")
    shutil.rmtree(root / "user-data")
    with running_server():
        browser_state = read("/api/health")["browserState"]
        assert browser_state["generation"] != initial_generation
        assert browser_state["adoptLegacy"] is False
        state = read("/api/settings/desk/initialization")
        for key in ("model", "portrait", "profile", "holdings", "watchlist", "weixin", "watch"):
            assert state[key] is False, key
        assert not (bot_workspace / "prior-report.md").exists()
        assert not list((root / "user-data/funds").glob("*/account.json"))
        assert not list((root / "bots").glob("*/fund/account.json"))
        assert [row["id"] for row in read("/api/bots")] == ["advisor"]
        for bot in accounts:
            archived, = (root / "runtime").glob(f"user-reset-*/bots/{bot}/fund/account.json")
            assert json.loads(archived.read_text(encoding="utf-8"))["state"]["id"] == accounts[bot]
        recovered, = (root / "runtime").glob("user-reset-*/workspace/bots/advisor/prior-report.md")
        assert recovered.read_text(encoding="utf-8") == "prior user deliverable"
        assert cache.read_text(encoding="utf-8") == "public data"
        # The final smoke test runs only on this disposable factory-reset install.
        assert not env.get("CHIVES_HUB_PROFILE")
        hub = read("/api/settings/desk/fund-hub")
        assert hub["viewer"] == "local_guest" and len(hub["titles"]) == 12 and hub["total"] >= 20
        offer = next(r for r in hub["rows"] if r["source"]["id"] == "ma_fund" and r["source"]["publisherId"] == "chives")
        assert read("/api/settings/desk/fund-hub?id=" + offer["offerId"])["versions"]
        cmd = dict(requestId=str(uuid.uuid4()), offerId=offer["offerId"], pricingVersion="free-v1")
        assert read("/api/settings/desk/fund-hub", "POST", cmd)["data"]
        clone = read("/api/settings/desk/fund-market", "POST", cmd)
        assert clone["fullId"].endswith("@local_guest")
        print("Anonymous HTTPS market, signed ZIP and local clone passed.")
        print("Factory reset starts a new browser generation and empty workspace while preserving public cache.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target")
    parser.add_argument("--archive", type=Path, help="locally prepared source archive")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(dir=os.environ.get("RUNNER_TEMP"), prefix="chives-check-") as temporary:
        check(Path(temporary), args.target, args.archive.resolve(strict=True) if args.archive else None)
