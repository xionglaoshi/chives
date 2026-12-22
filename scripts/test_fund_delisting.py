from datetime import date, datetime
import json
from pathlib import Path
import runpy
import unittest


collector = runpy.run_path(str(Path(__file__).with_name("collect-fund-delisting.py")))
OBSERVED = datetime.fromisoformat("2026-10-28T19:00:00+08:00")
DECISION = "终止上市决定日期：2026年9月21日。"
START = "公司股票于2026年9月30日复牌并进入退市整理期。"
CODE = "证券代码：301139"
URL = "https://static.cninfo.com.cn/finalpage/2026-10-28/1000.PDF"


class DelistingCollectorTest(unittest.TestCase):
    def notice(self, text):
        return collector["parse_notice"]("301139.SZ", URL, OBSERVED.date(), OBSERVED, b"original", CODE + text)

    def test_forecast_does_not_close_interval(self):
        notice = self.notice(DECISION + START + "公司预计将于2026年10月28日被摘牌。")
        self.assertEqual(notice.starts_on, "2026-09-30")
        self.assertIsNone(notice.removed_on)
        confirmed = self.notice(DECISION + START + "摘牌日期：2026年10月28日。")
        self.assertEqual(confirmed.removed_on, "2026-10-28")

    def test_unknown_or_conflicting_phase_is_pending(self):
        for text in (DECISION, DECISION + START + "公司股票不进入退市整理期。",
                     DECISION + START + "公司股票于2026年9月29日起进入退市整理期。"):
            with self.subTest(text=text), self.assertRaises(ValueError):
                self.notice(text)
        direct = self.notice(DECISION + "公司股票不进入退市整理期。")
        self.assertIsNone(direct.starts_on)
        self.assertIsNone(direct.removed_on)

    def test_search_archive_rejects_incomplete_pages(self):
        class Source:
            def announcement_page(self, *args, **kwargs):
                return json.dumps({"totalAnnouncement": 1, "announcements": [], "hasMore": False})

        pages = []
        with self.assertRaisesRegex(ValueError, "总数不符"):
            collector["query_filings"](Source(), date(2026, 9, 1), OBSERVED.date(), pages)
