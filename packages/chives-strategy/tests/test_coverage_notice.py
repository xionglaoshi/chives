"""A later ST archive cannot replace names missing at the decision cutoff."""
from types import SimpleNamespace
from chives_strategy import coverage


def test_name_gap_is_independent_of_status_archive(monkeypatch):
    store = SimpleNamespace(
        universe=lambda day: [],
        listed_universe=lambda day: ["600000.SH", "000001.SZ"],
        name_on=lambda code, day: None,
        research_as_of=None,
        conn=SimpleNamespace(execute=lambda *args: [{"code":"600000.SH"}]),
    )
    for archive, count in [(None,None), ({"600000.SH": True},1),
                           ({"600000.SH": True, "000001.SZ": True, "000002.SZ": True},2)]:
        monkeypatch.setattr(coverage, "status_on", lambda *args, **kwargs:
                            None if archive is None else SimpleNamespace(rows=archive))
        result = coverage.daily_coverage(store, "2026-12-18")
        assert result["status"] == "missing" and result["valid"] == 0 and result["expected"] == 2
        assert result["unknown_names"] == 2
        assert "缺少 2 只证券该日可核对的简称" in result["reason"]
        if count is None:
            assert "ST" not in result["reason"]
        else:
            assert f"其中 {count} 只已有独立 ST 状态归档" in result["reason"]
