"""Run market page queries against disposable synthetic SQLite databases."""
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from statistics import quantiles
from tempfile import TemporaryDirectory
from time import perf_counter

from server import Market, digest, reconcile_market_search
from test_hub import sample


def benchmark(size):
    with TemporaryDirectory(prefix="chives-market-") as directory:
        market = Market(Path(directory) / "market.sqlite")
        with market.open() as connection:
            def rows():
                for i in range(1, size + 1):
                    uid = f"u_{i // 10:032x}"
                    bot = f"bot_{i}"
                    summary = dict(uid=uid, bot=bot, cursor=i, name="唯一旧选手" if i == 1 else f"趋势选手{i}",
                                   model="fixture-model", version="fixture", metrics=dict(ytd=(i%1000-500)/10000))
                    yield uid, bot, 1, i, json.dumps(summary, ensure_ascii=False), "{}"

            connection.executemany("INSERT INTO bots VALUES (?,?,?,?,?,?)", rows())
            connection.execute("INSERT INTO sqlite_sequence(name,seq) VALUES ('events',?)", (size,))

            connection.executemany("INSERT INTO packages VALUES (?,?,?,?)", (
                (f"u_{i // 10:032x}", f"bot_{i}", "fixture",
                 json.dumps({"strategy": {"title": "布林带均值回归" if i == 1 else "趋势突破",
                                          "description": "隔离压测策略正文" * 200}}, ensure_ascii=False))
                for i in range(1, size + 1)
            ))
            reconcile_market_search(connection)
        for label, query, expected in [
            ("首页", {}, 24),
            ("业绩排序", {"sort":"ytd"}, 24),
            ("下一页", {"before": str(size - 23), "revision": str(size)}, 24),
            ("命中首条旧记录", {"q": "唯一旧选手"}, 1),
            ("无匹配", {"q": "不存在的选手"}, 0),
            ("策略命中首条旧记录", {"strategy": "布林带"}, 1),
            ("策略无匹配", {"strategy": "不存在的策略"}, 0),
        ]:
            timings = []
            for _ in range(30):
                start = perf_counter()
                result = market.read("/v2/market/bots", query)
                timings.append((perf_counter() - start) * 1000)
            assert len(result["bots"]) == expected
            if label == "业绩排序":
                values=[(row["metrics"]["ytd"],row["cursor"]) for row in result["bots"]]
                assert values==sorted(values,reverse=True)
                second=market.read("/v2/market/bots",{**query,"before":str(result["next"]),"revision":str(result["revision"])})
                assert not ({r["cursor"] for r in result["bots"]}&{r["cursor"] for r in second["bots"]})
            if label == "下一页":
                assert [row["cursor"] for row in result["bots"]] == list(range(size - 24, size - 48, -1))
            payload = len(json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode())
            print(f"{size:>6} {label} P95 {quantiles(timings,n=20)[18]:.2f} ms {payload} B", flush=True)


        key,recovery,event=sample(size)
        auth="Bearer "+key
        market.write("/v1/devices",auth,{"uid":event["uid"],"recoveryHash":digest(recovery)})
        market.write("/v1/events",auth,event)
        first=market.read("/v2/market/bots",{})
        next_query={"before":str(first["next"]),"revision":str(first["revision"])}
        expected=market.read("/v2/market/bots",next_query)["bots"]
        excluded={row["cursor"] for row in first["bots"]}

        def writer():
            for seq in range(2,62):
                update={**event,"seq":seq,"state":{**event["state"],"cash":9000+seq}}
                market.write("/v1/events",auth,update)

        sorted_first=market.read("/v2/market/bots",{"sort":"ytd"})
        sorted_query={"sort":"ytd","before":str(sorted_first["next"]),"revision":str(sorted_first["revision"])}
        sorted_expected=market.read("/v2/market/bots",sorted_query)["bots"]

        def reader(sorted_page):
            query=sorted_query if sorted_page else next_query
            expected_page=sorted_expected if sorted_page else expected
            seen={r["cursor"] for r in sorted_first["bots"]} if sorted_page else excluded
            durations=[]
            for _ in range(30):
                start=perf_counter()
                page=market.read("/v2/market/bots",query)
                durations.append((perf_counter()-start)*1000)
                assert page["bots"]==expected_page
                assert seen.isdisjoint(row["cursor"] for row in page["bots"])
            return durations

        with ThreadPoolExecutor(max_workers=5) as pool:
            writing=pool.submit(writer)
            readers=[pool.submit(reader,i>=2) for i in range(4)]
            durations=[task.result() for task in readers]
            writing.result()
        assert market.read("/v2/market/bots",next_query)["bots"]==expected
        assert market.read("/v2/market/bots",{})["bots"][0]["seq"]==61
        for label,timings in (("最近上报",durations[0]+durations[1]),("业绩排序",durations[2]+durations[3])):
            print(f"{size:>6} 写入期间旧快照 {label} 60 页 P95 {quantiles(timings,n=20)[18]:.2f} ms",flush=True)


if __name__ == "__main__":
    for count in (10_000, 50_000, 100_000):
        benchmark(count)
