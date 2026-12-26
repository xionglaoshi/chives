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
| `cn_l2_opening_snapshot` | 09:30–09:35 最早一笔快照（开盘五档时点） |
| `cn_l2_moneyflow` | 逐笔成交→日度资金流（small/mid/large/xlarge，main_net） |

## 使用建议（多数据源复合查询）

- 日线/分钟/财报/公告：现有 `cn_market`、`cn_data`、`cn_extra` 更快更全。
- 需要十档盘口、逐笔买卖单、资金流/大单流向、涨停封单时：用本服务（cn_l2）。
- 同一问题可多源交叉核对；哪个快、哪个全就用哪个，并注明来源日期时点。

## 开发

```bash
PYTHONPATH=src python -m cn_l2_mcp          # stdio MCP server
PYTHONPATH=src pytest -q                    # 单元测试（默认不联网）
```
