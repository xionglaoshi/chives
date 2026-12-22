import asyncio
from datetime import date

import httpx
import pytest

from chives_builtin.market import _fred_table, macro_series

PAGE=b"""<html><table><tr><th>Series ID</th><td>DGS10</td></tr></table>
<table id="data-table-observations"><thead><tr><th>DATE</th><th>VALUE</th></tr></thead>
<tbody><tr><th>2025-01-01</th><td>2.8</td></tr><tr><th>2025-01-02</th><td> 3.1 </td></tr></tbody></table>
<div id="extra-rows">
 #2025-01-03| .
 #2025-01-06| 3.20
 #2025-01-07| 3.31
</div></html>"""
start,end=date(2025,1,2),date(2025,1,6)


def test_window_spans_both_parts_and_ignores_missing():
    assert _fred_table(PAGE,"DGS10",start,end)==[
        {"date":"2025-01-02","value":3.1},{"date":"2025-01-06","value":3.2}]


@pytest.mark.parametrize("old,new",[(b"DGS10",b"GDP"),(b"extra-rows",b"unknown"),
    (b"3.20",b"NaN"),(b"2025-01-06",b"2025-01-02"),(b"3.20",b"3.2|4")])
def test_damaged_or_wrong_series_is_rejected(old,new):
    with pytest.raises(ValueError):
        _fred_table(PAGE.replace(old,new),"DGS10",start,end)


@pytest.mark.parametrize("status",[200,403,429,503])
def test_csv_backup_respects_rate_limit_and_denials(monkeypatch,status):
    requests=[]
    async def get(self,url,**kwargs):
        requests.append(url)
        request=httpx.Request('GET',url,params=kwargs.get('params'))
        if len(requests)==1:
            return httpx.Response(status,content=b'<html>layout changed</html>',request=request)
        return httpx.Response(200,text="DATE,DGS10\n2025-01-02,3.1\n2025-01-03,.\n2025-01-09,4",request=request)
    monkeypatch.setattr(httpx.AsyncClient,"get",get)
    if status in (403,429):
        with pytest.raises(httpx.HTTPStatusError):
            asyncio.run(macro_series("DGS10",start,end))
        assert len(requests)==1
    else:
        result=asyncio.run(macro_series("DGS10",start,end))
        assert result["observations"]==[{"date":"2025-01-02","value":3.1}]
        assert "fredgraph.csv" in result["source"]
