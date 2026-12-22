from datetime import date
from unittest.mock import Mock
import pytest
from chives_data.service import GatewayService


@pytest.mark.parametrize("key,method,field,value", [
    ("baidu","baidu_valuation","date","value"),
    ("legu","index_valuation","日期","指数"),
])
def test_adapter_accepts_dates_without_exposing_rows(key,method,field,value):
    gateway=GatewayService()
    setattr(gateway.company_sources,method,Mock(return_value=[
        {field: date(2025,1,1), value: 0, "private":"hidden"},
        {field: date(2025,1,2), value: float("nan")},
        {field: None, value: 3},
        {field: "", value: None},
    ]))
    result=gateway.call("free_adapter_probe",{"adapter":key})
    assert result["status"]=="ok" and result["data"]=={"count":1}
    assert "hidden" not in str(result)


def test_adapter_rejects_arbitrary_parameters_and_hides_errors():
    g=GatewayService()
    g.risk.sources.sz_names=Mock(side_effect=RuntimeError("private-example"))
    for args in [{},{"adapter":"szse","url":"https://invalid.test"},{"adapter":[]},{"adapter":"other"}]:
        assert g.call("free_adapter_probe",args)["status"]=="unavailable"
    g.risk.sources.sz_names.assert_not_called()
    result=g.call("free_adapter_probe",{"adapter":"szse"})
    assert result["status"]=="unavailable" and "private-example" not in str(result)


def test_hkex_keeps_stale_flag():
    g=GatewayService()
    g.public.hk_announcements=Mock(return_value={"status":"partial","stale":True,"as_of":"2025-04-03",
        "data":{"announcements":[{"id":"123","title":"sample"}]}})
    result=g.call("free_adapter_probe",{"adapter":"hkex"})
    assert result["stale"] and result["status"]=="partial" and result["data"]["count"]==1
