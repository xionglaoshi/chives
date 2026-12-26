from cn_l2_mcp import service


def test_time_and_day_parsing():
    assert service._time_int("09:30") == 93000000
    assert service._time_int("093000") == 93000000
    assert service._time_int("09:30:00.001") == 93000001
    assert service._day("20241202") == "2024-12-02"
    assert service._day("2024-12-02") == "2024-12-02"


def test_code_pred_handles_suffix_and_bare_code():
    assert "600519%" in service._code_pred("600519")
    assert "600519.SH" in service._code_pred("600519.sh")
    try:
        service._code_pred("bad")
    except ValueError:
        pass
    else:
        raise AssertionError("invalid code accepted")


def test_archive_info_has_coverage_and_streams():
    result = service.archive_info()
    assert result["ok"] is True
    data = result["data"]
    assert data["coverage"]["trading_days"] == 2424
    assert set(data["streams"]) == {"quotes", "orders", "trades"}
    assert "复合" in result["data"]["usage"]["复合策略"]
