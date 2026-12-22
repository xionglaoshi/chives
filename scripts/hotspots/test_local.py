import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, mock
import generate


class LocalBoards(TestCase):
    def test_first_partial_refresh_and_last_good_file(self):
        with TemporaryDirectory() as tmp:
            folder=Path(tmp)
            sample=dict(asOf='2026-12-04',note='隔离',rows=[dict(code='600001',name='样本',metric='+1.20%',r5=0)])
            good=generate.publish(folder,{'in':sample},{})
            self.assertNotIn('in',good['missing'])
            self.assertEqual(len(good['missing']),7)
            original=(folder/'in.json').read_bytes()
            self.assertFalse((folder/'out.json').exists())
            self.assertEqual(json.loads(original)['board']['columns'],generate.DEFINITIONS['in']['columns'])
            bad=generate.publish(folder,{'in':dict(sample,rows=[dict(sample['rows'][0],r5=None)])},{})
            self.assertIn('in',bad['missing'])
            self.assertEqual(original,(folder/'in.json').read_bytes())
    def test_collector_calls_sources_and_does_not_require_browser_or_release_files(self):
        sample=dict(note='隔离',asOf='2026-12-04',rows=[dict(code='600001',name='样本',metric='1',r5=0,r30=7)])
        with TemporaryDirectory() as tmp, mock.patch.multiple(generate.sources,**{k:mock.Mock(side_effect=OSError('offline')) for k in ['flows','popular','authors','private']}), mock.patch.object(generate.sources,'ratings',return_value=(sample,{})) as fetch, mock.patch.object(generate,'world',side_effect=OSError()), mock.patch.object(generate,'enrich') as enrich:
            self.assertNotIn('rating',generate.collect(Path(tmp))['missing'])
            fetch.assert_called_once();enrich.assert_called_once()

    def test_short_primary_history_uses_verified_secondary_prices(self):
        import analytics
        from datetime import date, datetime, timedelta
        from functools import partial
        from returns import mainland_closed
        code='920045'
        today=date(2026,12,8)
        weekdays=[today-timedelta(days=i) for i in reversed(range(60))]
        days=[day.isoformat() for day in weekdays if day.weekday()<5][-40:]
        def fetch(url,params):
            if 'gtimg' in url:
                data={'bj'+code:{'day':[[days[-1],'1','1']]}}
            elif 'eastmoney' in url:
                data={'code':code,'klines':[f'{day},1,{n+1}' for n,day in enumerate(days)]}
            else:
                raise AssertionError(url)
            return mock.Mock(json=lambda:{'data':data})
        for hour, expected_day, expected_return in (('14:59','2026-12-07',333.33),('15:00','2026-12-08',300)):
            with self.subTest(clock=hour):
                board={'rows':[{'code':code}]}
                now=datetime.fromisoformat(f'2026-12-08T{hour}:00+08:00')
                with mock.patch.object(analytics,'get',side_effect=fetch), \
                     mock.patch.object(analytics,'TODAY',today), \
                     mock.patch.object(analytics,'mainland_closed',partial(mainland_closed,at=now)), \
                     mock.patch.dict(analytics.NAMES,{code:'样本'}):
                    analytics.enrich([board])
                self.assertEqual(board['rows'][0]['priceDate'],expected_day)
                self.assertEqual(board['rows'][0]['r30'],expected_return)
                self.assertEqual(board['rows'][0]['priceSource'],'东方财富前复权日线')

    def test_five_session_return_crosses_weekends_and_filters_intraday_bars(self):
        from datetime import date, datetime
        from returns import daily_returns, mainland_closed, chart_sessions
        dates=[date.fromisoformat('2026-12-'+d) for d in ('01','02','03','04','07','08')]
        points=list(zip(dates,[100,80,75,70,95,90],strict=True))
        self.assertEqual(daily_returns(points,'样本')['r5'],-10)
        with self.assertRaises(ValueError):
            daily_returns(points[1:],'样本')
        self.assertFalse(mainland_closed(dates[-1],datetime.fromisoformat('2026-12-08T14:59:00+08:00')))
        self.assertTrue(mainland_closed(dates[-1],datetime.fromisoformat('2026-12-08T15:00:00+08:00')))
        ts=lambda day,hh:int(datetime.fromisoformat(f'{day}T{hh}:00:00-05:00').timestamp())
        chart={'timestamp':[ts(d,'10') for d in dates],'meta':{'exchangeTimezoneName':'America/New_York',
               'currentTradingPeriod':{'regular':{'end':ts(dates[-1],'13')}}}, # early close
               'indicators':{'quote':[{'volume':[3]*6,'close':[8]*6}],'adjclose':[{'adjclose':[100,80,75,70,95,90]}]}}
        before=chart_sessions(chart,datetime.fromisoformat('2026-12-08T12:59:00-05:00'))
        after=chart_sessions(chart,datetime.fromisoformat('2026-12-08T13:00:00-05:00'))
        self.assertEqual(len(before),5)
        self.assertEqual(daily_returns([(d,c) for d,c,_ in after],'ETF')['r5'],-10)
