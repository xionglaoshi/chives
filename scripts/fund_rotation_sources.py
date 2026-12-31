"""As-of industry and financing observations. Cache raw public values, never orders or forward labels."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path
import gzip
import json
import os
import tempfile

import requests

INDUSTRIES = {'801010': ('11', '农林牧渔'),
              '801030': ('22', '基础化工'),
              '801040': ('23', '钢铁'),
              '801050': ('24', '有色金属'),
              '801080': ('27', '电子'),
              '801110': ('33', '家用电器'),
              '801120': ('34', '食品饮料'),
              '801130': ('35', '纺织服饰'),
              '801140': ('36', '轻工制造'),
              '801150': ('37', '医药生物'),
              '801160': ('41', '公用事业'),
              '801170': ('42', '交通运输'),
              '801180': ('43', '房地产'),
              '801200': ('45', '商贸零售'),
              '801210': ('46', '社会服务'),
              '801230': ('51', '综合'),
              '801710': ('61', '建筑材料'),
              '801720': ('62', '建筑装饰'),
              '801730': ('63', '电力设备'),
              '801740': ('65', '国防军工'),
              '801750': ('71', '计算机'),
              '801760': ('72', '传媒'),
              '801770': ('73', '通信'),
              '801780': ('48', '银行'),
              '801790': ('49', '非银金融'),
              '801880': ('28', '汽车'),
              '801890': ('64', '机械设备'),
              '801950': ('74', '煤炭'),
              '801960': ('75', '石油石化'),
              '801970': ('76', '环保'),
              '801980': ('77', '美容护理')}
SW = 'https://www.swsresearch.com/institute-sw/api/index_publish/trend/'
MARGIN = 'https://datacenter-web.eastmoney.com/api/data/v1/get'
CSI = 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get'


def fetch(url, **query):
    try:
        response = requests.get(url, params=query, timeout=(5, 20), headers={'User-Agent': 'Mozilla/5.0'})
    except requests.exceptions.SSLError:
        # macOS can expose the trusted CA through its native trust store only.
        import subprocess
        import sys
        if sys.platform != 'darwin':
            raise
        uri = requests.Request('GET', url, params=query).prepare().url
        return json.loads(subprocess.check_output(['/usr/bin/curl','-qfsS','--compressed','-m','25',
                                                   '-A','Mozilla/5.0',uri], timeout=30))
    response.raise_for_status()
    return response.json()


def load(path):
    return json.loads(gzip.decompress(path.read_bytes())) if path.exists() else {}


def save(path, data):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        out.write(gzip.compress(json.dumps(data, separators=(',', ':'), allow_nan=False).encode(), 3))
    os.replace(out.name, path)


def sector(cache, code, day):
    path = cache / (code+'.json.gz')
    rows = load(path)
    if day not in rows:
        fresh = {}
        for item in fetch(SW, swindexcode=code, period='DAY')['data']:
            d = item['bargaindate'][:10]
            if item['swindexcode'] != code or d in fresh:
                raise ValueError('行业序列代码或日期冲突 '+code)
            if d <= day and d >= '2014-02-21':
                fresh[d] = [float(item['closeindex']), float(item['bargainsum'])]
        if day not in fresh or min(fresh[day]) <= 0 or len(fresh) < 240:
            raise ValueError(code+' 申万行业收盘未齐 '+day)
        # Do not replace an older observation with a later revision.
        save(path, {**fresh, **rows})
        rows = load(path)
    return rows


def benchmark(cache, dates):
    path = cache / 'csi300.json.gz'
    rows = load(path)
    required = [d for d in dates if d not in rows]
    if required:
        # Use a bounded dated query so a later quote cannot become the signal close.
        for i in range(0, len(required), 480):
            batch = required[i:i+480]
            data = fetch(CSI, param=f'sh000300,day,{batch[0]},{batch[-1]},600,qfq')['data']['sh000300']
            for d, _, close, *_ in data.get('day', data.get('qfqday', [])):
                if batch[0] <= d <= batch[-1] and float(close) > 0:
                    rows.setdefault(d, float(close))
        missing = [d for d in required if d not in rows]
        if missing:
            raise ValueError('沪深300缺收盘 '+missing[0])
        save(path, rows)
    return rows


def financing(cache, d):
    path = cache / ('margin-'+d+'.json.gz')
    if path.exists():
        return load(path)
    values = {}
    n = 1
    while n <= 40:
        response = fetch(MARGIN, reportName='RPTA_WEB_RZRQ_GGMX', columns='SCODE,RZYE,DATE',
                         filter=f"(DATE='{d}')", pageSize=500, pageNumber=n,
                         sortColumns='SCODE', sortTypes='1')
        block = response.get('result')
        if not block:
            raise ValueError('两融尚未发布 '+d)
        for item in block['data']:
            code = item['SCODE']
            if item['DATE'][:10] != d or code in values or len(code) != 6 or not code.isdigit():
                raise ValueError('融资记录有重复或日期不符 '+d)
            values[code] = item['RZYE']
        if n == block['pages']:
            if len(values) != block['count'] or len(values) < 1000:
                raise ValueError('融资截面不全 '+d)
            save(path, values)
            return values
        n += 1
    raise ValueError('融资分页异常')


def inputs(cache, dates, last_margin):
    # Financing is lagged one trading day and only needed after the verified panel.
    todo = [d for d in dates[:-1] if d > last_margin]
    if len(todo) > 45:
        raise ValueError('基础两融数据已过期，请先同步研究因子')
    with ThreadPoolExecutor(max_workers=3) as pool:
        index = pool.submit(benchmark, cache, dates)
        balance = {d: pool.submit(financing, cache, d) for d in todo}
        by_code = dict(zip(INDUSTRIES, pool.map(lambda code: sector(cache, code, dates[-1]), INDUSTRIES)))
    return by_code, index.result(), {d: job.result() for d, job in balance.items()}
