from datetime import datetime, timedelta, timezone
import sqlite3
from contextlib import closing
from types import SimpleNamespace

import pytest
import requests

from chives_data import public_data, public_samples
from chives_data.service import GatewayService


@pytest.mark.parametrize("dataset,args,body,text", [
    ("sec_filings", {"code":"320193"}, {"filings":{"recent":{"form":["10-K"],"accessionNumber":["123-01"],
      "primaryDocument":["example.htm"],"filingDate":["2025-03-01"],"reportDate":["2024-12-31"]}}}, ""),
    ("cftc_positions", {"code":"067651"}, [{"report_date_as_yyyy_mm_dd":"2025-03-04","open_interest_all":"32","cftc_contract_market_code":"067651"}], ""),
    ("hk_hibor", {}, {"header":{"success":True},"result":{"records":[{"end_of_day":"2025-03-14","ir_overnight":2,"ir_9m":None}]}}, ""),
    ("ecb_fx", {"code":"USD"}, {}, "TIME_PERIOD,OBS_VALUE\n2025-03-01,1.07"),
])
def test_offline_across_restart(monkeypatch, tmp_path, dataset, args, body, text):
    path=tmp_path/"本地 % # 1.sqlite"
    monkeypatch.setenv("CHIVES_PUBLIC_SAMPLES",str(path))
    start=datetime(2025,4,5,18,tzinfo=timezone.utc)
    def call(hours=0, **changes):
        return GatewayService(now=lambda:start+timedelta(hours=hours)).call(
            "public_market_data",{"dataset":dataset,"limit":2,**args,**changes})
    def reply(url,*a,**kw):
        return SimpleNamespace(url=url, json=lambda:body,text=text,raise_for_status=lambda:None)
    monkeypatch.setattr(public_data.requests,"get",reply)
    initial=call()
    assert initial["status"]=="ok" and not initial["stale"] and path.exists()
    def fail(*a,**kw):
        raise requests.exceptions.SSLError("not-public-detail")
    monkeypatch.setattr(public_data.requests,"get",fail)
    older=call(36)
    assert older["stale"] and older["status"]=="partial" and older["data"]==initial["data"]
    assert older["as_of"]==initial["as_of"] and "历史参考" in older["basis"][0]["note"]
    assert "TLS" in older["missing"][0]["reason"] and "not-public-detail" not in str(older)
    assert call(36,limit=1)["status"]=="unavailable"
    assert call(49)["status"]=="unavailable" and call(-1)["status"]=="unavailable"
    if dataset=="ecb_fx":
        assert call(36,code="JPY")["status"]=="unavailable"
    path.write_bytes(b"broken")
    assert call(36)["status"]=="unavailable"
    monkeypatch.setattr(public_data.requests,"get",reply)
    assert call(36)["status"]=="ok"


def test_retention_and_scope(tmp_path,monkeypatch):
    path=tmp_path/"samples.sqlite"
    monkeypatch.setenv("CHIVES_PUBLIC_SAMPLES",str(path))
    assert public_samples.sample_key("other","USD","",None,1) is None
    now=datetime.now(timezone.utc)
    payload=dict(status="ok",stale=False,data={"rows":[1]},as_of="2025-01-01")
    for i in range(130):
        public_samples.retain(str(i),payload,now)
    public_samples.retain("old",dict(payload,stale=True),now)
    public_samples.retain("large",dict(payload,data={"rows":["x"*140000]}),now)
    with closing(sqlite3.connect(path)) as db:
        assert {r[0] for r in db.execute("select id from samples")}=={str(i) for i in range(2,130)}


def test_gateway_fallback_and_recovery(tmp_path, monkeypatch):
    from chives_data.daemon import GatewayDaemon
    from chives_data.mcp_server import forward_call
    monkeypatch.setenv("CHIVES_PUBLIC_SAMPLES",str(tmp_path/"observations.sqlite"))
    args={"dataset":"ecb_fx","code":"USD","limit":1}
    clock=[0]
    value=[1.05]
    def reply(url,*args,**kwargs):
        if not value:
            raise requests.ReadTimeout("not-public-detail")
        return SimpleNamespace(url=url, text=f"TIME_PERIOD,OBS_VALUE\n2025-03-01,{value[0]}",raise_for_status=lambda:None)
    monkeypatch.setattr(public_data.requests,"get",reply)
    def run(server):
        return forward_call("public_market_data",args,port=server.port)
    with GatewayDaemon(GatewayService(clock=lambda:clock[0]),port=0) as server:
        first=run(server)
        assert first["status"]=="ok"
        value.clear()
        clock[0]+=1801
        older=run(server)
        assert older["status"]=="partial" and older["stale"] and older["data"]==first["data"]
    with GatewayDaemon(port=0) as server:
        cached=run(server)
        assert cached["status"]=="partial" and cached["stale"] and cached["as_of"]==first["as_of"]
        assert "超时" in cached["missing"][0]["reason"]
        value.append(1.06)
        fresh=run(server)
        assert not fresh["stale"] and fresh["data"]["rows"][0]["value"]==1.06


def test_hkma_mandatory_segment_and_observation_dates(monkeypatch,tmp_path):
    monkeypatch.setenv("CHIVES_PUBLIC_SAMPLES",str(tmp_path/"hk.sqlite"))
    rows=[{"end_of_day":"2025-03-12","ir_1m":3.1},
          {"end_of_day":"2025-03-14","ir_overnight":0.0,"ir_9m":None},
          {"end_of_day":"2025-03-13","ir_1w":3.2}]
    def reply(url,params,**kwargs):
        assert params==dict(segment="hibor.fixing",pagesize=2,sortby="end_of_day",sortorder="desc")
        return SimpleNamespace(url=url,json=lambda:dict(header=dict(success=True),result=dict(records=rows)),
                               raise_for_status=lambda:None)
    monkeypatch.setattr(public_data.requests,"get",reply)
    result=GatewayService().call("public_market_data",dict(dataset="hk_hibor",limit=2))
    assert result["status"]=="ok" and result["as_of"]=="2025-03-14"
    assert result["data"]["rows"]==rows[1:] and result["data"]["segment"]=="hibor.fixing"
    assert result["data"]["rows"][0]["ir_9m"] is None
    monkeypatch.setenv("CHIVES_PUBLIC_SAMPLES",str(tmp_path/"empty.sqlite"))
    rows[:]=[{"end_of_day":"2025-03-14","ir_9m":None}]
    assert GatewayService().call("public_market_data",dict(dataset="hk_hibor",limit=2))["status"]=="unavailable"

def test_sec_disclosure_dates_and_malformed_refresh(tmp_path, monkeypatch):
    monkeypatch.setenv("CHIVES_PUBLIC_SAMPLES", str(tmp_path / "samples.sqlite"))
    table = dict(form=["10-K", "8-K"], accessionNumber=["123-01", "123-02"],
                 primaryDocument=["example.htm", "xslF345X06/form4.xml"],
                 filingDate=["2025-03-01", "2025-03-03"], reportDate=["2024-12-31", ""])
    body = {"filings": {"recent": table}}
    def reply(url, **kwargs):
        return SimpleNamespace(url=url, json=lambda: body, raise_for_status=lambda: None)
    monkeypatch.setattr(public_data.requests, "get", reply)
    def load(hour):
        return GatewayService(now=lambda: datetime(2025,4,5,hour,tzinfo=timezone.utc)).call(
            "public_market_data", dict(dataset="sec_filings", code="320193", limit=2))
    first = load(1)
    assert first["status"] == "ok" and first["as_of"] == "2025-03-03"
    assert first["data"]["rows"][0]["url"].endswith("/12302/xslF345X06/form4.xml")
    table["filingDate"][1] = "2025-02-30"
    old = load(2)
    assert old["status"] == "partial" and old["stale"] and old["data"] == first["data"]
    table["filingDate"][1] = "2025-03-03"
    table["primaryDocument"][0] = "xslF345X06/../example.htm"
    old = load(3)
    assert old["status"] == "partial" and old["stale"] and old["data"] == first["data"]


def test_ecb_order_and_invalid_refresh(monkeypatch,tmp_path):
    monkeypatch.setenv("CHIVES_PUBLIC_SAMPLES",str(tmp_path/"fx.sqlite"))
    header="TIME_PERIOD,OBS_VALUE,CURRENCY,CURRENCY_DENOM,FREQ\n"
    latest="2025-03-04,1.07,USD,EUR,D"
    records=[latest,latest,"2025-03-03,1.06,USD,EUR,D","2025-03-02,1.04,USD,EUR,D"]
    def reply(url,*args,**kwargs):
        return SimpleNamespace(url=url,text=header+"\n".join(records),raise_for_status=lambda:None)
    monkeypatch.setattr(public_data.requests,"get",reply)
    def read():
        return GatewayService().call("public_market_data",dict(dataset="ecb_fx",code="USD",limit=2))
    first=read()
    assert first["status"]=="ok" and first["as_of"]=="2025-03-04"
    assert first["data"]["rows"]==[dict(date="2025-03-03",value=1.06),dict(date="2025-03-04",value=1.07)]
    for bad in ("2025-03-04,1.08,USD,EUR,D","invalid,1,USD,EUR,D","2025-03-05,2,JPY,EUR,D",
                "2025-03-05,2,USD,GBP,D","2025-03-05,2,USD,EUR,M",
                *[f"2025-03-05,{rate},USD,EUR,D" for rate in ("0","-1","NaN","Inf")]):
        records[:]=[latest,bad]
        result=read()
        assert result["status"]=="partial" and result["stale"] and result["data"]==first["data"],bad


@pytest.mark.parametrize("dataset,args,valid,invalid", [
    ("cftc_positions", {"code":"067651"},
     {"report_date_as_yyyy_mm_dd":"2025-03-04T00:00:00.000","open_interest_all":"32","cftc_contract_market_code":"067651"},
     [{"report_date_as_yyyy_mm_dd":"2025-02-30"}, {"open_interest_all":"-7"},
      {"open_interest_all":"not-a-number"}, {"cftc_contract_market_code":"000000"},
      {"comm_positions_long_all":"NaN"}]),
    ("hk_hibor", {}, {"end_of_day":"2025-03-04","ir_overnight":0.0,"ir_1w":2.1},
     [{"ir_1w":True},{"ir_1w":10**400},{"ir_1w":"invalid"},{"ir_1w":float("inf")},{"end_of_day":"2025-03-04T12:00:00"}]),
])
def test_invalid_series_never_replace_success(tmp_path,monkeypatch,dataset,args,valid,invalid):
    path=tmp_path/"data.sqlite"
    monkeypatch.setenv("CHIVES_PUBLIC_SAMPLES",str(path))
    now=datetime(2025,4,5,18,tzinfo=timezone.utc)
    data={}
    def reply(url,params=None,**kwargs):
        if dataset=="cftc_positions":
            assert params["cftc_contract_market_code"]=="067651"
            assert "cftc_contract_market_code" in params["$select"].split(",")
        body=[dict(data)] if dataset=="cftc_positions" else dict(header=dict(success=True),result=dict(records=[dict(data)]))
        return SimpleNamespace(url=url,json=lambda:body,raise_for_status=lambda:None)
    monkeypatch.setattr(public_data.requests,"get",reply)
    def query(changes,hours):
        data.clear()
        data.update(valid,**changes)
        return GatewayService(now=lambda:now+timedelta(hours=hours)).call(
            "public_market_data",dict(dataset=dataset,limit=2,**args))
    assert query(invalid[0],0)["status"]=="unavailable"
    good=query({},0)
    assert good["status"]=="ok" and not good["stale"]
    for change in invalid:
        old=query(change,3)
        assert old["status"]=="partial" and old["stale"] and old["data"]==good["data"],change
    assert query(invalid[-1],49)["status"]=="unavailable"


def test_cftc_official_weekly_file_fallback(monkeypatch, tmp_path):
    monkeypatch.setenv("CHIVES_PUBLIC_SAMPLES", str(tmp_path / "samples.sqlite"))
    def reply(url, **kwargs):
        if "publicreporting" in url:
            response = requests.Response()
            response.status_code = 403
            raise requests.HTTPError(response=response)
        assert url == "https://www.cftc.gov/dea/newcot/deafut.txt"
        return SimpleNamespace(
            url=url, raise_for_status=lambda: None,
            text='"WTI-PHYSICAL - NYMEX",261216,2026-12-16,067651,NYME,01,067,1832155,280767,251943,557366,928805,966680',
        )
    monkeypatch.setattr(public_data.requests, "get", reply)
    result = GatewayService().call("public_market_data", dict(dataset="cftc_positions", code="067651", limit=2))
    assert result["status"] == "partial" and not result["stale"]
    assert result["as_of"] == "2026-12-16"
    assert result["data"]["rows"][0]["open_interest_all"] == "1832155"
    assert len(result["data"]["rows"]) == 1
