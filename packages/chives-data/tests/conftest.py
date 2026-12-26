"""Give each gateway test a separate store, including services with default paths."""
import pytest


@pytest.fixture(autouse=True)
def isolate_market_stores(tmp_path, monkeypatch):
    monkeypatch.setenv("CN_MACRO_STORE_DB", str(tmp_path / "gateway-macro.sqlite"))
    monkeypatch.setenv("CN_DAILY_STORE_DB", str(tmp_path / "gateway-daily.sqlite"))
    monkeypatch.setattr("chives_data.history_sessions.ROOT", tmp_path / "sessions")
