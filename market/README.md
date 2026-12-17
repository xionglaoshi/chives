# Chives Bot 仓库预发布运维

仅限隔离验证。正式上线前核对[验收表](../docs/Bot市场开发方案.md)。官方服务器与本机工作台独立，禁止把私人工作台反向代理为官方市场。保留原 chives-market.timer 和网站其他路径。

## 重建

Ubuntu 24.04 使用 apt-get download postgresql-16 postgresql-client-16 libpq5，从系统校验的软件源获取包。将每个包用 dpkg-deb -x 解到 /opt/chives-hub/pg，检查 postgres 和 psql 的动态库。独立安装需要自行跟进安全更新。复制 init-db.sh、db.sh、schema.sql、check-restore.sh 到 /opt/chives-hub，执行 bash init-db.sh。首次初始化生成 stage 和 prod 两个不同的本地系统账号、数据库目录、0700 文件目录和 Ed25519 密钥。重建已有服务先恢复原密钥，不重新生成。数据库仅使用同用户 Unix 套接字。

将两个 systemd 模板安装至 /etc/systemd/system，执行 systemctl daemon-reload。先 systemctl start chives-hub-db@stage，再在 /opt/chives-hub 下执行 bash db.sh stage -f schema.sql。服务文件和依赖放 /opt/chives-hub/stage，由 root 持有，至少包括 service.mjs、repository.mjs、public.mjs、rank.mjs、receive.mjs、ledger.mjs 及 npm ci --omit=dev --ignore-scripts 安装的依赖。执行 systemctl start chives-hub@stage，检查 127.0.0.1:18647/v1/health 和无凭证目录请求 401。当前只启动 stage，未启用开机启动。停用按应用、数据库顺序 stop，保留文件。prod 使用 18648，不得沿用测试凭证、样本、密钥或数据库。

bash check-restore.sh 以测试账号创建 PostgreSQL 压缩备份，在新库还原并比较表内容，仅删除本次临时还原库。私钥和文件仓库需要另行加密备份，不能进 Git。服务器端只保留明确选择的版本及白名单数据。

## 登录及凭证

Casdoor 单独创建 OIDC public client。只启用 WeChat Web 和 Phone only 验证码注册。授权码 S256 和回环地址 http://127.0.0.1/callback 使用随机端口。/etc/chives-hub/stage.conf 分别配置 OIDC_CLIENT_ID、OIDC_ISSUER、OIDC_TOKEN、OIDC_JWKS，实际元数据、RS256、nonce 和扫码及手机端须联调。login-preview.html 仅为未接通渠道的布局，login-panel.mjs 需身份服务注入微信组件和短信请求、校验接口。严禁在客户端放供应商密钥。资质未齐时不开放公网登录和强制登录。

market/identity.mjs 接收可信配置文件和私有输出路径，字段为 issuer、clientId、hub、publicKey、stage（布尔值）。只在授权测试设备使用，公钥须独立校对。CHIVES_HUB_PROFILE 指向私有输出文件。只在设置了该变量时挂载远端客户端。默认私有同步自建作品，旧配置 ledgerBots 不再作为授权依据。仅在“我的发行”逐个确认后同步模拟明细。MacBook 常驻开发环境仅允许下述独立预发布配置，禁用验收脚本的测试账户。发行前用 publish.mjs 预览格式2包，指定凭证文件、预览摘要和父摘要时提交。官方手动发行，用户提交先待审核。

## 核验

构建 apps/server 后在仓库根运行 node market/verify-clones.mjs 源码外隔离父目录。audit-local.mjs 只读核对本机官方账户。node --test market/test.mjs 验证确定性账本、排名、同步及登录异常。stage-test.mjs 只允许专用 stage 系统用户运行，输入授权的20份官方开发资料 JSON 数组，不输入账户目录，返回数据只能存于库外受保护路径。check-delivery.mjs 依次接收隔离父目录、测试回执和独立公钥。check-api.mjs 接收临时设备配置、回执及独立公钥。不能把其中的合成账本作为市场成绩。

receive.mjs 仅核对内部算术，默认 verified=false。verify.mjs 由受信后台传入独立日历、盘口、成交时间凭据和公告后才可生成正式指标，不开放客户端核验接口。缺少独立证据时禁止直接更新为已验证。

## 周同步及审核复验

在预发布机 /opt/chives-hub/candidate 放置 weekly-test.mjs、repository.mjs、receive.mjs、upload.mjs、ledger.mjs、sync.mjs，使用与 stage 相同的 node_modules，上级放 schema.sql。运行 runuser -u chives-hub-stage -- node weekly-test.mjs。该测试要求预发布账号可以新建临时数据库，使用随机库名和一次性签名密钥，结束后删除本次临时库。只用合成账户和模拟时钟。

GET /v1/mine 读取本人仓库头摘要和当前发行号。publish.mjs 提交时追加 --auto 才申请后续周变更自动送审。GET /v1/reviews 只向审核人员返回当前有效待审项目。POST /v1/approve 按作品和摘要审核，POST /v1/cancel-review 按本人作品关闭自动送审并取消待审项。撤回已发行包另用 /v1/withdraw。审批、签名及更新授权同事务，周同步与回执同事务。官方发行号不自动调整。

## ZIP 导入与桌面联调

客户端在「Bot 市场 → 导入 Bot ZIP」选择文件。只读一个 release.json，不解包到磁盘，限制压缩前后大小，核对 CRC、结构、受信公钥、来源及摘要。导入依赖在线领取授权，撤回的作品无法新领取。每个账号对同一发行号使用稳定请求编号。激活成功后向服务端确认，断网时由下一次数据同步按本机实例身份重试。下载不计入安装人数。

运行预发布集成测试时使用独立测试设备，限制临时隧道到 127.0.0.1:18649，CHIVES_STAGE_TEST_DEVICE 指向仅 trialuser 使用的临时凭证。进入 apps/server 运行 node_modules/.bin/vitest run test/hub-stage.test.ts。测试创建临时安装根，两次启动均禁用调度，检验新建归属、20份损坏包拒绝、安装与重复导入、独立提案、重启读回及首次净值。结束后撤销设备、关闭隧道并删除临时凭证。普通回归不提供环境变量会跳过这项测试。

## 模拟账本授权

先在目标环境应用 schema.sql，确认 bots.ledger_device 列存在，再更新 service、public、receive、repository 模块。列默认空，升级后重新确认。本机数据同步服务每轮读取 ledger-grants 并核对本地账户 ID。按账户独立保存结算队列。旧混合队列只重试版本，已授权账户从原账本重新生成结算投影。取消授权或整件下架即隐藏业绩，保留历史审计数据。切换设备须保留原模拟账户并先撤销授权。预发布回归使用 check-api.mjs 的隔离 trialuser，禁止连接个人试用库。

## 成交留证

桌面端使用 upload.mjs、ledger.mjs 和 sync.mjs。已授权账户调度完成后异步提交实际成交，数据同步服务补传。服务器更新 receive.mjs、ledger.mjs、verify.mjs。执行核验时向 saveVerified 传入独立连接和独立市场证据，禁止从用户上传读取基准证据。留证时间以 executions.received_at 为准，当前窗口为成交后 0 至 120 秒，晚到不得回填。历史未留证成绩不能据此加入核验榜单。

预发布临时库测试使用 candidate 内 execution-test.mjs、weekly-test.mjs 及其依赖，运行 runuser -u chives-hub-stage -- node execution-test.mjs。用例自行创建和清理隔离库。只使用合成成交与参考数据。

## 预发布独立行情核验

在 /opt/chives-hub/stage 安装 verify-batch.mjs、reference.mjs、verify.mjs、ledger.mjs、rank.mjs 和 pg 依赖。只读 /var/lib/chives-market/csi300.json，按需读取腾讯未复权日线。交易日缺口、停牌缺价或不支持的证券均保持待核。独立凭证目录为 /etc/chives-hub-stage/evidence/，每个账户使用 UUID.json，仅由独立数据维护方写入，内容为 account 与按交易日排列的 sessions，字段见 verify.mjs。不得使用参赛账户的上报内容制作独立凭证。

将 chives-hub-verify@.service 与 chives-hub-verify@.timer 安装至 /etc/systemd/system，执行 systemctl daemon-reload、systemctl start chives-hub-verify@stage.service、systemctl start chives-hub-verify@stage.timer。北京时间每日 17:10、20:10、23:10 执行。未设置开机启用。检查 journalctl -u chives-hub-verify@stage.service，状态 2 表示存在待核项，须核对逐户 results。空数组只证明当前无可处理的公开授权账户。停止用 systemctl stop chives-hub-verify@stage.timer。正式环境未启用。

## 开盘盘口复算

使用同一发布提交，在源码根执行 apps/server/node_modules/.bin/tsc -p apps/server --outDir "$BUILD/apps/server/dist"，其中 BUILD 指向独立的临时构建目录。将构建出的 strategies/fund-execution.js 以 fund-execution.mjs 文件名部署到核验服务工作目录，与 matching.mjs、verify.mjs、verify-batch.mjs 配套更新。开发机可用 node market/audit-fills.mjs "$BUILD/apps/server/dist/strategies/fund-execution.js" 校验本机历史成交，若临时构建目录不支持 ESM 则先复制为 .mjs。只读回放不写入市场。

独立凭证每个交易日提供 prior 和 orders。无成交时 orders 为空数组。每条可成交委托带独立回执 receipt、代码 code、方向 side、时间 at、信号日 signal、盘口 quote、持有量 held、可用量 available、现金 cash、买入预算 budget，卖出时附 bought 和除权后 referenceClose。必须由独立档案提供，客户端上报的成交和自带盘口不能当作证明。核验程序按实际五档盘口、时间窗口、涨跌停、申报单位、预算和费用重算，不采信外部 matched 标志。

## 公开策略历史

部署 receive.mjs、public.mjs 与桌面 upload.mjs 时一并分发 history.mjs。版本差异按仍公开的发行包逐版计算，覆盖执行器、调度周期、原生参数、机械和复合规则。作者在“我的发行”授权账本后，数据同步服务读取当前生效的本机回测回执，分离出同区间汇总，按作品、提案去重。历史草案、对话、理由和交易级回测记录不上传。撤销授权后隐藏作者回测。回测数字仅供参考，不作为榜单输入。用 weekly-test.mjs 验证版本绑定、越权和异常数值。

## 模拟经营用量

先应用 schema.sql 中 share_usage、usage_grant、usage_reports 和 hide_usage，再更新 service、receive、repository、public 及桌面同步模块。作者先开启本机账本授权，再单独确认公开用量。统计按实例去重，范围为北京时间前30个完整自然日。仅发送模型调用数、已计量次数、Token 合计、共享行情请求数和策略扫描次数。无用量回执时 Token 未知。用户填写综合单价仅作本地估算。撤销授权、下架或切换授权设备时，数据库触发器清除旧摘要。同日重新授权生成新编号。

## 登录启动与设备管理

正式发行配置放在 config/official-hub.json，隔离测试可用 CHIVES_HUB_CONFIG 指向单独的可信配置。hub 和 issuer 需要独立的 HTTPS 源，publicKey 为 Ed25519 公钥，stage 必须匹配健康检查。配置不存在时保持开发版路径。本机开发及测试账户禁止设置正式配置。完成微信与短信资质及真实认证验收后再随正式安装包分发配置。

scripts/chives.sh 在启动引擎前调用 market/bootstrap.mjs，apps/server/src/main.ts 在恢复备份和创建服务前复核。首次登录或会话过期打开系统浏览器，成功后再次核对设备身份。凭证在 ~/.config/chives/sessions 中，按工作台数据路径隔离，权限 0600，不随程序及工作台数据导出。原工作台不接受直接换号覆盖。用户可在 Bot 市场的我的发行中管理其他有效登录设备；撤销使被撤设备后续市场请求失效，不删除本地数据。

市场测试在 market 下运行 npm test。真实预发布双设备测试需要使用专用试验账号的两个临时凭证文件，分别传入 CHIVES_STAGE_TEST_DEVICE 和 CHIVES_STAGE_SECOND_DEVICE，执行 apps/server/test/hub-stage.test.ts。测试结束核对设备失效并清理临时文件。

客户端更新检查使用本机 hub-upgrade 接口。先传 offerId，多副本再指定 botId，确认时附本次 proof。旧版无法核验、降级、冲突或待生效时不提交。服务端测试 hub-upgrade.test.ts，前端 HubUpgrade.test.tsx，隔离预发布 hub-stage.test.ts。合成参数测试不能替代两份正式签名版本的升级。

双版本签名验收用隔离构建下的 node market/check-upgrade.mjs prepare 读取 stage-test 的标准输出，生成 20 对测试包。由候选目录内的 chives-hub-stage 用户执行 node upgrade-test.mjs 读取这些包，临时建库并用一次性密钥签名，结束销库。把结果送入隔离构建下的 node market/check-upgrade.mjs <仓库外临时目录>，逐个验证重复确认、回执缺失、签名错配和重启读回。随测试数据传入的公钥仅限此夹具，正式客户端使用独立配置的可信公钥。

### 长期核验行情

核验服务首次运行前执行 schema.sql 中 benchmark_archive 建表语句。每次核验先将滚动两年沪深 300 文件与本环境数据库重叠区逐日比对。保留首次收盘值，允许两来源 0.02 点以内的舍入差异。重叠日期不齐、倒退、价格冲突或无重叠即整批回滚。故障时对照原行情留档查缺，不允许清空历史绕过校验。备份及恢复须包含该表。切回旧核验程序时保留此表。股票未复权日线按持仓和成交涉及的自然年分别请求，缺少所需价格依旧拒绝核验。首次归档之前的历史需另行核实补入。

2026-12-16 预发布运行路径 /opt/chives-hub/stage，变更前文件备份 /opt/chives-hub/archive.bZf7OMye。恢复程序时分别恢复 stage 和 candidate 下的 reference.mjs、verify-batch.mjs，复查服务日志和基准行数。未更改生产服务或滚动行情任务。

详情的首条结算记录提供 previousBenchmark。以独立归档核对首日基准并读取此前最近交易日收盘，缺失或冲突返回 null。先建 benchmark_archive 并导入，再部署 public.mjs。预发布原文件备份 /opt/chives-hub/basis.IxE2o2Wu，恢复只需还原对应目录文件并重启预发布市场服务。

### 账号和发行管理

在独立服务器先执行 schema.sql 末尾 publish_allowed 和 account_audit 的迁移，再部署 account-admin.mjs、repository.mjs、service.mjs、public.mjs。管理命令只在对应环境的 Unix 服务账号下运行，无公网管理路由。预发布示例为在 /opt/chives-hub/stage 运行 runuser -u chives-hub-stage -- node account-admin.mjs status trialuser，显示账号状态和最近 20 条记录。变更时将 status 换成 suspend、resume、freeze 或 unfreeze，在公开 ID 后附 3 至 200 字原因，不要包含凭证或个人信息。

suspend 隐藏作品、阻止登录、撤销所有设备。resume 恢复可见性，需重新登录。freeze 仅暂停新发行，已有发行可用，私仓仍可同步。两类限制独立，均取消待审及自动发布，解除后须重新申请。官方账号只读。审计 actor 是数据库服务身份，个人操作归属需对照服务器登录审计。停用保留数据，不能用于代替注销。恢复备份需包含 account_audit 和 users.publish_allowed。预发布变更前文件在 /opt/chives-hub/access.ihMoFFMm，回退旧程序会失去停用作者的下载保护，应先关闭外部访问。

### 公开昵称

先对独立市场库执行 schema.sql 的 nickname、profile_revision 迁移，再安装 profile.mjs、public.mjs 和 service.mjs。预发布旧文件位于 /opt/chives-hub/profile.RpNg1VYt。回退时恢复对应服务文件，保留新增字段，重启预发布市场服务。昵称默认空，市场账号页面明确保存后才显示在卡片并可被搜索。用户可清除，不能借此修改公开 ID。并发写入按资料版本核对，冲突后需重新读取。客户端无权修改官方账号昵称。

### 自助注销

部署前执行 schema.sql 的 closed_at、closure_hash、closure_until 迁移，安装 closure.mjs、account-admin.mjs 和 service.mjs。预发布旧文件在 /opt/chives-hub/closure.WX44qvwG。回退时必须保留 closed_at 拦截和已注销记录，不得通过旧账号管理程序恢复。恢复早期备份前需核对后续注销清单，禁止将已注销账号和内容重新上线。

在我的发行的市场账号里可退出当前登录，重启登录后十分钟内预览注销。三分钟内在同一设备输入指定确认文本。官方账号禁止自助注销。提交时复核公开 ID、资料版本、作品集合、版本数、在架数和结算数。事务删除活动库设备、账本、回执、使用数据、优化记录和策略内容，解除登录主体关联。保留已占用 ID、关闭时间、管理审计、已撤下发行的标识与摘要和其他人持有的安装引用。此流程不删除本机、他人副本、第三方身份或历史备份。旧工作台仍绑定原账号，重新注册需独立环境。验收只在临时库执行注销，预发布 trialuser 只测预览。

### 恢复旧备份的权限核对

预发布执行 bash /opt/chives-hub/check-restore.sh。由专用账号生成 0600 的 pg_dump，随机新建恢复库，对 public 全部表按行排序并串流计算 SHA-256，核对后对恢复库执行 restore-guard.mjs，最后清理临时库。若备份时有写入导致比对不同，择静默窗口重做。备份文件留在服务账号私有目录，不提交源码。脚本及 closure.mjs 改前副本位于 /opt/chives-hub/restore.q7jsl6u6。

实际迁移须暂停写入，恢复目标须为同环境、已升级结构的独立 restore_ 前缀库。在对应服务目录由专用账号运行 node restore-guard.mjs 恢复库名。程序从同环境 postgres 库只读核对账号，补做注销、停用、发行限制和撤回，清空目标登录、授权和待审。若当前发行头不一致，整件作品暂停展示。原始备份不随恢复库清理而改变。核对结果后仍需补齐备份之后新增的用户、账本、审计与版本并重新授权，禁止直接切流。若失去可信源库，需先取得完整独立的身份及撤销记录，否则保持离线。此脚本不覆盖整机丢失或跨环境迁移。

### 持仓来源核验

ledger.mjs 由收件和独立核算共同使用。建仓总成本包含买入费，部分卖出按剩余股数分摊后取分。送转增加股数但不增加总成本，待上市部分不可卖。比较每日日结的买入日和成本，拒绝盘中透支、同日卖出和重复解锁。此核对无法替代独立公司行动公告和委托凭证。预发布原文件在 /opt/chives-hub/cost.j88O2hxY，部署后需重启预发布市场服务并核对独立核算任务。用 node market/audit-local.mjs 只读核对本机，不能把结果上传为参赛证据。

### 独立分派归档

先执行 schema.sql 内 distribution_snapshots 建表，再安装 distributions.mjs 和 verify-batch.mjs。核验任务从东方财富数据中心 RPT_SHAREBONUS_DET 以除权日查询最近 260 个交易日实施分配，逐页核对总数和证券、除权日、报告期组合，按月保留内容摘要与观察时间。跨年依赖持续累积，早于首个归档的日期须另行补证。旧文件在 /opt/chives-hub/distribution.McQdeZkH。回退期间暂停榜单核验，避免跳过新增检查。

按登记日持仓复核除权日应收、实际派息金额及送转股数。相同证券同日分配的不同报告期合计，重复报告、缺页、缺失归档或条款冲突拒绝。该表没有现金到账日和送转股上市日，仍需独立实施公告核实，不允许自行采用除权日。此接口也不证明曾经披露时的原始条款。观察时间不能替代当时可知时间。

### 按持仓查验实施公告

先执行 schema.sql 的 distribution_notices 建表。由隔离构建生成 strategies/distribution-notice.js，复制为服务目录 distribution-notice.mjs，与 notices.mjs、distributions.mjs 和 verify-batch.mjs 同步部署。服务器在独立目录用 apt-get download 获取 poppler-utils 和未安装的依赖，用 dpkg-deb -x 展开到 /opt/chives-hub/pdf-tools。pdftotext 的 LD_LIBRARY_PATH 只在该子进程设置。当前安装包保留在 /opt/chives-hub/pdf.Dw9OG64H，需单独维护更新。预发布核验改前副本 /opt/chives-hub/notice.dLrTBt88，回退时停止新核验，保留原文表。

仅登记日持有且发生分派时查询巨潮证券机构目录及公告。代码、机构、日期、比例或原文不一致，存在更正、重复、分页不完整或零碎股时留待复核。核对现金确认、发放、待上市及上市事件，不从委托文件采信分派结果。PDF 原文与 SHA-256 入库，查询时点不视为历史首次披露时点。候选目录以预发布服务账号执行 node notice-test.mjs 可重复核验两份样本。该测试使用模拟持仓。无归档、未纳入实施分配表的特殊权益和独立盘口仍需另行核对。

### 独立开盘五档归档与委托前状态（更新前文开盘盘口复算）

先执行 schema.sql 中 opening_books 的建表和索引。工作目录部署 opening-books.mjs、matching.mjs、verify.mjs、verify-batch.mjs 和同版 fund-execution.mjs。预发布改前文件在 /opt/chives-hub/orders.rSyEZK7m。安装 chives-hub-books@.service 和 chives-hub-books@.timer 到 /etc/systemd/system，执行 systemctl daemon-reload 和 systemctl start chives-hub-books@stage.timer。未设置开机启用，生产未启动。停止采集执行 systemctl stop chives-hub-books@stage.timer chives-hub-books@stage.service。回退先停核验任务，保留数据库。

周一至周五北京时间 09:30 触发，09:35 前轮询，只有存在已授权公开作品才采集。使用巨潮证券目录，不读取客户端计划。每批最多 100 个代码，间隔至少 510 毫秒。观察时间取服务器数据库时钟，时间相同而内容冲突即弃用。查看 journalctl -u chives-hub-books@stage.service。周内休市、停牌、请求失败或未捕获对应时刻均不能补造证据。长期运行前评估磁盘和行情源负载。

独立委托保留 receipt、code、side、at、signal、买入 budget，使用 quoteTime 指向同证券同刻服务器五档。如另附 quote 必须完全一致。资金、持股、可卖量、建仓日和除权前收由核验程序重建，提供时必须一致。独立委托和版本档案仍须由可信来源生成。本机 audit-fills 只做数值一致性回放，不能充当参赛凭证。

### 盘前摘要留证

预发布先执行 schema.sql 的 opening_seals 建表段，再同步服务端 seals.mjs、receive.mjs、verify-batch.mjs。客户端 upload.mjs 也依赖 seals.mjs。仅已授权账本设备在工作日北京时间 09:28 至 09:30 前提交，每账户每日只接受第一组。随机盐仅存在本机同步目录，备份时与账户同等保护。每组补齐 64 条，重复委托或超量拒绝。成交才揭示对应随机盐，服务端核对预算、方向、代码、信号、规则版本与收件延迟。缺失时不补签。

仅受信操作方可在独立日档指定 orderSource 为 sealed-v1。摘要证明对应内容在开盘前已提交，无法证明候选集完整或确由指定策略产生。仍需外部规则、行情及独立重算。两个 stage 定时器当前 active、disabled，重启后需手动启动。回退用 /opt/chives-hub/seal.D9EiAZce/stage 中的旧模块，保留新增表。

### 同步回执升级

先执行 schema.sql 中 ALTER TABLE receipts ADD COLUMN IF NOT EXISTS scope_hash text，再更新 receive.mjs。回执按用户和请求号查询，同时校验设备、Bot、类别、日期及正文摘要。未记录范围的历史回执仅留档，原请求重试会拒绝，需先核对服务器记录，禁止自动换号重发。预发布回退目录为 /opt/chives-hub/scope.CoOuMgRV。客户端 ledger.mjs 新生成的日结保留零股占位，清空代码、方向、时间、版本。不改本地原账、存量队列和旧结算。

### 存量队列升级

服务端先更新 ledger.mjs 和 receive.mjs，预发布回退目录 redact.G8MGAqut。客户端同步更新 sync.mjs 和 ledger.mjs。旧队列首次读取校验正文摘要，清空未成交标的并原子保存，保留请求号。旧服务端已接收且回执范围一致时，匿名重试须与原日结除零股字段外完全相同。缺范围的旧请求仍拒绝自动复用。历史入库内容未回写，旧客户端传输前仍需升级。

### 榜单发行版本核验

verify-batch.mjs 依赖 release-rules.mjs、repository.mjs。预发布回退目录 rules.0rdDug9k。核验进程从本环境 signing.pem 派生公钥。逐发行验证所有者、作品、发行 ID、版本、整包摘要和 Ed25519 签名。每日选择北京时间 09:28 已发布且当时未撤回的最新版本，盘后更新次交易日适用。日结版本须匹配执行版本并在独立日档 rules 中。若指定 releaseDigest 还须严格一致。首发前的历史不自动计入榜单，跨首发的账本暂时整段待核。升级 fundRuleVersions 和 ruleDigest 时必须同步对拍。以上不能代替独立信号重算。

### 首发前账本

预发布回退目录 launch.toj9pZeZ。独立日档仅在首次发行早于当日盘前截止点这一条件尚未满足时允许 prelaunch=true，并要求 rules 覆盖当天版本、不提供 releaseDigest。该段仍核对完整成交及时性、独立盘口、权益、估值和现金。存在未核验历史的账户继续待验。首次发行后不能以此跳过亏损日或撤回期。公开详情排除首发前日结，以首发前最后一笔收盘总资产为净值 1 的基准，累计盈利按实际资产差计元。原账净值保留，公开净值读 verifiedNav。

### 榜单截至日

以 benchmark_archive 最新交易日为准。无基准或无同日核验成绩时，业绩榜不沿用旧名次，仍可检索作品及查看克隆榜。接口 asOf 为交易日或 null。客户端跨日加载下一页时重新加载首页。预发布回退目录 asof.9zgzYuZT。

### 作品所有者查看日结状态

service.mjs 同步安装 activity.mjs，预发布回退目录 activity.8TDQ9B6A。仅本人 mine 接口按基准归档日显示已授权作品的留证、日结、成交和持仓数量。撤权返回空值。授权本机另读最近收盘复核的数据覆盖、快照与缺口，不上传选股信息。考察完成不代表已通过独立核算，未收到日结不能标为空仓。

### 账号闭环隔离验收

预发布 service.mjs 依赖 oidc.mjs，回退目录 oidc.yN9BXc6T。将 login.mjs、oidc.mjs、oidc-test.mjs、check-oidc.sh 放入 candidate，在该目录运行 runuser -u chives-hub-stage -- bash check-oidc.sh。需要上级 schema.sql、OpenSSL、Node 和预发布本地 PostgreSQL。临时证书仅测试子进程信任，签发端只监听回环随机端口，测试库和密钥退出清理。模拟身份提供方和浏览器跳转，实际使用客户端 signIn、服务端 oidc、HTTPS、RS256 和数据库。不会开启服务登录或改变现有账号。

### 到期后重新验证

服务端 oidc.mjs 与 service.mjs 同步部署，预发布回退目录 renew.sTXsdzlu。客户端 login.mjs 与 bootstrap.mjs 配套。访问凭证仍为一天。启动时已过期凭证只在向原市场提交新授权码时通过请求头附带，不发给身份服务。只有新身份验证成功、原凭证归属同一用户、未撤销且过期不足 7 天，才在原设备行轮换令牌并清除注销挑战。其余情况不继承账本授权。设备列表允许撤销恢复期内的设备。运行中到期仍需重新登录，无后台自动续期。

### 运行中续期

先执行 schema.sql 的 renewal_hash 增列，再更新 oidc.mjs 和 service.mjs。预发布回退目录 lease.j9F2Otql。新登录由 bootstrap.mjs 保存独立续期凭证，旧客户端或旧凭证需重新登录取得。hub-client.ts 在数据同步时异步 POST /v1/extend，每 6 小时尝试，失败 5 分钟后可重试。只延长仍有效、未撤销且账号正常的同设备凭证，续至当前时间后一天，最晚至原登录后 30 天。续期不更新登录时间，不延长注销确认窗口。长期离线过期仍需重新登录。

### Casdoor 真程序隔离检查

[官方 v4.37.0](https://github.com/casdoor/casdoor/releases/tag/v4.37.0) 的 casdoor_Linux_x86_64.tar.gz 保存为 /opt/chives-hub/casdoor-4.37.0/casdoor437.tgz，同目录放 check-casdoor.sh 与 casdoor-stage.json，执行 bash check-casdoor.sh。脚本固定 SHA256、独立网络和动态用户，SQLite、日志和解压目录仅供本次检查。试验端口 18648 在私有网络内部。校验发现文档、RSA 公钥和初始化的应用。禁止照搬临时数据库、临时密钥或未初始化管理员至公开环境。尚需验证动态回环端口、真实授权码、微信和短信、主题及绑定。

### Casdoor 双栏页面接入

同一检查目录另放 login.mjs、login-panel.mjs、casdoor-panel.mjs、casdoor-callback-test.mjs。check-casdoor.sh 在隔离网络内以预发布用户发起两次桌面请求，调用真实 get-app-login 并模拟用户取消。回调仅接受本机随机端口及唯一 state。未覆盖真实成功授权码。
预发布主题入口 casdoor-login.html，静态文件 casdoor-stage.mjs、casdoor-panel.mjs、login-panel.mjs、login.css 预留在身份站点 /chives-auth/。仅桌面授权路径使用此页，保留查询串。未配置公网路由。页面先向同源 Casdoor 核验组织、应用和验证码方式，未配置渠道时禁用。实际微信和短信适配器仍需联调。

### 桌面安装包

deploy/installer/server.py 和 build_release.py 分别列入 bootstrap、login、upload、sync、ledger、history、seals 七个 mjs 文件。新增客户端依赖时同步两处。运行 python deploy/installer/test_market_install.py 验证纯净导入和登录取消。配置官方身份服务时，安装器 control 在停止旧版本及迁移数据前运行登录预检。未配置时不启动登录，停止命令不受影响。发布前核对七个文件均已提交，git archive HEAD 不会包含未提交内容。

### 多设备私仓冲突

本机「我的发行」对比待同步请求的父版本和远端最新摘要。确认以本机策略追加时，重新读取云端与本机，检查请求号及双方摘要；原请求保存在本机队列 superseded 中。下一次数据同步按已确认父版本提交，新冲突仍须确认。若已开启自动送审，追加版也会送审。取消则两边均保留。私仓失败不阻塞授权账本。未提供自动合并或替换本机策略。

### 发行版业绩

预发布 public.mjs 回退目录 segment.UKITc00d。详情按选中发行包的 digest 与每日 verifiedRelease 比较生成 inRelease。HubRecords 仅取末尾连续匹配的交易日，以前一日净值和基准收盘分别归一。缺少匹配日不展示本版收益。持仓及账本保留账户口径。克隆回执不计入业绩样本。

### 克隆样本授权及统计

预发布迁移 schema.sql 末尾 clone_consents 和 clone_verified_days，服务端同时部署 cohort.mjs、service.mjs、public.mjs，回退目录 cohort.xZjEtF5p。仅安装者可从“我的发行”单独授权或撤回，撤回级联清除样本。按基准最近 20 日，入期前已授权，每用户取最早授权的一份，至少三人。独立核验日表只接受受信程序写入，禁止客户端直接提交收益率。当前已验合成日表，真实克隆账本采集与核验写入还需接入。

### 克隆样本核验（2026-12-17）
客户端将本机安装请求、账户与服务端设备授权取交集。每次授权使用独立队列，仅同步模拟日结、成交和盘前承诺，不同步私有策略、研究记录或用量。撤销先停本机发送，远端确认后级联删除样本账本。旧回执不能重新写入。服务端将签名发行规则映射为安装实例规则，核对安装日、版本、独立证据和资产连续性，仅写 clone_verified_days，不进入发行者榜单。旧成交缺少及时留证时无法追认为已核验。

### 盘前留证与独立委托对照（2026-12-17）
受信日档使用 sealed-v1 时，必须提供 expectedFills 数组，即独立策略复算后按撮合顺序应成交的委托。逐笔核对 code、side、signal、budget（无预算为 null）、ruleVersion。无成交须显式传空数组。禁止从客户端成交记录或留证反填。缺失、数量不符、字段冲突或未知来源均拒计。未指定来源仍需独立 orders 完整档案。预发布回退须同时还原 /opt/chives-hub/plan.PpecAjLc/stage 下的 seals.mjs 和 verify-batch.mjs。

### 发行策略候选范围独立复算（2026-12-17）

在受信 Chives 源码根运行 `node market/scan-signals.mjs 2026-12-15 config/fund-strategies.json public-data/mechanical-cache "$OUT"`。输出目录须已存在。使用只读日库、主升浪归档和财务资料，按执行器、参数、周期、复合及机械规则定位。仅使用与已发行配置核对一致的目录。盘前财报另加开盘日期及带时区截止时间。覆盖不足不得覆盖既有档案。只读核对用 `node market/audit-signals.mjs 2026-12-16 "$OUT"`。核对仅输出汇总，逐笔版本缺失时单列数量，按当日日结版本对照。

把受信扫描索引安装到 /etc/chives-hub-stage/signals，root 写、服务组只读，禁止从客户端同步接口写入。索引含候选证券代码，仅供内部判定，绝不进入市场响应。已发行账户每笔买入同时检查签名配置、信号日、独立候选及既有成交条件。克隆使用来源配置查候选、安装实例版本核对委托。原生订单无逐笔版本时，仅在校验原始盘前承诺后允许用当日已验签唯一版本与独立计划对照。未发行期不作发行规则证明。回退用 /opt/chives-hub/elig.wsH1LhJe/stage 同版模块。当前两日归档由开发机隔离复算，未实现全自动归档或模型仓位复现。

### 卖出复核（2026-12-17）

扫描索引现在以 .json.gz 写出，包含退出事件、入场支撑、调整价格、财务纠正等规则所需字段。服务端优先读压缩档，兼容旧买入索引，缺退出资料不能核验卖出。仅供核验服务内部使用。将同批编译的 strategies/operating-rules.js 安装为 operating-rules.mjs，与 exit-replay.mjs、eligibility.mjs、release-rules.mjs、verify.mjs、verify-batch.mjs 一起部署。预发布回退副本在 /opt/chives-hub/sells.kPdCZRup/stage。

服务器从独立盘口复原成交，追踪入场版本、信号日、成交价及剩余持仓。卖出以入场规则核验原信号日，部分成交与延期沿用原信号。未能还原发行前入场依据的持仓不得自动通过。开发机只读对照用支持 TypeScript 类型剥离的 Node 执行 `node market/audit-exits.mjs 2026-12-16 "$OUT"`。该命令使用本机历史成交价，只核对退出理由，不证明当时的成交、留证或执行完整性。

### 仓位预算核验（2026-12-17）

用 `node market/audit-budgets.mjs` 在开发机只读检查已归档模型批次、分配结果、重试、成交和费用。仅输出计数和异常位置。缺决策编号的旧记录单列，要求前日快照、同证券同金额委托、理由及信号证据一致。服务端没有模型原始输入。matching.mjs 调用 budget.mjs，在独立重放时按前一结算现金逐分累计可见买单预算，禁止透支、重复下单和以当天卖出、派息垫付，部分成交也按委托预算占额，成交含费校验。未披露的未成交意向不能计入这项核验。部署两文件，回退使用 /opt/chives-hub/budget.9zV0HGlv/stage。

### 预发布核验资料自动补档（2026-12-17）

仅开发机运维使用。普通用户端不安装本任务。服务器预发布目录使用 archive-store.mjs、eligibility.mjs，由 root 持有 /etc/chives-hub-stage/signals，服务组只读。catalog.json 由运维固定 start、keys、wave，分别是起始交易日、获准的 signalKey 数组和主升浪键。首期从 2026-12-09 开始，20 项取自 config/fund-strategies.json。与使用中目录不符时先复查版本，不能自动换成开发草稿。

使用 `node market/archive-sync.mjs xiong stage`。服务器按沪深 300 已归档交易日返回缺口，优先缺失再部分，每轮最多 3 日。开发机读取公共机械数据，隔离重算后仅提交规则索引，不读取用户账户、对话或持仓。运维 SSH 传输，接收端校验范围与日期，通过临时文件硬链接防止替换，再读回 SHA-256。旧索引冲突拒收。部分结果使用 .partial.json.gz，缺少的规则不产生空候选。完整索引可补齐部分索引，但必须保留之前的核验内容。任务退出 2 表示仍有缺档，需看 pending 和扫描错误，不能用退出状态代替核验。

开发机专用 local.chives.hub-signals-stage.plist 安装到 ~/Library/LaunchAgents，使用 launchctl bootstrap gui/$(id -u) 加载；卸载使用 launchctl bootout gui/$(id -u)/local.chives.hub-signals-stage。每天本机时间 19:35、22:35 低优先级运行，日志在 ~/Library/Logs/chives-hub-signals-stage.log 和同名 .err。服务器部署前备份在 /opt/chives-hub/archive.uGj3pgcO。回退先停开发机任务，再恢复旧 eligibility.mjs；保留归档以备对照。此任务只处理收盘索引，开盘财报另行取证。

### 部分日期增量补档（2026-12-17）
运维任务以 flock 串行调用 archive-store.mjs。预发布和正式环境锁分离。相同文件跳过传输；新档必须包含所有原记录且内容完全一致，才允许追加缺失规则。替换部分文件前保留按 SHA-256 命名的原始副本，通过临时文件原子改名切换。完整文件禁止改写。恢复时保留相应的 .partial.json.gz 及摘要副本，核对目录和读取结果再切换。回退副本位于 /opt/chives-hub/partial.6rNpftUb。任务回执 pending 中的 missing 按策略 ID 列出。退出 1 表示接收或校验失败，2 表示还有未补齐的交易日，0 表示目录无待补日期。不可把补采日资料回填成原时点已知资料。

### 盘前公告索引（2026-12-17）

运维目录 catalog.json 的 opening 数组固定允许重算的策略键。与收盘 keys 分开，当前基础目录只有超预期。夜间任务按基准相邻交易日生成前收日及开盘日的组合，先补盘前，最多五日。可用 `node market/archive-sync.mjs xiong stage opening-only` 单独核对。以开盘日北京时间 09:27:59 为上限，使用正式扫描器的历史公告采集档案，不能通过覆盖校验时不生成文件。此过程属于事后复算，不证明实际下单或服务器当时已收件。

目录内前收日-开盘日.json.gz 必须核对已验签发行版对应的策略键、日期和截止时间。核验开盘买入时不得以收盘索引代替。延期卖出复核原信号下一交易日的公告更正，不能使用后来披露的信息。回退须同步还原 archive-store、eligibility、release-rules、exit-replay 和目录配置。预发布快照 /opt/chives-hub/opening.jZf9qOHy。留存已生成索引和回执。

### 盘前整批委托自动验证（2026-12-17）

发送端仍提交 64 个摘要。将撤销、补单和按卖出优先排序后的委托逐个随机加盐。最多 63 笔时用一个槽位绑定交易日、有序委托摘要和其余填充。未公开未成交标的。64 笔没有空槽，仍须独立复算清单。已落盘的旧摘要不改写。

仅在运维独立凭证文件不存在时尝试自动路径。所有交易日均需服务器按时收到盘前整批摘要。按原序完整揭示的成交还要匹配签名版本、独立交易日、候选或退出依据、盘口、仓位预算、费用、权益和资产。空计划同样要求及时留证。缺单、未成交导致无法打开整批摘要、交易时序改变或缺历史留证时，仍需运维独立复算。已有凭证文件不允许静默降级，sealed-v1 仍须独立 expectedFills。摘要证明的是提交的交易计划，不认证模型身份或未提交的决策。缺乏独立涨停时序时不生成预言家榜分数。

预发布四文件 seals.mjs、release-rules.mjs、verify.mjs、verify-batch.mjs 同步部署，改前版本位于 /opt/chives-hub/auto.VpMkhc4C/stage。回退后旧端仍可校验逐笔摘要。核验批次 results 为空表示无合格任务，不能据此认定真实成交通过。

### 大目录查询与数据库恢复（2026-12-17）

本次改动涉及 public.mjs、schema.sql 和 chives-hub-db@.service。随服务部署的 PostgreSQL 没有 libLLVM-17.so.1，服务模板显式设置 jit=off，避免大查询加载 llvmjit.so 失败。重建时先核对模板，重载 systemd，仅重启目标环境数据库，再以 SHOW jit 验证。既有数据库需先建 ranking_scorecard 索引。仅预发布已执行。改前模板、结构及代码保存在 /opt/chives-hub/load.S7leZ12F。回退查询可保留新索引和关闭的 JIT。

在服务器候选目录运行 `runuser -u chives-hub-stage -- nice -n 15 node load-test.mjs --walk`。脚本使用独立随机库，结束后删除该库。可把待对照的旧 public.mjs 复制到同目录 baseline-public.mjs 并加 --compare。规模为 100 个作者、1 万作品、12 万条成绩、29700 条克隆记录。检查 100 页每行顺序，含同分、同克隆人数时的稳定次序。耗时是库内查询及模块处理，不包含实际网络、客户端解码与页面绘制。

### 市场组合筛选

browse 支持 year、quarter、month、week、day、alpha 百分数下限，可叠加净值、年化、今年、本月和回撤。空值不限，0 为有效门槛，缺数据不入选。strategy 参数可重复，复合规则归 :composite，自定义机械规则归 :mechanical，其他按 executor 或原策略 ID 分类。返回的 family 用于过滤，strategy 仍为作品原始策略 ID。排名同分按独立安装人数降序，再按作品 ID 固定次序。用 browse-test.mjs 检查分类与临界值，load-test.mjs --compare --walk 的旧版对照仅补齐测试样本的 family。

### 干净环境回归

完整源码检出后，在 market 目录使用 Node 24 执行 npm ci --ignore-scripts --no-audit --no-fund 和 npm test。卖出测试直接比对 apps/server/src/strategies/operating-rules.ts。默认套件不访问预发布库，数据库、登录和双设备测试仍需单独验收。

### 涨停榜晚到凭证

仅对授权中、已发行、发行后至少五个核验日且最新日缺涨停分数的作品复核。完整独立凭证通过全程重算及旧成绩核对后只新增 limits。运维在 /etc/<服务账号>/evidence/<账户 UUID>.json 原子放入全期独立凭证。limitHits 时间为当日北京时间交易时段的 Unix 毫秒，缺数据标 limitsPending，不能用空数组替代未知。复核仅随定时任务触发，已有分数不会覆盖。

### 公开模拟账本和分红

详情仅展示授权后的已核验公开交易日。assets、cash、due、actions.amount 以分传输，持仓市值按总资产扣除现金及应收红利计算。权益仅展示代码、阶段、金额和股数。confirmed 只确认应收，paid 才计入到账，送转待流通及可流通均不计收入。近一年取去年对应日期当日或前一个结算日为起点，不含起点当天的分红。缺明细保留未知，完整空数组才表示没有权益事件。预发布更新前副本 /opt/chives-hub/divview.sPIPewRA。

### 克隆重名

按钮及总顾问仅收到中文名冲突时提示另取三个汉字，取消后停止。名称独立于总顾问的完整安装指令。ZIP 仍可指定本地名称。相同市场请求重试省略名称时沿用预留或已安装名称，显式改名与原分配不一致时拒绝，不覆盖已安装实例。

### 本机同日除息派现核对

从源码根运行 `apps/server/node_modules/.bin/tsx market/audit-payout.mjs BOT_ID SYMBOL EX_DATE EXPECTED_CENTS`。只读本地公告和模拟账本，适用于登记日无其他应收、次日同日除息和派现的现金分红。隔离副本仅扣除每股分红，冻结其他价格，测试重复确认和派现。真实结算另从原账逐笔复算。退出 0 表示两项通过，2 表示仍待结算，断言失败返回 1。

### 同区间对比

按作品 ID 选择 2 至 4 户，读取公开核验日。以最晚起点和最早终点为边界，按选择的周期截取，首日收盘归零，年化按 365.25 除以实际自然日差复利计算，回撤峰值从共同起点开始。少于两个共同收盘日或区间内各户日期不一致时不出表。基准不一致时保留账户数据，隐藏沪深300收益和超额收益。

### 官方目录逐策略核验

npm test 包含 catalog-test.mjs。默认读取源码配置。复核发行版用 CHIVES_TEST_RELEASE_CATALOG 指向已核对的发行策略数组，逐份检查是否包含独立原生参数及执行器，然后用合成扫描输出测试候选入场和版本冲突、非候选拒买、持有与退出、缺档及覆盖不足。该测试不从行情生成信号。需要另用 scan-signals.mjs 指定同一数组、交易日及受信行情库复扫。开盘财报必须另核观察时点，收盘候选不能据此推定成交。

### 官方发行版和开发模板归档

在 /opt/chives-hub 下用 node stage/archive-store.mjs stage signed list 和 signed openings 查看发行目录。去掉 signed 查询开发模板。signed-catalog.mjs 由本环境服务账号只读查询有效官方原生发行版本，核对包摘要和签名后仅返回策略。发行版的扫描键包含冻结参数，不能用未冻结模板的候选代替。

Mac 既有任务执行 node market/archive-sync.mjs xiong stage 时依次处理 signed 和 template。只复核发行目录可追加 daily signed 或 opening-only signed。完整归档与部分归档的规则相同，所有已保存记录在补档时必须一致。退出 2 表示仍有缺口。服务端写入 signals/signed-加有序策略键数组摘要，读取时核对目录键和日期，不允许同一键和时点有两份冲突信号。旧批次保留用于历史复算。此目录只处理官方原生执行器，用户发行版本走下方独立队列。

### 用户作品独立归档

当前已为用户作品另设按发行版本处理的队列。官方原生归档和开发模板完成后，既有任务依次处理已公开、允许核验、作者未停用、未撤回且有待核验日结的版本。服务端在每次查询和写入前复查范围并核验发行签名。仅返回公开策略，客户端用 apps/server 的 tsx 和 fundStrategySchema 验证后，按独立目录交给扫描器。不同作者即使同名也分开扫描，只有完整规则键相同才共用信号。单件失败不妨碍后续处理。

只查队列在服务器 /opt/chives-hub 执行 node stage/archive-store.mjs stage queue。开发机单跑用户队列用 node market/archive-sync.mjs xiong stage daily queue。不得将该任务装到普通客户端。没有授权结算时空队列属正常，不能作为真实用户上榜验收。

### 版本切换与承接持仓

每个待核验结算日按北京时间 09:28 选当时有效的最新发行版。同一发布时间按发行 ID 降序。另按上一次日结的持仓买入日查找原发行版本，覆盖当日清仓后持仓列表为空的情况。没有承接持仓和待核验历史的旧版不再排队。已撤回版本不得重新下载，缺少对应历史证据时维持待验。

### 同版样本跨版本核验

克隆用户单独授权后，待核验日结按该用户安装的发行 ID 请求公开策略归档，不跟随作者升级。当前官方版由官方归档处理，仍公开的旧官方版和社区作品由独立队列处理。撤销设备、取消授权、撤回发行或停用相关账号均停止相应样本的复算。队列只返回发行 ID，扫描端不接收用户样本数据。

先按授权检查最近 20 个基准交易日、发行摘要和逐日资金连续性，再按用户取授权时间最早的一份合格记录，同一时间按授权 ID 排序。至少三名用户才展示等权收益。不得按收益择优，也不将样本合计到作者排名。

### 登录主题通道测试

在 apps/web 运行 node_modules/.bin/vitest run test/HubLogin.test.ts。注入的 sms.request 和 sms.verify 仅在提供方确认成功后 resolve，失败须 reject，号码与验证码均传字符串。微信挂载可返回清理函数或对应 Promise。卸载主题时执行 mountLogin 的返回函数释放资源。模拟适配器仅用于测试，不能作为第三方资质或真实授权回执。

### 预发布文件核对

在源码根目录，令 b 指向全新隔离临时目录，运行 apps/server/node_modules/.bin/tsc -p apps/server --outDir "$b/build/apps/server/dist" 后执行 node market/check-stage-parity.mjs xiong "$b/build/apps/server/dist"。只读检查部署文件、运行身份、定时服务和样本状态。测试命令差异单列，缺档、未登录、零样本必须另验。

2026-12-17 预发布市场详情仅返回正整数成交股数的交易，状态统一为成交，过滤旧账中的未成交选股与内部备注。原始账本及事件序号不变。恢复时在隔离库运行 node browse-test.mjs，核对 legacy skipped 用例。

2026-12-17 自创 Bot 首次私仓同步后按北京时间周日 20 点划分周期。错过时间后在下次同步补传，重试沿用请求号。仅当周期晚于本机已确认周期才新建周任务，防止时钟回拨提前上传。模拟跨年回拨从多发一次改为不多发。恢复后在 market 目录执行 npm test，并在隔离数据库运行 node weekly-test.mjs。125 项测试和 6 组数据库场景通过，未代替自然跨周观察。

2026-12-17 攻守兼备榜。60 期各持仓 45%、另 30 期空仓，普通累加为 26.99999999999997，导致平均 30% 误落榜。预发布改用补偿求和，门槛保持不变。market 目录 npm test 覆盖恰好达标、89 期、全空仓、持仓不足、略低于仓位或收益门槛及零股委托。126 项测试、41 项临时库检查通过，部署核对 43 份文件一致，真实评分仍为零。

2026-12-17 涨停先知按近五个交易日内实际买入、买入后且清仓前命中的不同股票计数。与买入、清仓同刻的涨停不能确证先后，均不计。无买入不入榜。仅在没有窗口内新买入及其延续持仓时允许该日时序待补，有相关持仓缺证仍不评分。预发布已更新核验脚本，客户端规则说明仅改源码。market 下 npm test 127 项、临时库 41 项、前端 Hub 38 项通过，未取得真实分时补证。

2026-12-17 自动核账接入涨停时序。只查近五日内新买股票相关日期。同期独立开盘盘口的涨停价一致、有效且独立日线最高价更低时确认未命中。等于涨停价时只接受持有期间真实带时刻报价。缺失、矛盾或仅日线触板时该股票待核，除非期间另有确证命中可按股票去重。保留独立补证流程。恢复后运行 market 下 npm test 和临时库 execution-test.mjs，核对 opening_books 的实际到达时间和冲突标志。127 项本地、42 项临时库检查通过。预发布 02:05 有效盘口为零，定时器下次 09:30，未通过真实行情验收。

2026-12-17 开盘抽样。常规定时器 09:30 触发但没有授权账户时跳过，目前参赛及克隆样本授权均为零。预发布单次抽样与常规任务分开，服务身份 chives-hub-stage 在 /opt/chives-hub/stage 运行 node probe-opening.mjs --preflight 可盘外检查。公开目录等距抽取 100 个代码，预检解析 92 个，过期写入零条。复用采集、入库、逐条读回逻辑，先确认临时表遮蔽正式表，事务回滚后复核临时表已清除。没有接入任何账户。

已用 systemd-run 注册单次 chives-hub-stage-opening-sample-20261217.timer，北京时间 09:31:15 执行 node probe-opening.mjs 2026-12-17。临时任务重启不保留。运行后用 journalctl -u chives-hub-stage-opening-sample-20261217.service 查当日时间、有效读回股票数及临时表移除回执。仅 symbols 大于零且出现 PASS opening sample 才证明抽样成功，不能证明全市场覆盖、实际委托或榜单已验收。重建时仅在新指定日期安排一次，不重放已过期任务。

2026-12-17 常规开盘采集在有授权参赛账户时执行。目录请求失败后依次等待 2、4、8、15 秒，后续每次 15 秒，09:35 起不再发起请求。单批超时不阻塞后续批次，上一轮缺报代码在下一轮优先。检查服务日志 directoryFailures、failed、partial，按数据库有效读回 covered 和 observations 判断覆盖，saved 包含冲突更新，不代表有效覆盖。market 下 npm test 129 项、临时库 43 项通过，预发布盘外抽样解析 92 份、有效入库零条，实际开盘待验。

2026-12-17 身份主题核对。check-stage-parity.mjs 增加 casdoor-4.37.0 下 9 份文件，发现并同步旧版 login-panel.mjs 与 login.css。短信适配器接口为 request(phone,{signal})、verify(phone,code,{signal})，应将 signal 传给网络请求。30 秒超时释放表单，卸载时取消，迟到响应不得改变界面。运行 apps/web 的 HubLogin 和 CasdoorPanel 测试，再在隔离身份目录执行 bash check-casdoor.sh。6 项模拟渠道测试和真实 Casdoor 应用查询、PKCE、取消回调通过，53 份文件核对一致。微信、短信服务尚未开通，注册登录保持关闭。

2026-12-17 安装包验证。按 Git 已跟踪和未忽略的待加入文件清单复制市场、安装器及相关策略到隔离目录，离线 npm ci。macOS arm64 上 Node 24.24.0 和 26.9.0 各通过 129 项市场测试和 3 项安装器测试。新增安装包子进程断网续传测试，仅自创 Bot 同一请求重送一次，回执后停止，排除他人、官方、派生和市场副本。运行 python deploy/installer/test_market_install.py 复核。source-install 三平台任务指定 Node 24，原生参数及经营文案变更也触发。未运行远端 CI、全量安装或提交发布。

2026-12-17 Linux x64 使用安装器指定的 Node 26.9.0，按官方 SHASUMS256.txt 双端核对归档。临时动态用户、独立网络和只读挂载运行 test_market_install.py 及 market 的 8 份测试文件。3 项安装器和 129 项市场测试全部通过，临时目录已清理。source-install.yml 将 market-rules 扩展到 Node 24 和 26.9.0，三平台安装器测试指定 26.9.0，升级时与 install.py 的 NODE_VERSION 同步。尚未验收完整 Linux 桌面安装、Windows 或远程 CI。

2026-12-17 macOS arm64 隔离源码安装。首次复现根 package.json 仍为 1.1.1、VERSION 和历史已为 1.7.4 导致安装失败。校准根包为 1.7.4，未另升版本。source-install.yml 提前执行 python scripts/version.py check。独立 HOME、数据目录和随机端口运行 Python 3.12 的 deploy/installer/check_source_install.py macos-arm64 --archive 指定候选源码快照。完整构建及临时服务启动、Chromium 七项初始化、空白个人数据、20 个策略模板、单一和复合账户创建及重启、重置保留公共缓存通过。模型端点用本地模拟，未激活常驻服务、未测试真实市场登录，未发布。

2026-12-17 Linux x64 源码安装验收通过。与 Mac 同一候选快照 SHA256 bcde0b9ad9d6385c74452def4494e428cabc0bf9cadec79d1e7a2023d4c9f57f。Ubuntu 24.04 动态用户、临时 HOME 和独立端口，按需解包 Python venv 和浏览器依赖，仅测试进程可见。执行 check_source_install.py linux-x64 --archive，安装器实际从官方下载 Chromium。25 分 19 秒完成构建、临时服务启动、七项初始化、空白资料、模拟模型接入、单一及复合 Bot 重启保留、重置保留公共缓存。未切换常驻服务。已清除远端临时目录，原 20 户审计一致。Windows 系统未就绪，真实登录未验。

2026-12-17 私仓换机。Bot 市场进入我的发行，确认恢复到本机。仅本人自创作品的最新私仓包可取回，服务端核对归属、作品 ID、名称标识和摘要，本机校验格式、摘要及创建规则。保留原标识，同名或标识占用时停止。新建独立模拟账户，初始 100 万元、净值 1，不继承持仓、成交、记忆或授权。预发布未登录请求返回 401，44 项数据库场景、40 项界面测试、5 项桌面测试通过。桌面测试使用模拟取包端点，真实用户换机未验。

2026-12-17 私仓恢复后首次同步。新设备在调度前先修改规则，原先因没有本地回执误以空版本为父版本，临时库已复现。桌面在恢复身份及安装预留中记录 restoredPrivate，首次同步沿用取回包的 packageDigest，收到回执后使用最新确认摘要。旧副本遇到云端新版本仍提示冲突。weekly-test.mjs 在临时 PostgreSQL 核验首次修改、次周接续和旧副本冲突，共 8 组。桌面 22 项、市场 129 项、安装器 3 项通过。模拟时钟与隔离账号，尚未替代真实用户跨周验收。

2026-12-17 第四、五阶段预发布双设备联调通过。设备一上传 1.0.0，设备二恢复独立账户，初始 100 万、净值 1、无成交，模拟微调至 11.5 后同步 1.0.1，重启可读。模拟跨周后旧设备提交 11.8 被拒，重新下载验证仍为 11.5。临时账号清理后剩余 0，Mac 原账户审计一致。复测仅用独立预发布 recovery_ 临时账号及回环隧道，CHIVES_STAGE_RECOVERY_FIXTURE 指向两个短期测试设备配置 0.json 和 1.json，在 apps/server 执行 node_modules/.bin/vitest run test/hub-recovery-stage.test.ts。未覆盖自然跨周及真实微信短信登录。

2026-12-17 第六阶段修复换机授权。原授权只校验设备和作品，换机后可能续接不同模拟账户。先应用 schema.sql 增加 bots.ledger_binding，再升级 service.mjs 和客户端。首次授权绑定所有人、作品和模拟账户 ID 的 SHA256 摘要，撤销保留绑定，换机恢复策略可独立运营，不能接续原账本。已有历史账户且无摘要时禁止重新授权，待核实归属。预发布已备份并隔离恢复核验，双设备测试确认新账户被拒、旧账户重启后可重新授权。前端七项通过。摘要用于防止误接，无法单独证明交易真实性，仍需核验逐笔证据。

2026-12-17 第八阶段换机与账本绑定后复验。候选 Git 归档 fad26e54dbb6f3f300bfd0b4911c40b8b958d30a82cc64bfb1c7a4b95fce7e98，2781 个文件逐一比对一致。Mac arm64 隔离安装通过七项初始化、模拟模型、初始空白资料、独立单一和复合账户、重启及重置保留公共缓存。另用同一归档的市场组件和测试服务、预发布临时设备凭证做 Chromium 联调，真实点击恢复、确认，等重新加载后核对私有版本 1.0.0 和未授权状态，二次恢复被拒，原设备可重新授权。临时用户清理为零。未经真实微信或短信登录，未替换常驻版本。

2026-12-17 第五、七、八阶段预发布联调。使用同一 fad26e54 候选源码、临时设备和隔离桌面服务，Chromium 依次搜索并打开起航者、假摔王、布林客。起航者点一键克隆，假摔王下载 ZIP 再导入，布林客点击复制并将剪贴板原文交给总顾问安装接口。三户 ID 独立、各 100 万、净值 1、空仓无交易，重启后 ID 保持。逐一比对 20 个作品的克隆数，单独下载无增量，安装后仅三者各增 1。数据库按作品核对四次申请三次安装，假摔王两次申请一次安装。清理临时用户及申请后余 0，Mac 运行账户核对无变化。未覆盖聊天输入框及真实用户登录。

2026-12-17 补验总顾问和克隆后选股。候选源码 fad26e54 完整前端连接隔离桌面服务及预发布市场。Chromium 搜索布林客、复制提示词、填入总顾问聊天框按回车，核验安装回执、自动进入工作台及重启保留。无行情时选股区显示日期不可用。另将 12 月 16 日行情、财务和主升浪归档复制至隔离目录，重新克隆 20 个官方包，20 个不同账户各 100 万元、无成交、净值 1，重启后逐一读取选股结果。20 份均达到现行覆盖标准，11 个有符合条件的股票、9 个为零。有效样本未覆盖全部证券。仅验证历史收盘扫描，未触发交易或证明自动采集与连续调度。临时用户已清理，Mac 原户审计一致。

2026-12-17 第五、八阶段基金调度实测。隔离副本仅暴露调度对象，启用 fund-operations 子进程，关闭其他调度。自然凌晨启动 20 户均 checked，19 户未生成上日记录，超预期有开盘参考日，均无成交。独立测试模拟 12 月 16 日 14 时开户、17 时后收盘调度，真实行情副本下 20 户均有数据覆盖和策略快照回执，连续亏损与沪深300对照因样本不足待核。缺模型时 11 户进入重试，未分配资金。重启后模拟模型给首只候选 1 万元预算，11 户各生成一项计划，其余 9 户无买单。再重启逐户比较股票、金额不变，调用累计仍为 11 次。未检验真实模型、自然收盘、实际成交或收益。临时账户清理后余 0。

2026-12-17 隔离次日开盘回放。20 个预发布克隆账户由调度进程处理，使用 12 月 16 日真实收盘扫描，模拟模型为每户首只候选分配 1 万元，按前收盘价构造次日盘口。11 项计划中 10 项模拟成交，主升浪因预算不足最低申报量未成交，9 户无委托。逐笔核对证券、预算、股数、费用、现金和持仓成本。模拟 09:30:05 与重启后 09:30:10 的二十户交易、现金和持仓完全一致。临时用户已清理，未上传模拟行情或账本用于排行榜。该回放不能证明真实开盘采集、自然时钟或真实模型表现。

2026-12-17 03:22 第八阶段 Linux x64 整包复验通过。换机恢复和账本绑定后的候选包 SHA256 fad26e54dbb6f3f300bfd0b4911c40b8b958d30a82cc64bfb1c7a4b95fce7e98，远端与 Mac 一致。隔离安装耗时 19 分 46 秒。CHIVES_INSTALL_BUILD_ONLY=1 使 source.py 在第 5 步后跳过常驻服务激活。check_source_install.py 另行启动临时服务，通过 Chromium 七项初始化、空白个人资料、模拟模型配置、两个独立基金账户重启、重置后恢复空白及保留公共缓存检查。远端临时目录已移除，预发布服务仍运行，正式登录关闭。未发布。

2026-12-17 第六阶段修复沪市存托凭证漏采。对照[巨潮证券目录](https://www.cninfo.com.cn/new/data/szse_stock.json)与 12 月 16 日有成交量的 5217 个沪深代码，原目录漏掉标为 CDR 的九号公司。opening-books.mjs 与 notices.mjs 同步部署，仅对既有交易引擎支持的沪市 689 代码接纳 CDR。预发布读回目录覆盖 5217/5217，689009.SH 的五档行情可解析，公告查询匹配唯一机构编号，未验证该证券具体派息。独立抽样取同一行情原文，100 份中服务端接受的 92 份与桌面端逐字段相符。更新后重新等距抽样 100 份，88 份可解析，窗口外入库 0，临时表已移除。目录覆盖不能代替开盘行情有效率。市场测试 130 项通过，Mac 原账户审计一致。

2026-12-17 第一、八阶段恢复库发行验收。预发布以 CHIVES_RESTORE_PUBLIC_KEY 传入开发机独立保存的 Ed25519 公钥 PEM 的单行 Base64，CHIVES_RESTORE_EXPECTED 指定预期官方作品数（默认 20），运行 bash /opt/chives-hub/check-restore.sh。仅在恢复库完成账号隔离后执行 restore-clones.mjs。未传公钥时明确跳过验签，不计发行恢复通过。22 张表逐表摘要一致，临时恢复库撤销 55 个设备记录。20 个有效官方发行包均通过签名、内容摘要、免费权益、ZIP 解包、重复申请和安装回执去重。错误公钥、空签名及改包均被拒。两次恢复后临时库余 0，预发布原克隆记录仍为 540。未使用发行私钥，未验证离线密钥恢复或客户端重新安装。

2026-12-17 第一阶段签名恢复演练。在预发布 /opt/chives-hub/stage 下运行 runuser -u chives-hub-stage -- node restore-signing-test.mjs。只用临时库和一次性 Ed25519 加密测试密钥，原进程签发测试版本 1.0.0，独立进程通过匿名管道接收测试密文、测试口令和公钥等演练参数，核对公钥后签发 1.0.1。两个版本均通过原公钥验签及领取，父版本摘要一致，错误口令、残缺备份、错误公钥均被拒。临时库已删除。未访问现用 signing.pem，未验证真实离线介质和保管流程。正式恢复需在隔离环境分开取得加密备份、口令和事先固定的公钥，验签前不得替换现用密钥。

2026-12-17 第七阶段修复同日排名跨页变化。预发布 public.mjs 为当前筛选结果生成 generation，计算范围含发行 ID、克隆人数、账本授权和本次查询需要的分数。桌面服务透传，HubMarket 追加页前核对交易日、版本、总数、上榜数与重复作品，发现变化则重新读取首页。该值仅用于识别跨页变化。253 作品临时库通过同日克隆变化及恢复验证。另以 100 位作者、1 万件模拟作品顺序核对 100 页逐项 ID 和同分次序，版本一致，单页 p50/p95/最大耗时 128/136/154 毫秒，12 榜均通过查询。前端 10 项测试、前后端类型检查和隔离构建通过。未替换开发机运行版本，实际多用户负载待验。

2026-12-17 第二、四、七阶段修复撤销设备后仍保留作者账本授权的问题。先备份和恢复核验，再应用 schema.sql 和 service.mjs。设备显式撤销（含退出和停用账号）时由数据库同步解除对应作者账本授权，隐藏业绩、持仓、优化结果，关闭用量并清除摘要。保留源账本和原账户绑定，不改变其他设备授权。普通令牌到期与主动撤销分开处理。重新授权时锁定并复核设备有效性。桌面端在撤销后刷新作品、榜单并清空旧对比。预发布两设备实测撤销后旧凭证被拒，另一台读回授权已关闭。临时库核对其他设备、历史绑定和恢复流程，前端 32 项、类型检查和隔离构建通过。现用 Mac 工作台未切换。

2026-12-17 第四、七阶段修复待审作品超过 100 件无法翻页。预发布 repository.mjs 与 service.mjs 提供按请求时间（微秒）及作品 UUID 顺序读取的 after 游标，桌面端每页显示 10 件，审批前按 botId 重新取包核对摘要，服务端再次锁定并复核最新版本。旧客户端未传游标仍返回前 100 件。临时库同一时刻提交 115 件，撤销翻页边界作品后仍逐件遍历，末页可批准，自批和重复批准被拒。桌面端模拟换包时未发批准请求。前端 33 项、双设备回归、类型检查和隔离构建通过。未切换常驻客户端。

2026-12-17 第三、四阶段。市场服务在私仓入库、发行和审批重新入库时校验桌面端完整格式 2 规则，解析后摘要变化也拒绝。部署前在源码根目录运行 node market/build-schema.mjs "$BUILD"（已安装工作区依赖，BUILD 为独立输出目录），将生成的 package-schema.mjs 和 market 下的 validate-package.mjs、repository.mjs、service.mjs 一起部署至服务目录。原生参数更新后必须重新构建。预发布同目录以服务用户运行 node package-stage-test.mjs，只读核验 20 个官方版本、拒绝 60 个异常包，模拟审批拒绝摘要匹配的残缺包。57 个文件一致，双设备恢复回归通过。

2026-12-17 第六、八阶段。预发布服务器北京时间 09:31:15 定时抽样 100 个证券代码，86 个有效五档成功写入临时表并读回。同一数据库连接改为顺序核验后，09:32:48 和 09:33:12 使用 node --throw-deprecation probe-opening.mjs 2026-12-17 分别读回 89 个，无警告，临时表已回滚。无成交、档位数量不完整的报价仍拒绝。这是当日真实盘口抽样，未补历史缺档、未写正式账本、未产生排名。隔离 execution-test.mjs 通过。部署仅替换 opening-books.mjs，盘口采集和核验进程下次启动加载。Git 追踪源码在隔离目录复用工作区依赖重建 package-schema.mjs，与预发布 SHA256 一致。

### 常驻开发工作台的预发布接入

仅开发仓库启用本地 Git 设置 chives.development=true、chives.stageDir 指向仓库外私有目录。先建立仅监听 127.0.0.1:18647 的 SSH 转发到预发布服务，分别配置个人浏览设备 client.json 与官方账本设备 profile.json，关闭两者 privateSync。凭证到期后独立续签，禁止将文件打包或提交。撤销时停用本地 stageDir、撤销两台设备并关闭转发。
官方上传需逐户授权，bindings.json 按 Bot ID 保存 JSON.stringify(['chives',id,accountId]) 的 SHA-256 十六进制摘要，仅绑定原始官方账户，不含克隆。更换账户必须重新授权。ledger 目录保存同步进度。发行仍需手动操作。8888 打开 Bot 市场，分别检查全部作品、最新日结收件数、核验数与榜单。发行前记录缺少独立证据时保留空榜，不用本机净值填充市场排名。

### 匿名读取服务的部署及恢复

在已有 stage 数据库和签名发行库的主机上，先备份 Caddyfile 和旧模块。将 anonymous.mjs、public.mjs 放在 /opt/chives-hub/stage（沿用 pg、fflate 以及现有市场模块），chives-public-market.service 放到 /etc/systemd/system。执行 systemctl daemon-reload 和 systemctl enable --now chives-public-market。更新模块时只重启这个单元。它以只读事务连接 Unix socket，屏蔽签名私钥及数据库目录，仅监听回环 18650。公开目录限免费官方发行。每 IP 每分钟最多 180 次，目录缓存 30 秒。需要扩容时迁移到专用只读库。
将 market.caddy 安装为 /etc/caddy/chives-market.caddy，在 masoncapital.cn 站点的兜底规则之前 import 该文件。先 caddy validate --config /etc/caddy/Caddyfile，再 systemctl reload caddy。仅代理 /api/v1/market/*，不转发用户凭证。不要暴露 18647、18648、18650 或数据库。验证 browse、detail、release、zip，检查设备和私有包路径 404，POST 405。撤销时移除本次 import、验证重载、关闭新增单元即可，不操作账本。轮换签名密钥前先升级客户端信任公钥。

### 1.12.0 官方原账户连续业绩

仅在已授权的开发 Mac 上使用。先备份 20 个账户、服务模块和 stage 库。部署 public.mjs、official-reconcile.mjs、official-limits.mjs 到 /opt/chives-hub/stage，保持 root 所有且服务用户可读，更新查询模块后重启 chives-public-market 和 chives-hub@stage。无需重启本机基金进程。开发机需安装 market 依赖并能以 xiong 别名访问该服务器。
先在仓库根运行 node market/official-history.mjs 试算，核对日结、成交和基准截止日，再追加 --apply。将 local.chives.official-history.plist 装入本人 Library/LaunchAgents 并以 launchctl bootstrap 加载，每日 08:15、17:45、21:15、23:45 核对。查看 ~/Library/Logs/chives-official-history.log 和同名 .err。Mac 离线或任一账户缺日结、摘要冲突、行情缺失时整批不写，补齐后重跑。
原账户哈希、授权绑定、日结原文及复算摘要须一致。只发送摘要及相关日线，不传原账户文件。12 月 16 日起另要求成交逐笔收件匹配。更早成交以完整日结为准，不补造时间戳。服务端校验现金、权益、持仓、交易日、价格范围、估值及沪深 300 基准。rankings 中 officialLedger=1 仅代表官方模拟账本复算。保持 settlements.verified、发行时间和原始证据不变。详情仅按有标记的官方原账户日期开放。独立验证与账本复算结果冲突时禁止覆盖。回退先停用任务，按写入前快照及带标记的账户日期核对恢复 rankings，不删除日结或交易。
