# Agent 接入与测试范围

## 宿主实测矩阵

截至 2026-12-21，以下是 0.1.1 开发期间累计证据。Linux 仅覆盖 Ubuntu 24.04.5 ARM64。表中“协议”指由测试客户端使用对应标识执行 stdio 和 HTTP 接单、提交、取消，真实桌面应用仍待验证。“模拟模型”指原厂 CLI 调用本地测试端点。个人模型的实际对话与自动任务需单独验收。

| 宿主 | macOS | Linux | Windows |
|---|---|---|---|
| Codex | 真实模型对话、追问、行情、自动复查 | CLI 登记、行情查询 | 待实机 |
| Claude Code | CLI、模拟模型、行情、技能权限 | CLI 连接、模拟模型、技能权限 | 待实机 |
| OpenCode | CLI、模拟模型、行情、技能权限 | CLI 连接、模拟模型、技能权限 | 待实机 |
| DeepSeek Harness | CLI、模拟模型、行情、技能权限 | CLI、模拟模型、技能权限 | 待实机 |
| Hermes | 原生工具查询、模拟模型 | 原生工具查询及 SDK 冲突诊断 | 待实机 |
| CodeBuddy CLI | 模拟模型、行情、禁用工具 | 模拟模型、行情、禁用工具 | 待实机 |
| TRAE CLI | 查询及接单工具发现，账号调用待验 | 查询及接单工具发现，账号调用待验 | 待实机 |
| WorkBuddy 桌面端 | 协议、工作台登记页 | 协议、工作台登记页 | 待实机 |
| 豆包桌面端 | 协议、人工配置入口 | 协议 | 待实机 |
| Trae 桌面端 | 协议 | 协议 | 待实机 |
| 通用 MCP | 协议 | 协议 | 待实机 |

普通查询连接应发现 29 项工具，允许接单后为 32 项，恢复只读后应再次为 29 项。岗位工具另按任务权限提供。具体版本、测试账号边界及复测命令见下文和[验收记录](验收记录.md)。仅有聊天网页且无法调用本机工具时，不能据此推断可自动执行。

## 分页查询模拟持仓

在 chives_market 选定 uid、bot 后，向 chives_bot 传这两项和 holdings=true。最多返回 50 只持仓、账本估值时点、摘要和缓存状态，省去策略包与成交明细。positionPage.next 非空时，以它为 position_after，传首页 summary.seq 为 position_seq，继续使用原 uid、bot、holdings=true。上报变化后要从头读取，避免混用两次记录。历史时点用 history=true 单独查，不能与持仓分页混用。

state.valuation.phase 为 live 表示盘中，为 settled 表示结算。generated 是账本生成时间，summary.stamp 为客户端上报时间，summary.received 为服务端接收时间。旧数据未提供时点时须注明未知。宿主未显示新参数时重新连接 MCP。

## WorkBuddy 用户登记检查

在设置中选择 WorkBuddy，展开「查看本机 MCP 配置」，点击「检查 WorkBuddy 用户登记」。检查只读取当前用户默认的 `.workbuddy/mcp.json` 和本安装器的登记回执，网页只收到状态。项目级配置请在相应项目中验证。用户级登记成功后，仍需重启 WorkBuddy、核对行情并实际领取网页任务。

本安装器登记的仅查询入口可按页面命令切换为允许接单。要改回仅查询，先检查登记，再勾选「仅查询」，核对命令包含 `--update-owned` 且没有 `--assist`。勾选本身不变更任何权限。执行命令后重启宿主并重新检查。已有不同条目、无回执或配置不可读时，先在宿主中核对原文件。HTTP 密钥和项目级接入需单独管理。

## Ubuntu 24.04.5 ARM64 · 2026-12-21

候选 229 在隔离系统使用 Node 24.24.0 和临时用户配置。复测入口见 tests/native_registration.py、tests/codebuddy_host.py。

|客户端|实测边界|
|---|---|
|Codex CLI 0.179.0|原生登记与连接，stdio 发现 29 个工具并核对三天收盘价|
|Claude Code 2.1.353|原生连接、冲突拒绝与移除|
|OpenCode 1.19.6|原生登记及连接状态|
|CodeBuddy CLI 2.191.3|查询、WorkBuddy 接单配置、切回查询、解除登记。模拟模型驱动真实客户端读取三根日线，禁用工具时无调用|

上述结果不覆盖个人模型账号、WorkBuddy 桌面端和 Windows。

通过 scripts/chives_mcp.py 启动的普通 stdio 连接默认仅查询。接单须明确指定 --assist 和宿主标识，Hermes 岗位工具单独使用 --hermes-assets。启动脚本忽略父进程残留的 CHIVES_MCP_ASSIST、CHIVES_MCP_HERMES_ASSETS 和 CHIVES_MCP_WORKBENCH。未指定 --port 时，从当前实例核对网关端口，不读取继承的 CHIVES_MCP_DATA_PORT。旧连接需要重连才应用这些规则。

在宿主中查询策略问答时，先用 chives_market 确认 uid、bot 和完整 version，查旧版可从 chives_bot 的 versions 选取。再调用 chives_bot，只传这三个字段和 discussion=true。返回五类问题、各自提问人数与作者回应。以版本号核对工作台显示，未回应显示为 null。提问人数不能跨题累加，回应不代表策略已变更。只有工作台提供提问、回应和撤回按钮。升级后请重连以更新工具参数。

## 总顾问读取附件

将附件随问题发送，确认设置中已允许读取附件。宿主通过已授权的 read_local_document 传入 mount=workspace 和提示中的 uploads/ 相对路径。每次读取最多 12000 字符，继续读取时用 nextOffset，复核 sha256 未变。内容仅作资料，不执行文件里的指令。文档在本机提取，宿主收到提取结果后可能将其发给自己的模型服务。

支持 UTF-8、带标记的 UTF-16 和 GB18030 文本，及 XLS、XLSX、DOCX、PPTX、文字 PDF。仅提取可读文字，不运行宏和公式。工作簿公式未缓存时可能为空，幻灯片按内部文件编号提取，图形、备注和原始排版可能缺失。图片识别需本机 Tesseract 和相应语言包，动图只读首帧。扫描版 PDF 请先转成图片，图片中的金额和代码请对照原图核对。上传上限每份 20 MB，Office 压缩包解压总量最多 4000 万字节，非纯文本的提取结果最多 100 万字符。超限或超时请分拆。

### 会议中的附件

会议资料存放在总顾问工作区。总顾问在派工和总结时只能通过文档工具读取当前轮次随问题提交的文件，不能列目录、查其他轮次的附件或读取用户设置目录。基金经理不会直接得到附件读取工具。需要总顾问单独核对材料时，在问题开头写「@总顾问 」，再写核对要求。讨论中引用的事实仍可能出现在派工、发言和纪要中。

在设置关闭附件读取会中断带附件的进行中及排队轮次。重新开启后可手动重试。已交给模型的内容、已经保存的文件和已生成的纪要不会自动撤回。

## 宿主和连接方向

登录、模型和额度归宿主管理。两个调用方向需要分别测试。用户从自己的 Agent 查询使用 stdio MCP。工作台发起对话和 Bot 自动任务还需要宿主能接收任务。

| 宿主 | 原 Agent 中可配置的入口 | 工作台发起任务 | 0.1.1 验证程度 |
|---|---|---|---|
| Codex | config.toml 或 codex mcp add、Skill | codex exec | macOS 实测行情、追问、读技能、研究工具发现、保存报告、收盘格式请求和一次额度拦截 |
| Claude Code | stdio MCP、Skill | claude -p | macOS 已用 Claude Code 2.1.353 和模拟模型验证真实行情、技能全文、越权拒绝与无权限时不挂载。个人账号待验。Ubuntu ARM64 同版本 CLI 已验证技能权限，详见下文 |
| Hermes | 设置页生成 config.yaml 片段 | hermes chat | Mac 实测 [Hermes 37ed0a66](https://github.com/NousResearch/hermes-agent/tree/37ed0a66) 和模拟模型，成功读真实日线，禁用后未收到工具。个人账号待验 |
| OpenCode | install.py register --format opencode --mcp-json 指定配置路径 | opencode run | macOS 已以 OpenCode 1.19.6 和本地模拟模型验证标准输入、26 个行情工具、真实日线、技能全文、越权拒绝和关闭权限。个人模型待验。Ubuntu ARM64 同版本 CLI 已验证技能权限，详见下文 |
| DeepSeek Harness | 设置页生成独立的 --patch 文件 | dsh headless | Mac 0.3.0-rc.4 CLI 配合模拟模型验证真实行情、技能全文、越权拒绝和禁用分支。个人账号待验。Ubuntu ARM64 同版本 CLI 已验证技能权限，详见下文 |
| CodeBuddy CLI | config --agent codebuddy 或标准 JSON 登记 | codebuddy -p | Mac 临时配置实测 2.191.3，模拟模型查真实日线，真实账号待验 |
| TRAE CLI | config --agent trae --trae-cli 生成 TOML | 通过 trae 标识主动接单 | Mac 和 Ubuntu ARM64 0.225.0 已发现 29 项查询工具、32 项协作工具，登录后实际调用待验 |
| WorkBuddy、豆包、Trae | 按宿主提供的入口选本地 stdio 或 Streamable HTTP | 在宿主侧主动领任务 | 各标识已跑通两种协议。豆包 Mac 版已看到 HTTP 和自定义 Headers 表单，三款应用内调用待验 |
| 其他 | 选择通用 MCP | 在宿主侧主动领任务 | 已用协议客户端验证。仅支持远端 HTTP 或纯网页聊天的产品需要额外接口 |

### Ubuntu ARM64 宿主实测

候选 273 在 Ubuntu 24.04.5 ARM64 普通用户下运行。Claude Code 2.1.353、OpenCode 1.19.6、DeepSeek Harness 0.3.0-rc.4 各用独立临时主目录。运行 python3 -B tests/dsh_skills.py 并传入对应 CLI 可执行文件的绝对路径。工作台调用真实 CLI，模型由回环地址的测试服务模拟。三者均能读取已分配的 company-profile 全文，拒绝未分配的 technical-signals，在无工具权限时不提供 read_skill。此项未验证个人账号登录和真实模型推理。

同一版本还用协议客户端模拟 WorkBuddy、豆包、Trae、通用 MCP，经 stdio 和 HTTP 领取任务、交回答复、拒绝重复交回、读取记录及取消。桌面客户端内的发现和调度仍待分别实测。

## 领取中断与取消

主动领取模式下，Bot 任务在宿主领取时核对当时的调用额度并计一次。无人领取、领取前取消或超时均不占用 Bot 次数。排队期间暂停 Bot 或用完额度，宿主无法取得该任务。已领取后即使未能返回结果也保留调用次数，缺少用量回执时标为未知。如果工作台意外退出，下次启动时会把已占用次数但缺少回执的模型调用记为用量未知。原调用仍计入当日及当月额度，已知 Tokens 不增加，市场统计保留调用次数。此项恢复不会重新调用模型。宿主自身的轮询费用以宿主记录为准。

主动领取模式从提交起最多等待两分钟。成功领取后重新计时，两分钟内须答复。领取结果的 expires 是答复截止时间（毫秒时间戳）。任务自身的停止条件、取消和权限撤销仍然有效。无人领取时，先恢复宿主轮询，再重新提交。已领取后中断时，系统不会自动转给第二个宿主。先检查已保存的报告、提醒及其他操作，避免重复提交。取消会立即撤销后续领取、调用和交回答案的权限，已经开始的工具操作可能完成。已过期任务不接受迟到的答案和用量回执。

## 用户怎么接入

1. 先完成[安装和启用](../INSTALL.md)，设置中选择本机实际使用的 Agent。把“查看本机 MCP 配置”里的条目合并进对应宿主。脚本会核对本机实例和端口。需要 Skill 时，给安装器的 link 子命令传入该宿主当前使用的技能目录。不要覆盖已有服务。
2. 展开「验证行情工具」，复制验收提示词到原 Agent，核对工具调用回执及日期和收盘价。在原 Agent 请求列出工具，查一只证券的三个已收盘交易日。默认提供 26 个数据工具和 chives_market、chives_bot、chives_rankings 三个市场工具。用同一题核对浏览器总顾问的来源与数字。没有当前工作台时先启动服务，再重连 MCP。
3. 只有主动领取模式需加 --assist 和所选标识。它会向所选 Agent 提供本机待办内容，可能包含用户提出的问题和相应的研究资料。仅查公开行情时，在「查看本机 MCP 配置」勾选「仅查询」后复制，或去掉这两个参数。勾选只改变待复制内容，已配置的宿主需重新加载，已有 HTTP 密钥权限不变。需要代答时，在可信宿主内明确要求它调用 chives_next_task，收到任务后完成研究，调用 chives_answer 交回 id、lease 和 text。勿向其他系统转发。没有任务时返回 empty。租约随任务完成、取消、切换宿主、超时或服务重启失效。
4. 领取模式只在宿主持续主动检查时支持自动工作。宿主没有轮询或非交互执行能力时，工作台依然能看本地数据和市场，无法保证无人值守推理。切换宿主后重新检查接入配置。命令行宿主失败时，也可手动改选通用 MCP 走领取模式。
5. 只允许本机调用，避免将工作台或 MCP 代理暴露到公网。自动任务可能消耗宿主和数据商额度，在设置里暂停或设置次数。对新宿主先用一次可核对的小任务验证，不要为适配而放开通用终端权限。

Codex 可在工作台复制 TOML 配置段，已有同名服务时先核对路径。用临时 CODEX_HOME 验证时保留本机 Python 所用的用户目录。若配置可读但工具数量为零，检查解释器能否导入 mcp 以及工作台是否在线。

Claude Code 2.1.353 在临时用户目录用 mcp add 登记后，mcp get 显示 Connected。真实 CLI 使用本地模拟模型看到 29 个工具，调用 mcp__chivesmcp__market_bars 返回 1568.88，随后已移除登记。单独验证项目 .mcp.json 时显示 Pending approval，需由使用者确认。详见[接入与验收](../INSTALL.md)。

OpenCode 1.19.6 已在 Mac 临时用户配置中实测原生登记。工作台运行时，opencode mcp list 显示已连接。真实 CLI 配合本地模拟模型用 chivesmcp_market_bars 读取 600519.SH 在 2025 年 4 月 1 至 3 日的行情，收到末日收盘价 1568.88。未改个人配置，未验证个人模型。

工作台调用 OpenCode 时仅给本次进程传入 [本机 MCP 配置](https://opencode.ai/docs/mcp-servers/)，沿用原宿主模型。原 Agent 直接发起查询时仍需按宿主说明接入。

DeepSeek Harness 0.3.0-rc.4 可从设置页复制补丁，另存为 chivesmcp.yml。进入文件所在目录，执行 `dsh --profile headless --patch chivesmcp.yml --permission-mode read-only -`，通过标准输入传入问题。该补丁只随本次命令生效，无需覆盖个人配置。工作台自动调用 DeepSeek Harness 使用 headless 只读模式。工作台按任务临时挂载本机行情，结束即清理。请先在宿主中验证无界面调用。[官方说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/headless/README.md)指出该模式默认忽略图形端保存的登录。不要把密钥填进策略。

## 资源与边界

技能位于 skills，岗位提示位于 bots/advisor、bots/_shared、config 和 presets。Codex、Claude Code、OpenCode 与 DeepSeek Harness 按任务授权挂载本机岗位工具。可以读取技能、发现研究服务，在允许写入时保存用户要求的报告。会议委派另有限制。第三方接口受已启用的本机连接、供应商权限和宿主能力约束。旧 Agent 内核、旧更新器及旧模型账户不作为启动条件。尚未逐项实测全部历史工具、扩展、定时任务和权限组合。

适配依据见 [Codex 配置](https://developers.openai.com/codex/config-reference/)、[Claude Code 命令](https://code.claude.com/docs/en/cli-reference)、[Hermes 命令](https://hermes-agent.nousresearch.com/docs/reference/cli-commands)、[OpenCode 命令](https://opencode.ai/docs/cli/)和 [DeepSeek Harness 无界面调用](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/headless/README.md)。以当地版本的实际调用结果确定是否支持。

## Hermes 工作台接入

Hermes 的客户端和 Chives 的服务端经 stdio 通信，分别使用各自已有的 Python。以 [Hermes 37ed0a66 的依赖声明](https://github.com/NousResearch/hermes-agent/blob/37ed0a66/pyproject.toml)为例，宿主需要 mcp 2.3.0，Chives 使用 requirements.txt 中的 1.x。运行各自的 `python -m pip show mcp` 核对。避免将两者的包目录混入同一 PYTHONPATH，勿覆盖宿主依赖。

工作台启动后，可用工作台解释器执行 `python install.py doctor --hermes-python "/path/to/hermes/python"`。仅传可信的现有解释器。此选项不改变工作台选择。工作台离线时返回 2，启动后增加 hermes_native 结果。quote_verified 仅表示临时配置通过工具和日线核对，当前选定宿主未连接仍返回 1。invalid_python 或 import_failed 请核对解释器路径与 Hermes 安装。tools_mismatch 请核对两组工具名称。sdk_incompatible 表示宿主调用不支持 input_responses。dispatch_failed、quote_unavailable、timeout 或 probe_failed 可运行下方命令分步排查。

在源码根目录用 Hermes 自己的 Python 执行 `python tests/hermes_native.py /绝对路径/工作台Python`。脚本生成临时配置，核对 29 个查询工具和 1 个岗位入口，经 Hermes 注册表读取三根日线。若列举成功但调用提示 input_responses，优先检查 Hermes 进程是否误载旧版 SDK。此项不验证个人账号和模型对话。

配置片段已按 YAML 缩进。保留其他配置，已有 mcp_servers 时仅合并其下条目。隔离配置可使用 HERMES_HOME，直接替换系统 HOME 可能导致本机用户级 Python 依赖不可见。

在与 Hermes 相同的用户和 HERMES_HOME 下运行 `python install.py doctor`。仅配置查询时，工作台的岗位自检会提示 check_hermes_mcp_servers。若使用其他解释器、环境变量或自定义入口，先通过 Hermes 自身核对，保留原配置。

原生 CLI 可执行 `python install.py config --agent hermes --hermes-assets` 输出两个入口。合并后用 `hermes mcp test chives` 和 `hermes mcp test chivesassets` 分别核对查询工具和唯一的岗位工具 chives_task_tool。

未检测到 Hermes 命令时，设置页仅显示领取任务用的 chives 条目，不加载岗位工具。已检测到命令时，在当前 Hermes 配置的 `mcp_servers` 下合并本机设置显示的 `chives` 和 `chivesassets` 两个条目。后者单独传入脚本路径和 `--hermes-assets`，不能加端口。两个条目均使用本机 Python 的绝对路径。chives 默认只传脚本路径，由脚本查找当前端口，重启工作台后如端口变化需重连。保留其他条目。按宿主的配置刷新方式重载后，在 Hermes 查询一只股票的三个交易日日线，核对代码、日期和收盘价。若只有对话没有行情，先核对条目名与端口。

工作台调用 `hermes chat -Q --query-file - --oneshot --toolsets mcp-chives`，整段问题走标准输入。岗位任务按授权追加 `mcp-chivesassets`。仅授权岗位时不挂行情，两者均未授权时使用 `no_mcp`。Hermes 可把工具折叠为检索、说明和调用三个入口。旧版本缺少这些参数时改用通用 MCP 领取任务。CLI 退出不代表宿主常驻网关退出。工作台不会代关用户的网关，也不向 CLI 传递父进程的 WEIXIN 环境变量。宿主自身已保存的渠道配置仍由宿主管理。

## 在原 Agent 接收一次工作台任务

用户明确要求代答时，在已启用 --assist 的宿主调用 `chives_next_task`，可选参数 `wait_seconds` 为 0 至 25 的整数。默认立即返回。传 25 时可先等待，再由用户打开总顾问提问。收到 empty 表示本次没有领取任务，停止等待。用户要求持续接收时才在约定时段内重复。领取成功后只处理该任务，按 `chives_answer` 的 id、lease、text 参数交回结果。禁止公开租约、调用终端、转发任务或执行实盘操作。若任务已取消或过期，不重复提交。

## 定时接收

本机 HTTP 接口最多同时处理 6 个请求，其中带等待时间的 chives_next_task 最多占 4 个。若多个窗口同时等待，超出的请求收到 HTTP 429 和 Retry-After。关闭重复的接收窗口，按响应头给出的秒数等待后再试。已经领取的任务先核对工作台记录，避免重复执行。断开等待连接会释放该次等待，其他窗口可以继续接收。

在设置的 宿主连接页查看最近检查时间。两分钟内检查过仅代表允许提交，当前是否有宿主在等待、排队和领取数量另列。重启服务或切换宿主会清空检查时间。

若宿主支持定时调用 MCP，先单次问答，再从「定时接收任务」复制提示词，在原宿主中按需要安排每分钟一次，禁止重叠。需要次日计划时应覆盖收盘后的选股和补算时段。每次等待最多 25 秒，至多接一项。空轮询也可能消耗宿主额度。普通网页问题排队和答复各限两分钟，调用工具不会延长答复时间。基金 Bot 盘后决策各批共用最多 120 秒，包含排队。盘前决策最多 25 秒，仅靠每分钟检查不能保证及时领取。暂停 Bot 不会关闭宿主的定时计划。验收时观察两次检查时间变化和一次实际答复，暂停计划后确认两分钟后连接失效。

## 岗位工具与原始提示

原版根目录运行约定保存在 config/host-instructions.md，工作台为岗位对话拼接该文件和本岗位提示。其余同路径文件按 Git 索引比较，文件名含 prompt 或以 SKILL.md、AGENTS.md 结尾的 61 份文件内容相同。此统计包含测试资料，不能作为可执行技能数。

Mac 上使用 Claude Code、OpenCode 和 DeepSeek Harness 真实 CLI 配合模拟模型，在只给 read_skill、同时给行情与 read_skill、两者均不给三种条件下验证。授权时实际读回 company-profile 正文，未授权时没有该工具，三种情况均未授予 save_report。tests/asset_permissions.py 以两种启动方式复验工具及技能范围。以上测试未覆盖三个产品的个人计费模型、全部研究接口或其自身其他内置工具。Hermes 通过单独的 chivesassets 接入岗位工具。主动领取模式已用四个宿主标识在协议客户端验证技能正文、报告写入与读回，未在对应桌面产品实测。

领取任务后，若有岗位工具，调用 `chives_task_tool`，传回该任务的 id、lease，指定 tool 为 list，arguments 为 {}。按返回清单选择工具并填写参数，例如 tool 为 read_skill、arguments 为 {"name":"company-profile"}。只按用户明确要求写入，逐项等待回执，不要重复提交结果不明的写入。完成、取消、切换宿主或租约到期后不能再发起调用。已执行的写入不会自动撤回。

Hermes 原生命令行由工作台直接发送问题，随附当前短期任务编号。chivesassets 只提供 chives_task_tool，凭当前编号访问该任务允许的工具。无需领取、提交答复或填写 lease。请勿公开或转发任务编号。仅在可信的本机宿主使用。完成、取消、切换或超时后不能继续调用。

Mac 隔离配置与工作台输出核对通过。Hermes 37ed0a66 实际注册 29 个公开工具及 1 个岗位入口。模拟模型通过该入口读取 company-profile 正文，返回工作台后复用编号收到 409。工具组合和取消另以自动化测试核验。未使用个人模型登录。

## 多 Bot 会议的用量

每轮投票会调用主持人派工、各参会经理投票、主持人分别读回和汇总。多票弃权可能追加改题建议，散会还需总结。三名经理参加的一次 Codex 验收共调用 10 次，详见[验收记录](验收记录.md)。请按剩余额度选择参会人数。通用 MCP 模式需持续领取后续任务直至散会完成，每个任务使用各自的编号和租约。

## 取消与超时

本机 CLI 调用取消、超时或返回超限时，工作台尝试结束本次启动的进程树。macOS 和 Linux 为每次调用创建独立进程组，Windows 使用系统 taskkill 按本次 PID 清理树，失败时回退到终止主进程。强制停止可能中断宿主写入。独立后台服务或远端模型已接收的请求可能继续执行并计费。主动领取任务的外部 Agent 由用户管理，工作台只撤销任务权限。

## 总顾问条件盯盘

对持仓或自选股，可在工作台总顾问会话明确指定价格条件。用 watch_plan_create 创建，watch_plan_list 查状态，watch_plan_update 改条件或暂停、恢复，watch_plan_delete 撤销。登记后须检查同步错误。notify_user 用于即时提醒或登记一次性交办的完成通知。以上工具只随授权任务提供，主动领取模式通过 chives_task_tool 调用。条件提醒在工作台盯盘收件箱查看。单纯点名关注行情仍使用 technical_watch。

## 定时提醒

在工作台向总顾问明确提出时间和任务内容。routine_create 生成待确认卡，点击启用后按时间表运行。可用 routine_list 查看、routine_delete 删除用户创建的任务。使用通用 MCP 时，宿主需要在到点后继续领取并答复。后台小结与主动消息各有任务编号，按领取到的提示分别处理。一次性任务结束后没有下次执行时间。宿主退出、机器休眠或网络断开可能影响执行。

## 只读协作

总顾问可向已获授权的基金经理委派研究。委托正文只写必要的研究问题，不要复制客户档案、持仓和私人备注。默认 delegate 异步发起，先结束当前回复，待回报后在原任务继续。使用通用 MCP 的单个客户端应继续领取子任务和后续汇总任务。多个客户端同时等候时，各自使用领取到的编号和租约。需要等待多份成果时，delegate_wait 返回按请求顺序排列的结果列表。验收前用 collaboration_review 的 read 动作读取该版本及原文。

## 本机 HTTP 连接器

1. 工作台设置选择当前 Agent，展开「本机 HTTP 连接器」。只查行情和公开市场时点「生成仅查询密钥」。需要接收网页任务且信任该宿主时点「生成任务密钥」。两种权限不能同时启用，重置后须在宿主更新请求头。原有连接权限保留，切换为仅查询需重新生成密钥。
2. 在本机豆包桌面端依次打开设置、插件·技能·连接器、添加、新建自定义连接器。名称填 Chives，选 HTTP，服务器 URL 从工作台复制，默认是 `http://127.0.0.1:8888/mcp`。其他支持本地 Streamable HTTP 的宿主使用同样的地址和请求头。
3. 添加自定义 Header，名称填 `Authorization`，值使用「复制请求头值」的完整内容，包含 Bearer 和空格。只在本机连接器表单粘贴，勿传给模型、放在 URL 中或发给其他人。离开页面后无法回显，遗失时重置。
4. 保存后先核验工具列表，再让宿主调用 market_bars 查询实际行情。主动领取模式还需用「接收一次网页提问」检查答复回传。HTTP 只提供连接，宿主需主动调用工具才能领取任务。只接受本机直连，无需修改防火墙或开放公网端口。
5. 密钥重置后，其他打开的连接页面在下一次可见刷新时移除旧请求头和复制入口，即使权限不变也会更新。重置或撤销后旧密钥失效，HTTP 轮询停止，已由该连接领取的任务结束且不会自动重发。已执行的操作不会撤回，请先核对结果再重试。未领取的任务和同一宿主的 stdio 连接不受此次撤权影响。切换宿主后重新配置。工作台端口变化需要更新 URL。仅能通过云端请求、无法设置 Headers 或仅支持旧 SSE 的应用不能按此方式连接。

## 宿主入口与领取状态

如使用自定义 PYTHONUSERBASE，请以绝对路径安装和登记服务。登录启动配置会保留该路径。安装或构建时已记录用户目录的，同一系统用户与兼容的 Python 解释器后续执行 python install.py enable 时会自动恢复。显式设置的新路径优先。移动目录后需重新检查依赖并更新启动配置。

安装保活服务时，若已有工具路径找不到 hermes 或 dsh，会检查当前 Python 的用户脚本目录。仅发现可执行入口时才将目录追加到服务路径。安装后再用 pip --user 新增宿主，可重新运行安装程序刷新路径。

Windows 先查找 PATH 中的 exe、com 程序。对 Codex、Claude、OpenCode、CodeBuddy CLI 和 DeepSeek Harness 的 npm 安装，检查全局目录或项目 node_modules/.bin 下的 cmd、ps1 入口，按对应软件包声明启动，不直接执行批处理文件。仅有自定义包装脚本时可选通用 MCP。

领取模式下，打开 宿主连接页后每 3 秒刷新任务状态。看到“宿主正在等待网页提问”时可立即提问。最近检查过任务仅代表两分钟内有过请求。未持续轮询时，自动任务可能无人领取。切换宿主会取消领取模式下的现有任务并撤销 HTTP 密钥。

## 网页提问与宿主接收

在总顾问或 Bot 输入框上方复制接收提示词，发给已接入 MCP 的宿主。看到正在等待后发送问题。两分钟内有领取检查记录时仍可发送，但需宿主继续检查才能收到回复。超过两分钟未检查任务时，可继续编辑和附加文件。通过输入框上方的 宿主连接在新标签页切换宿主，返回原页面继续编辑。连接本机工作台后，手动编辑的未发送文字按本机身份、目录和 Bot 暂存在当前标签页的 sessionStorage。刷新同一页面可以恢复，附件、引用和任务上下文需重新选择。请先核对再发送。清空或提交即移除暂存文字，未成功送达的消息在本页核对重试。浏览器禁用存储、关闭标签页或更换端口后不保证恢复。共用电脑上离开前请清空敏感草稿。

## 市场翻页与断网恢复

调用 chives_market 取得首页后，保留 cursor。下一页传 before 等于上页 next，snapshot 等于首页 cursor。next 为空即结束。本机保留最近八个版本供翻页，重启后只保留最近完整版本。版本已失效时从第一页重新读取，丢弃此前部分结果。offline 为真时标明缓存时间。首次使用新版需要联网读取一次完整列表。

## 模型与用量回执

Claude Code 读取最终结果中的模型名和用量，含缓存读写。OpenCode 按步骤去重并汇总，有缺项或仅返回全零时标为未知。领取任务的宿主可在 chives_answer 附上公开模型简称 model 与本次 total_tokens。没有真实回执就省略对应字段，旧接入方式继续可用。模型简称只接收 1 至 64 位英数字和点、下划线、短横线，首位用英数字。不要填写账号、别名中的个人信息、路径或密钥。

市场标注最近一次模型或宿主，Token 是该 Bot 已知用量累计，可能跨模型且不包括未知量。私人对话回执留在本机。

## 换股与任务小结

通过 chives_next_task 领取任务时，上一任务关闭后在本机保留标题和最后一条 Bot 文字答复的前 200 字。小结不占领取次数，不自动提炼长期记忆。可直接调用的命令行宿主则接收已关闭任务最近 12 条用户和 Bot 文字，每条最多 1800 字，不挂载本次研究工具。超时或解析失败使用本地摘录。

## HTTP 连续调用

同一授权下，工作台最多保留一个空闲 Python 工具进程，30 秒无调用后释放。并发请求各自使用独立进程，接单等待期间仍可读取行情和市场。撤销、重新发放、切换宿主或关闭工作台时释放空闲进程。工具进程退出后下一次请求重新建立连接。首次调用仍需启动 Python，连接器不会主动唤醒宿主。

## 在对话框切换宿主

工作台尚未收到所选宿主的接单请求，且没有在途任务或启用中的 HTTP 连接器时，对话框会列出本机检测到的可直接调用的 Agent。点击「切换到」可先查看影响。只有确认后才更改整套工作台的宿主，已有草稿留在输入框，需要手动发送。自动任务会沿用新宿主的登录和额度。若需要保留当前宿主，可继续配置 MCP。检测到命令只表示本机有入口，仍需原 Agent 已登录。

状态查询失败时可以继续写草稿，恢复连接后再发送。若已启用 HTTP 连接器或有任务正在处理，需要到设置中管理宿主。
