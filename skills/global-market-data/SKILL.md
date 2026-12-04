---
name: global-market-data
description: 通过 Chives 内置行情服务查询全球证券、财报、预期、期权合约和 FRED 宏观序列。
metadata:
  maintainer: Chives
---

服务名为 `yahoo_finance`。先用 `yahoo_tools` 查看 price、fundamentals、analysis、market 四组的名称和参数，再用 `yahoo_query` 执行。总经理通过 `research_tools` 与 `call_research_tool` 打开对应服务。使用带交易所后缀的证券代码，核对报告期、币种、复权方式和收盘时间。

`option_chain` 只给证券代码时列出可用到期日。选定到期日后读取看涨、看跌合约及供应商报价。用合约代码向 price 组查询可用历史。宏观序列使用 `macro_series`，以 FRED 返回的数据日期和口径为准。中国市场可结合 `cn_market`、岗位可用的 `cn_research` 读取本地行情、公告和经济日历。区分缺失、停牌与数值零。
