# Chives 策略引擎

正式程序名为 `chives-strategy`，生产服务监听本机 8869。由 `scripts/chives.sh start --engines` 启动，通过设置页「内核设置」查看状态。配置中的旧标识、MCP 工具名和已有数据目录用于兼容升级。

策略服务（T158）：在 `127.0.0.1:8869` 以只读方式读取 `cn-daily-store` 与 `surge-engine` 的库，
按 `strategy_id` 提供统一的策略读取接口与 stdio MCP。本期只有 `zhushenglang`（主升浪）。

## 安装与运行

```bash
cd packages/chives-strategy
UV_CACHE_DIR=$PWD/.uv-cache uv venv --python 3.12 .venv
UV_CACHE_DIR=$PWD/.uv-cache uv pip install --python .venv/bin/python -e ../cn-daily-store -e ../surge-engine -e '.[test]'
.venv/bin/chives-strategy --port 8869
```

日程为上海时区交易日 15:35。先补齐机械日线，再以策略自身的合格证券池核对覆盖率。当日及之前
10 个交易日、增量跨越的其他交易日均须至少有 95% 合格证券的有效日线，停牌和其他来源缺口计入缺失。
全量回放还核对实际回放区间和引擎预热窗口，先在临时库和状态文件完成，再切换经过核验的输出。
策略回执绑定引擎状态日期和内容摘要，启动补算时仅复用同一次核验的状态。默认一轮尝试三次，整轮失败十分钟后再试。跨日唤醒时，若尚未到当天调度时间，先核对最近一个已结束交易日。多日增量推进在状态文件和数据库终点日期一致后，逐日登记已核验的覆盖凭证，预热日不重新认证。服务在
`/health` 报告原因。日线采集进程单轮最多两小时，逐股提交，停机后可续跑。

`pools` 的 `coverage` 包含应覆盖数、有效数、缺失数、比率与原因。最新日期使用最近已收盘的已知
交易日或更晚的调度尝试，`latest_date` 为最近登记覆盖回执的计算日期。日线不足或只存有旧版日期戳时，
返回「日线不足」「待重算」等状态，计算证据齐备且无信号时才显示「已计算」及空池。
告警流只提供有覆盖回执的日期。启用前可用 `--no-scheduler` 启动隔离只读查验。

冷库恢复可先运行同路径的 `cn-daily-store update --date <交易日>`，针对缺口日期重复运行。
若缺少完整历史，以 `cn-daily-store backfill` 补回计划回放期和预热期，再按验收结果恢复策略计算。

## HTTP

- `GET /v1/strategies`
- `GET /v1/{id}/pools?date=`
- `GET /v1/{id}/round?code=&date=`
- `GET /v1/{id}/events?start=&end=&kinds=&limit=`
- `GET /v1/{id}/levels?code=`
- `GET /v1/{id}/annotate?code=&round_id=`
- `POST /v1/{id}/backtest`：body `{"scheme":"p1","start":"2020-01-01","end":"2026-11-17"}`，
  异步返回 `job_id`；同一参数复用已有结果。
- `GET /v1/{id}/backtest/{job_id}`：状态与摘要（含 `per_trade`、`portfolio`、`out_of_sample`）。
- `GET /v1/{id}/backtests?limit=`：历史任务列表。
- `GET /alerts?since_id=&limit=`：策略事件流，字段与 chives-compass `/alerts` 对齐。
- `GET /health`

## MCP

```bash
CHIVES_STRATEGIES=zhushenglang .venv/bin/python -m chives_strategy.mcp_server --url http://127.0.0.1:8869
```

工具：`strategy_list`、`strategy_pools`、`strategy_round`、`strategy_events`、`strategy_levels`、
`strategy_annotate`、`strategy_backtest`、`strategy_backtest_result`。`CHIVES_STRATEGIES`（逗号分隔）
限制可用的策略 ID；未设置时允许全部。

口径：前复权、收盘后计算、不使用未来数据；规则筛选结果，不是投资建议。
回测是按冻结买卖与费用规则的历史模拟，不代表未来收益，不是投资建议。
