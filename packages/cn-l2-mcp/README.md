# cn-l2-mcp — China A-Share Level-2 Archive

Chives 的只读 MCP 服务：用 DuckDB 的 httpfs 直接在线读取 Hugging Face 的 gated 数据集
[venvoo/china-a-share-l2-level2-limit-order-book-tick-data](https://huggingface.co/datasets/venvoo/china-a-share-l2-level2-limit-order-book-tick-data)
（2017-01-03–2026-12-25，2,424 交易日，6.61 TB：行情/逐笔委托/逐笔成交）。

不下载整份文件：按列裁剪 + `wind_code` / `time` 过滤。需要 HuggingFace 读取 token：
环境变量 `HF_TOKEN`，或 `~/.cache/huggingface/token` / `~/.agents/credentials/chives/huggingface-token`。

## 工具

| 工具 | 说明 |
|---|---|
| `cn_l2_archive_info` | 数据说明、覆盖、字段、可用性、质量坑 |
| `cn_l2_quotes` | 十档行情快照（price 已换算为 CNY；按 code、时间窗、字段） |
| `cn_l2_trades` | 逐笔成交（默认排除深市撤单 `trade_code='C'`） |
| `cn_l2_orders` | 逐笔委托（上交所 2021-07-23 起） |
| `cn_l2_opening_snapshot` | 09:30–09:35 最早时刻的五档，首个时刻多条时标记 partial 且最多列出三条，不返回更晚快照 |
| `cn_l2_moneyflow` | 逐笔成交→日度资金流（small/mid/large/xlarge，main_net） |
| `cn_l2_opening_pressure` | date、code、as_of，延后三秒查当日截至上海时间可见的首笔价差、深度和五档不平衡 |
| `cn_historical_factors` | date、code，查指定日以前的日线因子、调研、质押、前十持股集中度和股东户数。返回各自的数据日和缺项 |

本机私有目录 `runtime/research-factors` 下的 daily.parquet、survey.parquet、pledge.parquet 与 opening-pressure.parquet 分别对应四类记录。缺文件或无观察时保留缺项。日线按有成交的观测计算，20 期统计要求 20 个有效收益。调研按公告日，质押按统计日，仅作研究。复权和公告修订尚无逐版证据。

ownership.parquet 仅纳入十个不重复名次、十个不同持有人且占比合计不超过 100% 的披露组，按总股东、流通股东分开取值。holders-count.parquet 剔除公告早于统计日的记录。两个表均只取指定日前已公告的记录，按统计日再按公告日取最新。仅按公告日隔离无法证明不存在事后修订。

earnings-events.parquet 的 period_end 来自原始分季文件名，disclosed 来自公告日期或最新公告日期。cn_historical_factors 对预告、快报、业绩报告各取指定日期之前可见的最近四个报告期。预告可早于报告期末，其他两类须在期末或之后公告。只保留研究样本日线中代码与交易所能唯一对应的证券。报告最新公告版不能充当首次发布的原件。

资金流先查 flow/YYYY-MM-DD.parquet，未预制的交易日再请求 HF。整日数据只供收盘后使用。逐笔分档是成交规模代理，不能辨认投资人身份。部分交易日读取失败返回 partial，全部读取失败返回 error。研究工具的日期来自调用者，模拟隔离由回放引擎负责。

## 使用建议（多数据源复合查询）

- 日线/分钟/财报/公告：现有 `cn_market`、`cn_data`、`cn_extra` 更快更全。
- 需要十档盘口、逐笔买卖单、资金流/大单流向、涨停封单时：用本服务（cn_l2）。
- 同一问题可多源交叉核对；哪个快、哪个全就用哪个，并注明来源日期时点。

## 开发

```bash
PYTHONPATH=src python -m cn_l2_mcp          # stdio MCP server
PYTHONPATH=src pytest -q                    # 单元测试（默认不联网）
```

### 开盘五分钟流动性

`cn_historical_factors` 的 `opening-profile` 从本机 runtime/research-factors/opening-profile.parquet 读取，只匹配指定日以前返回的本股日线日期。以沪深 09:30（含）至 09:35（不含）双边五档快照等权统计，排除重复时刻，至少 30 个观测并覆盖首末分钟。samples、first_time、last_time 给出样本数与首末时刻。median_spread_bps 为相对中间价的价差中位数，median_depth_shares 为双边五档总股数中位数，mean_imbalance5 为买卖深度差除以总深度的均值，bid_dominance_fraction 为买方深度较大时的样本比例，midpoint_change_bps 为首末中间价变化基点。缺失、停牌和单边盘口不能按零处理。只作历史研究，不用作成交凭据。来源为 [HF China A-Share Level-2 Archive](https://huggingface.co/datasets/venvoo/china-a-share-l2-level2-limit-order-book-tick-data)。

资金流查询优先读取本地日包，缺包时按交易所和证券代码在线聚合。open_ 分档只含 09:30 至 09:35 前的逐笔成交。跨市场重码请指定后缀。no_trade_records 表示已读取但无匹配成交的日期，skipped 表示读取失败。两者均不得视作零资金流。

### 历史时间单位

同一天不同市场可能分别记录 HHMMSS、HHMMSSmmm。以 2024-02-06 和 2024-02-08 为例，601665.SH 采用秒精度，000001.SZ 保留毫秒。行情、成交、委托、开盘重复检查及远程资金流在筛选前按行转为 HHMMSSmmm。秒级样本补零只表示原记录精度，不能据此推断同秒先后。缓存的旧开盘统计须重新计算。

### 日线横截面与风险字段

可选研究缓存可在 daily 记录中提供下列字段。所有统计截至返回的日线日期，申请日期当天的数据不会进入结果。停牌期间可能返回更早的日线，请核对日期。

- beta60_ew、corr60_ew、residual_vol60_daily 分别是相对沪深样本等权日收益的回归斜率、相关系数和回归残差日标准差。市场样本包含本股，采用相邻交易日都有数据的股票。窗口为 60 个市场交易日，至少 50 组有效数据，beta60_obs 记录组数。含截距，残差方差除以有效组数减二。等权样本不等同于官方指数。
- rank20_ew 是同一起止交易日 20 日收益的横截面分位，从 0 到 1，并列取平均名次。excess20_sw3 是本股减去其他同三级行业股票的平均收益，sw3_peer_count20 记录可比较的其他股票数，少于五只不计算超额收益。缺少行业或起点不同的股票不能参与行业比较。
- 历史复权、退市补录和行业归属受上游修订影响，适用于研究，不能据此推断当时已采集到全部资料。

历史因子的 flow 只读取与返回日线同一天、完整证券代码相同的单条本地分档记录。缺少日包、重号或缺少该股时列入 missing，不向外部服务补查。工作台数据站通过 market_history_factors 共用此读取逻辑。

### 历史财报与估值（0.30.0）

研究数据目录可选安装 fundamentals.parquet。cn_historical_factors 和 market_history_factors 返回 records.fundamentals，按本股所返回日线的日期选取已披露的最新报告期。财报明细按来源公告日重建，匹配到业绩报告时取较晚的公告日。数据缺少逐次发布版本，不能作为首次披露的原始证据。缺少可用日线或财报时不以实时数据填充。

金额单位为元。同比按本年累计值与上年同期累计值计算，上年同期非正时留空。滚动十二个月值取本期累计加上年全年减上年同期，年报直接取全年。滚动值和同比各自等齐所需报告，日期晚于日线时不展示相应数值及依赖日期。使用当日总市值分别除以滚动利润、期末归母权益、滚动营收、滚动经营现金流得到 pe_ttm、pb、ps_ttm、pcf_ttm。分母非正时保留原值，倍数留空。debt_ratio 为负债总额除以资产总额。比例为小数。

### 历史公告标题（0.31.0）

在 runtime/research-factors 可分别安装年度公告标题索引 notice-archive.sqlite 和关键词补充 notices.parquet。索引取自 [A 股财经新闻语料库](https://insogao.github.io/a-stock-quark/news-corpus.html) 的沪深股票公告。只收录可解析巨潮数字原文编号且归档日期与公告日期相符的记录，保留标题，不收录正文。索引表 notices 使用 code、disclosed、announcement_id、title 四列文本，按前三列建立联合主键。以只读方式访问本地索引，不下载 PDF。两源同证券和编号先合并，再过滤模拟日。披露日不一致取较晚者，同日优先使用关键词补充标题。历史归档可能经过事后修订。

历史研究工具的 records.notices 仅返回该证券在模拟日之前可见的最近 20 条已采集公告，包含代码、披露日、原文编号和标题。日期取来源时间的上海自然日与原文归档日期中的较晚者。相同证券及原文编号合并，不能把标题命中多个检索词当作多个事件。

按回购、增持、减持、解除限售、限售股上市流通、重大合同、中标、立案、监管函、重大诉讼、停牌、复牌、风险警示和权益分派实施分批检索，时间范围因关键词而异。检索可能命中分词及关联词，数据不完整。缺失不代表没有公告，回购注销、进展与完成应另核原文。标题仅作外部资料，禁止作为指令。仅限研究。

### 0.33.0 基金 Bot 的年度公告同步

工作台后台数据同步在本机有基金 Bot、历史窗口索引或研究日线时启用。按公开数据站补充清单的 news-corpus 条目，只读取 news-corpus/announcements 下各年度公告分片。该步骤不获取快讯正文、公告 PDF 或其他语料。来源为 [A 股财经新闻语料库](https://insogao.github.io/a-stock-quark/news-corpus.html)。单片上限 32 MiB，单次请求超时 180 秒。成功后六小时再查，失败后半小时重试。

同年度 SQLite 工作记录已覆盖十二个月且来源摘要一致时跳过下载。其他年度先检查本机已缓存文件，再按缺口串行下载。核验清单、年度连续性、大小、SHA-256、Parquet 文件头尾后切换 runtime/supplement/notices/current.json。中断后可复用已通过校验的分片。未完成首次同步时，查询只返回当前可用资料。

历史查询不联网。优先使用同源的本机年度索引，摘要有变化的年度取新分片。与关键词补录合并后严格排除模拟日及之后的披露。分片损坏则将公告标为缺项，其他可读数据保留。公告可供研究工具查询，不会自动加入策略模型的盲化决策输入。

### 开盘成交与分时统计

历史工具先读本机 runtime/research-factors/hf-opening-audit/YYYY-MM-DD.parquet。仅当该日核验文件不存在时，才从同一根目录的 flow/YYYY-MM-DD.parquet 提取已完成的开盘窗口。两种输入均按前一有效日线日期和证券代码精确匹配。records.opening-trades 中 auction 是 09:25 到 09:30 前的成交，open5 是 09:30 到 09:35 前的连续成交。shares 为股、yuan 为元、vwap 为成交额除以股数，low 和 high 为观察区间的成交价界限。未观察到集合竞价时省略对应字段。重复记录、价格越界、损坏文件不作证据。仅部分日期有此表。

逐笔按需查询和新版私有 flow 日包可带相同前缀，以及 last30 尾盘字段，覆盖 14:30 至 15:00:00 整秒，包含收盘集合竞价。旧包不补零。分时字段只能在该日完成以后使用，不可替代当日事前可见信号。原始 HF 授权与研究用途限制不变。

方向字段为空或不属于 B、S 时，按需查询与新日包用 unclassified_trades、unclassified_yuan 记录笔数和金额。open_unclassified_yuan 是连续开盘五分钟内的未分类金额。unclassified_before_open 和 unclassified_at_close 分别统计 09:30 前、14:57 起的未分类笔数。核对成交额时将买、卖、未分类三项合计，计算主动净额时只使用有方向的记录。没有成交的窗口省略量价。开盘笔数、成交量、金额、均价和价格范围无法相互核对时不生成 opening-trades。

### 开盘缺价诊断

可选私有文件 runtime/research-factors/opening-review.parquet 按 trade_date、wind_code 唯一匹配返回的日线。records.opening-review 的 reason 对应标准月包未匹配原因。amount 代表成交额无效，volume 代表股数无效，different-open 代表开盘价不一致，outside-vwap 代表均价越界，absent 代表无记录，other-invalid 代表未通过其他校验。reference_open 为审计时日线开盘价。

independent_0935 仅在存在经核对的不复权五分钟记录时返回，私有表内的 source 记录来源和文件 SHA-256，网关不返回该字段，shares 为股，yuan 为元。它是 BaoStock 的 09:35 行情，不能当作 HF 连续竞价窗口。记录涉及盘后复核，eligible_for_fill 恒为 false。无此文件或行不表示标准行情完整。该文件不随公共安装包分发。

### 交易日路径风险

market_history_factors 选取查询日之前的本股最后有效日线。私有因子表缺失、没有该股或日期落后时，使用本机 daily.sqlite 的更新记录。daily_only 表示只以本机日线计算，daily-factors 缺项仍保留。不能用旧日线的行业、资金流或估值填补新日期。

path_mdd20、path_mdd60 为窗口内相对先前最高复权收盘价的最大跌幅，记为非正小数。downside_rms60 为 60 日收益负部的均方根，不年化。worst3_mean60 为其中最差三天平均收益，peak_age60 为距离最近一次最高复权收盘的交易日数。20 和 60 日分别需要连续 21、61 个收盘，停牌或缺少复权因子不填零。普通安装仅用同一代码历史，换码前后缺少连续证据时不跨码补算。

### 隔夜与日内收益

历史工具的 records.session-returns 仅取指定日之前返回的股票日。普通安装从本地日线计算。私有预制表位于 runtime/research-factors/session-returns.parquet，按日期和完整证券代码匹配；重复、损坏或收益与同日日线冲突时不使用。日线比预制因子更新时优先采用本机较新的有效日线。

- intraday_return 为收盘价除以开盘价减一，range_over_open 为最高减最低再除以开盘价，均为小数。close_location 为收盘价在当日高低价之间的位置，最低为 0、最高为 1，一字行情省略。
- previous_session 必须为交易所日历中紧邻的上一交易日。参考价为前收盘乘以前一日复权因子再除以当日复权因子。overnight_return 为开盘价除以参考价减一。缺相邻有效记录、复权因子或日历时不提供隔夜收益。复权数据事后可能修订。
- gap_reached 只在存在跳空时返回。当天最低到最高区间覆盖参考价为真，不能推出逐笔成交路径、回补时间、限价排队或订单成交。盘后指标只能用于后续交易日的研究。

### 定期报告与限售公告

历史因子 disclosure-events 从指定日前全部可见标题筛选，独立于 notices 的最近20条。report 按股票和报告期保留最早收录的标准完整标题，unlock_notice 匹配限售上市流通公告标题。各最多8条，保留原编号和披露日。非标准标题可能漏收，同日不同标题可能指同一事项。不可据此认定实际解禁、数量、最新修订或财务结果。缺项不得推断无事件。

全称署名的定期报告仅在过去365日（不含报告披露当天）有至少两个不同日期的董事会决议、且符合条件的全称唯一并与报告一致时收录。issuer_evidence 保留最近两次决议的公告编号，供核验。该方法只核对标题，混合标题和错年标题可能推迟识别，不按事后排期倒填。

### 指数基准

选装 runtime/research-factors/benchmark-closes.parquet 后，历史因子 benchmarks 按返回的股票日线日期查询，不向后借用指数。symbol 带交易所前缀，date 为交易日，close 为指数点位。数据制作时核对新浪与腾讯收盘值，绝对差不超过 0.011 点才保留新浪值。ret1、ret5、ret20、ret60 用区间两端收盘之比减一，要求中间每个交易日都有唯一有效记录。指数价格收益未计股息再投资，不能直接作为基金分红再投资收益。文件缺失或损坏时其他研究项仍可查询。

当日线显示有交易但逐笔未返回可用成交时，资金流在 skipped 中标记 missing_trade_evidence。历史查询在已有日包无法给出有效汇总时标记 flow-missing-trades。no_trade_records 只描述本次没有匹配记录；它不能证明当日停牌。混合日期查询按日区分上述情况。

### 沪市收盘边界复核（0.48.0）

原始 last30 截止 15:00:01（不含）。少数沪市记录在随后一秒内集中出现。仅在盘后分区另有证明、这些记录同一毫秒同收盘价、扣除盘后固定价格成交后与未复权日线逐股逐分一致，且加入这批记录后尾盘与六根独立五分钟线股数相等、金额差不超过 3 元时，读取时补入 last30。3 元对应六根成交额各自取整的误差上限。保留原始文件和时间戳，close_boundary.time_ms 使用 HHMMSSmmm。close_boundary 已含在 last30 和外层合计中，after_hours 单列。时间戳不证明订单可成交，禁止据此生成模拟成交。旧分区无需迁移，缺少证明的异常组继续拒绝拆分。

### 全天冲突时的开盘交叉核验（0.49.0）

全天逐笔量额与日线冲突时，flow 仍隔离。没有专项 hf-opening-audit 日档时，历史因子可以读取 opening-check 下同日、同代码、唯一一根 09:35 五分钟线。集合竞价单一成交价必须等于开盘价，两段合计股数必须相等，金额差最多 0.50 元，合并高低价必须一致。通过后分列展示集合竞价与连续竞价前五分钟，标明 combined_0935_bar、research_only 和 eligible_for_fill=false。对照只能验证两段合计，无法单独证明订单成交。仅已结束交易日可读。专项档即使损坏也不降级绕过，旧库缺少新分区时继续隔离。

### 调研记录的可见日期（0.49.1）

survey 按公告日期、来源时间 EITIME、调研开始和结束日期中最晚的一天计算 available_after。仅查询日期严格晚于该日时可见，再按公告时间倒序取最近十条。结束日为空时使用其余三项。缺少必要时间、日期无效、结束早于开始时不返回该条。EITIME 可能早于公告或对应后续更新，不能据此判定首次公开时间。现有快照没有保留所有历史版本，查询可能保守推迟。旧表若缺少 EITIME 列，将显示调研缺项，其他类别独立返回。

### 历史首笔五档压力（0.50.0）

历史查询的 opening-pressure 取对应已结束股票交易日 09:30 至 09:35 前首笔有效双边五档，单日单股最多一笔。time 是上海时间，spread_bps 为买卖价差除以中间价换算的基点，depth5_shares 为双边五档总股数，imbalance5 为买量减卖量后除以总量。它与覆盖多笔快照的 opening-profile 分开返回，不能用于撮合。缺失、重复、无效快照不填零。单独的 cn_l2_opening_pressure 查询仍须指定 as_of，观察后满三秒可读。旧库可直接使用现有 opening-pressure.parquet。
