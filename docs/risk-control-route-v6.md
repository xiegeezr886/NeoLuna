# 技术路线 v6：五次踢线之后，本地可调项已经逐一试过

日期：2026-12-05。本文记录 [v5](risk-control-route-v5.md) 的第一个实号样本，并把它和此前四次下线放进同一张表。它不新增机制，也不改 v3–v5 的协议与策略代码；唯一的代码改动在诊断（§5.1）。它回答的是第六轮提出的同一个问题——"当前版本仍然会触发风控，下一步改什么"——答案是：**在 Acidify 自己登录这条路上，已经没有一个本地变量带着"能改变判定"的证据。**

本文关于腾讯内部判定的描述仍是推断；本地只有下线记录、手机端原文和公开可查的同类记录。

## 1. 证据

### 1.1 v5 的第一个实号样本（2026-12-05，WSL2）

环境即 v5 §4 的 R-A：Ubuntu（WSL2，内核 `6.18.58.1-microsoft-standard-WSL2`），主机名与设备名同为 `Monlt11`，AppInfo `Linux / 3.2.35-54395`，签名模块（`dc5209e2…0328`）在同一个 Ubuntu 里以 systemd 运行。预检结果 `platform_consistent: true`、`blockers: []`。

账号 `[ACCOUNT]`，数据目录 `data/live-wsl`（WSL 内）。手机端提示的原文没有归档，本节只依据本地记录。时间均为北京时间：

| 时间 | 事件 | 证据 |
| --- | --- | --- |
| 12:37:43 | 当日第一个凭据签发 | `offline-history.jsonl` 前两行的 `credential_issued_at` |
| 13:02:39–13:03:40 | 两次计划内的启停（各在线 34 秒、25 秒），凭保存的凭据数秒内上线，没有二维码 | `PLANNED_STOP` 两行 |
| 13:14:05 | 主会话上线 | `online_since` |
| 14:30:41 | 续期成功（提前约 7 分钟），没有验证要求 | `renewal.successes=1`、`attempts_24h=0` |
| **14:38:33** | **被踢**：`KICKED_SESSION_EXPIRED`，"你的账号当前登录已失效，请重新登录。" | `last-offline.json` |

三条直接从记录里读出的事实：

1. **零请求也被踢。** `traffic.total=0`，`risk.counts` 全为 0。这次下线与 OneBot 侧的任何读写无关。
2. **服务端仍然没有给可应答的挑战。** `verification.state=idle`，`attempts_24h=0`。
3. **环境已经自洽，判定没有变。** `identity` 块里 `device_name=Monlt11`、`appinfo_platform=Linux`、`worker_host=linux`、`platform_consistent=true`，结局仍是"登录已失效"。

### 1.2 五次下线放在一张表里

| # | 时间 | 承载 | 在线时长 | 被踢时票据年龄 | 记录里的续期 | `risk.counts` 合计 | 分类 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| K1 | 12-03 15:13:02 | Windows | 110 分钟 | 151 分钟 | 无 | 3 | 空推送 |
| K2 | 12-03 15:51:42 | Windows | 3 分钟 | 3 分钟（新扫码） | 无 | 2 | 登录已失效 |
| K3 | 12-03 23:47:56 | Windows | 36 分钟 | 106 分钟 | 无 | 3 | 空推送 |
| K4 | 12-04 14:41:20 | Windows | 327 分钟 | 87 分钟（第 2 次续期后） | 2 次成功 | 17 | 登录已失效 |
| K5 | 12-05 14:38:33 | WSL2 | 84 分钟 | 8 分钟（续期后）；距当日首个凭据 2 小时 00 分 50 秒 | 1 次成功 | 0 | 登录已失效 |

K1–K4 在 `data/live-[ACCOUNT]-54395/`，K5 在 WSL 内的 `data/live-wsl/`。读数：

1. **没有固定边界。** 在线 3–327 分钟，与 `pnpm report` 对同一份历史的读数一致（"更像评分判定"）。K5 与当日首个凭据相隔 2 小时 00 分 50 秒只是一个样本，不足以当成规律。
2. **可应答的挑战一次都没有出现过。** 挑战道上线后的两次下线（K4、K5）`attempts_24h` 都是 0。对这个账号，服务端不要求确认，直接终止会话。
3. **行为层与这一类下线无关。** K4 是 17 个请求、零拦截，K5 是零请求，结局相同。
4. **换了承载内核，结局相同。** K5 是 v5 要求的环境，下线比 K4 更早。
5. **续期对寿命的作用没有被证明。** K4 是唯一越过 151 分钟的会话，当时开着续期；K5 同样开着续期，在续期后 8 分钟被踢。"续期延长了 K4"与"K4 的票本来就活 327 分钟"两组数据都符合。

## 2. 这个样本不能证明的事

K5 不是对 v5 假设的干净检验，有三处偏差，都指向"这一轮对 v5 偏严"：

| 偏差 | 事实 | 与 v5 的预期 |
| --- | --- | --- |
| 新设备 | WSL 的 `guid_prefix` 是 `540a5313`，Windows 侧是 `6460fc54` | v5 §3.1 预期"同一 GUID 的设备改名，不新建档案"。`bootstrap-neoluna.sh` 建的是新数据目录，`scripts/migrate-account-profile.js` 只重绑安全档案，不迁移会话，所以 WSL 首次登录时新建了设备 |
| 连续重登 | 37 分钟内登录 4 次（12:37、13:02、13:03、13:14） | v5 §8.5 写明"不要在被判风险设备后立刻重登" |
| 账号状态 | 前一天刚被判定"设备存在外挂" | 设备级标记是否随账号延续，本地看不到 |

所以 K5 证明的是：**对一个已被判定过的账号，在一个全新的设备上，环境自洽不足以改变结局。** 它没有回答"从未被标记的账号在自洽环境里会不会被同样对待"。要分开"账号已被标记"与"路线固有"，只能用另一个从未接过第三方协议的账号做一次对照——代价是那个账号也进入同一种判定，这一步只能由运维者决定。

## 3. 签名链路复核（2026-12-05，只读）

复核的起因：v2 把第 5 层（签名上下文）记为"改不动"，但此前没有一轮真的核对过本地签名与官方客户端的差别。复核对象是已安装的固定核心、本地签名器源码和 `research/` 里保存的上游源码。

| 检查项 | 结果 | 结论 |
| --- | --- | --- |
| 请求与响应字段 | 本地 `legacy` 是 `{cmd, seq, src}` → `{sign, token, extra}`；Lagrange.Core 的 `DefaultBotSignProvider.GetSecSign` 提交的正是 `cmd/seq/src`，`token`、`extra` 默认空串（`research/…/lagrange-default-signer.cs.txt` 第 578–599 行） | 与上游 PC 协议的默认契约一致 |
| "V2 / sec 接口"是不是更强的签名 | 核心内置的 `LagrangeUrlSignProvider` 与 Milky 的 `HttpSigner` 多提交 `uin/guid/qua`，读回 `sec_sign/sec_token/sec_extra`；但上游默认签名器不带这三项也产出同样的三个字段 | 这是签名服务的 HTTP 形状，没有证据表明存在第二层与账号绑定的签名。核心对旧接口标注的 deprecated 不代表本地签名更弱 |
| `token`/`extra` 恒为空 | 本地签名器固定返回 `token_bytes: 0, extra_bytes: 0`（`docs/verification/v0.8.0/signer-contract-54395.json`） | 与上游默认值一致；官方客户端在这个构建上是否发送非空值，本地观测不到 |
| 是否多签 | `src/backends/signing-policy.json` 固定了核心的 Linux/Mac 命令白名单，启动时核对工件哈希与内嵌列表 | 已知命令不会带上官方客户端不带的签名 |
| 模块初始化 | 安全组件是打包过的：`qsecurity`、`snowflake`、`sec.qq.com`、`QSecAjd` 在模块里作为明文各出现 0 次 | 初始化契约无法从字符串得到；本地签名器只调用固定的一个入口函数 |

结论：**没有发现本地签名链路的缺陷，也没有发现可以改进的抓手。** 第 5、6 层的判断维持 v2 的结论，现在的依据是核对过，而不是未核对。

没有做、也不建议做的两件事：接入第三方或公开的签名服务（它会经手每一个包，且无法审计）；逆向打包的安全组件（工作量不可估，且对一个已被标记的账号没有可验证的收益）。

## 4. 上游的同类记录

Lagrange.Core 讨论区 [#849](https://github.com/LagrangeDev/Lagrange.Core/discussions/849)（2025-05-28）报告的是同一种现象："在挂 Lagrange 一段时间后，被强制踢下线了（几乎每天一次），再次登录无法快速登录（-10003），只能扫码登录。"日志里会话注册返回 `-10003`（"身份验证失败，请你重新登录"），EasyLogin 返回 `140022015`，然后回退到二维码。该帖没有回复。

它能说明的只有两点：这不是本项目独有的问题；上游没有公开的解法。它不能说明本账号的下线原因相同。

## 5. 结论

| 层 | 实号是否试过 | 结果 |
| --- | --- | --- |
| 1 行为画像 | 是 | K5 零请求仍被踢；与这一类判定无关 |
| 2 传输与网络指纹 | 是（K5） | Linux 内核发出、主机名一致，仍被踢 |
| 3 设备档案 | 是（K5 为新设备） | 新旧设备结局相同 |
| 4 票据生命周期 | 是（K4、K5） | 续期技术上是成功的，对寿命的作用未证明 |
| 挑战应答（v3/v4） | 上线后两次下线 | 服务端从未下发 `140022011` |
| 5 签名上下文 | 只读复核 | 与上游默认契约一致，无本地抓手 |
| 6 客户端身份 | — | 不可改 |

手机端的判定理由是设备级的定性描述（v5 §1.1）。五次下线之后，能对上这个描述、又还没被排除的，只剩"会话由谁产生"本身：协议实现与签名上下文不在官方客户端进程里。这一项不在本仓库能改的范围里。

**因此这一轮不改协议与策略层。** v3–v5 的机制保留：它们处理的是"服务端愿意给一次确认机会"的情况，并且在每次下线时留下可归因的记录。`PLATFORM_MISMATCH` 的硬拦截也保留——它是对的，只是它不是改变判定的那一项。

### 5.1 诊断：不再把零请求的下线引向行为层

`pnpm report` 原来只要会话开着 `acidify.risk` 且没有配置时段，就输出"限制到白天是最强的行为杠杆"。K5 是零请求，这条建议对它不成立。现在被服务端结束、且 `risk.counts` 合计为 0 的会话不再输出这类建议，改为指出这一类下线与行为限额无关。改动在 `scripts/session-report.js`，用例在 `test/session-report.test.js`；对 WSL 数据目录的实际输出：

```text
Local risk budget   read 0, message 0, management 0, sensitive 0, blocked 0
- This session made no requests and the server still ended it. Behaviour limits do not separate this class of kick; see docs/risk-control-route-v6.md.
```

从 Windows 侧读 WSL 的数据目录：`pnpm report --data //wsl.localhost/Ubuntu/home/Neoluna/NeoLuna/data/live-wsl`。

## 6. 三条真实的出路

| 出路 | 这一类判定 | 代价 |
| --- | --- | --- |
| **A. 继续 Acidify 自己登录** | 每 2–6 小时一次下线；恢复要扫码（上游记录，本地未观测，见 §7） | 下一轮本地调优没有带着证据的方向 |
| **B. 会话由官方客户端产生** | 结构性消失：登录、心跳、签名都由官方客户端自己完成 | 违反本项目"纯外置、不注入"的边界；换来的是行为层的封号面（SnowLuma 源码记载的 `0xfe7_3` 扇出 >1k/h → 封号 7 天），这一层本网关已有读缓存与读预算 |
| **C. 官方机器人接口** | 结构性为零 | 群内被动响应为主，没有个人身份、主动私聊和 QQ 空间 |

如果需求是"不用每隔几小时扫码一次"，A 交付不了，再走一轮也交付不了；B 保得住个人号的能力，C 是零风控。B 与 C 都是产品决定，不是代码决定：`upstream` 后端已在 0.10.0 移除，是否恢复由运维者定。

## 7. 如果继续走 A：下一次踢线时的三个观测

不需要新机制，只利用已有的记录。

1. **被踢后只重启一次，看是否免扫码。** 12-05 的三次计划内重启都是凭保存的凭据数秒内上线；被踢之后凭据是否还有效，本地从未观测过。重启后没有出二维码就上线，说明每次下线不一定需要人；出了二维码，就与上游记录一致，每次下线都要扫一次。
2. **不要连续重登。** K2 是 3 小时内登录 5 次之后的一次新扫码，3 分钟即被踢。
3. **可选：关掉续期跑一次。** 不续期的会话在票据年龄 106–151 分钟时被踢；关闭 `sessionRenewal` 的会话若越过 151 分钟，说明 K4 的 327 分钟与续期无关，续期只是每两小时多一次服务端登录。

这三项都要消耗登录，其中第 1 项在下一次下线后本来就会发生。

## 8. 不要再做的事

- 调 `verification.*`。服务端没有下发过挑战，这些参数没有被用到过。
- 为这一类下线恢复或新增本地限额。K5 是零请求。
- 再换一种承载环境（裸机、桥接网卡的虚拟机）并期待不同的结局。内核这个变量已经由 K5 覆盖。
- 快速重登循环，无论手动还是自动。

## 9. 与 v3 / v4 / v5 的关系

| 议题 | v3 | v4 | v5 | v6 |
| --- | --- | --- | --- | --- |
| 触发证据 | 手机安全提示 | 同 v3 | "设备存在外挂"弹窗 | 同 v5，加 WSL2 实号样本 |
| 主要假设 | 验证要求没人接 | v3 的实现没接上 | 判定在设备身份 | 本地可调项已逐一试过，均不改变结局 |
| 平台一致性 | 警告 | 警告 | 硬拦截 | 保留；已试，不充分 |
| 续期 | 验证传感器 | 默认开启、去机械化 | 同时是一次服务端登录 | 对寿命的作用未证明 |
| 结论 | 验证不等于掉线 | 减少验证被触发的概率 | 换承载内核 | 这条路的上限已被实号触及 |

v5 §2 的预测——"要真正改变判定，只能换承载内核"——没有得到它的第一个样本的支持。

## 10. 相关文件

- 实号记录：[v0.12.0 实机记录（WSL2）](verification/v0.12.0/live-2026-12-05-wsl.md)
- `data/live-wsl/`（WSL 内）：K5 的 `last-offline.json`、`offline-history.jsonl`、`session-health.json`、`traffic.json`
- `data/live-[ACCOUNT]-54395/offline-history.jsonl`：K1–K4
- `src/backends/signer.js`、`src/backends/signing-policy.js`、`signer/server.py`、`signer/native.c`：签名链路
- [v5](risk-control-route-v5.md)、[v4](risk-control-route-v4.md)、[v3](risk-control-route-v3.md)、[v2](risk-control-route-v2.md)
- [个人号接入路线与稳定性调整](personal-account-stability.md)

## 11. 会话节奏与看门狗（2026-12-06 起）

两次被踢（12-05 14:38:33、12-06 01:38:49）都发生在一次**成功续期**之后的 8 分钟与 22 分钟，而四次计划内重启没有一次被追罚。据此先把「节奏」从 0 调到人类区间，再观察被踢时刻是否随之后移。

`acidify.safety`（`config.wsl.local.json`，2026-12-06 09:19 起生效）：

| 项 | 值 | 作用 |
| --- | --- | --- |
| `loginMinIntervalMs` | 45000 | 两次登录之间至少 45 秒，被踢后不能立刻重连 |
| `offlineCooldownMs` | 120000 | 下线后冷却 2 分钟，连续下线按 2 倍递增 |
| `maxOfflineCooldownMs` | 1200000 | 递增上限 20 分钟 |
| `shortSessionMs` | 300000 | 短于 5 分钟的会话算「被拒」而不是「过期」 |
| `loginsPerHour` | 2 | 一小时内最多两次登录 |
| `rpcMinIntervalMs` / `mutationMinIntervalMs` / `mutationsPerMinute` | 500 / 3000 / 10 | 读写与写操作的最小间隔 |
| `duplicateWindowMs` / `unknownCooldownMs` | 60000 / 60000 | 重复 RPC 去重窗口、未知错误后的冷却 |

看门狗 `scripts/gateway-keepalive.sh`，由 systemd 单元 `neoluna-gateway-keepalive.service` 常驻（`enabled`、`Restart=always`）：

- 会话满 110 分钟主动重启（计划内下线，而不是等服务器踢）；
- 网关不在时启动它，但两次启动间隔不少于 5 分钟，且尊重安全策略给出的 `login_not_before`；
- 只读写本地文件、启动本地进程，不向账号发任何请求；
- 每一步都写进 `data/live-wsl/keepalive.log`。

判读：`offline-history.jsonl` 里下一次 `KICKED_SESSION_EXPIRED` 的时刻和 `credential_age_ms` 是这套参数有没有用的唯一判据；若被踢时刻仍紧跟在续期之后，下一步就做「关掉续期」的 A/B。

§8 第一条针对的是「靠限额改变判定」——这一点仍然成立：K5 是零请求，限额改不了服务端的判断。这里的限额不指望改变判定，它只做两件事：别把「被踢 → 秒重连」这个模式暴露出去；给计划内重启一个节奏。判据仍然是下一次被踢的时刻与当时的 `credential_age_ms`。

### 11.1 其余几项（2026-12-06 09:3x 落实）

| 项 | 状态 | 说明 |
| --- | --- | --- |
| 续期 A/B | **`sessionRenewal.enabled: false`** | 两次被踢都紧跟一次成功续期（+7.9 min、+21.9 min）。关掉后续期不再发生，若被踢时刻不再集中在这类窗口、而是跑到自然 TTL，就能定性。判据见 §11 末。 |
| 读预算 | **`readBudget.enabled: true`**（15 成员 / 8 资料 / 15 列表，每分钟） | 官方客户端不会像脚本那样连续走成员列表。 |
| 出口 IP | `122.238.147.195`（2026-12-06 09:35 实测） | 会话期间保持不变；换网/VPN 会改变这个变量。 |
| 设备身份 | `device_name=Monlt11`、`guid_prefix=540a5313`、`platform_consistent=true` | 保持不动：不清 `data/live-wsl`、不换数据目录、不改 `deviceName`，否则服务端会当成新设备（12-05 那次 GUID 从 `6460fc54` 换成 `540a5313` 就是重建）。 |
| 并发 | `account_lock=true`、`profile_bound=true` | 同一数据目录不会有两个网关；手机/PC 端登录这个号仍会把它挤下线。 |

以上都要等网关重启才生效（配置在启动时读入）。看门狗会在会话满 110 分钟（09:19:41 起算，约 11:09:41）做计划内重启，届时新参数与新代码一起加载。

有意**没有**做的一件事：把 Windows 工作树（0.13.0）的 `src/` 同步进 WSL 这份。0.13.0 含一轮签名 scope 的改动（`docs/verification/v0.13.0/round4-signing-scope.md`），把它和续期 A/B 同时上，观察到的任何变化都分不清是哪一个引起的，而且签名 scope 直接作用在这个实号上。要同步应当单独做、单独观察。

### 11.2 续期 A/B 的结果：续期不是触发器（2026-12-06 10:45）

| 段 | 续期 | 在线 | 被踢时凭据年龄 | 结局 |
| --- | --- | --- | --- | --- |
| 09:21:23–10:45:02 | **关闭**（`successes: 0`、`next_at: null`） | **56 分钟** | **117 分钟**（08:47 那张，全程未换） | `KICKED_SESSION_EXPIRED` |
| 09:19:41–09:19:38 之前各段 | 开启 | 84 / 130 分钟 | 7.9 / 21.9 分钟 | 同样被踢 |

关掉续期既没有延长会话（56 min 比之前更短），也没有改变结局；本地信号依旧干净（`retries=0`、`heartbeat_failures=0`、read/management/sensitive 全 0、8 条消息）。§11 里「续期可能是触发器」的猜测据此否掉，续期已于 11:2x 重新打开（`enabled: true`，下一次约 12:50）。

### 11.3 一个误报：`CORE_INIT_FAILED` 其实是登录预算

11:14–11:19 之间的连续重启把 `loginsPerHour: 2` 用满后，worker 在 `AccountSafety.beginLogin` 抛 `LOGIN_BUDGET`，而 `acidify-worker.js` 的映射表里没有这个码，于是被报成 `CORE_INIT_FAILED` / “Protocol worker exited before ready”，看起来像环境坏了。已把 `LOGIN_BUDGET` 加入映射（两棵树都改了），以后日志会直接写「Local login budget reached」。教训：排查「起不来」时先看 `session-health.json` 的 `logins_last_hour`，不要被 `CORE_INIT_FAILED` 误导。

### 11.4 换承载内核：本机条件

`Get-VMSwitch` 不存在（未启用 Hyper-V 管理工具），没有 TAP/Wintun 适配器，没有 Docker；网络只有 WSL 的 `vEthernet`、WLAN（192.168.2.6，出口 122.238.147.195）和 UsbNcm。要把「真正 Linux 的 TCP/IP 栈」送到服务端面前，三条路：装 TAP-Windows 驱动并用 Windows 桥接把 QEMU 客机接到物理网段；启用 Hyper-V 建外部交换机跑 VM；或换一台真的 Linux 机器/云主机。三者都要动本机网络或管理员权限，尚未执行。

### 11.5 看门狗的三条规矩（2026-12-06 12:50 定稿）

1. **`awaiting_user` 不动。** 二维码停在屏幕上时重启网关，等于把已经举到人眼前的码换掉。原来的实现把「不是 online」都当成「没有会话」，12:43 就在扫码期间把码换了一次；现在只有 `offline`/`stopped` 才进入 180 秒宽限后的重启逻辑。
2. **重启看门狗不能杀掉网关。** 网关是看门狗服务 cgroup 的子进程，`systemctl restart` 默认会连带杀死它——12:44 那次已经扫码上线的会话就是这么没的。单元里加了 `KillMode=process`（仓库中保存为 `scripts/neoluna-gateway-keepalive.service`）。
3. **登录上限按「需要扫码」来定。** 2 次/小时在二维码流程下太紧：一张没人扫的码 + 一次重试就把整小时锁死（12:2x–13:2x 连续 `LOGIN_BUDGET`）。现在 `loginsPerHour: 4`、`loginMinIntervalMs: 60000`，仍然是有上限的节奏，但够一次扫码和几次重试。

`LOGIN_BUDGET` 现在会以自己的名字出现在日志里（见 §11.3），看门狗也会读 `login_not_before` 等着，不再撞墙。

### 11.6 续期节奏原来比你设的短得多（2026-12-06 13:10）

`sessionRenewal.intervalMs` 是 2 小时，但 `nextAtDelay()` 会被 `ttlHint()` 拉低：它取历次会话里**已存活过的最短票据寿命**的 80%。最近几次会话都提前结束，这个提示就把续期压到约 **30 分钟一次**——而每次续期在服务端看来都是一次登录。13:09 观察到的 `next_at` 距凭据签发只有 30 分钟，就是这么来的。

修法：`sessionRenewal.minIntervalMs`（新增，默认 0 = 不设下限）。部署里设为 **90 分钟**：

```json
"sessionRenewal": { "enabled": true, "intervalMs": 7200000, "minIntervalMs": 5400000, "jitterMs": 600000, … }
```

`nextAtDelay()` 现在是 `max(60s, minIntervalMs, base - jitter)`；抖动仍然只会提前、不会推后。测试补了两条（下限生效、下限大于间隔时报错），全量 `node --test` 327 项全过。它在下一次网关启动时生效（看门狗的计划内重启或下一次被踢）。
