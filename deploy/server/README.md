# Chives 服务器试用与特色数据

**历史部署，已退役。** 服务器独立实例已停用并归档。旧的固定映射也已撤下。新装默认只有本机入口，自建入口见[现行运维](../public/README.md)。

[GitHub main](https://github.com/xionglaoshi/chives)提供可安装的源码。[安装说明](../../INSTALL.md)适用于用户自己的设备。MacBook 的 `~/.chives` 由 Codex 开发和测试，熊翔在回环地址试用并手动更新 GitHub。服务器使用已发布的源码快照，拥有独立的空白用户库。

## 试用环境

历史试用工作台曾由 Caddy 转发到同一台服务器的 `127.0.0.1:25829`。密码网关独立运行，核验入口密码后提供 `/chives/` 构建并转发业务 API。试用用户配置、模型连接、持仓和会话保存在 `/opt/chives-trial/user-data`，工作区在同根的 `workspace/`。试用用户需自行配置模型。原 Mac 公网入口密码的校验文件用于延续访问权限，并由独立网关账号读取。

以下为旧实例的历史步骤，恢复现行 Chives 时跳过。

1. 从 GitHub main 选定提交号，使用仓库的 [Linux 源码安装器](../installer/README.md)构建到 `/opt/chives-trial/releases/`。构建时设置 `CHIVES_INSTALL_BUILD_ONLY=1`。配置 `/opt/chives-trial/current` 和 `/opt/chives-trial/node` 两个软链接。设置 `VITE_CHIVES_HIDE_INITIALIZATION=1`，通过 Vite 的 `--base=/chives/` 将前端构建至版本目录的 `runtime/public-dist/`。
2. 创建非特权 Unix 用户 `chives-trial` 和 `chives-entry`。将本目录两个试用单元安装到 systemd。将 [网关脚本](../../scripts/public-gateway.mjs)安装到 root 管理的 `/opt/chives-trial-entry/`。密码校验文件放在 `/etc/chives-trial/access.json`，文件权限 0640，目录 0750，属主 root、属组 chives-entry。
3. 启动 `chives-trial.service`，核对工作台、API 和五个引擎的回环端口。启动 `chives-trial-entry.service` 后备份原 Caddy 片段，部署本目录的 [chives.caddy](chives.caddy)，验证并 reload。取回公网登录页和样式，确认匿名业务接口返回 401，登录后校验 Bot 列表和初始化状态。回滚时恢复上一服务器构建或暂停该入口。Mac 工作台继续独立使用。
4. 使用已有的 [行情刷新单元](../public/chives-market.service)及定时器在服务器刷新登录页沪深 300 图。网关从 `/var/lib/chives-market/csi300.json` 读取，在首次生成前可以读取项目随附快照。

## ChatGPT 订阅接入

2026-12-02 服务器代理的 OpenAI TLS 连通性间歇失败，试验分流已撤回，订阅待接入。稳定连通后使用独立 OpenAI 设备授权，再通过模型探测核对供应商的真实回执。

## 修改公网访问密码

熊翔明确在 Codex 提出改密要求后，通过受控 SSH 维护服务器的 `/etc/chives-trial/access.json`。网关账户对该文件只有读权限。修改前备份当前校验文件，生成独立随机盐及 scrypt 校验值，原子替换文件，保持 root:chives-entry 和 0640，再重启入口网关并核对验证结果。只重启网关，既有公网会话需重新登录。网页改密接口和独立管理员登录已撤销。

## 特色数据服务器已退役

旧版服务和试验归档不再参与生产、上传、下载或客户端回退。重建设备不安装旧榜单单元和定时器。恢复公网工作台只配置[反代入口](../public/README.md)，保留旧数据路由时返回 410。本机生成、GitHub 发布及私人测算按[现行开发规范](../../docs/特色数据.md)执行。
