# 安装与恢复

## 桌面入口

安装成功后，双击桌面上的 Chives 图标即可用默认浏览器打开本机工作台。误删后，进入「设置 → 本地服务」点击「创建桌面快捷方式」。同名文件不会被覆盖。快捷方式只打开网址，后台服务由系统在用户登录时启动。日常使用无需终端。

## 默认目录与更新

默认安装在当前系统用户的 `~/.chives`，工作台为 http://127.0.0.1:8888 。如该目录是停止开发的 ChivesAgent，请先备份并移出旧版本，勿直接覆盖。技能目录名保留 `chivesmcp`。默认使用已有 Agent，只有在「宿主连接」二次确认后才会下载官方 @deepseek-ai/dsh 到 user-data/harness/embedded。选择内置宿主后在同页保存模型，密钥不要放进策略。

Git 安装更新前先备份，确认 origin 是 https://github.com/xionglaoshi/chives.git 且工作树干净。在安装目录执行 `python install.py disable`、`git pull --ff-only origin main`、`python install.py`，再执行 `python install.py status`。有本地改动或冲突时停止并保留数据。

## 构建缓存

安装器优先使用主机的 pnpm 10.33.0。找不到匹配版本时，检查当前实例 runtime/builder 下已有的同版本工具。ZIP 升级预构建与正式构建共用本安装目录的 .pnpm-store，避免重复下载。缺少缓存、依赖变化或 Python 包不全时仍需联网。缓存和构建工具不随源码 ZIP 分发。

## 安装后自检

在安装根目录用安装时的解释器运行 `python install.py doctor`。命令输出一行 JSON，不安装依赖、不领取任务、不调用模型、不创建或上传 Bot。市场和历史行情读取可能使用或刷新本地缓存。市场读取通过不证明此刻公网畅通，上传队列状态也不能代替实际上传验收。

- 退出码 2 表示未找到当前身份对应的工作台。运行 `python install.py status`，确认实例目录与进程，再检查启动日志。
- 退出码 1 表示部分检查未通过。pending_services 列出未响应的引擎。mcp 检查标准入口的 29 个工具和任务权限隔离，market 检查市场页，quote 核对 600519.SH 在 2025 年 4 月 1 至 3 日的三根不复权日线。missing_dependency 请检查所选 Python 和 requirements.txt。sync 为 error 时到 Bot 市场核对同步错误，pending 表示仍有待传数据。
- mcp 按名称和只读标记逐项核对 29 项查询工具。assist_required 为 true 时，自检还会用当前宿主标识临时启动协作入口，只列出工具。assist_mcp 为 true 表示 29 项查询工具和 3 项接单工具均符合预期。tools_missing 列出缺少的标准工具，tools_unexpected、tools_duplicates 和 tools_permission_errors 分别统计额外名称、重复项和只读标记错误。协作入口的对应字段以 assist_ 开头。先核对启动脚本和工作台版本，更新后重连。
- 工作台使用 Hermes 原生 CLI 时，doctor 会检查当前 HERMES_HOME 或 ~/.hermes 下的 config.yaml。hermes_registration 为 query_only 时缺少岗位入口，matched 表示两个入口与本安装匹配。custom 表示自定义配置需要人工核对，未验证前退出码为 1。hermes_assets_mcp 仅验证本机脚本的岗位工具，不执行配置里的命令。
- 选择 WorkBuddy 时，workbuddy_registration 只检查当前系统用户的默认文件 `~/.workbuddy/mcp.json`，不执行配置里的命令。missing 表示未找到条目，若使用自定义路径，请在宿主核对。query 表示仅查询，query_owned 还表示本安装器持有匹配的登记回执。确认允许领取任务后，只有后者可直接使用 `python install.py register --agent workbuddy --update-owned --assist workbuddy`。assist 表示默认配置匹配接单入口，仍需宿主重连并实际领取。different 表示配置不同，redirected 表示路径重定向，unreadable 表示文件异常、无法读取或超过 1 MiB，三者均需先手动核对，勿覆盖。该字段不决定连接状态。
- next_step 为 connect_and_poll_in_host 时，打开 settings 返回的本机页面，按当前 Agent 的协作接入说明完成登记，重启宿主后发送页面上的接收任务提示词。detected_alternatives 只列出当前可供手动切换的候选命令，不代表账号已登录。自检不代替用户切换宿主。
- host 为 not_connected 时，在所选 Agent 中启动协作接单，或在工作台设置切换到已配置的宿主。waiting 表示正在等待任务，busy 表示有已领取任务，recent_poll 只表示近期轮询，cli_detected 只表示找到命令行入口。unknown 表示本次读取失败。
- 退出码 0 表示上述基础检查通过。agent_e2e 始终为 not_tested。还要从宿主会话调用 market_bars，再从工作台总顾问发起同一查询并追问日期，核对宿主实际执行、回传和额度消耗。未验证时不可报告宿主双向可用。

启动服务时保留传入的 no_proxy 或 NO_PROXY，并为本机服务补充 127.0.0.1、localhost 和 ::1。两者同时存在且非空时采用小写配置。全局通配符 * 保持有效。没有修改操作系统代理。登录服务的环境可能与终端不同，请在实际启动环境核对。

如果目录中的 HTTPS 数据源能在设置页连接，Bot 却无法访问，请核对工作台启动时的环境变量。启用 `NODE_USE_ENV_PROXY=1` 且 `https_proxy` 或 `HTTPS_PROXY` 指向无凭据的本机 HTTP 代理时，已获授权的目录连接会将代理地址带入研究任务。地址仅支持 127.0.0.1、localhost 或 [::1]，必须指定端口。排除列表中的目标不传代理。该机制不复制排除列表、代理账户、密码或远程代理地址，不适用于自定义连接和 stdio 服务。修改后重启工作台并新建任务。

## 在原有主机上准备

- 使用现有 Python 3.12 或更新版本和 Node.js 24 或更新版本。优先使用当前解释器的 pip。若缺少 pip，会临时借用该解释器 ensurepip 自带的 pip 安装包，不另装 pip。精简发行版若两者均未提供，请先为该解释器补齐 pip。构建使用 pnpm 10.33.0，缺失时借用 npm 下载构建工具。Python 依赖见 [requirements.txt](requirements.txt)。缺少的包补到当前用户安装目录，遇到已有版本冲突请切换至已有的兼容解释器。不会创建虚拟环境，也不安装 AI 内核。
- 自定义 PYTHONUSERBASE 时使用当前主目录下的绝对路径。正常安装或构建后，runtime/python-user.json 只在本机记录目录、用户主目录和解释器标识。宿主未传递该变量时工作台和 MCP 会读取此记录。切回默认目录时先移走此记录并重新构建。
- 工作台优先从 PATH 查找宿主命令。路径不全时还会查当前用户的 .local/bin、OpenCode 的 .opencode/bin、非 Windows 的 .npm-global/bin 和 Windows 的 %APPDATA%/npm。只影响宿主查找，不修改系统 PATH。发现命令后仍须检查登录和真实对话。
- 桌面 Agent 的 PATH 中没有 Node 时，安装和启动会补查 Windows 的 Program Files、当前用户 LocalAppData 下的 Programs/nodejs 及 NVM_SYMLINK，macOS 与 Linux 的 ~/.local/bin、/usr/local/bin 和 /usr/bin，macOS 还检查 Homebrew。找到后只补充当前进程及其子进程的 PATH。若已有旧版 Node 排在前面，请先把兼容版本的目录放在 PATH 首位再安装。
- 从 [Chives](https://github.com/xionglaoshi/chives) 获取包含本文的版本，或核验官方 ZIP 的独立 SHA-256 后解压。确保安装根目录直接含 start.py 和 VERSION。已有实例先备份。不要在其他产品目录内解压，不要重建身份覆盖旧数据。
- 以下命令中的 python 代表选定解释器。macOS 和 Linux 可用 python3.12，Windows 可用 py -3.12。用户目录在 macOS 和 Linux 为 $HOME，Windows 为 %USERPROFILE%。目录名为 .chives。

```sh
cd ~/.chives
python install.py
python install.py status
```

首次安装可用 `python install.py --agent claude` 指定当前宿主。Codex、Claude Code、OpenCode、Hermes、DeepSeek Harness、CodeBuddy CLI、WorkBuddy、豆包、Trae 和通用 MCP 依次使用 `codex`、`claude`、`opencode`、`hermes`、`dsh`、`codebuddy`、`workbuddy`、`doubao`、`trae`、`mcp`。不指定时按上述前六项的顺序查找命令，均未找到时使用通用 MCP。重装保留原实例选择。安装末尾按指定宿主输出仅查询配置片段。TRAE CLI 请用 `python install.py --agent trae --trae-cli`。重装时片段对应本次指定的接入端，原工作台宿主仍保留。需要领取任务时按下节另行配置并验证。

安装会构建工作台、接入通用 Skill、登记当前系统用户的登录启动。macOS 使用 LaunchAgent，Linux 使用 systemd 用户单元，Windows 使用当前用户启动目录。没有可用的用户服务时，先执行 python install.py build，再执行 python start.py 保持前台运行。重复启动应打印同一地址。诊断使用 python install.py check、runtime/instance.json 和 logs。要接入其他 Skill 目录可运行 python install.py link --skills 目录。目标已存在且不一致时停止，Windows 无软链接权限时复制 Skill。

## 接入与验收

需要交给宿主的配置片段时，在安装目录执行 `python install.py config --agent codex`，把 codex 换成实际宿主标识。该命令使用当前解释器和脚本的绝对路径，输出 UTF-8 文本，不修改宿主设置、运行目录或当前工作台选择。请合并对应段落，不要把输出直接覆盖到已有配置。首次安装指定 --agent 时，末尾已给出相同的只读片段。需要重新获取时用 config 命令。未指定宿主时安装末尾的通用 JSON 仅适用于标准 mcpServers 宿主。不要把安装日志一起写入配置文件。自检返回的 url 和 settings 是当前端口对应的工作台和 宿主连接页面。

| 宿主 | 配置命令 | 适用范围 |
|---|---|---|
| Codex | `python install.py config --agent codex` | config.toml 的单个服务段 |
| TRAE CLI | `python install.py config --agent trae --trae-cli` | traecli.toml 的服务段 |
| Hermes | `python install.py config --agent hermes` | YAML 的 mcp_servers 下的 chives。原生 CLI 加 `--hermes-assets` 同时输出岗位入口 chivesassets |
| OpenCode | `python install.py config --agent opencode` | JSON 的 mcp 下的 chivesmcp |
| DeepSeek Harness | `python install.py config --agent dsh` | 独立补丁文件，作为 --patch 的参数 |
| 标准 JSON | `python install.py config --agent workbuddy` | 仅在宿主确认支持本机 stdio 时使用。CodeBuddy CLI 用 codebuddy，Claude Code 用 claude，Trae 桌面端用 trae，豆包用 doubao，其他用 mcp |

WorkBuddy 可直接执行 `python install.py register --agent workbuddy` 登记用户级查询工具。只在可信宿主上追加 `--assist workbuddy` 允许接收任务。切换本安装器登记的权限时另加 `--update-owned`。先关闭配置编辑器。已有其他服务会保留。只供单个项目使用时按[腾讯官方指南](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/MCP-Guide)选择项目级配置，手动合并上一表的 JSON。用户级登记不会改变工作台的宿主选择。

默认只查询。需要让宿主主动领取任务时，在 config 命令末尾追加同名标识，例如 `--agent workbuddy --assist workbuddy`。该连接能领取聊天及自动任务，须先确认接收方可信。只支持 HTTP 的宿主请在设置页生成本机 HTTP 连接，避免把 stdio 配置粘贴为网址。


宿主使用顶层 mcpServers 的标准 JSON 时，关闭配置编辑器，按实际路径运行 `python3.12 install.py register --mcp-json "/absolute/path/to/mcp.json"`。Windows 可替换为 py -3.12。不要猜路径。TOML、JSONC 和其他结构请使用宿主设置入口。

Claude Code 可直接用宿主命令登记。先执行 `claude mcp get chivesmcp`，已有记录时核对路径，避免覆盖。未登记时，把下方两个示例路径替换成当前 Python 解释器和安装脚本的绝对路径。仅对自己创建的用户级接入使用 `claude mcp remove --scope user chivesmcp` 移除。

```sh
claude mcp add --scope user chivesmcp -- "/absolute/path/to/python" "/absolute/path/to/.chives/scripts/chives_mcp.py"
claude mcp get chivesmcp
```

只供当前项目时，可合并工作台显示的配置到可信项目的 .mcp.json。项目配置可能随源码共享，避免提交个人路径。重新打开 Claude Code，按提示批准后再验证工具。

OpenCode 使用原生 mcp 字段。在宿主中确认实际配置文件，使用标准 JSON 时执行 `python3.12 install.py register --format opencode --mcp-json "/absolute/path/to/opencode.json"`。重新启动 OpenCode，用 `opencode mcp list` 确认 chivesmcp 已连接，再在对话中调用 chivesmcp_market_bars。仅查询时不加 --assist。使用含注释的 JSONC 时请手工合并，不要覆盖原配置。

Hermes 接入后用工作台 Python 执行 `python install.py doctor --hermes-python "Hermes 所用 Python 的绝对路径"`。仅指定自己信任的解释器。hermes_native 为 quote_verified 表示临时配置经 Hermes 实际调用 market_bars 成功，个人会话仍须单独验证。若能列出工具但调用时报 input_responses 参数错误，请按[版本检查](docs/Agent接入.md#hermes-工作台接入)核对宿主 SDK。

Hermes 原生命令行宿主可用 `python install.py config --agent hermes --hermes-assets` 或设置页生成双入口 YAML。首次安装可用 `python install.py install --agent hermes --hermes-assets`。只需查行情时省略 `--hermes-assets`。不要与 `--assist` 混用。关闭配置编辑器并备份 config.yaml 后合并。已有 mcp_servers 时只合并下层条目，避免重复键。保持原系统用户的 Python 包目录可用。详见[Hermes 接入](docs/Agent接入.md#hermes-工作台接入)。

DeepSeek Harness 使用[宿主接入说明](docs/Agent接入.md)中的 --patch 命令。设置页显示的补丁作为单独文件使用，无需 register。

登记 JSON 的父目录需存在。原文件会在同目录保留隐藏的 .bak，可能含其他服务凭据，请勿外发或打包。重复登记同一配置不写文件，同名冲突保留原配置。恢复时关闭宿主，核对没有其他新改动后再用备份还原。首次新建无备份。

需要宿主主动领取任务时，先阅读[宿主能力](docs/Agent接入.md)，在首次登记命令末尾追加 `--assist mcp`，工作台选择一致标识。重连后验证工具清单和真实查询。仅写入文件不能证明宿主已加载或能定时唤醒。

### TRAE CLI

在设置中选 Trae，展开“查看本机 MCP 配置”，勾选“使用 TRAE CLI 的 TOML 配置”。按[官方配置说明](https://docs.trae.cn/cli_config-file)合并到用户目录下的 .trae/traecli.toml，保留其他服务。桌面端使用标准 JSON 时保持该选项关闭。仅查询可去掉任务权限，接单时保留 --assist trae。重新打开命令行后运行 `traecli mcp get chivesmcp` 核对路径，登录后用工作台提示词实查行情，再验证任务领取。该开关只切换复制格式，不代为登录或自动发起模型调用。

### 腾讯 CodeBuddy CLI

若已使用 [腾讯命令行客户端](https://www.codebuddy.cn/docs/cli/installation)，请先核对用户配置确实在 `~/.codebuddy/.mcp.json`。macOS 或 Linux 可在 Chives 根目录运行以下命令。

```sh
python install.py register --mcp-json "$HOME/.codebuddy/.mcp.json"
codebuddy mcp get chivesmcp
```

确认返回 user 和 Connected 后，从该客户端实际查询行情。工作台需要自动执行时选择 CodeBuddy CLI，或首次安装指定 `--agent codebuddy`。使用本机已登录的 codebuddy 命令。每个任务单独提供获准的 MCP 服务，只开放等待、搜索和延迟调用辅助工具。未获授权时不提供行情服务。WorkBuddy 桌面端继续使用 workbuddy 标识主动领取，两者独立。安装器为该路径预填 stdio 类型，避免客户端补写字段导致后续无法核对登记。已有不同配置会保留。命令行连接通过仅验证 MCP 握手，WorkBuddy 桌面端须在其自身的连接器里独立验收。

### 在仅查询和领取任务之间切换

只适用于此前用本安装器登记的标准 JSON 或 OpenCode JSON。先关闭旧连接和配置编辑器，确认接收任务的宿主可信。以下以 WorkBuddy 的标准 JSON 为例，使用实际配置路径。第一条开启主动领取，第二条恢复仅查询，按需选一条执行。

```sh
python install.py register --mcp-json "/absolute/path/to/mcp.json" --update-owned --assist workbuddy
python install.py register --mcp-json "/absolute/path/to/mcp.json" --update-owned
```

OpenCode 另加 `--format opencode`，开启时用 `--assist opencode`。切换前会核对本机登记记录、解释器、脚本路径和原条目内容。无记录、手动修改过的不同配置或同名冲突保留原文件。切换会备份原文件，保留其他服务。配置变更不终止已连接的进程，也不会改变工作台选定的 Agent。重连后检查 `chives_next_task`、`chives_task_tool` 和 `chives_answer` 三项是否按预期出现或消失。另行启用的 HTTP 连接器须在工作台中单独处理。

在支持标准输入输出 MCP 的宿主中，合并安装器输出的单条配置。使用宿主设置页保存，不替换其他服务。Codex 使用 TOML。可将设置页提供的 [mcp_servers.chivesmcp] 段合并到当前用户 config.toml，或通过命令行登记，任选一种。先用 codex mcp get chivesmcp 检查同名项，缺少时再添加。下例适用于 macOS 或 Linux，使用已选定的 Python。

```sh
codex mcp add chivesmcp -- "$(command -v python3.12)" "$HOME/.chives/scripts/chives_mcp.py"
```

重连后在宿主调用 market_bars 查询 600519.SH 在 2025-04-01 至 2025-04-03 的三条不复权日线。到浏览器总顾问重复同一题并追问首尾涨跌幅。对照交易日、原始值和来源。只有工具入口的产品可直接在原产品提问。网页反向调用和自动任务还需要本机可用的命令或接口。

## 第三方连接读取失败

工作台仍可打开，免费源可试查。先在本机私下备份 user-data/secrets/mcp-connections.json，检查当前用户的读取权限和 JSON 格式。请勿清空文件或公开凭据。恢复可用备份后，在数据市场重试。

## 备份与换机

在设置的「宿主连接」中点击「检查并同步」。已上报过 Bot 时，即使待传为零也会向服务器验证写入权限。普通刷新只读取本机状态。如果旧机收到 HTTP 403，请保持旧机 Bot 暂停，核对新机写入权限和账本。未换机时先核对身份和恢复记录，勿直接重建身份。仅浏览市场且无 Bot 的用户不会因手动检查而注册设备。

默认工作目录为安装目录下的 workspace。自定义 CHIVES_WORKSPACE_DIR 时请指定独立文件夹。若与用户数据、运行目录、日志、备份目录或 Bot 账本重叠，导出和导入会停止，避免将设备授权或私密数据当成工作文件处理。换机后在新机重新生成 HTTP 密钥并更新宿主配置。

原机先暂停 Bot，确认待传为零，在「备份及导入」下载「换机用户数据 ZIP」和「数据资产 ZIP」。换机包保留 Bot 账本、同步队列、会话、持仓和用户资料，跳过旧机 Agent 选择、临时锁及 user-data/secrets 目录中除市场同步库以外的文件。导出前会检查用户包内 Windows 保留名称、大小写和 Unicode 冲突。完整用户数据 ZIP 仍包含连接凭据，适合本机回退。换机包也可能含有私人文字、旧路径和手工录入的敏感资料，两种包均须私存。单独用 python identity.py export 恢复文件.json 导出一次性恢复文件，移至离线介质，严禁随源码上传。恢复文件授权接管公开身份，无法替代账本。

新机解压至用户目录的 chivesmcp，首次启动前在安装目录依次执行。将文件名替换为实际路径，含空格时保留引号。

```sh
python install.py build
python identity.py restore "恢复文件.json" --backup "换机用户数据.zip"
python install.py link
python install.py enable
```

收到迁移成功回执后再执行 link 和 enable。带 --backup 时，先检查换机 ZIP、用户 ID、数据库、Bot 及账本对应关系，再请求服务器接管身份。服务器在接管时核对换机包中所有已上报 Bot 的 ID 和确认序号。收到记录不一致提示时，请暂停原机 Bot、同步到待传清零，再重新导出换机包。请勿改用单独恢复身份来绕过检查，该方式无法核对账本。旧设备和旧恢复文件在服务器确认后即失效。遇到断网或回执丢失，保留原目录、原恢复文件和原换机包。重新联网后原样重跑 restore 命令。若提示身份迁移尚未完成，先完成重试再启动，切勿删除 transfer.json 或自行新建身份。首次启动后在「备份及导入」确认用户数据已恢复，不要重复导入。再选择数据资产 ZIP 导入并重启。旧版没有换机包时，仍支持单独执行 `python identity.py restore "恢复文件.json"`，再从工作台手动导入原用户备份。重新检查宿主、第三方接入、目录和定时任务，确认后再恢复运行。核对用户 ID、Bot、历史账本和待传回执，再重新导出恢复文件。不可把一个用户的账本导入其他身份。

## 升级与卸载

在设置的升级更新页点击检查更新，或执行 `python update.py --check`。命令只读取官方发行清单。unpublished 表示暂未发布 ZIP，current 表示本机版本不低于公开版本，available 表示存在更高版本。网络失败或清单异常时无法判断版本，稍后再试。

如果升级时进程被强制结束，再启动时提示升级中断，请在原安装目录执行 `python -B update.py --recover`。程序核对备份和新旧清单，恢复原源码并重新构建，然后再按原方式启动。若提示本机文件有修改，先另存修改内容，核对提示的文件后再重试。恢复成功前保留 backups、runtime 和中断留下的 .update- 目录。

ZIP 用户可运行 `python update.py --download 已有下载目录`。请选择安装目录之外的位置。仅有更高版本时才会下载，同时检查清单、校验文件、包长度、摘要、内部版本和源码清单。成功后返回 downloaded 和 archive 路径。此步骤不停止工作台或安装程序。下载清单与安装包来自同一分发站，正式替换前还应按独立发行记录核对摘要。


先关闭网页任务，备份后运行 python install.py disable，并用 status 确认实例已停。前台实例按 Ctrl+C 停止。Windows 安装器会给当前实例发出停止请求，等待退出。若未完全退出，检查状态后再操作。Git 安装先检查工作树，确认没有本地修改后才快进拉取同仓库的新版本并重新构建。ZIP 安装用 python update.py 新包路径 SHA256 校验、暂存、构建和替换。用户资料、模拟账户和运行状态不在发行清单内。旧源码保存在 backups。更新后运行 python install.py enable 并核对版本及原有数据。回退时先停服务，保存现状，从更新前源码重建并核对数据库兼容性。

### 保留数据卸载与重新接入

先保存身份恢复文件与用户备份，关闭宿主配置编辑器和网页任务。在安装根目录执行以下命令。前台实例先按 Ctrl+C 停止。

```sh
python install.py disable
python install.py status
python install.py uninstall
```

确认 status 为 `{}`，查看预览列出的路径。核对后执行 `python install.py uninstall --apply`。服务仍在运行或登录启动项仍登记时，先解决提示的问题。卸载只解除接入，保留源码、共享依赖、身份、用户资料、模拟账本和公开市场记录。

- 安装器在 runtime/integrations 登记自己新建的技能链接与 JSON 配置项。JSON 保留其他服务和设置，写前在原目录备份，备份可能含凭据。Windows 的技能副本按登记摘要核对，移除前备份到 runtime/skill-backups。
- 预先存在、手工添加、旧版未登记的入口和后续改动过的配置不自动移除。查看「保留，请复核」提示，核对宿主中的手工入口。卸载会撤销本机 HTTP 密钥，宿主内的连接器需要自行删除。不要直接删除包含用户数据的 chivesmcp 整个目录。
- 重新接入时保留原目录并执行 `python install.py`，额外的技能目录、MCP 服务或 HTTP 连接按上文重新登记。核对用户 ID、Bot ID、模拟账本和同步状态。

## 版本

首版 0.1.1。修复增加第三段，功能和机制变化增加第二段，主版本由项目负责人决定。开发登记与正式发布分开。

### Windows 登录恢复

使用当前账户的 AppData 漫游目录下的启动项。安装时记录 Python、Node 和已发现的 Agent 程序目录。登录脚本将这些目录交给 Python 合并到当前进程的 PATH。老版本升级后运行一次 `python install.py enable` 更新登录脚本。移动程序或更换解释器后，用新解释器重新运行 `python install.py enable`。登录后运行 `python install.py status`，确认地址能打开。无控制台启动时，启动前检查失败先看 `logs/stderr.log`，工作台启动后再查 `logs/service.log`。公司策略禁用启动项时使用前台启动，并向管理员核实权限。

发行和升级都会检查 Windows 保留名称、大小写冲突和 Unicode 等价路径。可运行 `python tests/service_paths.py` 检验路径规则。该测试不注册系统服务，Windows 登录、退出与重启仍需实机验收。

用户数据 ZIP 清单包含市场用户 ID，设备密钥和恢复密钥不随包迁移。导入及重启应用前均核对本机身份、Bot 归属、待传记录和本机已有上报序号。身份不同或本机序号更新时停止。该检查不联网判断服务器最新进度，迁机前请在旧机确认全部上报成功后重新备份，期间不要再交易。没有账本备份时只能通过公开市场查看成绩，不能从公开快照继续经营原账户。

### Windows 技能副本更新

没有创建软链接的权限时，安装器复制技能到指定宿主，并在 runtime/skill-copies.json 记录本次创建的目录和 SKILL.md 摘要。重新构建、启用或接入时，只有内容仍与安装记录相符的副本才自动更新，旧文件保存在 runtime/skill-backups。多宿主分别检查。更新后请让宿主重新加载技能。

已存在的同名目录、早期版本未登记的副本和用户修改过的文件不会被接管。需要重新接入时，先将原目录备份到技能搜索路径之外，再用 `python install.py link --skills 目录` 重新创建。删除的副本不会在构建时被重新创建。

### 公开公告 PDF

工作台优先使用主机的 Poppler pdftotext。未安装时自动使用 requirements.txt 中的 pypdf，支持带文字层的公告、财报与用户资料预览。显式指定的 CN_MARKET_GATEWAY_PDFTOTEXT 必须可执行。扫描件不支持 OCR，复杂表格需对照原件。历史报纸行情坐标提取与红塔担保品清单核对仍需 Poppler。Windows 请将 pdftotext.exe 所在目录加入 PATH。

## 中文路径与字符集

保留系统的区域设置。服务内部文件和进程管道用 UTF-8，第三方调用脚本时也请按 UTF-8 读写 JSON。运行 `python tests/utf8_host.py` 可在临时中文目录检查兼容性。

## 在宿主任务中使用自接数据源

在本机启用第三方 MCP 并配置供应商，在能力管理中核对可用岗位。普通研究岗位共享已启用的外部来源，模拟基金经理不直接访问第三方连接。开始新任务，让宿主先用 `research_tools()` 读服务编号和名称，再传 service 查询工具参数，用 `research_call(service, tool, arguments)` 发起查询。需要领取任务的宿主通过 chives_task_tool 调用上述工具。会议和只读委派不授予第三方连接。任务使用开始时登记的连接版本。更换凭据、停用或重新启用连接后，请开始新任务。关闭第三方 MCP 总开关、停用外部来源或研究工具后，旧任务的相关外部连接失效。重新开启也不会恢复旧任务的授权。旧任务不能借用更新后的连接，返回时连接版本已变化的结果会被丢弃。已发给供应商的请求仍可能按个人订阅计费。

## Windows 构建与冷启动核验

启动和安装会依次验证 Node.js 版本及 node:sqlite。若 PATH 中有多个版本，会跳过不可用入口，选中后只调整本进程和子进程的搜索顺序。也会检查 Volta 用户目录、Windows 的 NVM_SYMLINK，以及 macOS 和 Linux 的 NVM_DIR 或 ~/.nvm 下正式版目录。若要固定版本，请把目标 Node 所在的绝对目录放在启动环境 PATH 最前，并确保该目录中的 npm 能运行。

宿主命令优先从 PATH 查找，再检查用户安装目录、PNPM_HOME 和 VOLTA_HOME。Windows 还会查找 LOCALAPPDATA 下的 Volta 和 pnpm。只找到命令不代表已经登录，请按上方步骤自检。

安装器优先使用兼容的 pnpm。Windows 遇到批处理入口时，直接用 Node 调用对应的 JavaScript 文件，避免路径被 cmd.exe 二次解析。若 pnpm 缺失、版本不匹配或无响应，由 npm 在 runtime/builder 准备指定版本。请使用含 npm 的 Node.js。

在安装根目录运行 `python tests/package_commands.py` 验证命令选择，再用 `python tests/instance.py` 检查运行实例。后者等待工作台身份与五项服务就绪，检查匿名市场读取、MCP 发现和三日行情，需要网络连接。

## 本机 HTTP 接入

宿主提供本机 HTTP 和自定义请求头时，在工作台设置选择对应 Agent，展开「本机 HTTP 连接器」。参照[接入步骤](docs/Agent接入.md#本机-http-连接器)操作。默认关闭。

## 本地服务与私人访问

私人访问是可选功能。工作台启动后才可使用映射，停止后无法访问。仅在本机设置自己的服务器、Agent 和备份。官方市场同步无需开通映射。

## 策略选股的日线与简称

首次选股须有可核验的日线和对应交易日的简称。建议在交易日北京时间 9 点至收盘更新期间保持主机联网、工作台运行。交易所名单不可用时，本机尝试读取 BaoStock 当前名单，记录观测时间。后来采到的简称无法补证此前的交易决策。历史回放提示待核时，查看策略选股页的覆盖原因。

## 服务重启和实例隔离

正常安装默认开启策略调度。开发测试可在启动前指定 CHIVESMCP_HOME 隔离本地数据，该模式默认停用策略引擎的日线定时采集，按需设置 CHIVESMCP_SCHEDULER=1 开启，0 关闭。回测输出随实例保存在 runtime/surge/backtest。此开关不控制 Bot 自动任务或市场同步，测试时另设 CHIVESMCP_HUB 指向隔离服务。协议测试需空队列时，可另设 CHIVESMCP_TEST_MANUAL_TASKS=1，仅在独立数据目录且 Hub 为本机 127.0.0.1 的 HTTP 测试端口时生效。它关闭工作台定时调度，仍可手动派发任务、自动同步市场。

## 市场地址与缓存隔离

设备身份绑定创建时的市场地址。旧版未记录地址的身份按官方服务处理。若地址不符，本地保留待上传的公开记录，暂停向新地址上传，恢复原地址后再补发。测试服务请使用全新独立数据目录。旧版未标明服务来源的详情、历史和排名缓存不再复用，首次升级后需联网打开相应内容。网络中断可读已保存的本机缓存，服务器明确返回 404 或 410 的记录不再用缓存替代。

## 开发预览与单元测试

日常使用从安装器返回的本机地址进入。修改前端时可在已构建的 apps/web 下启动 Vite，开发端口默认 18981。开发和预览均只绑定 127.0.0.1，API 转发至本机 8888。若运行实例另用端口，启动 Vite 前将 CHIVES_PORT 指向实际端口。

完整构建后，从仓库或官方 ZIP 根目录运行 `python -B scripts/workbench_tests.py`，也可追加 `server` 或 `web` 单独检查。路径含 #、? 或百分号编码时请用该命令，直接调用 Vitest 可能截断模块路径。脚本按 Git 跟踪清单或 ZIP 的 FILES.json 复制源码到临时目录，使用构建时留在本机的 pnpm 缓存离线准备依赖，重建测试需要的包。结束自动清理。开发者新增文件须先纳入 Git 跟踪。此步骤仅用于开发验收。

## 隔离实例复测

构建后执行 `python -B tests/platform_instance.py`。脚本使用本机回环测试市场、动态端口和临时用户目录，启动两次，检查身份、工作台、四个引擎、网关、模拟接单、任务小结和正常退出。Windows 第一次使用 pythonw.exe。行情引擎会联网取数，脚本不登记开机启动项，不接管个人配置。Compass 的 /health 中 initial_refresh_pending 为 true 表示第一轮仍在取数，变为 false 后逐项检查 sources，不能据此推断所有数据源可用。

开发者可在已核对暂存区的 Git 仓运行 `python -Bu tests/zip_instance.py`。需要本机 Python 的产品依赖，以及测试专用的 Playwright 和 Chromium，可通过 CHIVES_TEST_BROWSER_PYTHON 与 CHIVES_TEST_BROWSER 指定相应路径。测试从暂存区生成候选 ZIP，在临时目录解压并重新安装 Node 依赖，运行两次启动、浏览器导出与市场恢复测试，最后检查全部源文件摘要。测试不会登记系统登录启动项。

Git 仓库另有手动触发的 Chives platform instance 工作流，分别在 Windows、Ubuntu、macOS 构建和复测。工作流不包含在 ZIP。该测试不覆盖操作系统登录后自启、真实宿主账户和正式赛事。

## 交易日历恢复

发行日历位于 config/trade_calendar.json，运行日历位于 runtime/trade_calendar.json。启动时保留已验证的后续交易日。若运行日历无法解析、日期不合法或顺序异常，启动程序会先将原始内容保存在 runtime/trade_calendar.invalid-*.bak，核对备份后用发行日历恢复。发行日历也损坏、备份失败或目标为软链接时停止启动，避免覆盖原件。

缓存恢复不会补造缺少的交易日。发行范围以后的日期需等待有效数据。工作台接近日历末尾时尝试刷新。官方市场日历由服务器独立维护，计分覆盖范围见 AI 大逃杀页面。
