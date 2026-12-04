from sources import *
from returns import daily_returns, mainland_closed, chart_sessions

def emerging(pool,pop,broker,asof):
    ranked=[]
    for c in set(pool)|set(pop)|set(broker):
        net,ratio,_,last,_=pool.get(c,(0,0,0,0,0))
        shift=pop.get(c,{}).get('baselineGain') or 0
        recent=broker.get(c,{}).get('recent',0)
        signals=[]
        if net>0 and last and last>max(0,(net-last)/4):signals.append('大单流入加速')
        if shift>=10:signals.append(f'人气较基准升{shift}位')
        if recent:signals.append(f'近7日{recent}家正面评级')
        if shift>0 and signals:
            ranked.append(((len(signals),min(shift,100)/100+min(recent,5)/5+max(0,min(ratio,5))/5),
                 row(c,f'+{shift}位',' · '.join(signals),'https://quote.eastmoney.com/'+('sh' if c.startswith('6') else 'bj' if c[0] in '489' else 'sz')+c+'.html',rankGain=shift)))
    return board('新晋热点榜','资金加速、人气跃升、近期券商正面评级，仅列人气排名上升的股票，多项信号优先。人气比较当前排名与此前第6至30天均值，至少15天有效记录。按信号数及强度排序。',POPULAR,[r for _,r in sorted(ranked,key=lambda x:x[0],reverse=True)],asof)

def enrich(boards):
    def stock(c):
        partial={}
        sym=('sh' if c.startswith('6') else 'bj' if c[0] in '489' else 'sz')+c
        try:
            result=get('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get',dict(param=f'{sym},day,,,40,qfq')).json()['data'][sym]
            days=result.get('qfqday') or result['day']
            days=[d for d in days if mainland_closed(date.fromisoformat(d[0]))]
            if days and 0<=(TODAY-date.fromisoformat(days[-1][0])).days<=10:
                partial=daily_returns([(date.fromisoformat(d[0]),d[2]) for d in days], '腾讯日线')
                # Turnover is optional and must not discard an otherwise usable price series.
                qt=result.get('qt',{}).get(sym,[])
                if len(qt)>44 and num(qt[44]) and num(qt[3]):
                    shares=float(qt[44])*1e8/float(qt[3])
                    for n in (5,30):
                        if len(days)>=n and all(len(d)>5 and num(d[5]) is not None for d in days[-n:]):
                            partial['t'+str(n)]=round(100*sum(float(d[5])*100 for d in days[-n:])/shares,2)
                return c,partial
        except (ValueError,TypeError,KeyError,IndexError,ZeroDivisionError,requests.RequestException):
            pass
        # Tencent may return only the latest day for a listed Beijing security.
        # Verify identity and a complete adjusted daily series before using another source.
        try:
            data=get('https://push2his.eastmoney.com/api/qt/stock/kline/get',dict(
                secid=('1.' if sym.startswith('sh') else '0.')+c,klt=101,fqt=1,lmt=45,end=TODAY.strftime('%Y%m%d'),
                fields1='f1,f2,f3,f4,f5,f6',fields2='f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61'
            )).json()['data']
            obs=[(date.fromisoformat(parts[0]),float(parts[2])) for line in data['klines'] for parts in [line.split(',')]]
            obs=[(day,value) for day,value in obs if mainland_closed(day)]
            if data['code']==c and obs and 0<=(TODAY-obs[-1][0]).days<=10:
                return c,daily_returns(obs,'东方财富前复权日线')
        except (ValueError,TypeError,KeyError,IndexError,requests.RequestException):
            pass
        # Compute price performance independently of the optional turnover feed.
        try:
            suffix='SS' if sym.startswith('sh') else 'SZ'
            if not sym.startswith('bj'):
                chart=get('https://query1.finance.yahoo.com/v8/finance/chart/'+c+'.'+suffix,dict(range='3mo',interval='1d'),overseas=True).json()['chart']['result'][0]
                obs=[(day,close) for day,close,_ in chart_sessions(chart)]
                if obs and 0<=(TODAY-obs[-1][0]).days<=10:
                    return c,daily_returns(obs,'Yahoo Finance 日线')
        except (ValueError,TypeError,KeyError,IndexError,requests.RequestException):
            pass
        try:
            days=get('https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/MoneyFlow.ssl_qsfx_zjlrqs',dict(daima=sym,page=1,num=35,sort='opendate',asc=0)).json()
            days=[d for d in days if mainland_closed(date.fromisoformat(d['opendate']))]
            if not days or (TODAY-date.fromisoformat(days[0]['opendate'])).days>7:return c,partial
            return c,{'priceDate':days[0]['opendate'],'priceSource':'新浪日涨跌幅连乘',
                      **({'priceBaseDate':days[5]['opendate']} if len(days)>5 else {}),
                      **{'r'+str(n):round(100*(math.prod(1+float(d['changeratio']) for d in days[:n])-1),2) for n in (5,30) if len(days)>=n}}
        except (ValueError,TypeError,KeyError,IndexError,requests.RequestException):
            return c,partial
    data=dict(parallel(stock,{r['code'] for b in boards for r in b['rows'] if r['code'] in NAMES},5))
    for b in boards:
        for r in b['rows']:r.update(data.get(r['code'],{}))
