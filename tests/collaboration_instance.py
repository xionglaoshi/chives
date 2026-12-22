"""Isolated delegation, meeting, restart and public/private data checks."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import uuid

from platform_instance import Server
from share_profiles import ROOT, profile, request


def run():
    with tempfile.TemporaryDirectory(prefix="协作 # ") as tmp:
        base = Path(tmp).resolve() / "client"
        base.mkdir()
        with Server(0, base / "market.sqlite") as hub:
            thread = threading.Thread(target=hub.serve_forever, daemon=True)
            thread.start()
            try:
                endpoint = f"http://127.0.0.1:{hub.server_port}"
                env = dict(os.environ, CHIVESMCP_HOME=str(base), CHIVESMCP_HUB=endpoint)
                with profile(base, endpoint, manual_tasks=True, local_market=True) as url:
                    fixture = "import {packageFixture} from './test/hub-fixture.ts';console.log(JSON.stringify(packageFixture()))"
                    pkg = json.loads(subprocess.check_output(["node", "--import", "tsx", "--input-type=module",
                        "-e", fixture], cwd=ROOT / "apps/server"))
                    pkg['strategy']['execution']=dict(maxSinglePct=20,maxTotalPct=80,maxPositions=6)
                    ids = set()
                    for key, name in [("breakout", "寻势者"), ("volume", "量能者"), ("value", "价值者")]:
                        bot = key + "_fund"
                        pkg.update(id=bot, name=name)
                        pkg["strategy"].update(id=key+"_fixture", botId=bot, name=name)
                        result = request(url + "/api/settings/desk/fund-bot-install",
                            dict(requestId=str(uuid.uuid4()), package=pkg))
                        assert result["id"] == bot, result["id"]
                        ids.add(bot)
                    for script, args in [("delegation_bridge", []), ("meeting_bridge", [str(base)]),
                                         ("meeting_bridge", [str(base), "--concurrent"]),
                                         ("meeting_bridge", [str(base), "--interrupt"])]:
                        subprocess.run([sys.executable, "-B", ROOT / "tests" / (script + ".py"), *args],
                                       env=env, cwd=ROOT, timeout=120, check=True)
                    rows = request(endpoint + "/v1/bots")["bots"]
                    expected = {(r["uid"], r["bot"]) for r in rows}
                    assert {r["bot"] for r in rows} == ids and len(expected) == 3
                    assert len({r["uid"] for r in rows}) == 1
                    archive = base / "user-data/user/meetings"
                    records = {f.name:f.read_bytes() for f in archive.glob("*.md")}
                    assert len(records) == 3
                with profile(base, endpoint, resume_bots=expected, manual_tasks=True):
                    assert records == {f.name:f.read_bytes() for f in archive.glob("*.md")}
                    for uid, bot in expected:
                        path = endpoint + "/v1/bots/" + uid + "/" + bot
                        for route in (path, path + "/history"):
                            public = json.dumps(request(route), ensure_ascii=False)
                            for text in ("PRIVATE-", "独立回执-", "隔离会议24", "核对回执 ", "异步核对完成 "):
                                assert text not in public
                    print("three public Bots, three private archives retained across restart")
            finally:
                hub.shutdown()
                thread.join()


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run without -O")
    run()
