import json
from datetime import date, datetime, timedelta
from decimal import Decimal
from urllib.parse import parse_qs, urlparse
from xml.etree.ElementTree import Element, SubElement, tostring

import pytest

from cn_daily_store.db import SHANGHAI, connect, init_schema, names_on
from cn_daily_store.name_history import research_names_on
from cn_daily_store import published_names
from cn_daily_store.published_names import read_table


def test_market_table_reads_whole_and_split_columns_and_requires_the_printed_date():
    page = Element("page")

    def word(x, y, text, width=4):
        SubElement(page, "{http://www.w3.org/1999/xhtml}word", {
            "xMin": str(x), "yMin": str(y), "xMax": str(x + width),
        }).text = text

    word(50, 40, "2026年6月22日")
    for i in range(8):
        y = 120 + i * 6
        word(31, y, str(600010 + i), 12)
        word(46, y + 1, "华夏银行")
        word(69, y, "8.")
        word(74, y, "30")
        for column, digit in enumerate(str(300001 + i)):
            word(151 + column * 1.81, y, digit)
        word(166, y + 1, "特锐德")
        for column, digit in enumerate(("4", "0.", "3", "6")):
            word(184 + column * 1.81, y, digit)
    rows, conflicts = read_table(tostring(page), date(2026, 6, 22))
    assert len(rows) == 16
    assert not conflicts
    assert rows["600010.SH"] == ("华夏银行", Decimal("8.30"))
    assert rows["300001.SZ"] == ("特锐德", Decimal("40.36"))
    with pytest.raises(ValueError, match="版头"):
        read_table(tostring(page), date(2026, 6, 23))


def test_published_names_remain_research_only_and_reject_conflicting_pages(tmp_path):
    conn = connect(tmp_path / "daily.sqlite")
    try:
        init_schema(conn)
        day = "2026-06-22"
        received = datetime(2026, 12, 10, 7, tzinfo=SHANGHAI)
        conn.executemany("INSERT INTO published_name_archive VALUES(?,?,?,?,?)", [
            ("1" * 64, day, received.isoformat(timespec="microseconds"), "publisher", "a" * 64),
            ("2" * 64, day, (received + timedelta(hours=1)).isoformat(timespec="microseconds"), "publisher", "a" * 64),
        ])
        conn.executemany("INSERT INTO published_name VALUES(?,?,?,?)", [
            ("1" * 64, "600010.SH", "包钢股份", "3.10"),
            ("2" * 64, "600010.SH", "不同简称", "3.10"),
            ("2" * 64, "600015.SH", "华夏银行", "8.30"),
        ])
        assert research_names_on(conn, day, as_of=received - timedelta(seconds=1)) == ({}, None)
        assert research_names_on(conn, day, as_of=received)[0] == {"600010.SH": "包钢股份"}
        after = received + timedelta(hours=1)
        assert research_names_on(conn, day, as_of=after)[0] == {"600015.SH": "华夏银行"}
        assert research_names_on(conn, "2026-06-23", as_of=after) == ({}, None)
        assert names_on(conn, day, as_of=after) == {}
    finally:
        conn.close()


def test_margin_pages_keep_the_historical_abbreviation_and_reject_mixed_or_repeated_pages(monkeypatch):
    monkeypatch.setattr(published_names, "MARGIN_PAGE_SIZE", 2)
    dates = {"20260622": "交运股份", "20261208": "久事动娱"}

    class Client:
        corrupt = None

        def get_text(self, url, headers):
            query = parse_qs(urlparse(url).query)
            day, = query["detailsDate"]
            page, = query["pageHelp.pageNo"]
            assert query["pageHelp.beginPage"] == query["pageHelp.endPage"] == [page]
            rows = [("600676", dates[day]), ("510050", "50ETF")] if page == "1" else [
                ("600750", "XD华润江"), ("600251", "冠农股份"),
            ]
            if self.corrupt == "repeat" and page == "2":
                rows[0] = "600676", "不同名称"
            date_on_row = "20260623" if self.corrupt == "day" and page == "2" else day
            if self.corrupt == "partial" and page == "2":
                rows.pop()
            return json.dumps({"detailsDate": day, "tabType": "mxtype", "pageHelp": {
                "total": 4, "pageSize": 2, "pageNo": int(page),
            }, "result": [{"opDate": date_on_row, "stockCode": code, "securityAbbr": name} for code, name in rows]})

    client = Client()
    for day, name in dates.items():
        names, pages = published_names._margin_pages(client, day)
        assert names == {"600676.SH": name, "600251.SH": "冠农股份"}
        assert len(pages) == 2
    for error, message in (("repeat", "跨日或重复"), ("day", "跨日或重复"), ("partial", "分页不完整")):
        client.corrupt = error
        with pytest.raises(ValueError, match=message):
            published_names._margin_pages(client, "20260622")


def test_collateral_names_check_page_day_board_and_conflicting_rows():
    def row(symbol, name, venue="沪Ａ"):
        return f"<tr><td>{venue}</td><td>{symbol}</td><td>{name}</td><td>0</td><td>A</td></tr>"

    page = "<h3>沪市可充抵保证金证券名单（20261208）</h3><table>" + "".join([
        row("600009", "上海 机场"),
        row("600051", "*ST样本"), row("600051", "另一个简称"),
        row("000002", "万科A"), row("510050", "50ETF"),
        row("600020", "XD测试"),
    ]) + "</table>"
    assert published_names.read_collateral_names(page, date(2026, 12, 8)) == {"600009.SH": "上海机场"}
    with pytest.raises(ValueError, match="日期"):
        published_names.read_collateral_names(page, date(2026, 12, 9))


def test_hongta_names_check_board_and_skip_different_names_on_duplicate_codes():
    text = """
 市 场 证券代码 证券名称 折算率
 沪Ａ  600009 上海 机场 0.60
 沪Ａ  600051 *ST 样本 0.00
 沪Ａ  600051 另一简称 0.50
 沪Ａ  600074 XD测试 0.20
 深Ａ  600123 错误市场 0.30
 深Ａ  000002 万科A 0.40
 京Ａ  920001 纬达光电 0.50
 """
    assert published_names.read_hongta_collateral_names(text) == {
        "600009.SH": "上海机场", "000002.SZ": "万科A",
    }
    with pytest.raises(ValueError, match="表头"):
        published_names.read_hongta_collateral_names("沪Ａ 600009 上海机场 0.60")


def test_hongta_confirmation_requires_same_dated_notice_and_attachment(tmp_path, monkeypatch):
    day = date(2026, 12, 7)
    url = "https://www.hongtastock.com/htyw/xyyw/rzrjggxx/kcdbzjzqxx/202612/20261207_37916.html"
    notice, pdf = tmp_path / "notice.html", tmp_path / "attachment.pdf"
    pdf.write_bytes(b"%PDF-fixture")
    body = (
        '<p>2026年12月7日</p>'
        '<a href="/file/htzq/htzq/file/20261207/123.pdf">可充抵保证金证券20261207</a>'
    )
    notice.write_text(body)
    confirmation = published_names.CollateralConfirmation(url, notice, pdf)
    archive = tmp_path / "sources"
    monkeypatch.setattr(published_names.shutil, "which", lambda _: "/fake/pdftotext")
    from types import SimpleNamespace
    data = "市场 证券代码 证券名称 折算率\n" + "\n".join(
        f"沪A {600000+i} 测试证据 0.00" for i in range(1000)
    )
    monkeypatch.setattr(published_names.subprocess, "run", lambda *args, **kwargs: SimpleNamespace(stdout=data.encode()))
    names, proof = published_names._hongta_confirmation(archive, confirmation, day)
    assert len(names) == 1000 and proof["anchorSession"] == day.isoformat()
    assert (archive / (proof["confirmationPdfSha256"] + ".pdf")).read_bytes() == pdf.read_bytes()
    assert published_names._hongta_confirmation(archive, confirmation, day) == (names, proof)
    assert len(list(archive.iterdir())) == 2
    daily_list = (
        '<div class="articleTitle" style="color:">可充抵保证金证券名单</div>'
        '<div class="articleTime"><span>日期：2026-12-07</span></div>'
        '<a class="pdf" href="/file/htzq/htzq/file/20261207/123.pdf">可充抵保证金证券名单20261207.pdf</a>'
    )
    notice.write_text(daily_list)
    assert published_names._hongta_confirmation(archive, confirmation, day)[0] == names
    notice.write_text(daily_list.replace('日期：2026-12-07', '日期：2026-12-06'))
    with pytest.raises(ValueError, match="披露日期"):
        published_names._hongta_confirmation(archive, confirmation, day)
    notice.write_text(body.replace("file/20261207/", "file/20261208/"))
    with pytest.raises(ValueError, match="附件日期"):
        published_names._hongta_confirmation(archive, confirmation, day)
    with pytest.raises(ValueError, match="公告原址"):
        published_names._hongta_confirmation(archive, confirmation, date(2026, 12, 8))
