---
name: source-retrieval
description: 用 Chives 内置 Firecrawl 查找网页，读取正文或账号授权的 Alexandria 结构化资料。
metadata:
  maintainer: Chives
---

通过 Firecrawl 的 `firecrawl_tools` 获取本次连接列出的工具及其参数，再用 `firecrawl_read` 传入对应名称和参数。访客可在供应商限额内检索和读取公开网页，配置 FIRECRAWL_API_KEY 后可根据权限获取更多数据。批量查询限定域名、页数和研究所需字段。取得材料后引用原文链接和日期，遇到缺少权限或额度时说明具体缺口。

用户要求查知乎或雪球时，调用 Firecrawl 的 `search_community`，如果通过研究工具网关访问，使用 `research_call`，service 传 `firecrawl`，tool 传 `search_community`。参数 source 传 `zhihu` 或 `xueqiu`，query 传公开检索关键词。返回标题、搜索摘要和原文链接。引用时保留原文链接，将搜索摘要和社区观点标明为线索。该工具使用访客额度，全文与评论另查。
