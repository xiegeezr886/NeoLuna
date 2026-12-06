# 风控触发原因的静态分析（2026-12-06）

本文只读本地代码、配置、会话记录与日志，不登录、不发包、不改任何线上文件。对象是 `data/live-2217743445-54395/`（Windows，K1–K4）与 WSL 内 `data/live-wsl/`（K5 起）两份实号数据，以及 `@acidify/core` 1.7.3、本地签名器与 `wrapper.node` 3.2.35-54395 的既有静态证据。

**结论先行：**

1. 17 条会话记录里 10 次由服务端终止、7 次计划内停止，没有一条能归因到"会话内做了什么"——零请求、零拦截、零心跳失败照样被终止。（§11 补到 20 条：12 次终止、8 次计划内停止。）
2. 时间上唯一稳定的结构是**"新票产生 → 短时间被终止"**：扫码新票 2.1 / 3.1 分钟，续期新票 7.9 / 14.8 / 21.9 / 86.9 分钟，而复用旧票的会话能活 20.8 / 36 / 56 / 110 分钟。这说明服务端在**登录/换票这一刻**重新评估了设备，之后只是把评估结果执行下去。**（§11 用晚间 8 条被踢样本重算，这个三层排序不再成立；仍成立的是"续期后 44 分钟内终止 4/4"。）**
3. 评估的输入不是单点，而是"这台设备是不是官方客户端"的一组逐包特征。可静态定位的差异有 8 条（第四轮已列），其中 7 条在 core 与 `wrapper.node` 内；本地唯一还能改、且从未启用过的是**多签 50 条**（`signScope: OFFICIAL_ENGINE_LIST`）。
4. 12-06 新增了一条本地可见、但此前没有被当成变量的东西：**凭据失效后看门狗在 "down" 状态下每 30–300 秒启动一次网关**。当天共 26 次启动，其中 **7 次真正到达二维码请求**（`messages.sqlite` 的 `diagnostics` 表可逐条核对），5 次无人扫就过期；11:43–12:43 每 5 分钟一次的那批被本地预算挡在发包之前。这不是"改参数"，而是把"被踢 → 重新登录"这个模式反复摆到登录服务面前。
5. 同日第二轮取证（§7）把"设备档案"落到常量上：`osVer` 写死 `Ubuntu 22.04.4 LTS`、`DeviceInfo` 只有 5 个字段、心跳 10 s/270 s（官方 < 90 s）、SSO 单地址 `msfwifi.3g.qq.com:8080`；而 152 MB 官方模块的字符串层**没有**外挂检测实现——判定不在可读代码里。
6. 第三轮反汇编（§9）排除了最后一条"本地可产生额外信号"的通道：`libbugly`（腾讯 Bugly NDK）虽然会采集进程 cmdline/maps 并上报，但 `InitBuglyManager` 的唯一调用点不在 `.init_array`，只经 QQ 初始化回调触发；签名器只 `dlopen` + 直调签名入口，**从不初始化它**。模块自检 flag 也不进入签名产物。
7. 全量反汇编（§10）产物 26.4M 行 / 1.2 GB，确认签名引擎与环境采集被编译进同一个 3.4 MB CFF 分发器（0x68110f8–0x6ebe0e0，修正了"0x68110d0 起"的旧说法），但无法证明签名路径会执行采集。**问题清单因此收敛到 7 条本地实现项**，第一优先是停掉看门狗的重启—索码循环。
8. 22:15 复算（§11）：晚间新增两次终止（19:44 在线 132.4 分钟、21:36 在线 50.3 分钟），"扫码最短命"的分层被 50.3 分钟那次打掉一半；看门狗从 20:47 起改为读账号安全态、不再每 30–300 秒重启（17 条 hold、20:44 后无自动启动）；签名口径 22:10 起切到 `OFFICIAL_ENGINE_LIST`，但静态上 `wtlogin.*` / `SsoNTLogin*` 属受保护命令、永远附签，这个开关碰不到登录与续期包。

---

## 1. 证据集

### 1.1 17 条会话记录

时间均为北京时间。类别列省略 `KICKED_` 前缀（`SESSION_EXPIRED` = `KICKED_SESSION_EXPIRED`，`NO_TEXT` = `KICKED_NO_TEXT`）。`票龄` = 会话结束时距**当时凭据签发**的时间；`在线` = 会话从上线到结束。完整原始行在 `data/*/offline-history.jsonl`。

| # | 环境 | 结束 | 上线 | 在线 | 票签发 | 票龄 | 类别 | push |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | WIN | 12-03 15:13:02 | 13:23:17 | 110m | 12:42:28 | 151m | UNCLASSIFIED | 空 |
| 2 | WIN | 12-03 15:51:42 | 15:48:35 | **3.1m** | 15:48:34 | **3.1m** | SESSION_EXPIRED | 登录已失效 |
| 3 | WIN | 12-03 23:47:56 | 23:11:56 | 36m | 22:01:26 | 107m | UNCLASSIFIED | 空 |
| 4 | WIN | 12-04 14:41:20 | 09:14:24 | 327m | 13:14:24 | 87m | SESSION_EXPIRED | 登录已失效 |
| 5 | WSL | 12-05 13:03:13 | 13:02:39 | 0.6m | 12:37:43 | 26m | PLANNED_STOP | — |
| 6 | WSL | 12-05 13:03:40 | 13:03:15 | 0.4m | 12:37:43 | 26m | PLANNED_STOP | — |
| 7 | WSL | 12-05 14:38:33 | 13:14:05 | 84.5m | 14:30:41 | **7.9m** | SESSION_EXPIRED | 登录已失效 |
| 8 | WSL | 12-05 23:27:16 | 23:21:23 | 5.9m | 23:21:23 | 5.9m | PLANNED_STOP | — |
| 9 | WSL | 12-05 23:28:01 | 23:27:19 | 0.7m | 23:21:23 | 6.6m | PLANNED_STOP | — |
| 10 | WSL | 12-06 01:38:49 | 12-05 23:28:05 | 130.7m | 01:16:53 | **21.9m** | SESSION_EXPIRED | 登录已失效 |
| 11 | WSL | 12-06 09:19:38 | 08:47:51 | 31.8m | 08:47:50 | 31.8m | PLANNED_STOP | — |
| 12 | WSL | 12-06 09:48:56 | 09:19:41 | 29.2m | 08:47:50 | 61.1m | PLANNED_STOP | — |
| 13 | WSL | 12-06 10:45:02 | 09:49:00 | 56m | 08:47:50 | 117m | SESSION_EXPIRED | 登录已失效 |
| 14 | WSL | 12-06 11:07:24 | 11:00:08 | 7.3m | 11:00:07 | 7.3m | PLANNED_STOP | — |
| 15 | WSL | 12-06 11:40:20 | 11:19:31 | 20.8m | 11:00:07 | 40.2m | SESSION_EXPIRED | 登录已失效 |
| 16 | WSL | 12-06 13:29:33 | 12:57:51 | 31.7m | 13:14:44 | **14.8m** | SESSION_EXPIRED | 登录已失效 |
| 17 | WSL | 12-06 14:44:38 | 14:42:29 | **2.1m** | 14:42:29 | **2.2m** | NO_TEXT | 空 |

统计（`node scripts/session-report.js --data data/live-wsl` 的实际输出）：13 个 WSL 会话、6 次被踢、7 次计划内停止、被踢会话中位 56 分钟、在线时长变异系数 **0.792**、判读 `variable`（更像评分判定）。`ticketLifetimeHint` 取到的最短边界是 40 分钟（第 15 条），续期因此被压到 32 分钟一次——这正是 v6 §11.6 记的那件事。

### 1.2 12-06 当日事件序列（`data/live-wsl/gateway.log`、`keepalive.log`）

去噪后只有这些事件（`OneBot transport: connection_error` 每 3 秒一行，与风控无关）：

| 时刻 | 事件 |
| --- | --- |
| 08:47:50 | 凭据签发，上线（第 11 条会话） |
| 09:19:38 | 计划内停止（会话 31.8 分钟；看门狗 09:19:42 才进入 watch、并未启动，这是一次手动重启，用来加载 09:19 的安全参数） |
| 09:48:56 | 再次计划内重启 |
| 10:45:02 | 被踢（票 117 分钟、在线 56 分钟、续期关闭） |
| 11:00:07 | 新凭据（扫码） |
| 11:07:24 | 计划内停止 |
| 11:19:31 | 复用 11:00:07 的票上线 |
| 11:40:20 | 被踢（票 40.2 分钟、在线 20.8 分钟） |
| 12:57:51 | 上线（复用旧票） |
| **13:14:44** | **续期成功**，`next_at` 13:39:19（+24.6 分钟） |
| **13:29:33** | **被踢**（续期后 14.8 分钟） |
| 13:52:24 | 启动 → `CORE_TRANSPORT_RETRY` → `awaiting_user` → **生成二维码**（凭据已失效） |
| 14:36:23 | 启动 → 二维码 |
| **14:41:32** | 启动 → `CORE_TRANSPORT_RETRY` → 二维码；**14:42:29 扫码上线** |
| **14:44:38** | **被踢，push 为空**（在线 2.1 分钟） |
| 14:47 起 | `LOGIN_COOLDOWN` 反复，`loginsPerHour: 4` 用满 |

两个代码事实：

- `13:14:44` 的 `next_at` 只隔 24.6 分钟，说明当时进程里的 `session-renewal.js` 还是旧版（无 `minIntervalMs` 下限）。`14:42:29` 的 `next_at` 是 +90 分钟，说明 14:41 启动加载了 13:11 改动后的文件。**13:10 的配置修复在 13:29 那次被踢时尚未生效。**
- 13:29 被踢之后，每次启动都直接进入 `awaiting_user`，说明服务端拒绝了 EasyLogin、A1 已失效。这与 Lagrange.Core [#849](https://github.com/LagrangeDev/Lagrange.Core/discussions/849) 的 `-10003` / `140022015` 记录同型：**被踢 = 登录态被吊销，恢复只能扫码**。

### 1.3 线上配置基线（`config.wsl.local.json`，12-06 13:10）

```json
"signer": { "url": "http://127.0.0.1:8080/", "format": "legacy",
            "protocolVersion": "3.2.35-54395",
            "unsignedProfile": "linux-54395-basic", "unsignedCommands": [] }
```

- `signScope` **缺省** → 线上口径是 `ALL_COMMANDS`：除了 profile 的 9 条免签命令，**其余一律附签**，包括官方引擎名单里没有的那 50 条。WSL 侧的 `signing-policy.js` 还是旧版（无 `signatureRequired`、无 `OFFICIAL_ENGINE_LIST`），与 v6 §11「没有把 0.13.0 的 `src/` 同步进 WSL」一致。
- `unsignedProfile` 生效：`OidbSvcTrpcTcp.0xfd4_1 / 0xfe5_2 / 0xfe7_3 / 0xfe1_2 / 0x9154_1`、`StatusService.Register`、`Heartbeat.Alive`、`SsoHeartBeat`、`HttpConn.0x6ff_501` 这 9 条**不签名**（`src/backends/unsigned-profiles.js:27`、`src/backends/signer.js:21`）。
- `acidify.risk` 关闭（`enabled: false`），`readBudget` 开启。

---

## 2. 触发点分解

把一次会话拆成四个服务端决策点，每条记录归档到其中一个：

| 决策点 | 服务端看到的输入 | 对应记录 | 观察 |
| --- | --- | --- | --- |
| **D1 扫码登录**（`wtlogin.trans_emp` → `wtlogin.login`） | AppInfo、GUID、设备名、**登录 TLV 全集**、签名 | 2、17 | 上线后 **3.1 / 2.1 分钟**被终止；两次都是刚扫完码的新票 |
| **D2 上线登记**（`StatusService.Register`） | 4 字段登记包、首个心跳、首包时序 | 无法单独观测（终止点不在上线瞬间） | 登记包结构见 §3 第 4 条 |
| **D3 会话期**（心跳 + 业务包） | 心跳节奏、命令集、签名分布、请求频率 | 1、3、4、7、10、13、15、16 | 零请求（第 7 条）也终止；WSL 的 6 次被踢里 5 次 `retries=0`、`heartbeat_failures=0` |
| **D4 续期**（`EcdhService.SsoNTLoginEasyLogin`） | 与 D1 同一套设备信息 + 旧票 | 4（+87m）、7（+7.9m）、10（+21.9m）、16（+14.8m） | 每次续期在服务端就是一次登录，终止紧跟其后 |

**关键对照**（按"上线到终止"的在线时长；第 10 条全程 130.7 分钟但中途续期，归入续期组）：

- 扫码新票：**2.1、3.1** 分钟（第 2、17 条）。
- 续期新票：**7.9、14.8、21.9、86.9** 分钟（第 7、16、10、4 条）。
- 复用旧票上线（不产生新票）：**20.8、36、56、110** 分钟（第 15、3、13、1 条）。

三组的中心明显分层：扫码 < 续期 < 旧票。**产生新票的动作把"下次终止"拉近了。**

样本量小（各 2–6 条），这只能作为假设，不能当定律。但它和"续期 = 一次登录（v5 §1.2）"、"EasyLogin 被拒后只能扫码（#849）"两条独立证据同向。

---

## 3. 静态差异清单

按"服务端可见性"排序。前 8 条来自第四轮静态分析（`docs/round4-conformance.md` §1），第 9–10 条是本次补充。

| # | 差异 | 官方对照 | 可见性 | 本地可改 | 现状 |
| --- | --- | --- | --- | --- | --- |
| 1 | **多签 50 条**：核心能发的 80 条出站指令里，50 条不在官方引擎名单，本地仍附签 | 官方引擎名单并集 167 条（`official-sign-list.json`） | 逐包 reserve 字段 24 | **能**（`signScope: OFFICIAL_ENGINE_LIST`） | **未启用**；零业务会话里只碰到主动下线的 `StatusService.UnRegister` |
| 2 | **无刷票子系统**：换票 = 一次完整 EasyLogin（`SsoNTLoginRefreshTicket` 从不发送） | 54395 有 5 处 `.text` 引用 + 整套定时器日志 | 登录频率与票据年龄分布 | 不能（核心无 proto） | 记录 |
| 3 | **五条 `trpc.o3.*` 从不发送**：`SsoEstablishShareKey`、`SsoSecureA2Access`、`SsoReport` 等 | 官方 fekit 初始化时发出（KuimiVM #12 日志） | 缺失即差异（官方有、本地没有） | 不能（无 proto） | 记录 |
| 4 | **登记包**：`StatusService.Register` 只填 4 字段，官方用 `RegisterProxy.SsoInfoSync` | 两版二进制都有完整串 | 上线第一包 | 不能（core 写死） | 记录 |
| 5 | **心跳**：固定 10 s / 270 s、无抖动、丢弃服务端下发 Interval | 官方有 `Heartbeat.Ping` 与两个定时器 | 时序 + 报文形态 | 不能（core 调度） | 记录 |
| 6 | **签名器无初始化**：不建 o3 信道，`token`/`extra` 恒空，自检 flag 落 1 | 官方 fekit 初始化链（ChannelManager → o3 channel） | 逐包签名字段 | 不能（`wrapper.node` 内部） | 记录 |
| 7 | **设备档案与逐包常量写死**：`Ubuntu 22.04.4 LTS`、trace `00-`、桌面也置 `msgType 32`、单 SSO 地址 | §1.8 各行偏移 | 逐包 | 不能（`GenerateDeviceInfo`/`SsoPacker`） | 记录 |
| 8 | **登录 TLV 缺省值**：tlv141 网络类型写死 `"Unknown"`、tlv124 12 字节全 0、tlv128 brand `""`、tlv318 空 | 官方客户端在同一位置填什么，本地观测不到（D 分册只标到"官方会填真实值"的推断） | 扫码登录（`wtlogin.login`） | 不能（`Tlv.kt`） | 记录 |
| 9 | **空 push 被当成"未分类"**：`KickNTResponse` 只有 `TipsTitle`/`TipsContent`，服务端可以两个都不发 | 同型（NapCat #2027 文案不同、Lagrange #849 无回复） | 只在本机 | 能（诊断口径，不改线上） | 已正确归类为 `KICKED_NO_TEXT`；**不代表没有原因，只代表线上没给文字** |
| 10 | **凭据失效后的重启风暴**：看门狗在"down"状态下每 30–300 秒启动一次网关 | 官方客户端不会在登录态被吊销后连续重登 | 登录服务请求频率（只有越过本地预算的那些才发包） | **能**（停看门狗/手工节奏） | 12-06 共 **26 次**启动；至少 4 次到达二维码（10:59、13:52、14:36、14:41）。11:43–12:43 每 5 分钟一次的那批，keepalive 只记 `gateway down`、没有 `awaiting_user`，说明在到达登录服务前就退出了 |

**第 1 条是唯一还没在实号上试过的开关。** 它改变的是"服务端看到的签名分布"：官方名单外的 50 条从"带签名"变成"不带签名"。风险在于方向——如果官方客户端其实对这 50 条**也签名**（名单消费点未定位，`liveVerified: false`），关掉签名反而更显眼；如果官方确实不签，本地现在就是"多签"，同样是差异。两个方向都不能靠静态证据裁决，只能实号对照。

---

## 4. 因果模型

### 4.1 判定发生在"设备档案"，不在"会话使用"

三条硬约束把行为层排除干净：

- **第 7 条**：零请求、零拦截、`risk.counts` 全 0，84.5 分钟被终止。
- **第 13 条**：续期关闭、8 条消息、56 分钟被终止。
- **第 4 条**：327 分钟、17 个请求、零拦截，仍被终止。

同一账号在 Windows / WSL2、旧 GUID / 新 GUID、开续期 / 关续期下结局一致（v6 §1.2 五次合表 + 本次 17 条）。**"会话怎么用"不是自变量。**

### 4.2 新票 = 重新评估

扫码（D1）与续期（D4）都会让服务端重新拿到一整套设备信息（TLV + AppInfo + GUID + 签名上下文）。§2 的三组数据在这里给出同一个解释：**"新票"是服务端重新评估设备的时刻，旧票上线只是把上一次的评估结果延长使用。**

一个自洽的解释是：**服务端在登录时给设备打分，分数落在"高风险"区间就直接吊销登录态；会话能活多久只取决于它什么时候复查。** 这与"没有固定边界、方差 0.79"的统计一致。

### 4.3 登录密度是放大器，不是根因

12-06 一天内的上线次数（7 次）+ 二维码请求（至少 4 次）已经把 `loginsPerHour: 4` 用满，当天共 26 次网关启动。但第 7 条（12-05，单次登录、零请求）同样被终止，说明**密度只能让判定更早到来，不能解释第一次判定**。

### 4.4 为什么"零请求仍被踢"与"扫码后 2 分钟被踢"是同一件事

如果判定输入是登录阶段的设备信息，那么"会话里什么都不做"当然不影响结果——信息在 D1 就已经交出去了。第 17 条把这条链压到最短：扫码 → 2.1 分钟 → 空 push 终止。它同时说明服务端**不需要等业务包**就能下结论。

---

## 5. 已排除与不可证伪

| 项 | 状态 | 依据 |
| --- | --- | --- |
| 行为限额（消息/读取/时段） | **排除** | 第 7 条零请求仍被终止；`risk.counts` 全 0 |
| 续期开关 | **排除** | v6 §11.2 A/B：关闭续期 56 分钟被终止，开启 84/130 分钟同样终止 |
| 承载内核（Windows vs WSL2） | **排除** | 两套环境结局一致；第 7 条 `platform_consistent: true` |
| 设备档案重建（新 GUID） | **排除** | 12-05 GUID 由 `6460fc54` 换到 `540a5313`，仍 84.5 分钟被终止 |
| 平台一致性硬闸 | 保留 | 它防的是"自相矛盾"，不是"第三方实现" |
| 签名链路契约（`cmd/seq/src` → `sign/token/extra`） | 保留 | v6 §3 已逐项复核，与上游默认一致 |
| **具体是哪一条差异触发** | **不可证伪（当前）** | 服务端不回传判定字段；`KickNTResponse` 只有两段文字，且可以为空 |
| 空 push 是否等于"同设备重登挤下线" | **未知** | `IsSameDevice`/`Uin` 在核心事件里取不到（`docs/round4-conformance.md` §1 第 7 条） |

---

## 6. 下一步：把变量分开，而不是再调参数

以下都不改协议、不改签名口径，只隔离变量；每一项都给出判据。

1. **停掉看门狗的自动重启**（隔离第 10 条）。手工控制登录节奏：被踢后至少等 10 分钟再启动，最多一次；二维码过期后**不要**立刻重启再要一张。目标是把 §7.1 的 7 次/天压到 ≤1 次/天。判据：`diagnostics` 表里 `QR_EXPIRED`/`LOGIN_BUDGET` 的日计数、`offline-history.jsonl` 相邻 `time` 间隔、以及启动后是否仍直接出二维码。这一步不消耗额外登录，因为本来就要等冷却。
2. **单变量观测空 push**（隔离第 9 条）。下一次被终止时，同步截手机端"已登录设备"页与通知栏；若手机端显示"设备存在外挂"，则空 push 与文字 push 是同一判定的两种下发形态；若手机端只显示"登录已失效"，则空 push 可能是另一类事件（挤下线/服务端内部）。
3. **续期下限的 A/B 已经完成一半**。13:10 的 `minIntervalMs: 5400000` 在 13:29 那次终止时**没有生效**（进程未重启）；14:42 的会话才用上（`next_at` +90 分钟），但 2 分钟后就被终止，来不及验证。下一次能活过 90 分钟的会话才是这个参数的第一个有效样本。
4. **多签 50 条（第 1 条）留到单独一轮**。它需要 `signScope: OFFICIAL_ENGINE_LIST` + 重启，会同时改变服务端看到的签名分布；不要和续期、节奏、设备名中的任何一项同轮上线。判据：同一账号在同一天、同一登录方式下，被终止的票龄分布是否整体右移。

**不建议做的：** 再改 `verification.*`（服务端从未下发 `140022011`，`attempts_24h` 始终为 0）；再换承载环境；再在被终止后 60 秒内重连。

---

## 7. 第二轮取证：core 与官方模块（同日，仍为只读）

第一轮停在"8 条差异、7 条改不动"。这一轮把三处此前只当结论用的东西落到原始数据上：完整登录尝试时间线（`messages.sqlite` 的 `diagnostics` 表）、`@acidify/core` 的逐包常量、以及 152 MB `wrapper.node` 的字符串层。

### 7.1 12-06 的真实登录尝试密度

`diagnostics` 表 44 条，比 `gateway.log` 完整（后者被轮转截断到 12:57 之后）。按 code 计数：

| code | 次数 | 说明 |
| --- | --- | --- |
| ACCOUNT_OFFLINE | 12 | 每次下线写两遍（worker + 适配器） |
| LOGIN_BUDGET | 8 | 本地 `loginsPerHour` 拦截 |
| CORE_INIT_FAILED | 7 | **全部是 `LOGIN_BUDGET` 的误报**，11:07–11:19 连续七次（v6 §11.3 的映射问题） |
| LOGIN_COOLDOWN | 7 | 本地冷却拦截 |
| KICKED_SESSION_EXPIRED | 5 | 服务端终止 |
| QR_EXPIRED | 4 | 二维码生成后无人扫（12-05 一次、12-06 三次） |
| KICKED_NO_TEXT | 1 | 14:44:38 |

`QR_EXPIRED` 说明该次二维码已生成并走到服务端有效期（三次的间隔都是启动后约 2 分钟，与 120 秒有效期吻合）。结合 keepalive 的启动时刻，12-06 的**二维码请求**是：

| 时刻 | 结局 |
| --- | --- |
| 10:59 | 11:00:07 扫码成功（第 14 条会话） |
| 12:03 | 12:05:45 `QR_EXPIRED` |
| 12:20 | 12:22:48 `QR_EXPIRED` |
| 12:37–12:40 | 12:42:39 `QR_EXPIRED` |
| 13:52 | 进程被看门狗停掉，二维码作废 |
| 14:36 | 同上 |
| 14:41 | 14:42:29 扫码成功（第 17 条会话） |

**一天 7 次二维码请求，5 次无人扫。** 这不是使用者行为——是看门狗在"凭据被吊销 → 启动 → 请求二维码 → 过期/被杀 → 再启动"的循环里自己产生的。官方客户端只在用户点"扫码登录"时请求一次二维码。第一轮把这条列为"放大器"，现在有确切数字。

把这条密度放回时间轴：12-03 第一次下线（K1）时账号还能活 110 分钟；12-04 手机端出现"设备存在外挂"弹窗；12-05 的会话 84.5 分钟；12-06 缩到 56 → 31.7 → 14.8 → 2.1 分钟，同日二维码请求 7 次。**两条曲线同向，指向"账号已进入更高风险池，每次登录都在池子里被重新评估"**。这也解释了为什么本地变量都试过却没有效果：它们改变的是单次会话的形态，不改变账号所在的池子。

### 7.2 设备档案：两个常量，一处重复

`generateDeviceInfo`（core `dist/acidify-acidify-core.mjs:164636-164639`）：

```js
new DeviceInfo(client.deviceName, client.kernel,
  os === "Windows" ? "Windows 10.0.19042" : os === "Mac" ? "macOS 14.4.1"
  : os === "Linux" ? "Ubuntu 22.04.4 LTS" : "", VOID, client.vendorOs)
```

- `osVer` 不探测环境，是**按平台写死的字符串**。WSL 里实际发行版不是 22.04.4，但服务端只会看到这个常量。用同一套 core 的任何实现都报同一串——这是社区级指纹，不是本机特征。
- `DeviceInfo` 只有 5 个字段，第 4 个为空；`kernel` 取 `AppInfo.Kernel`，即字符串 `"Linux"`，不是真实内核版本。
- 两个会话快照对比（`credentials.sqlite` 的 `sessions.snapshot`）：

| | GUID | deviceName | 票字段 |
| --- | --- | --- | --- |
| Windows（12-04） | `6460fc545c70137030540d070c4924f5` | `Monlt11` | a2 72B / d2 88B / tgtgt 16B / A1 176B |
| WSL（12-06） | `540a53130dbf4148d9f469b4e12e2787` | `Monlt11` | 同上，长度完全一致 |

**同一账号、同一设备名、两个不同 GUID。** 真实用户换机器通常连主机名一起换；这里两次都是 `Monlt11`。如果服务端按"设备名 + AppInfo"聚合设备，这两个 GUID 会被并成一条设备记录，风险分叠加；如果按 GUID 聚合，则账号名下多出一台"同名新设备"。两种聚合方式都对本地不利。

### 7.3 上线第一包与心跳节奏

`BotOnline`（core:161901-161911）只填 4 个有效字段：

```js
new RegisterInfo(toHexString(client.guid), VOID, client.currentVersion, VOID, VOID,
  generateDeviceInfo(client), VOID, VOID, VOID, new OnlineBusinessInfo(1, 1))
```

心跳循环（core:105252-105340）：

- 每 10 秒一次 `Heartbeat.Alive`；
- 每 27 次 `Alive`（=270 秒）一次 `StatusService.SsoHeartBeat`；
- `delay(10000)` 固定，**不读服务端下发的 Interval，也没有抖动**。

对照公开观测：SnowLuma 把官方客户端 **90 秒**收不到 `SsoHeartBeat` 判为失联（`hook-session.ts` 注释 + `RECEIVE_STALE_AFTER_MS`），即官方周期明显短于 90 秒。**本地的 270 秒是官方的 3 倍以上**，而 `Alive` 每 10 秒一次的 360 次/小时是否与官方一致，本地没有对照。

连接地址与超时也是常量（core:106348-106356）：`msfwifi.3g.qq.com:8080`、重连 1000 ms、连接超时 30000 ms，**单地址、无备用、无网络类型选择**。

### 7.4 官方模块的字符串层：没有找到"外挂检测"

`strings -a -n 6 wrapper.node`（152,431,496 B）共 466,352 行，逐类检索后得到的是**负面结果**：

| 命中 | 实际归属 | 结论 |
| --- | --- | --- |
| `/proc/self/maps`、`Corrupt /proc/self/maps line` | `absl/debugging/internal/elf_mem_image.cc` | Abseil 崩溃符号化，**不是**注入检测 |
| `OnHostEnvironmentAbnormal`、`DispatchHostEnvironmentAbnormal` | 远程控制模块（`setWindowsMe2MeHostEnabled`、`stopRemoting` 同行） | 远程桌面宿主环境事件，**不是**外挂判定 |
| `QQForNT_abnormal` | NT 命令枚举邻域（`kNTCmd*`、guild msgbox） | 命令/状态名，不是文本 |
| `malloc_hook`、`UnhookedArena` | protobuf arena / 内存分配 | 通用库内部断言 |
| `Illegal APP. appid = %d with signature[%s]`、`MsfCallbackAdapter::onMSFIllegalApp` | `PacketModule.cpp`、MSF 包层 | **唯一相关的判定通道**：服务端可以下发"非法 App/签名"通知，模块有对应回调 |

`qsecurity`、`snowflake`、`sec.qq.com`、`QSecAjd` 仍为 0 次（与 v6 §3 一致）。**"设备存在外挂"的实现不在可读字符串里**——它要么在加密的安全组件内，要么根本在服务端。这条路线到此为止：再往二进制里挖，能得到的是崩溃符号化和远程控制模块，不是判定规则。

能带走的只有一条：`onMSFIllegalApp` 证明 MSF 层存在"服务端 → 客户端"的非法 App 判定通道。本地没有收到过它（`diagnostics` 里没有对应码），所以 12-03 起的终止走的不是这条通道，而是 `KickNTResponse`。

### 7.5 签名器的两个结构性事实

`signer/server.py` + `signer/native.c`：

1. **单线程 `HTTPServer`**，每个请求串行签名，`signal.alarm(4)` + `SIG_DFL`：一次签名卡住 4 秒，`SIGALRM` 的默认动作是**终止整个签名器进程**，客户端随即 `SIGNER_FATAL`。这是本地可用性风险（本批数据未触发），不是风控项。
2. `dlopen(module, RTLD_LAZY)` 后直接按 `base + offset` 调签名入口，**没有 fekit / o3 信道初始化**；`qq_magic_napi_register` 是空实现。与第四轮第 6 条一致，且现在能指到具体代码。

---

## 8. 这一轮对第一轮结论的修正

| 第一轮的说法 | 修正 |
| --- | --- |
| "看门狗每次启动都向登录服务要二维码" | 不准确：26 次启动里只有 7 次真正到达二维码，其余被本地预算/冷却挡在发包前。**7 次/天、5 次过期**是准确值 |
| "续期 90 分钟下限在 13:29 未生效" | 成立，且 14:42 那次是它第一次生效（`next_at` = +90 分钟），但会话 2 分钟后被终止，仍无有效样本 |
| "静态可定位的差异有 8 条" | 仍是 8 条，但第 6 条（签名器无初始化）现在有 `native.c` 的具体行；第 4 条（登记包）有 core 的构造代码 |
| "设备档案与逐包常量写死" | 现在能给出确切值：`osVer = "Ubuntu 22.04.4 LTS"`、`kernel = "Linux"`、`DeviceInfo` 5 字段 1 空、心跳 10 s/270 s、SSO 单地址 `msfwifi.3g.qq.com:8080` |
| "外挂判定可能在模块内部" | **否**：字符串层没有检测实现。判定在加密组件或服务端，本地静态分析到此为止 |

---

## 9. 第三轮：二进制层（反汇编，只读）

前两轮把"本地差异"列到了源码与常量级，但留了一个没有回答的问题：**签名器把官方模块 `dlopen` 到自己的进程里，模块自己会不会检测/上报这个外部宿主？** 这一轮直接反汇编 `wrapper.node` 与它的两个依赖（`libbugly.so`、`libcrbase.so`），答案是**不会**——至少在当前调用路径上。

### 9.1 依赖模块是什么

`readelf -d` 显示 `wrapper.node` 的 DT_NEEDED 里有 `libbugly.so`、`libcrbase.so`、`libvips-cpp.so.42`、`libX11`、`libuuid` 等 13 项。两个腾讯/Chromium 库的字符串给出了职责：

| 库 | 关键字符串 | 职责 |
| --- | --- | --- |
| `libbugly.so`（1.3 MB） | `http://aexception.bugly.qq.com:8012/rqd/async`、`http://rqd.uu.qq.com/rqd/sync`、`https://linux.rqd.access.qq.com/rqd/hsync`、`/proc/self/cmdline`、`/proc/self/comm`、`/proc/self/exe`、`/proc/self/maps`、`/sys/devices/virtual/dmi/id/product_name`、`sys_vendor` | 腾讯 Bugly NDK：崩溃捕获 + 进程/DMI 信息采集 + 上报 |
| `libcrbase.so`（2.5 MB） | `proc_maps_linux.cc`、`TracerPid`、`/proc/%d/task/%d/status`、`/proc/cpuinfo`、`/proc/meminfo`、`enable-crash-reporter` | Chromium base（Electron 外壳），含调试器检测与崩溃键 |

`libbugly` 自己也在 `InitBuglyManager` 里调用 `dladdr` 取调用方模块路径并 `strcpy` 保存（0x7ba39–0x7ba59）。也就是说，**如果它被初始化，它知道是哪一个 .so 初始化了它**。

### 9.2 Bugly 初始化链：存在，但签名器不会走到

全 `.text` 按 `E8 rel32` 扫描，指向 `InitBuglyManager@plt`（0x8e10170）的调用**只有一个**：

```
0x29e4dc4  call 8e10170 <InitBuglyManager@plt>
```

它所在的函数从 `0x29e4c40` 开始，做的事情依次是：初始化日志（0x2a072d0）→ `getenv("HOME")`（0xa293ea）→ 调 `InitBuglyManager`（6 个参数，含 appId/渠道/回调）→ 打印 `linux-bugly: init bugly done.`（0x9baa58）。

这个函数**不在 `.init_array` 里**：`.init_array` 有 2120 字节 / 265 项，由 RELA 填充，第一项是 `0x299e5e0`，逐项与 0x29e4c40 不符；全文件也没有 8 字节地址常量指向它。唯一的引用是 `lea rax,[rip+0x9646] # 29e4c40`（0x29db5f3），随后把函数指针包进 `std::function<void(int, const std::string&)>`（typeinfo 0x8e18ac0）并 `call 0x2a00400` 注册成回调。

**结论：Bugly 初始化是 QQ 初始化流程里的一个延迟回调，签名器只 `dlopen` + 直调签名入口，不跑该流程，因此 `InitBuglyManager` 从未执行，Bugly 不会采集签名器进程的 cmdline/maps，也不会向 `rqd.uu.qq.com` 上报。** 这条"模块自检上报"的通道可以排除。

### 9.3 签名入口与 once-init 的反汇编复核

与第四轮 C 分册一致，本轮独立复核了两处：

- **签名入口 0x6856284**：`push rbp…sub rsp,0x178`，先 `dladdr(返回地址)`（0x68562cd），随后进入 CFF 分发（`cmp eax,0x34e6c32c` 链）。自检结果写全局 `0x9156380`：调用方路径含 `wrapper.node` → 0，不含 → 1（第三方）。`0x685634d` 写 0、`0x6856377` 写 1 两条路径都在同一 CFF 块里。
- **wrapper once-init 0x3523110**：`movzx eax,[rdi+8]; test al,1; jne 0x3523278` 是一次性门控；首次进入后 `xchg`、创建 MMKV `nt_mmkv_o3`（0x3524610）、取宿主字符串（0x32ae6f0 / 0x32aea40）。签名器绕开它，所以 token/extra 恒空的结构性原因在这里，而不在签名算法本身。

自检 flag 的唯一读点在 `0x6e558a3`（C 分册已定位，函数 0x6e53ed8 含 ChaCha20 常量与 `/proc/%d/comm`）。它不在 sign/extra/token 的产物路径上；即使执行，产物也不变，而 Acidify 又不发对应的 o3 上报指令。

### 9.4 这一轮对"触发原因"的净影响

排除项增加了两条：

| 通道 | 结论 | 依据 |
| --- | --- | --- |
| 模块内 Bugly 上报签名器进程 | **排除** | 唯一调用点不在 `.init_array`，且只经 QQ 初始化回调触发；签名器不跑该流程 |
| 模块自检 flag 影响签名产物 | **排除（复核）** | flag 不进入 sign/token/extra 写入路径；唯一读点在环境采集函数内 |

剩下的可能性只有一条：**服务端对协议包本身的判定**。这不是新结论，但现在它是"排除法"的结果，而不是"没找到别的"的默认项。

---

## 10. 全量反汇编与问题清单（同日，第三轮续）

### 10.1 产物与方法

环境里没有 Ghidra / IDA / radare2 / rizin / retdec，也没有 capstone；因此做的是**全量反汇编 + 程序化索引**，而不是伪代码反编译：

```bash
objdump -d -M intel --no-show-raw-insn wrapper.node > /home/Neoluna/wrapper.dis
# 26,390,848 行 / 1.2 GB / 17 秒（32 核，152 MB 输入）
```

索引结果（可直接 grep 复现）：

| 项 | 结果 |
| --- | --- |
| 调用最多的 PLT | `operator delete` 518,999、`_Unwind_Resume` 127,153、`operator new` 78,278、`napi_*` 合计约 5 万 |
| `napi_*` | 大量存在（`napi_set_named_property` 18,633 次等）→ wrapper.node 通过 NAPI 与 Electron 交互，只是没有 `napi_register_module_v1` 导出 |
| `SsoEstablishShareKey`（0x934430） | 4 处引用：0x351fbc3、0x66716ee、0x685a521、0x685f89c（后两处是白名单构造） |
| `SsoReport`（0x9179fb） | 4 处引用，同上 |
| `/proc/%d/comm`（0x961021） | **2 处**：0x6e5a7b3、0x6e6234d |
| `InitBuglyManager@plt` | 1 处调用：0x29e4dc4（§9.2） |

### 10.2 一处必须修正的旧结论

第四轮 C 分册写"整段共用一条 FDE `[0x68110d0, 0x6ebe0e0)`"。实测 FDE 表：

- `0x68110d0..0x68110f7` 是一条**独立的小 FDE**：清零 0x4c 字节、写常量、`ret 1`，是个构造函数；
- 真正的巨型 CFF 函数从 **`0x68110f8`** 开始（`push rbp…sub rsp,0x48`，随后 `cmp eax,0x90296a82` 进入状态机），到 `0x6ebe0e0` 结束，约 **3.4 MB**。

签名引擎（0x6830c58 / 0x683fa74 / 0x68418ac）、环境采集（flag 读点 0x6e558a3、`/proc/%d/comm` 0x6e5a7b3）、ChaCha20 常量都在这个巨型函数范围内。也就是说：**签名与环境采集被编译进同一个 CFF 分发器，但二者是不同状态分支**。要证明"签名时会执行环境采集"，必须完整还原 3.4 MB 的状态机——在 CFF 下这不是"再跑一次工具"能完成的，且 C 分册已用全 `.text` 字节扫描确认 sign/token/extra 的写入路径不引用 flag。本轮维持"未证明、不宣称"的结论。

### 10.3 问题清单（按证据强度排序）

全量反汇编没有产出新的"服务端可见信号"，所以问题清单收敛到**本地实现**。前三条有实号数据直接支撑，后四条是静态可证但影响未测。

| # | 问题 | 证据 | 可改 | 影响 |
| --- | --- | --- | --- | --- |
| 1 | **看门狗在凭据失效后形成重启—索码循环** | 12-06 共 26 次启动、7 次二维码、5 次过期（§7.1） | **能**（停看门狗或加长冷却） | 账号每天多出 7 次登录请求，是当前最强的"机器行为"特征 |
| 2 | **续期下限在关键时刻未生效** | 13:14:44 续期后 `next_at` 仅 +24.6 分钟（旧代码），14.8 分钟后被踢；14:42 才用上 +90 分钟 | 已修（`minIntervalMs`） | 修复前等于每 32 分钟一次登录 |
| 3 | **登录预算雪崩 + 误报** | `LOGIN_BUDGET` 8 次、`CORE_INIT_FAILED` 7 次（实为预算） | 部分（映射已修） | 排障被误导；预算用满后整小时无法登录 |
| 4 | **token/extra 恒空（结构性）** | 签名器直调 0x6856284，绕过 once-init 0x3523110；后者负责 MMKV `nt_mmkv_o3` 与 o3 回调注册 | 能，但需构造 arg1（4 个宿主 `std::string` + vtable） | 若服务端检查 o3 上下文，这是逐包可见的缺失 |
| 5 | **心跳 10 s/270 s、无抖动** | core:105252–105340；官方 <90 s（SnowLuma 观测） | 不能（core） | 时序指纹 |
| 6 | **登记包 4 字段、DeviceInfo 5 字段、osVer 常量** | core:161901、164636 | 不能（core） | 上线第一包与设备档案 |
| 7 | **空 push 无诊断** | `KickNTResponse` 只有两段文字，14:44:38 两段都空 | 诊断口径可改 | 无法区分"风控终止"与"挤下线" |

### 10.4 结论

**问题不在"本地还差一个开关"，而在"本地把一个已进入高风险池的账号，用高于官方的登录频率反复送审"。** 全量反汇编能排除的（模块自检上报、签名产物被 flag 污染、Bugly 上报）已经排除；不能排除的（服务端对包本身的判定）在本地没有抓手。

可执行的顺序只有一条：**先把第 1 条停掉**（7 次/天 → ≤1 次/天），观察 `offline-history.jsonl` 的下一次 `KICKED_*` 是否后移；再谈第 4 条（构造 arg1 走 once-init）是否值得做——它是唯一还能改变"服务端看到的签名形态"的本地动作，但收益未验证。

---

## 11. 晚间复算（2026-12-06 22:15）

第一轮停在 15:08。之后又产生了两条会话记录、一次签名口径切换，以及看门狗的节奏改动。本节把新证据并进同一张表，只写被改变的部分。

### 11.1 被踢样本从 6 条到 8 条

WSL 侧 `offline-history.jsonl` 现有 16 条（第一轮 13 条），新增：19:44:47 被踢（在线 132.4 分钟、6 条消息）、21:36:16 被踢（在线 50.3 分钟、3 条消息）、22:10:29 计划内停止（10.3 分钟）。8 次终止按"票在什么时候签发"分组——票在会话开始签发＝新票，会话中途续期＝续期后，票早于会话开始＝旧票：

| 结束 | 在线 | 票龄 | 分组 | 消息 | 类别 |
| --- | --- | --- | --- | --- | --- |
| 12-05 14:38:33 | 84.5m | 7.9m | 续期后 | 0 | SESSION_EXPIRED |
| 12-06 01:38:49 | 130.7m | 21.9m | 续期后 | 6 | SESSION_EXPIRED |
| 12-06 10:45:02 | 56.0m | 117.2m | 旧票 | 8 | SESSION_EXPIRED |
| 12-06 11:40:20 | 20.8m | 40.2m | 旧票 | 0 | SESSION_EXPIRED |
| 12-06 13:29:33 | 31.7m | 14.8m | 续期后 | 0 | SESSION_EXPIRED |
| 12-06 14:44:38 | 2.1m | 2.2m | 新票 | 2 | **NO_TEXT** |
| 12-06 19:44:47 | 132.4m | 43.9m | 续期后 | 6 | SESSION_EXPIRED |
| 12-06 21:36:16 | 50.3m | 50.4m | 新票 | 3 | SESSION_EXPIRED |

分组中位数：新票 **26.2** 分钟（2.1 / 50.3）、旧票 **38.4** 分钟（20.8 / 56.0）、续期后 **18.4** 分钟（7.9 / 14.8 / 21.9 / 43.9）。8 次终止的在线时长中位数 53.2 分钟，变异系数 0.765。

**对 §2 的修正：** "扫码 < 续期 < 旧票"的三层结构在新样本上不成立——新票组出现了 50.3 分钟，旧票组出现了 20.8 分钟，而"最短命"的新票样本（2.1 分钟）恰恰是唯一一次空 push。**还能站住的只有一条：4 次续期后终止全部落在续期后的 44 分钟内。** 若终止与续期无关、只按 2 小时续期周期均匀落点，4 次都落进前 44 分钟的概率是 `(44/120)^4 ≈ 1.8%`。这是目前最强的"换票即重评估"证据，但 4 个样本仍是假设。

### 11.2 重启—索码循环已停，但闸门是本地状态

- `keepalive` 从 20:47 起改为读账号安全态：日志里 **17 条** `the safety policy holds the next login until …`，不再每 30–300 秒重启。当天 33 次启动中 **29 次集中在 09:48–15:11**；20:44:59 之后到 22:10:33 之间没有自动启动。
- 二维码请求：当前日志保留 7 次（13:52、14:36、14:41、15:11、17:29、20:44、22:00），加上被轮转截断的四次（10:59、12:03、12:20、12:37）共 **11 次**。`QR_EXPIRED` 仍只有 4 条（12-05 一次、12-06 三次：12:05、12:22、12:42），说明 15:11 与 17:29 两张码在 120 秒有效期内就被停掉了。
- **但 22:00:10 的登录发生在本地 hold 窗口内**：21:36 被踢后 keepalive 记的是"hold 到 22:36:16"，而 `AccountSafety.beginLogin()`（`src/account-safety.js:72-73`）在同样状态下会抛 `LOGIN_COOLDOWN`。登录却成功了，说明那一次启动读到的安全态是空的（另一个 `HOME` 或重置过的 `safety.sqlite`）。**密度闸门是本地文件状态，不是不可绕过的约束；手工登录不在看门狗的节奏里。**

### 11.3 签名口径切到 OFFICIAL_ENGINE_LIST，但静态上碰不到登录包

22:10:33 起的会话 `signing.scope = OFFICIAL_ENGINE_LIST`（`session-health.json`），这是 §10.3 第 4 条第一次上实号。静态边界：

- `src/backends/signing-policy.js:26-31` 先判 `isProtectedCommand()`（linux 名单 94 条），命中即签；`wtlogin.login`、`wtlogin.trans_emp`、`trpc.login.ecdh.EcdhService.SsoNTLoginEasyLogin`、`SsoNTLoginRefreshTicket` 都在名单里。
- 因此 D1（扫码登录）与 D4（续期）的签名**不受 scope 影响**；切到官方名单只改变会话内业务包的签名分布（D3）。
- 当前会话 `traffic.json` 里 `total: 0`：还没有发出任何业务包，服务端尚未看到任何差异。

**可证伪的预测：** 若下一次终止仍落在新票/续期后的窗口内、且 D3 零请求，则 scope 与本类终止无关；若终止总跟在业务包突发之后，则 D3 参与判定。

### 11.4 §10.3 清单的当下状态

| # | 状态 | 证据 |
| --- | --- | --- |
| 1 看门狗循环 | **已执行** | 17 条 hold；20:44 后无自动启动（§11.2） |
| 2 续期下限 | **已生效** | 22:00 会话 `next_at` = 签发 + 40 分钟；`ttlHint` 把 base 压到 32 分钟、floor 拉回 40 |
| 3 预算误报 | **已修** | 当天 7 次 `CORE_INIT_FAILED` 全在 11:07–11:19，之后没有 |
| 4 多签 50 条 | **在试** | 22:10 起；见 §11.3，尚无可见差异 |
| 5 心跳 10 s/270 s | 不变 | core 调度 |
| 6 登记包/设备档案 | 不变 | core 常量 |
| 7 空 push | 已归类 | 14:44:38 那条现在写 `KICKED_NO_TEXT`，仍无原因 |

### 11.5 结论

晚间两条样本没有推翻 §4 的因果模型，但把它的说法收窄了：**判定输入在登录/换票那一刻就交出去了；唯一还稳定的时间结构是"续期后 44 分钟内终止"（4/4），而"新票必短命"只剩一个空 push 样本撑着。** 本地可动的两个变量——登录密度与签名分布——一个已被看门狗按住（且可被手工重置绕过），另一个在静态上碰不到 D1/D4。下一次终止的归因，取决于它跟着"换票"来还是跟着"业务包"来。

---

## 12. 相关文件

- 会话记录：`data/live-2217743445-54395/offline-history.jsonl`（4 条）、WSL `data/live-wsl/offline-history.jsonl`（16 条，§11.1 用到 8 次被踢）
- 事件日志：WSL `data/live-wsl/gateway.log`（去噪后 §1.2；22:15 的尾部见 §11.2）、`keepalive.log`（33 次启动 / 17 条 hold）、`session-health.json`（`signing.scope`、`renewal.next_at`、`account_safety`）
- 结构化证据（第二轮）：WSL `data/live-wsl/messages.sqlite` 的 `diagnostics` 表（54 行，§7.1；注意 `time` 单位是**秒**，与 `offline-history.jsonl` 的毫秒不同）、`credentials.sqlite` 的 `sessions.snapshot`（GUID/设备名/票长度，§7.2）
- 诊断输出：`node scripts/session-report.js --data data/live-wsl`
- 代码：`src/backends/acidify-worker.js`（登录/续期/下线，第 267–295、346–418 行）、`src/session-renewal.js`（`nextAtDelay`，第 48–60 行）、`src/offline-history.js`（`ticketLifetimeHint`，第 36–39 行）、`src/backends/signer.js`（免签判定，第 21 行）、`src/backends/signing-policy.js`（`signatureRequired` 第 26–31 行，§11.3）、`src/account-safety.js`（`beginLogin` 第 67–83 行、`recordOffline` 第 84–105 行，§11.2）、`src/backends/unsigned-profiles.js`（第 21–31 行）、`src/backends/login-errors.js`（`offlineReason`，第 66–85 行）
- core 常量：`node_modules/.pnpm/@acidify+core@1.7.3/.../dist/acidify-acidify-core.mjs` 第 164636 行（`generateDeviceInfo`）、161901 行（`BotOnline`）、105252–105340 行（心跳循环）、106348 行（SSO 地址）
- 签名器：`signer/server.py`（单线程 + `alarm(4)`，第 92–102、174 行）、`signer/native.c`（`dlopen` + 偏移调用，第 38–56 行）
- 官方模块：`data/signer-env/module-3.2.35-54395/wrapper.node`（sha256 `dc5209e2…`，字符串扫描见 §7.4）、`libbugly.so`、`libcrbase.so`（§9.1）
- 反汇编锚点（§9）：签名入口 `0x6856284`、once-init `0x3523110`、自检 flag `0x9156380`、`InitBuglyManager@plt` `0x8e10170`、唯一调用点 `0x29e4dc4`（函数入口 `0x29e4c40`）、回调注册 `0x29db5f3` → `0x2a00400`、`.init_array` `0x8e14450`（265 项，首项 `0x299e5e0`）
- 全量反汇编（§10）：`/home/Neoluna/wrapper.dis`（26,390,848 行，1.2 GB，由 `objdump -d -M intel --no-show-raw-insn` 生成）；巨型 CFF 函数 `0x68110f8–0x6ebe0e0`；环境采集引用 `0x6e5a7b3`、`0x6e6234d`（`/proc/%d/comm`）
- 前序：`docs/round4-conformance.md`（8 条差异与证据）、`docs/signing-profiles.md`（profile 与官方名单）、`docs/risk-control-route-v6.md`（五次下线合表与出路）、`research/2026-12-05/phase4/`（第四轮分册，含 C 分册的签名入口静态调用分析）
