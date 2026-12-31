"""Fault injection for the supervisor. Never touches a live account or sends a notification."""
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import json
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.trading_guard import TradingGuard, phase, assess, SHANGHAI, local

CAL = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']


def at(hm):
    return datetime.fromisoformat("2026-12-31T" + hm).replace(tzinfo=SHANGHAI).timestamp()


def account(hm='09:30', **args):
    return dict(dict(id='bot', name='模拟', observed=at(hm), enabled=True, minute=True,
                     lastEntry=599, risk=True, opening=False), **args)


class TradingGuardTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root / 'trade_calendar.json').write_text(json.dumps(CAL))
        self.guard = TradingGuard(self.root)
        self.addCleanup(self.guard.close)
        mock = patch('scripts.trading_guard.subprocess.Popen')
        self.launch = mock.start()
        self.addCleanup(mock.stop)
        self.launch.return_value.poll.return_value = None

    def pulse(self, hm, *rows, pid=10):
        data = dict(at=at(hm), pid=pid, accounts=list(rows))
        (self.root / 'trading-pulse.json').write_text(json.dumps(data))
        return self.guard.tick(pid, at(hm))

    def test_calendar(self):
        for hm, state in [('08:49','休市'),('08:50','盘前'),('09:30','上午'),('11:31','午休'),
                          ('12:55','午后准备'),('13:00','下午'),('15:00','收盘核对'),('15:05','休市')]:
            self.assertEqual(phase(local(at(hm)), CAL), state)
        self.assertEqual(phase(local(at('10:00')), ['2026-12-28','2027-01-04']), '休市')
        self.assertEqual(phase(local(at('10:00')), CAL[:-1]), '日历待核')

    @patch('scripts.trading_guard.sys.platform','darwin')
    def test_caffeinate(self):
        self.pulse('08:52',account())
        self.pulse('09:23',account())
        self.assertEqual(self.launch.call_count,1)
        self.assertEqual(self.launch.call_args.args[0][:3],['/usr/bin/caffeinate','-i','-w'])
        self.pulse('11:31',account())
        self.launch.return_value.terminate.assert_called_once()
        self.pulse('13:10')
        self.assertEqual(self.launch.call_count,1)
        self.launch.side_effect=OSError('test')
        self.pulse('13:11',account())
        self.assertEqual(self.guard.state['power'],'防休眠失败')

    def test_preflight_disabled_and_paused(self):
        self.pulse('09:05',account(blocked='缺上期账本'))
        self.pulse('09:05:12',account(blocked='缺上期账本'))
        self.assertEqual(len(self.guard.state['events']),1)
        self.pulse('09:06',account())
        self.assertIn('已恢复',self.guard.state['events'][-1]['text'])
        self.pulse('09:07',account(enabled=False,blocked='策略已关闭'))
        self.assertTrue(self.guard.state['accounts']['bot']['issue'])
        self.pulse('09:08')
        self.assertFalse(self.guard.state['accounts'])

    def test_fresh_server_stale_account(self):
        for hm in ['10:00','10:00:10','10:00:25']:
            self.assertFalse(self.pulse(hm,account(),account('10:00',id='daily',minute=False)))
        state=self.guard.state
        self.assertFalse(state['accounts']['daily']['issue'])
        self.assertTrue(state['accounts']['bot']['issue'])
        self.assertEqual(len(state['events']),1)
        self.guard=TradingGuard(self.root)
        self.pulse('10:00:30',account(),pid=11)
        self.assertEqual(len(self.guard.state['events']),1)
        self.pulse('10:00:40',account('10:00'),pid=11)
        self.assertIn('已恢复',self.guard.state['events'][-1]['text'])

    def test_sparse_flat_and_lunch(self):
        row=account('10:00',risk=False)
        self.assertFalse(assess(row,'上午',at('10:04:59'),False)[1])
        self.assertTrue(assess(row,'上午',at('10:05:46'),False)[1])
        self.assertTrue(assess(account('10:00'),'上午',at('10:01:46'),False)[1])
        self.assertFalse(assess(row,'下午',at('13:01'),False)[1])
        self.assertFalse(assess(account('11:30'),'下午',at('13:01:20'),False)[1])
        self.assertFalse(assess(row,'下午',at('14:59'),False)[1])

    def test_daily_priority_and_bad_quotes(self):
        row=account('09:30',minute=False)
        self.assertFalse(assess(row,'上午',at('09:34'),True)[1])
        self.assertTrue(assess(row,'上午',at('09:34'),False)[1])
        row.update(opening=True)
        self.assertTrue(assess(row,'上午',at('09:30:26'),True)[1])
        row.update(problem='持仓报价未通过核对')
        self.assertIn('报价',assess(row,'上午',at('09:30:10'),True)[1])

    def test_hang_recovery_budget(self):
        self.pulse('09:30',account())
        for hm in ['09:31','09:31:40']:
            self.assertFalse(self.guard.tick(10,at(hm)))
        self.assertTrue(self.guard.tick(10,at('09:32:30')))
        self.assertFalse(self.guard.tick(10,at('09:32:45')))
        self.assertFalse(self.pulse('09:33',account('09:33'),pid=20))
        self.assertFalse(self.guard.tick(20,at('10:03')))
        self.assertTrue(self.guard.tick(20,at('10:05')))
        self.assertFalse(self.guard.tick(20,at('11:15')))
        self.assertFalse(self.guard.tick(20,at('12:15')))
        self.assertEqual(len(self.guard.state['restarts']),2)

    def test_repeated_quote_failure_does_not_restart(self):
        for hm in ['10:01','10:02','10:03','10:04','10:05','10:06']:
            self.assertFalse(self.pulse(hm,account(hm,problem='行情缺失')))
        self.assertEqual(len(self.guard.state['events']),1)
        self.assertTrue(self.pulse('10:07',account(busySince=at('10:02'))))

    def test_restart_during_outage_still_has_a_timeout(self):
        self.pulse('10:05',account('10:05'))
        self.guard.tick(10,at('10:06'))
        self.guard.tick(10,at('10:06:30'))
        self.assertIn('service',self.guard.state['problems'])
        self.guard=TradingGuard(self.root)
        self.assertFalse(self.guard.tick(11,at('10:07')))
        self.assertTrue(self.guard.tick(11,at('10:08:35')))
        self.assertEqual(self.guard.last_error,0)

    def test_wake_gap_no_backfill(self):
        self.pulse('10:58',account('10:58'))
        self.assertFalse(self.pulse('11:17',account('11:17')))
        self.assertIn('中断',self.guard.state['events'][0]['text'])
        self.assertFalse(self.guard.state['problems'])


if __name__ == '__main__':
    unittest.main()
