"""Completed-session research has a wider universe than executable minute entries."""
from datetime import datetime
from pathlib import Path
import sqlite3
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from fund_limit_watch import read_window
from cn_daily_store.session_status import SOURCE


class Observation(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.executescript("""
            CREATE TABLE calendar(date PRIMARY KEY);
            CREATE TABLE securities(code PRIMARY KEY,name,board,list_date);
            CREATE TABLE bars(date,code,high,close,volume);
            CREATE TABLE security_status_archives(session,observed_at,source,sha256,rows);
            CREATE TABLE security_status_rows(archive_sha256,code,trading,st,close,reference_close);
        """)
        dates = [f"2026-12-{n:02d}" for n in [16,17,18,21,22,23,24,25,28,29,30]]
        self.days = dates[-5:]
        self.at = datetime.fromisoformat("2026-12-30T18:10:00+08:00")
        self.db.executemany("INSERT INTO calendar VALUES (?)", [(day,) for day in dates])
        codes = [('600001.SH','样本甲','sh_main','2020-01-01'), ('600002.SH','样本乙','sh_main','2020-01-01'),
                 ('600003.SH','新股','sh_main',self.days[0]), ('300001.SZ','样本丙','chinext','2020-01-01')]
        self.db.executemany("INSERT INTO securities VALUES (?,?,?,?)", codes)
        for d in dates[-6:]:
            self.db.execute("INSERT INTO security_status_archives VALUES (?,?,?,?,?)",
                            (d,d+'T17:00:00+08:00',SOURCE,d,len(codes)))
            for code,_,_,_ in codes:
                high = {'600001.SH':11.06 if d in self.days[::4] else 11.05,
                        '600002.SH':11.06 if d<self.days[0] else 11.05,
                        '600003.SH':11.06, '300001.SZ':12.06}[code]
                close = 11.06 if d==self.days[-1] and code=='600001.SH' else 10
                self.db.execute("INSERT INTO bars VALUES (?,?,?,?,100)",(d,code,high,close))
                self.db.execute("INSERT INTO security_status_rows VALUES (?,?,1,0,?,?)",(d,code,str(close),'10.05'))

    def test_broken_repeat_new_and_rolled_out(self):
        window = read_window(self.db,self.days,self.at)
        self.assertEqual(window['missing'],[])
        stocks = {s['code']:s for s in window['stocks']}
        self.assertEqual(set(stocks),{'600001.SH','300001.SZ'})
        self.assertEqual(stocks['600001.SH']['dates'],self.days[::4])
        self.assertTrue(stocks['600001.SH']['sealed'])
        self.assertEqual(stocks['600001.SH']['latest'],11.06)
        self.assertFalse(stocks['300001.SZ']['main'])
        self.assertEqual(stocks['300001.SZ']['limit'],12.06)
        self.assertFalse(stocks['300001.SZ']['sealed'])

    def test_missing_does_not_shift_or_make_up_quotes(self):
        self.db.execute("DELETE FROM security_status_archives WHERE session=?",(self.days[-1],))
        self.db.execute("DELETE FROM bars WHERE date=? AND code='300001.SZ'",(self.days[1],))
        window = read_window(self.db,self.days,self.at)
        self.assertEqual(window['missing'],[self.days[1],self.days[-1]])
        self.assertFalse(any('latest' in s for s in window['stocks']))
        self.assertNotIn('600002.SH',{s['code'] for s in window['stocks']})
        self.assertEqual(next(x for x in window['stocks'] if x['main'])['dates'],self.days[:1])

    def test_intraday_and_later_observations(self):
        with self.assertRaises(ValueError):
            read_window(self.db,self.days,self.at.replace(hour=14))
        self.assertEqual(read_window(self.db,self.days,self.at.replace(hour=16))['missing'],self.days[-1:])
        with self.assertRaises(ValueError):
            read_window(self.db,self.days[::2],self.at)


if __name__ == '__main__':
    unittest.main()
