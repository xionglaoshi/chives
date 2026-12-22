"""Use only a disposable local profile. Exercise real HTTP disconnect and capacity."""
import asyncio
import contextlib
import json
from pathlib import Path
import tempfile
import threading
import httpx
from platform_instance import Server
from share_profiles import profile


async def check(url):
    async with httpx.AsyncClient(base_url=url, trust_env=False, timeout=35) as client:
        async def grant(enable):
            response = await client.put("/api/chivesmcp/connector",
                headers={"X-Chives-Connector":"local"}, json={"agent":"workbuddy","enable":enable})
            return response.raise_for_status().json()

        async def observe(waiting):
            async with asyncio.timeout(6):
                while True:
                    status = (await client.get("/api/chivesmcp/availability")).raise_for_status().json()
                    if status["activity"]["waiting"] == waiting:
                        return status
                    await asyncio.sleep(.05)

        token = (await grant(True))["token"]
        headers = {"Authorization":"Bearer "+token, "Accept":"application/json, text/event-stream"}

        async def post(i, method="tools/call", params=None):
            return await client.post("/mcp", headers=headers, json=dict(jsonrpc="2.0", id=i,
                method=method, params=params if params is not None else
                dict(name="chives_next_task", arguments={"wait_seconds":25})))

        tasks = []
        try:
            single = asyncio.create_task(post(0))
            tasks.append(single)
            assert (await observe(True))["linked"]
            single.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await single
            assert not (await observe(False))["linked"]
            print("HTTP disconnect removed outstanding wait", flush=True)

            async def call(i, name, **arguments):
                response = await post(i, params=dict(name=name, arguments=arguments))
                result = response.raise_for_status().json()["result"]
                assert not result.get("isError")
                return json.loads(result["content"][0]["text"])

            assert (await call(10,"chives_next_task"))["empty"]
            job = (await client.post("/api/bots/advisor/messages",
                json={"text":"隔离验证多窗口等待时的回复"})).raise_for_status().json()
            claim = await call(11,"chives_next_task",wait_seconds=10)
            assert claim["bot"] == "advisor"
            polls = [asyncio.create_task(post(i)) for i in range(1,7)]
            tasks.extend(polls)
            await observe(True)
            async with asyncio.timeout(6):
                while sum(task.done() for task in polls) < 2:
                    await asyncio.sleep(.05)
            answer = dict(id=claim["id"],lease=claim["lease"],text="多窗口等待下的独立回执")
            tools, receipt = await asyncio.wait_for(asyncio.gather(
                post(7,"tools/list",{}), call(8,"chives_answer",**answer)), 8)
            assert receipt["accepted"]
            async with asyncio.timeout(6):
                while True:
                    record = await client.get("/api/tasks/"+job["taskId"])
                    if answer["text"] in json.dumps(record.raise_for_status().json(),ensure_ascii=False):
                        break
                    await asyncio.sleep(.1)
            assert tools.status_code == 200, ("tools/list blocked by polls", tools.status_code)
            assert len(tools.json()["result"]["tools"]) == 32
            rejected = [task.result() for task in polls if task.done()]
            assert len(rejected) == 2 and all(r.status_code == 429 for r in rejected)
            assert all(r.headers.get("retry-after") for r in rejected)
            print("four polls admitted, two instructed to retry, advisor answer persisted and 32 tools accessible")
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await observe(False)
            await grant(False)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, Server(0, Path(tmp)/"hub.db") as hub:
        threading.Thread(target=hub.serve_forever, daemon=True).start()
        try:
            with profile(Path(tmp).resolve()/"client", f"http://127.0.0.1:{hub.server_port}",
                         agent="workbuddy",manual_tasks=True) as url:
                asyncio.run(check(url))
        finally:
            hub.shutdown()
