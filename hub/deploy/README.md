# Chives 市场服务

## 0.77.0 工作台公开数据

先备份 server.py 和市场 SQLite 一致性快照，在 hub 目录执行 python3 -B -m unittest test_hub test_rating。先更新 server.py 并重启 chivesmcp，再更新宿主。沿用原数据库和上报序号。旧宿主可以继续上报。回退客户端时保留兼容新字段的服务端和新事件。

有 plans 时，摘要 planCount 可为零。详情 compact=2 省略 plans 和持仓、调研、交易明细。GET /v2/market/bots/{uid}/{bot}/{section} 的 plans、research、positions、activity 和 trades 均支持 size=20，首页带详情 seq，续页携带相同 seq 和返回的 next 作为 before。409 时重取详情。逐页核对顺序、阶段、信号和价格，检查缺失、空列表和零仓位。

activity 读取 outcomes 中的调仓顺序和执行结果，有成交的逐条引用 trades 序号。未成交记录独立显示，不能计入 fills 或排名。先按 tradeBase 还原成交前缀再校验对应关系。compact=2 省略 outcomes。版本时间按 revisions 和 installedAt，研究基准按 studyIndex，原签名策略包保持不变。

curve 的结算点可附 benchmark、weight（百分数）、count（只数），盘中点另随 valuation，gap 保留未覆盖的交易日。旧记录缺仓位时不补零。对照同一实例本机工作台的完整趋势及持仓、成交，确认页面取自服务器，未传入工作台逐项核验材料。

## 0.76.0 评测范围更新

把 `packages/chives-data/src/chives_data/allshare.py` 与 `hub/update_index.py`、`config/trade_calendar.json` 放在 `/opt/chivesmcp/`。收盘数据单独存入 `/var/lib/chives-index/H00985.json`。已登记的本机设备可通过带设备凭证的 `GET /v1/benchmark/H00985` 读取全量快照，启动时校验来源和交易日覆盖，仅在没有本机缓存时初始化。后续由本机数据站向中证指数核对增量。

先备份当前脚本、交易日历和 SQLite 一致性快照。在隔离库运行下方的两组测试，核对交易日历和中证全指全收益收盘日覆盖。更新 rating.py 后重启 chivesmcp，确认评分版本 CHIVES-1.3。版本参与指数修订标识，prepare 自动为所有现有 Bot 登记完整重算任务。等待 rating_jobs 清空，核对 rating_current、匿名 rating 接口和公开归档。日期只取有效结算，replayDays 包含回放截止日，后续天数为 days 减 replayDays。滚动升级先更新市场服务，再更新显示两段天数的客户端。

回退该次评分升级只需恢复此前脚本并重启，让旧版本自动重算。保留市场新事件和历史报告。定时更新指数的服务保持运行。

## 0.17.0 六维评测部署

升级前备份服务脚本和 SQLite 一致性快照，在 hub 下运行 python3 -B -m unittest test_hub test_rating。创建无登录系统用户 chives-index，安装同名 service 和 timer 后执行 systemctl daemon-reload、systemctl enable --now chives-index.timer 和 systemctl start chives-index.service。该服务独立从中证指数更新中证全指全收益 日收盘价，周一至周五北京时间 16:10、18:10、21:10 执行。systemd 创建 /var/lib/chives-index，确认市场进程可读取其中的 H00985.json，无需赋予市场进程外网权限。

重启 chivesmcp 后核对评测版本、结算日数、指数匹配区间和公开归档。回退时停用定时器，恢复配套脚本并重启，保留新增用户上报。仅在数据库损坏时停写并核对快照之后的增量再恢复。

## 计分说明

GET /v1/rankings 只在成绩不完整时附加 rankingIssue。window 表示全市场缺少连续六个有效收盘点，missing 表示个别 Bot 缺失有效净值，具体日期见 missingCloses。base 表示期初净值不大于零。hits 表示涨停观测缺失或时间无法核对，保留收益率名次。旧客户端可忽略新增字段。按原有账本和交易日历计算，暂停或归档不重置成绩。旧服务器和旧缓存不提供原因时，客户端保留未排名提示。

## 历史账户状态

匿名 GET /v1/bots/{uid}/{bot}/history 的每条记录返回当次上报的 status。客户端按 running、paused、archived 显示运行、暂停、归档。旧的离线缓存或旧 Hub 没有此字段时省略标签，不沿用当前状态。数据直接从已存事件读取，无需迁移和重新上传。

## 账本估值时点

先更新 Hub，后更新客户端。POST /v1/events 的 state 可附 valuation，必填 day、phase、generated 三项。day 为账本交易日，phase 为 live 或 settled，generated 为账本生成时刻，采用含三位毫秒的 UTC ISO 时间，以 Z 结尾。详情的 state 和 history 返回该信息。旧记录缺失时不推算。客户端仅在交易日、阶段或公开内容变化时推送，重复核价本身不产生上报。生成时间与证券报价、事件上报、服务器接收时间含义不同。价格标记仅供模拟账户估值，资产待核时可能有沿用报价。

旧 Hub 严格校验字段，不能直接接收新客户端的估值记录。若需回退服务，应保留 valuation 兼容读取和写入能力。升级时检查 tests/valuation_market.py 的在线、离线场景和 hub/test_hub.py 的历史读回。

## 版本问答

匿名 GET /v1/discussion 使用 author、bot、version 三个查询参数，须能定位已上传的策略包。topics 按 risk、entry、exit、frequency、sources 返回 requests 和 reply，省略尚无参与的题目。POST 同一路径携带设备 Bearer，JSON 另含 uid、topic、choice。非作者可 ask，作者可 review、planned、keep，双方可 remove 自己的操作。每条请求上限 1024 字节，每来源每分钟 120 次。返回不缓存，不进入交易事件、版本记录或排名。

首次启动在市场 SQLite 库创建 discussions 表，随整库备份和恢复。表内保留参与者 ID 供去重和撤回，匿名读取不返回该列。回退旧程序保留表，旧程序无法展示问答。恢复设备后同一用户 ID 沿用原操作。

## 角色与数据

服务器接收模拟盘公开记录，匿名提供榜单、详情和策略。只允许设备凭据更新自己的 Bot，恢复成功后更换设备及恢复凭据。用户无需服务器账号。服务器不运行用户策略，不接收实盘委托。公开记录来源于用户自报，排名无法证明真实证券收益。客户端从 HTTPS 地址读取，安装包分发需另行发布。

## 模拟集中上报

在 macOS 或 Linux 仓库根目录运行 `python3 -B hub/benchmark_mixed.py`。脚本使用随机回环端口和新临时库。100 个账户各预存 3000 笔合成成交，同时发起 100 次增量写入、10 次重复上报及 8 路共 48 次匿名读取。逐次比对游标和成交笔数，最后检查重发回执、事件总数、各账本及数据库完整性。测试结束后删除临时库。勿将地址改为正式市场。

## 重建与验证

1. 在空机确认 80、443、2019 和 18973 的占用情况。已有站点先合并路由，保留变更前配置与二进制。安装 Python 3.12 以上和签名仓库校验通过的 [Caddy](https://caddyserver.com/docs/install)。当前实例用 Caddy 2.11.9。服务端不需要客户端依赖或模型。
2. 将本仓库 hub/server.py、hub/rating.py、hub/update_index.py、config/trade_calendar.json 与 caddy 放在 /opt/chivesmcp，脚本和日历只读，后者可执行。每年更新日历后同步到服务器并重启 chivesmcp，核对 /v1/rankings 返回的 calendarThrough。将本目录下全部 service 和 timer 放到 /etc/systemd/system，将 Caddyfile 放到 /etc/chivesmcp。路径及文件由 root 管理，服务使用 systemd 动态用户。确认地址、路由前缀与客户端一致。尚未配置域名时使用 [IP 短期证书](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability/) 和 [Caddy ACME](https://caddyserver.com/docs/caddyfile/directives/tls)。保留外部验证端口。禁止用关闭证书校验代替续期。
3. 执行下列命令。测试使用独立临时目录和测试库，磁盘余量需超过服务预留空间。正式库禁止写入测试 Bot。

```sh
cd hub
python3 -B test_hub.py -v
/opt/chivesmcp/caddy validate --config /etc/chivesmcp/Caddyfile --adapter caddyfile
systemctl daemon-reload
systemctl enable --now chivesmcp.service chivesmcp-edge.service
systemctl is-active chivesmcp chivesmcp-edge
curl -fsS http://127.0.0.1:18973/v1/health
curl -fsS https://150.158.11.154/chivesmcp/v1/bots
```

## 运维与回退

用 journalctl 检查两个单元的重启与证书更新。核实 HTTPS 到期时间、列表游标、磁盘余量及匿名访问。拒绝在日志中输出认证头、恢复文件、查询密钥。定期使用 SQLite 在线 backup API 将 /var/lib/chivesmcp/market.sqlite 写入仅管理员可读的新文件，执行 integrity_check 并从副本核对最新游标、Bot 数和策略版本。不要直接复制正在写入的数据库单文件。数据及身份校验信息均不得随源码分发。证书状态目录为 /var/lib/chivesmcp-edge。

更新时先保存应用、配置、单元和验证过的数据库快照。回退先阻止新写入并留存现场，优先换回兼容的旧代码。涉及数据库格式变化时离线对账并保留新增记录，核对后方可切换库。重载配置后从外网复测 TLS、健康与匿名榜单。测试路由临时加载到隔离库，结束时撤下路由、停止测试单元并核验外部访问返回 404。

## 策略版本查询

首次启动在同一事务内按用户、Bot 和事件序号从 events 提取版本变更，建立 version_changes 和 record_version 触发器。保留第一条、后续切换和回退，连续同版本只记一次。之后每次新增事件由同一事务更新。详情按用户和 Bot 读取变更表。旧版服务写入相同事件表也能触发更新。回退代码时保留原始事件和新表。

迁移前用在线备份的副本测试启动，旧库较大时预留磁盘和处理时间。检查完整性并按事件顺序核对版本切换。若需重建，在停止写入并另存现场后先在副本中删除 record_version 触发器，使用新版启动副本，核对变更表后再安排正式维护。勿删除 events。

在 hub 目录执行 `python3 -B benchmark_versions.py` 仅测试临时库的本地详情读取。测试库所在分区需有 20 亿字节以上可用空间，必要时把 TMPDIR 指向已核对的独立临时目录。

## 匿名查询和发行

公开读取使用 /chivesmcp/v1 前缀。GET /bots 返回摘要、游标和下一页 before 值。GET /bots/{uid}/{bot} 返回策略、版本列表与当前完整模拟记录。加 /{version} 读取对应策略，加 /history 按序号倒序读取各次上报，下一页用 before。每条记录列出当时的模型、累计用量、现金、资产、研究与持仓及本次新增成交。GET /rankings 使用已有账户收盘点计分。写入使用设备授权，POST /devices 登记，POST /events 严格按单个 Bot 的顺序提交，重复的同一记录回原序号。POST /recovery 更换设备授权。数据库写入余量需超过 2 GB，单条请求上限 150 万字节。

本地准备发行目录时执行 `python scripts/release.py 新建的空目录 --channel`。仅将输出的 channel 目录作为待部署版本目录。latest.json 包含 version、filename、size 和 sha256。filename 固定为 ChivesMCP-latest.zip，size 为 ZIP 字节数。正式发布前使用 tests/release_checkout.py 核对本地分发，发布后用 python update.py --check 检查回读。命令本身不上传文件。

Caddy 留出 /chivesmcp/releases/。仅允许读取 ChivesMCP-latest.zip、ChivesMCP-latest.zip.sha256 和 latest.json。未正式发行时目录保持空，访问返回 404。发布获准后，按审核过的 Git 索引运行 scripts/release.py，向独立的版本目录复制 ZIP、同名校验文件和版本清单，复查文件名、版本、文件长度和摘要。用同一文件系统中的原子重命名切换 /srv/chivesmcp/releases/current，保留前版供回退。勿将运行目录、设备文件、测试资料或服务器凭据混入包内。安装后验证匿名读取、来源目录、宿主查询及本机版本。数据源适配器和目录跟随源码版本更新。

## 大账本同步

/v1/events 支持原始 JSON 和 Content-Encoding 为 gzip 的 JSON。客户端对不少于 64 KiB 的事件尝试压缩，缩小后再使用。入口仍限制 1500000 字节，展开最多 8000000 字节，同时最多处理四个压缩请求，繁忙返回 503 后由客户端队列重试。单 Bot 成交累计最多 100000 笔，研究、持仓、净值和涨停记录各最多 10000 条。增量上传在服务端还原后的完整事件另受 24000000 字节限制。超出容量时保留本地队列，检查 400 或 413，勿手动删除队列。升级顺序为先市场再客户端，回退老服务前先确认历史规模。

## 排行榜读取

每次接收 Bot 更新时，在同一 SQLite 事务内写入 ranking_inputs。保存摘要、最近六个收盘净值及后五日触及涨停前已持仓的去重股票数。读榜按全市场最近六个日期重新核对资格。成交和触板先统一到北京时间。纯时分秒沿用交易日当地时间，带时区的时间戳先换算并核对交易日。按北京时间秒级报价计分，范围为 09:25:00 至 11:30:00、13:00:00 至 15:00:00，含端点。买入与触板同时发生不计入提前持仓。相关时间无效时，命中数待核，收益率独立计算。启动时核对游标和 recent 内的 clock 标记（当前为 2），从 bots.state 重建旧版、损坏或缺失的排名摘要。原始成交历史仍由 bots 和 events 保存。可用 python3 -B hub/benchmark_rankings.py 在临时库复测，不写正式市场。

## 详情刷新

GET /v1/bots/{uid}/{bot} 可带 known 参数，值为该 Bot 最近一次详情中的 summary.cursor。游标相同返回 unchanged、uid 和 bot。数据变化时仍返回完整详情，记录消失时返回 404。指定历史版本不使用简短回执。

## 成交增量

当前详情请求可同时携带 known、fills 和 version。若原游标属于同一 Bot、相差不超过 64 次上报且原成交数与事件增量吻合，响应中的 appendTo 指向原游标，state.trades 仅含新增成交，其余状态完整。策略版本相同时复用本机策略包。历史版本、首次查询和缺少有效基础记录时返回完整详情。客户端先验证身份、版本、游标和总笔数，合并后再缓存。

## 模型用量兼容

先部署接受可选 modelUsage 的服务端，再分发新客户端。旧记录可缺少明细。每组只接收 model、calls、measured、tokens，校验组名唯一、计数和已知合计与 modelTokens 一致。最多 32 组，超过时保留最近 31 组并合并其余。回退旧服务端前暂停新客户端发送，保留待传队列。

## 0.1.1 调研阶段

先部署接受可选 researchPhase 的服务端，再分发客户端。仅接受 opening 和 close，必须同时带非空 research。无此字段时展示最近调研记录。旧版客户端仍可上传。回退旧服务前暂停新版上传，不能清空本地待传队列。

## 旧客户端模拟账本隐私检查

Hub 在写入前核对账本字符串，复用公开策略的凭据和路径识别规则。检测到命中时返回 HTTP 400 和 private_value，不返回原值，不推进序号。普通成交、紧凑行和增量上报均适用。客户端仍须在发送前自行检查。该措施不能识别所有自由文本，也不修改历史数据。

部署前运行 `python3 -B -m unittest test_hub`，只用临时库。验证首笔拒收后序号 1 可用，增量拒收后同一序号可重试。无需变更数据库结构。若需回退，恢复备份的 server.py 后重启服务并核对匿名榜单，保留现有数据库。

## 0.14.0 门户迁移

先备份服务脚本和 SQLite 一致性快照并执行 quick_check。先升级 Hub，启动时建立门户索引。核对榜单、关注和公开 ZIP 后升级客户端。异常时停止写入，保留新增记录，恢复旧脚本，核对数据库兼容性后重启。不得直接覆盖迁移后的新上报。
