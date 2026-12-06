<div align="center">

<img src="docs/assets/logo.svg" alt="NeoLuna" width="140" height="140">

<h1>NeoLuna</h1>

<p><strong>把机器人接在 QQ 客户端之外。</strong><br>
为普通 QQ 个人号接入 OneBot v11 的独立网关 · 纯外置、不注入</p>

[![version](https://img.shields.io/badge/version-0.14.0-087dbf?style=flat-square)](https://github.com/xiegeezr886/NeoLuna/commits/main) [![OneBot](https://img.shields.io/badge/OneBot-v11-2757ad?style=flat-square)](https://11.onebot.dev/) [![Node.js](https://img.shields.io/badge/node-%3E%3D24-3c873a?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/en/about/previous-releases) [![QQ 个人号](https://img.shields.io/badge/QQ-%E4%B8%AA%E4%BA%BA%E5%8F%B7-12b7f5?style=flat-square&logo=tencentqq&logoColor=white)](#后端) [![acidify](https://img.shields.io/badge/acidify-%E7%BA%AF%E5%A4%96%E7%BD%AE%20%C2%B7%20%E4%B8%8D%E6%B3%A8%E5%85%A5-475569?style=flat-square)](#后端)

[![GitHub stars](https://img.shields.io/github/stars/xiegeezr886/NeoLuna?style=flat-square)](https://github.com/xiegeezr886/NeoLuna/stargazers) [![GitHub forks](https://img.shields.io/github/forks/xiegeezr886/NeoLuna?style=flat-square)](https://github.com/xiegeezr886/NeoLuna/fork) [![GitHub issues](https://img.shields.io/github/issues/xiegeezr886/NeoLuna?style=flat-square)](https://github.com/xiegeezr886/NeoLuna/issues) [![GitHub last commit](https://img.shields.io/github/last-commit/xiegeezr886/NeoLuna?style=flat-square)](https://github.com/xiegeezr886/NeoLuna/commits/main)

</div>

这是为“普通 QQ 个人号”提供 OneBot v11 接入的探索程序。0.10.0 起仅提供 Acidify 后端（纯外置、不注入、自己登录）。已接入消息、群管理、申请处理、公告、群文件、精华、回应、基础 QQ 空间动作和本地自定义脚本。**2026-12-02 已通过外置网关登录普通 QQ 小号，并用 OneBot v11 核对账号、收到一条真实私聊。** 主动发送、群消息及其他业务功能仍待实号验收。见[实测记录](docs/verification/local-signer/README.md)。2026-12-04 以 3.2.35-54395 身份连续在线 5 小时 27 分，期间两次凭据续期成功，最后被服务端以会话过期结束，见 [v0.9.0 实机记录](docs/verification/v0.9.0/README.md)。

源码位于 `src/`。已有 SnowLuma 压缩包和 `research/` 保留为研究资料，程序不加载它们。

> [!IMPORTANT]
> **“不触发风控”在这条路线上做不到**——上限是“更慢被发现、更好恢复”。2.5 小时 / 6 小时踢下线和手机安全提示属于服务端信任判定，本地代码只能收敛触发面、留下可归因证据并降低恢复成本。需要零风控时应改用官方机器人接口，能力与代价见 [风控面复核与调整](docs/risk-control-route.md)。本轮起，**服务端下发的设备确认要求不再等于掉线**：`acidify.verification` 会在原地生成带挑战签名的二维码，限时等你扫码确认，同一会话继续，见 [技术路线 v3](docs/risk-control-route-v3.md)。v4 修掉了 v3 的四处实现缺口——续期默认关闭导致挑战道收不到输入、`cooldownMs` 从未生效、续期为固定相位、应答期轮询写死 3 秒——见 [技术路线 v4](docs/risk-control-route-v4.md)。**v5 处理更上游的一类**：2026-12-04 实号被判定“设备存在外挂或其他软件”并下线（当时零次验证尝试），说明这一类判定落在设备身份而不是会话行为上；v5 因此把“声明平台与宿主平台不一致”变成 `--live` 的硬拦截，并把设备身份三元组写进 `session-health.json`，见 [技术路线 v5](docs/risk-control-route-v5.md)。v5 补上这条链路缺的最后一环——二维码出现时人要能知道：默认弹出并响铃，挑战窗口内带剩余时间反复提醒，见 [技术路线 v5](docs/risk-control-route-v5.md)。**2026-12-05 起，登录与发送的本地限制默认全部关闭**：它们从未被证明能改变服务端判定，见[个人号接入路线与稳定性调整](docs/personal-account-stability.md)。**v6 记录了 v5 的第一个实号样本**：2026-12-05 在 WSL2 里（声明平台与宿主一致、设备名与主机名一致）在线 84 分钟后被以同样的"登录已失效"踢线，那次会话零请求。至此行为、续期、平台内核、设备档案都已逐一试过，签名链路也复核过，没有一项改变这一类判定——**这条路的上限已被实号触及**，五次下线的合表与三条出路见 [技术路线 v6](docs/risk-control-route-v6.md)。

## Windows、macOS 和 Linux 一键包

从 [GitHub Releases](https://github.com/xiegeezr886/NeoLuna/releases) 的 **Assets** 选择对应系统和架构的便携包。解压即可运行，无需安装 Node.js 或 pnpm。无参数只运行 Acidify 依赖体检，不会登录 QQ。平台选择、真实账号配置、SHA-256 校验和发布步骤见[便携包使用说明](docs/portable-release.md)。

## 目录

| 章节 | 内容 |
| --- | --- |
| [后端](#后端) | Acidify 配置与旧配置的处理 |
| [内置指令](#内置指令) | `#nl` 状态指令的匹配规则与配置 |
| [立即运行](#立即运行) | 离线体检、常用命令、AstrBot、网页控制台与桌面控制台 |
| [实现范围](#实现范围) | 已实现、待实号验收与明确不支持的动作 |
| [外置边界](#外置边界) | 进程、签名环境与 QQ 空间适配的边界 |
| [接真实账号前需具备的材料](#接真实账号前需具备的材料) | 签名服务、AppInfo、配置与 `--live` 启动 |
| [单独诊断签名服务](#单独诊断签名服务) | 不启动登录的签名契约诊断 |
| [可靠性与尚未解决的问题](#可靠性与尚未解决的问题) | 已知限制、故障语义与未验证项 |
| [文件与验证依据](#文件与验证依据) | 源码索引与各版本的验证记录 |

## 后端

仅支持 `"backend": "acidify"`。已有 Acidify 配置和会话目录可继续使用；旧的 `mock`、`upstream` 配置会被拒绝，不会自动迁移、重用旧账号或发起登录。请从 `config.acidify.example.json` 创建自己的 `config.local.json`。

## 内置指令

`acidify.commands` 默认开启。当**整条消息**就是 `#nl`（纯文本、不含 @ 或引用）时，网关自己回一条状态，并且不再把这条消息转发给 OneBot 应用：

```text
Neoluna 状态
版本: 0.14.0
平台: win32-x64
运行时长: 5 小时 20 分钟
```

运行时长按三档显示，每档只保留两个单位：不满 1 小时显示`分钟 秒`，不满 1 天显示`小时 分钟`，满 1 天显示`天 小时`。

匹配规则：

- 只匹配整条消息：`#nl 帮我看看`、`你好 #nl` 都不算指令，照常转发；大小写不敏感（`#NL` 也认）。
- 自己发的也算：在「我的电脑」里发 `#nl` 是最快的自检方式。
- **没有回复冷却**：`cooldownMs` 默认 `0`，每条 `#nl` 都会得到回复。显式开启 `acidify.risk` 时，这条回复也不受登录预热限制——人在打字恰恰不是机器化的突发。

配置项（均在 `acidify.commands` 下）：

| 配置项 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 关闭：`"commands": { "enabled": false }` |
| `statusTrigger` | `#nl` | 触发词；改触发词：`"statusTrigger": "#status"` |
| `cooldownMs` | `0` | 每条会话的回复冷却；默认关闭，设为毫秒数可防止连发刷屏 |
| `swallow` | `true` | 命中后不再转发给 OneBot 应用，避免它重复回一遍。要像 SnowLuma 那样“回复但不吞”，设成 `false` |

## 立即运行

协议侧只要求对端是一个 **OneBot v11 反向 WebSocket 服务端**：AstrBot、NapCat 适配器、自写机器人都行，`src/` 没有绑定任何具体应用。`scripts/live-test.js --live` 自带一个本地观察器（`src/live-observer.js`），不需要外部应用就能跑通登录链路。

安装依赖后，运行 `pnpm doctor` 离线检查核心和 SQLite。准备好账号配置、AppInfo 和签名服务后：

```sh
node src/cli.js --check --config config.local.json
node src/cli.js --live --config config.local.json
```

### 常用命令

| 命令 | 作用 |
| --- | --- |
| `pnpm test` | 运行 `test/` 下的本地测试 |
| `pnpm doctor` | 离线体检：核对固定依赖、SQLite 版本与签名清单，不登录也不请求签名服务 |
| `pnpm check:config` | 离线配置检查（`--check`），见[离线检查与启动](#离线检查与启动) |
| `pnpm check:alert` | 在本机桌面弹一张测试图并响一次铃，确认扫码提醒到得了你眼前；不登录、不联网 |
| `pnpm check:desktop` | 用一次性的夹具验证桌面控制台（内嵌控制台、托盘、二维码窗口、自己启动控制台服务）；不碰真实账号，需要先构建 `desktop/` |
| `pnpm list:actions` | 离线查看 46 个新增动作及参数 |
| `pnpm inspect:profile` | 离线查看签名 profile 与官方引擎名单对每个编目服务的判定，不登录、不联网 |
| `pnpm signing:scope` | 启用/回退 `signScope: OFFICIAL_ENGINE_LIST`：整份配置备份、离线预检基线、口径流水，只改一个配置字段 |
| `pnpm report` | 下线诊断，只读本地文件，详见下文 |
| `pnpm traffic` | 发包量与读缓存统计，只读本地文件，详见下文 |
| `pnpm console` | 本地网页控制台，见[本机环境的 AstrBot 与网页控制台](#本机环境的-astrbot-与网页控制台) |
| `pnpm start --live` | 使用 `config.local.json` 启动 Acidify；不带 `--live` 不会登录 |

`pnpm report` 读取账号目录的下线与会话快照，输出下线分类、在线时长、票据年龄、传输计数和本次会话的风险计数；同时汇总 `offline-history.jsonl`（每次会话结束一行），给出被踢会话时长的中位数与离散度，并给出 `fixed_boundary`（像票据/定时边界）、`variable`（像评分判定）、`insufficient_data`（样本不足）的判读。加 `--sessions` 会把被汇总的每一次会话结束逐行打出来（时间、在线时长、票据年龄、分类、`push_state`），聚合结论因此可以逐条复核。只读本地文件，不联网。默认目录是 `data/`，其他账号用 `node scripts/session-report.js --data data/live-[ACCOUNT]`，`--json` 便于脚本处理（`--sessions` 时同一份数组在 `ledger` 字段）。

`pnpm traffic` 读取同一个目录下的 `traffic.json`，回答一个更具体的问题：**这个进程到底往外发了多少请求**。它按动作族（`members` / `profile` / `lists` / `messages`）给出平均每小时、近一小时与每分钟峰值，并给出读缓存吸收了多少重复查询。判定阈值（默认 300/h 警告、1000/h 严重）是本项目自己的护栏，不是腾讯公布的参数；达到严重级别时脚本以退出码 1 结束。

OneBot 应用端需监听配置里的反向 WebSocket 地址，并使用相同的 token。

### 本机环境的 AstrBot 与网页控制台

本机 AstrBot 已安装，接入配置与启动方法见 [AstrBot 接入说明](docs/astrbot.md)。使用 `& ./scripts/start-astrbot.ps1` 启动双方；管理面板位于 `http://127.0.0.1:6185/`。

本地网页控制台：指定前端目录后运行 `pnpm console`，打开 `http://127.0.0.1:6712/`。可查看消息流量、事件日志及动作目录，并执行本地连接自检。见[控制台使用说明](docs/web-console.md)。

桌面控制台（`desktop/`，Tauri 2 + Vue 3）：把网页控制台整体装进一个窗口，关闭或最小化后收进系统托盘，登录和设备确认的二维码显示在它自己的置顶窗口里并响铃（它在运行时，网关就不再开自己的窗口、也不再响铃）；控制台服务没在运行时它自己启动。界面和托盘直接使用 Axolotl Launcher 的源码（GPL-3.0-only）。构建、启动选项和验证见[桌面控制台](docs/desktop-console.md)。

### 在另一台机器安装

需要 Node.js 24 或更高版本和 pnpm，然后执行 `pnpm install --frozen-lockfile --ignore-scripts`。运行时依赖固定为 Acidify 1.7.3、ws 8.23.1；SQLite 使用 Node 内置模块。`pnpm-lock.yaml` 固定传递依赖。

## 实现范围

| 功能 | Acidify 后端 |
| --- | --- |
| OneBot v11 反向通用 WebSocket | 共用已测试网关 |
| Bearer 鉴权、完整 URL、echo、生命周期、心跳、重连 | 共用已测试网关 |
| 登录信息、状态、版本、好友/群/成员列表 | 已映射实际接口，待实号验收 |
| 文字、提及、表情、回复、撤回 | 已接入实际接口和消息映射 |
| 图片、SILK 语音、MP4 视频、JSON 卡片发送 | 已实现，媒体格式与元数据要求见动作说明 |
| 消息接收与图片下载 | 转换文字、提及、表情、媒体、文件、转发引用、卡片等；图片可缓存到自己的目录 |
| `get_msg` | 同一存储层，不自动拉取未知历史 |
| 群管理、公告、群文件、精华、表情回应 | 已实现公开接口映射与参数检查 |
| 好友/入群申请与邀请处理、相关通知 | 持久化 flag、重复审批保护、未知结果保留 |
| QQ 空间 | 实验性 HTTP：文字说说列表、发表、删除、评论、点赞 |
| 本地脚本扩展动作 | 可调用已支持的 OneBot 动作，使用 `custom_` 前缀 |
| 临时会话、主动发起好友/入群申请、解散群、合并转发发送 | 明确不宣称支持 |
| `_async`、`_rate_limited` | 明确报错 |

群消息事件的 `sender.nickname` 是 QQ 昵称，`sender.card` 是群名片。Acidify 会保留来信自带的 `role`（`owner` / `admin` / `member`）、`level` 和 `title`。`get_msg` 返回收信当时的同一份发送者快照，并非成员的当前权限；角色缺失时不推断，也不会为此额外查询 QQ。旧快照无需迁移，但无法补回当时未记录的字段。

### 动作与脚本扩展

实现的是 OneBot v11 加一组扩展动作，不宣称完整兼容所有插件。46 个新增动作及参数可以通过 `pnpm list:actions` 离线查看，或通过 `neoluna_get_actions` 查询。详细用法、返回值差异与限制见[功能动作与脚本](docs/feature-actions.md)。支持字符串、单段对象、消息段数组和 `auto_escape`；未知段与参数会报错。无法转换的接收内容会留下诊断，不默默丢弃其中的媒体。

脚本示例位于 `examples/custom-actions.mjs`。在配置中加入 `"scripts": ["examples/custom-actions.mjs"]` 后可调用 `custom_ping`。

> [!CAUTION]
> 脚本在独立 Worker 中运行，有执行期限，但**不是操作系统安全沙箱**，只加载可信本地代码。

### 状态查询

扩展动作 `neoluna_get_capabilities` 可读取能力；`live_verified=false` 是当前版本的验证声明，不代表实时在线状态。

`get_status` 额外提供 `neoluna.transport_connected`、连接次数、待执行/已取消动作数、`health_issues`；真实后端还提供 `last_failure` 和 `signer_failure`。状态、版本和能力查询独立于发送队列，发送缓慢时仍可查询。健康故障会保留到本次运行结束，恢复转发不会抹去已经发生过的错误。

真实后端通过 `terminal_failure` 标出导致本次协议运行终止的原因；`online_basis=login_and_offline_events`、`protocol_connection_observed=false` 说明在线判断的依据。`transport_connected` 表示 OneBot WebSocket 连接，不代表 QQ 协议 TCP 连接。

## 外置边界

```mermaid
flowchart LR
  Application[OneBot v11 应用] <--> Gateway[NeoLuna 网关]
  Gateway <--> DB[自己的 SQLite 数据]
  Gateway <-->|IPC| Worker[独立 Node 协议子进程]
  Worker <-->|独立账号会话| QQ[QQ 服务端]
  Worker --> Signer[显式配置的签名服务]
```

### 进程边界

应用代码没有附加 QQ 进程、修改 QQ 文件、读取官方 QQ 会话或加载 SnowLuma 的路径。子进程由 NeoLuna 自己启动，只运行本项目的协议适配代码。**进程隔离不等于操作系统沙箱**，本轮没有做依赖的完整行为审计。

### 签名环境

本机签名器在独立 Debian VM 的自身进程中加载经哈希核对的原版 `wrapper.node` 和两个依赖副本，调用固定签名入口。它不附加或修改已安装 QQ，也不读取其会话；仍依赖官方组件，不能称为完全独立签名算法。来源、隔离和运行方法见 [本地签名环境](docs/local-signer.md)。没有公共签名服务回退。

### QQ 空间

QQ 空间 HTTP 适配使用独立核心获取的自身会话密钥，不读取浏览器或官方客户端 Cookie。接口路径与字段参考附带源码中的纯网页模块，代码不加载该模块。签名策略仍保持严格：新增功能没有扩大无需签名清单；对应服务端协议和签名覆盖仍须实号验证。

## 接真实账号前需具备的材料

小号测试入口 `scripts/live-test.js` 自动启动回环 OneBot 接收端、生成临时 token，只查询版本、状态和实际登录账号。本机签名服务与 AppInfo 已配置：`& ./scripts/start-qq-test.ps1` 做离线检查，加 `-Live` 启动环境并开始真实登录。扫码确认与判定条件见 [真实测试说明](docs/live-testing.md)。

需要准备：

1. 你要使用的普通 QQ 号。
2. 一个经过核查的签名服务，以及它对应的协议版本。
3. 与该版本匹配的完整 AppInfo；v2 格式还需要匹配的 QUA。
4. 与版本匹配的无需签名命令策略。默认清单为空，所有命令要求有效签名；可显式选择下述经过固定源码核对的有限 profile，未知命令仍默认要求签名。profile 尚未通过实号验证。

### 准备配置

复制 `config.acidify.example.json` 为 `config.local.json`，填写账号、OneBot 地址和上述材料。示例有占位符，直接运行会失败。

如签名服务明确使用 3.2.19-39038 或 3.2.26-46494，可从固定依赖导出对应 AppInfo，无需读取官方 QQ 安装目录：

```powershell
node scripts/export-appinfo.js --profile linux-39038 --output data/acidify/appinfo.json
# 另一个可显式选择的 profile：linux-46494
```

3.2.35-54395 早于固定依赖的发布，不能导出；它的身份记录在 `docs/verification/appinfo-linux-54395.json`，来自官方 `QQ_3.2.35_261103_x86_64_01.rpm` 的 `package.json`，签名服务侧对应 `module-3.2.35-54395`。`SubAppId` 取自 `appid.linux` 已由实号登录证实，见[本地签名环境](docs/local-signer.md)。

### 离线检查与启动

填写好配置后，用户可以手动开启真实网络接入：

```powershell
$env:NEOLUNA_ONEBOT_TOKEN = '与机器人应用一致的 token'
node src/cli.js --config config.local.json --check
node src/cli.js --config config.local.json --live
```

`--check` 是离线配置检查：校验配置字段、token 是否存在、AppInfo 能否被实际依赖解析、版本声明是否一致、核心对象能否构造和必要 API 是否存在。构造前先取消核心的协程作用域，避免其构造函数调度连接任务；网络拦截测试已验证没有尝试连接。它不登录 QQ，不访问签名服务，不创建数据目录，也不把 token 输出到报告；检查成功不证明签名服务可用。未知配置项会报错，避免拼写错误被静默忽略。

> [!WARNING]
> 只有显式 `--live` 才允许 Acidify 后端启动。

二维码写入自己数据目录中的 `login-qr.png`，终端显示路径，并弹出一个置顶的小窗口显示它、响一声（`acidify.qrAlert`，可以关掉）；[桌面控制台](docs/desktop-console.md)在运行时改由它的二维码窗口显示，同一个二维码只开一个窗口。由用户用手机扫码，程序不操作现有 QQ 窗口。服务端要求设备确认时的挑战二维码同样会弹出，并带剩余秒数每 30 秒提醒一次，直到被应答或窗口关闭。没有桌面的运行环境里只有日志。会话保存在 `credentials.sqlite`，检查登录账号是否匹配配置。网关不自行重复调用登录或重试发送，但固定核心内部会在 TCP 断线后重连并尝试恢复上线，不能把这个行为描述为“完全不自动重新上线”。

登录期限由 `acidify.loginTimeoutMs` 指定，默认 180000 毫秒，允许 1000–900000 毫秒。超时、二维码过期或用户取消会终止本次登录，报告 `LOGIN_TIMEOUT`、`QR_EXPIRED` 或 `QR_CANCELLED`，由用户处理后重新启动。成功登录、正常退出和可捕获退出时清理本轮二维码；强制结束进程可能留下文件，下次取得协议目录锁后会清理旧二维码。

收到核心明确的账号离线事件时，协议子进程清理本轮二维码并以 `ACCOUNT_OFFLINE` 终止；父进程结束待处理调用，拒绝后续操作。迟到的在线状态、消息、二维码和结果不能恢复这次运行。OneBot WebSocket 仍可用于查询离线状态，它的重连不会重启协议子进程。普通 TCP 断线若没有触发账号离线事件，仍受核心内部重连逻辑管理；这里没有新增探测或接管该逻辑。

### 签名服务格式

签名 URL 是**完整请求地址**。`format` 显式选择 `legacy`、`signserver` 或 `lagrange-v2`，不自动猜测格式：

| `format` 与请求地址 | 响应要求 |
| --- | --- |
| `legacy`：示例使用根路径 | `version` 与 `protocolVersion` 完全相同，且 `value.sign/token/extra` 为合法十六进制，签名不得为空 |
| `signserver`：示例使用根路径 | 对应已保存源码中只返回 `value.sign/token/extra` 的接口 |
| `lagrange-v2`：通常应填写 `/api/sign/sec-sign` | `code=0` 和 `value.sec_sign/sec_token/sec_extra` |

后两种格式不要求响应包含版本，因此版本通常仅来自配置声明，仍需外部核查。如果响应带有版本，三种格式都会检查一致性。v2 的 QUA 还必须与 AppInfo 的平台、版本一致。需要鉴权时设置 `signer.tokenEnv` 为环境变量名。远端地址要求 TLS，本机回环地址允许明文；拒绝重定向，避免把签名材料转发到其他目标。

`unsignedCommands` 只接受逐条准确命令名，不接受重复项或通配符。固定核心包含 Linux 94 条、Mac 432 条需签名命令；程序根据 AppInfo 选择对应清单，禁止把其中的命令配置成无需签名。无法识别平台时使用两者并集。清单和核心文件 SHA-256 在预检时核对，变更依赖后必须重新核查。清单以外的命令仍默认要求签名，只有显式、经核查的豁免才会返回无需签名；不能把服务报错的命令逐一加入清单来绕过错误。

### 选择有源码依据的有限 profile

```powershell
node scripts/inspect-signing-profile.js --list
node scripts/inspect-signing-profile.js --profile linux-39038-basic
```

工具离线核对 18 个核心服务构造函数、16 个不同命令，输出源码位置、文件哈希和对应签名决策。仅提供 `linux-39038-basic`、`linux-46494-basic`、`linux-54395-basic` 三套 profile，分别绑定固定包中对应的完整 AppInfo；不自动选择，也不证明这些版本当前可登录。

确认实际签名服务与所选版本匹配后，在网关或独立诊断配置的 `signer` 对象中添加：

```json
"unsignedProfile": "linux-39038-basic",
"unsignedCommands": []
```

profile 只为 9 个已核对的上线、心跳、联系人等命令返回无需签名；扫码登录、凭据续约、client key 获取和消息发送仍要求签名。额外手动命令与 profile 合并去重；预检分别报告手动、profile 和实际生效数量。改动 AppId/SubAppId 等身份字段会拒绝使用该 profile。具体清单与剩余外部依赖见[有限签名 profile](docs/signing-profiles.md)。

### 与官方引擎名单对齐（可选）

第四轮静态分析在官方 `wrapper.node` 的签名引擎里找到它自己构造的指令名单（四条副本、并集 167 条，只对 `3.2.35-54395` 成立）。做成与 profile 并列的可选口径：

```json
"protocolVersion": "3.2.35-54395",
"signScope": "OFFICIAL_ENGINE_LIST"
```

对编目过的 18 个服务入口，它的判定与 profile 完全一致（8 个需签、9 条免签）；差别在核心还能发的 80 条出站指令——其中 **50 条**不在官方名单里，启用后会**不带签名发出去**。默认 `ALL_COMMANDS`，维持现在的"名单外照签"。数据文件、提取脚本与配置校验都绑定这个构建的 SHA-256；**消费这份名单的代码还没有找到落点**，所以它是"按官方名单推断"而不是"复刻官方判定"。每个会话的健康快照会记下当时的口径，`pnpm report` 的 `Signing` 一行可直接看到。影响面、证据偏移与改不动的其余七条见[第四轮静态分析的落点](docs/round4-conformance.md)。

口径切换走工具，不手改文件：

```sh
pnpm signing:scope enable --config config.local.json   # 备份 → 改一个字段 → 离线预检 → 写基线
pnpm signing:scope status --config config.local.json   # 纸面口径、基线、每个口径下的下线次数
pnpm signing:scope revert --config config.local.json   # 按备份逐字节还原
```

`enable` 把整份配置按原字节备份到 `<dataDir>/signing-scope/backups/`，改完后用同一套 `--check` 校验重载，再跑离线预检并把结果写进 `baseline.json`；每次切换追加一行 `ledger.jsonl`。`pnpm report` 会读出基线，和会话快照里的实际口径对照——**被踢之后先看这一行，再决定归因**。工具只动配置字段，不登录、不连签名服务。

## 单独诊断签名服务

复制 `config.signer.example.json` 为 `config.signer.local.json`，填写对应 AppInfo 和 signer 配置。该配置不需要 QQ 账号或 OneBot token，独立于网关配置。

```powershell
# 只检查配置和固定核心；不发送 HTTP 请求
node scripts/probe-signer.js --config config.signer.local.json

# 仅在准备好该服务认可的请求样本后，显式检查 HTTP 契约
node scripts/probe-signer.js --config config.signer.local.json --fixture data/signer-fixture.json --request
```

请求样本包含 `command`、int32 `seq`、十六进制 `body`；v2 还需要 `uin` 和 32 位十六进制 `guid`。样本正文最多 1 MiB。程序不会替你抓取 QQ 包、读取客户端会话或生成登录包，也不会自动重试请求。样本会发往你配置的签名服务，不会送到 QQ 服务端。

输出 `CONTRACT_PASSED` 仅表示 HTTP 与响应结构通过，`signature_validity` 仍为 `NOT_TESTED`。输出不含 URL、token、包正文或签名字节。缺少版本、版本不符、超时、重定向、HTTP 错误等会得到具体错误码。完整格式、来源证据和诊断说明见[签名服务接入与诊断](docs/signer-integration.md)。

## 可靠性与尚未解决的问题

- Acidify 源码存在捕获签名异常后继续发送的分支。这里的 signer 在 HTTP 错误、超时、非法响应、空签名、版本不符时同步退出整个协议子进程，退出码 `70`，不会把异常交回该捕获分支。本地子进程测试已验证这条保护路径；没有宣称审计完所有底层发包路径。
- 签名请求成功只表示服务返回了格式正确的数据。密码学有效性与 QQ 是否接受，只有实号试验才能验证。
- 消息编号由 SQLite 事务分配为正 int32，跨重启不复用；账号和后端隔离，底层 64 位标识以十进制字符串保留。`get_msg.real_id/time` 无法按标准 int32 表示时明确报错，不截断或伪造。
- 接收消息与事件待发记录一起提交。重连重发尚未完成 WebSocket 写入的事件；写入成功不等于应用已经持久处理，崩溃窗口可能导致重复或丢失应用侧处理，不能承诺 exactly-once。
- 未开始执行的动作绑定到原 WebSocket，断线后会取消，不在新连接上执行。已经进入协议后端的操作无法因客户端断线而撤销，结果仍记录到自己的动作日志；响应丢失时不要盲目重复发送。
- 事件存储读取/提交错误会显示为健康故障并定时重试。写入 WebSocket 后提交标记失败，重试可能重复同一个 `message_id`；损坏的待发记录会阻止继续转发并报告错误，不静默跳过。
- Acidify 自身仍有会丢弃旧事件的有限队列，网关无法恢复进入适配器前丢失的消息。IPC 排队过多时退出子进程，不静默无限堆积；这仍可能丢失尚未保存的事件。
- 发送结果仅表示收到协议层返回，不证明对方收到。尚未收到可用回执时，终止、超时、核心发送异常、回执字段转换失败或发送后保存失败都返回 `OUTCOME_UNKNOWN`，不会自动重发；输入错误在调用核心前拒绝。父进程已接收的有效回执不因稍后离线被改为失败。`echo` 只是响应关联字段，不是幂等键。具体故障行为见[协议运行终止与发送结果](docs/runtime-failures.md)。
- **默认不做任何本地登录或发送限制**（2026-12-05 起）：`acidify.safety` 各项额度默认 `0`，`acidify.risk` 默认关闭，`acidify.verification` 默认没有冷却和每日上限，`#nl` 没有回复冷却。NeoLuna 不会因为频率、时段、登录次数或离线冷却拒绝启动或发送，被服务端判定的后果由账号承担。始终生效的只有账号锁、档案绑定，以及声明平台与宿主不一致时的 `PLATFORM_MISMATCH` 拦截（`acidify.allowForeignPlatform`）。需要哪一项就显式配置哪一项：`acidify.risk` 开启后在 Worker 的 RPC 入口做本地过滤，被拒绝的请求不进入核心，也不消耗 `acidify.safety` 的额度；核心内部的心跳、登录初始化、事件补全查询和传输重连不受它控制。
- `acidify.readCache` 与 `acidify.readBudget` 同样只作用于本进程发出的身份查询：命中缓存不收费，`no_cache` 仍会穿透到核心；它们减少发包数量，不改变服务端对会话的判定。
- `acidify.deviceName` 覆盖会话设备名，默认取主机名。核心会给每个新会话写死 `Lagrange-<hex>`，那串字会进登录包并留在账号的设备列表里；配置值以 `Lagrange-` 开头会被直接拒绝。
- 账号被服务端终止时，网关会向应用投递一条 `notice_type: 'bot_offline'` 事件：`tag` 是分类码（如 `KICKED_SESSION_EXPIRED`），`message` 是本项目自己的说明。**服务器原文仍然只留在账号的 data 目录**，不进日志也不发给应用。这条事件先写入待发表，应用断线时会补投。
- 会话回调内立即序列化并同步提交到独立数据库，以递增 revision 避免旧快照覆盖。数据库未加密；Windows 上实际保密依赖所在用户目录的 ACL。消息、二维码、凭据均在忽略版本控制的 `data/` 下。
- CLI 使用独立 SQLite 事务锁，阻止两个实例占用同一个数据目录；协议子进程还持有独立目录锁和同一系统用户下的账号锁，避免跨目录重复启动以及父进程异常结束后的短暂重叠。进程结束时操作系统释放锁，不需要删除锁文件。不要在运行中手动删除、复制或移动锁文件；账号锁不覆盖其他系统用户或主机。
- 登录期间到达的消息先暂存，确认账号身份后转发；缓冲区满时终止本次登录并报告错误。此处和扫码、超时逻辑已通过替代核心的隔离子进程测试，仍需实号验收。
- 核心登录后的初始化还会获取 client key、访问 QQ 的 HTTPS 票据接口、查询媒体通道和表情信息；即使网关只使用文字功能，也不能省略这些依赖。核心内部还有传输重连和部分初始化请求重试；网关的 `online` 来自登录完成及离线事件，不是底层 TCP 连接的实时探针。
- 原型没有数据清理策略和生产部署服务。真实账号不要在多个数据目录同时启动；数据库应位于本机磁盘。

## 文件与验证依据

### 源码

- `src/gateway.js`：反向 WebSocket、心跳、动作队列、事件转发。
- `src/actions.js`、`src/message.js`：OneBot 动作和消息转换。
- `src/operations.js`、`src/protocol-events.js`：功能动作、参数、核心映射、请求和通知。
- `src/media.js`、`src/qzone.js`：自己的上传/下载目录和 QQ 空间 HTTP 适配。
- `src/scripts.js`、`src/script-worker.js`：显式加载本地自定义动作与执行期限。
- `src/store.js`：消息编号、事件待发记录、发送日志、会话快照。
- `src/instance-lock.js`、`src/preflight.js`：目录互斥和离线配置检查。
- `src/risk-control.js`：动作风险分级、活跃时段、登录预热、发送预算与请求抖动（默认关闭，可选开启）。
- `src/account-safety.js`：账号锁与档案绑定；登录与发送额度默认全为 `0`。
- `src/builtin-commands.js`：`#nl` 状态指令的匹配、格式化与开关。
- `src/read-cache.js`：读缓存的 single-flight + TTL，收敛重复身份查询的扇出。
- `src/read-budget.js`：按动作族限制每分钟真正打到核心的查询次数，兜住“每个 key 都是新的”那种扇出。
- `src/offline-history.js`：会话结束历史与时长离散度判读（票据边界 vs 评分判定）。
- `src/verification-lane.js`、`src/session-renewal.js`：设备确认挑战的状态机与凭据续期排期。
- `src/qr-alert.js`：二维码出现时弹到桌面并响铃，挑战窗口内带剩余时间反复提醒；桌面控制台在听时窗口和铃声都让给它。
- `desktop/`：桌面控制台，Tauri 2 + Vue 3；页面和托盘直接使用 Axolotl Launcher 的源码（`src/vendor/axolotl/`），见[桌面控制台](docs/desktop-console.md)。
- `src/backends/acidify*.js`、`signer.js`：实际协议适配和隔离签名边界。
- `src/backends/signing-policy.json`：与固定核心核对过的需签名命令清单；来源与许可见 [docs/licenses/NOTICE.md](docs/licenses/NOTICE.md)。
- `src/backends/command-catalog.json`、`unsigned-profiles.js`：基本路径的命令证据、完整 AppInfo 绑定与有限豁免清单。
- `src/backends/official-sign-list.json`：官方签名引擎自己构造的指令名单（四条副本、并集 167 条，绑定一个固定构建的 SHA-256），用于可选的 `signScope` 口径。

### 脚本与测试

- `scripts/session-report.js`：下线诊断汇总，只读本地快照，不联网。
- `src/traffic.js`、`scripts/traffic-report.js`：按动作族统计实际发包量与缓存吸收率，判定是否存在扇出。
- `scripts/probe-signer.js`、`src/signer-probe.js`：独立签名契约诊断，不启动登录或网关。
- `scripts/appinfo-from-package.py`：从官方包生成 AppInfo，并在 `wrapper.node` 中核对常量出处。
- `scripts/audit-signing-policy.py`：把需签名命令清单与官方客户端二进制交叉核对，给出「清单更宽」与「客户端独有」两侧的量。
- `scripts/extract-engine-sign-list.py`：从固定 `wrapper.node` 重扫官方签名引擎自建的指令名单（四条窗口），校验模块 SHA-256 后与 `official-sign-list.json` 逐项比对。
- `scripts/scan-risk-strings.py`：在官方二进制里检索风控文案与错误码，用来判断哪些能力根本无法从客户端验证。
- `scripts/scan-verification-symbols.py`：在官方二进制里复核登录与设备确认符号。
- `scripts/qr-alert-selftest.mjs`：在本机验证扫码提醒（弹图、响铃）确实到得了人眼前。
- `scripts/desktop-selftest.mjs`：用一次性的夹具验证桌面控制台的窗口、托盘、二维码窗口和服务启动，不碰真实账号。
- `scripts/build-portable.py`、`scripts/check-portable.py`：生成便携包，做解压烟测并输出校验清单。
- `test/`：本地服务、临时数据库、真实依赖导出和子进程的测试。

### 验证记录

- `docs/verification/`：本次运行的原始验证记录。
- `docs/verification/v0.2.0/`：上一轮增强后的测试与运行记录。
- `docs/verification/v0.3.0/`：上一轮签名接入改进的完整回归与运行记录。
- `docs/verification/v0.4.0/`：命令 profile、预检网络隔离与完整回归记录。
- `docs/verification/v0.5.0/`：功能扩展、自定义脚本、离线终止及完整回归记录。
- `docs/verification/v0.6.0/`：风险面收敛、策略校验与 Worker 拦截路径的完整回归记录。
- `docs/verification/v0.7.0/`：干净下线、指数退避、下线诊断与完整回归记录。
- `docs/verification/v0.8.0/`：3.2.35-54395 身份升级、读缓存与读预算、实号登录与签名形态对比记录。
- `docs/verification/v0.9.0/`：验证挑战道（设备确认原地应答）、24 小时验证预算、Worker 级验收，以及 2026-12-04 的实机会话记录；未单独发布，随 v0.10.0 发布。
- `docs/verification/v0.10.0/`：仅保留 Acidify 后端、扫码提醒（技术路线 v5）、便携包的构建与 Windows 烟测，以及完整回归记录。
- `docs/verification/v0.11.0/`：四个发布目标（Windows / macOS / Linux / Android）、按运行端内嵌签名服务、每个归档独立的 `README.md`，以及 **WSL2 上 `platform_consistent: true` 的实测**与六个归档的校验和。
- `docs/verification/v0.12.0/`：Qzone 改走 `user.qzone.qq.com` 的 PC 网页 CGI 并补齐浏览器请求头、图片下载共用同一 UA、私有网络允许明文 `ws`，311 条回归与六个归档的校验和，以及 2026-12-05 WSL2 实机会话的下线记录（技术路线 v6）。
- `docs/verification/v0.13.0/`：第四轮静态分析落地的签名口径（`signScope: OFFICIAL_ENGINE_LIST` 与名单数据）、签名口径台账与 `pnpm report` 对照、桌面控制台入库、worker 启动失败取码修复，以及 325 项回归。
- `docs/verification/v0.14.0/`：看门狗改读账号冷却、被拒启动不计失败、挑战通道顺序、空 push 口径、`pnpm report --sessions`、outbox 上限与桌面托盘的完整性级别；334 项回归，以及六个归档（桌面五个内嵌签名模块）的大小与 SHA-256。
- `docs/round4-conformance.md`：第四轮静态分析的落点——官方签名引擎自带名单（可选 `signScope` 口径）、没有刷票子系统、五条 `trpc.o3.*`、签名入口自检 flag，以及 8 条差异里哪 7 条改不动。
- `docs/verification/v0.13.0/round4-signing-scope.md`：本条落地的原始输出（名单提取自检、编目服务判定、回归）。
- `research/2026-12-01/phase3/`：此前静态证据和接入边界草案；其中“尚未编写”描述的是当时的研究阶段。

> [!NOTE]
> 接口依据为前期保存的 OneBot v11 规范及本次安装包的实际 `.d.ts`，不是仅依赖宣传说明。Acidify 的许可为 GPL-3.0-only；分发包含它的程序前需要处理相应许可义务，本原型目前为私有探索项目。
