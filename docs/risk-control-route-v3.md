# 技术路线 v3：把"安全验证"从终点改成岔路

> **实现层已被 [技术路线 v4](risk-control-route-v4.md) 修正。** 本文的三层结构与源码核对结论不变；被修正的是实现缺口——`sessionRenewal` 默认仍是 `false`（L1 因此收不到任何输入）、`cooldownMs` 定义了却从未在 `begin()` 里生效、续期为固定相位、应答期 QR 轮询写死 3 秒。**[技术路线 v5](risk-control-route-v5.md)** 进一步补上"挑战来了要让人知道"的桌面提醒，并说明本文操作手册第 5 条里的"把协议进程搬到声明的 Linux 同机环境"在本机不成立（签名 VM 走用户态网络，指纹仍是宿主的）。

> **2026-12-05 补记**：本文提到的登录预算（2 次/小时）、离线退避、验证预算 `maxPerDay` 与冷却 `cooldownMs` 现在默认全部关闭；相应小节与操作手册第 4、5 条描述的是显式开启后的行为。见[个人号接入路线与稳定性调整](personal-account-stability.md)。

日期：2026-12-04。本文替换 [v2 路线](risk-control-route-v2.md) 的结论部分。v1、v2 的**事实**（本地证据、六层结构、二进制核对结果）仍然成立；被替换的是 v2 的最后判断——"H2 无人接住验证，所以只能更慢被发现"。那个判断有一个没被检查过的前提：**验证要求是不可应答的**。

检查固定依赖后发现不是：`140022011 / UnusualDevice` 携带 `unusualDeviceCheckSig`，固定核心本来就能把它变成二维码上的 TLV 0x11，扫码确认后**同一个会话存储继续用**（`[LoginOps.kt:199-203](../research/2026-12-01/phase2/LagrangeDev--acidify/acidify-core/src/commonMain/kotlin/org/ntqqrev/acidify/LoginOps.kt)`、`[NTLogin.kt:91-95](../research/2026-12-01/phase2/LagrangeDev--acidify/acidify-core/src/commonMain/kotlin/org/ntqqrev/acidify/internal/service/system/NTLogin.kt)`）。NeoLuna 之前把这条路径当成终止条件（`renewalFailure → fatal`），于是**可应答的挑战被当成了不可应答的下线**。

本文所有关于腾讯内部判定的描述仍是**推断**；本机没有服务端诊断证据。

## 结论

**"绕过风控验证"不是消除验证，而是三件本地能做的事：别让它来、来了当场答、答不上代价可控。**

| 层 | 手段 | 本轮状态 |
| --- | --- | --- |
| L0 预防 | 续期按票据签发时间跑、登录预算、同一设备档案、敏感面默认拒绝、读缓存/读预算 | v1/v2 已实现，本轮未改 |
| **L1 接住** | **验证挑战道（verification lane）：不退出，原地生成带 `unusualSig` 的二维码，限时等待人工确认，成功后同一会话继续** | **本轮新增** |
| L2 恢复 | 未答完用专属错误码落盘 + 24 小时验证预算 + 既有指数退避 | 本轮新增预算，退避沿用 |

三层的分工不能混：L0 决定"多久来一次"，L1 决定"来了之后这套架构能不能活下来"，L2 决定"活不下来时账号少受多少损失"。**只调 L0 的参数（限额、时段、间隔）不会改善 L1**，这正是 v2 里"改参数没用"的实测结论。

## 1. 验证要求到底是什么

`renewSession()` 只做一件事：用 A1 走 `SsoNTLoginEasyLogin` 换新票据。服务端在这条命令上有三种回答：

| 回答 | 固定核心的表示 | 含义 | 本地能不能答 |
| --- | --- | --- | --- |
| 成功 | `EasyLogin.Result.Success` | 票据已换 | — |
| **要设备确认** | `errCode 140022011` + `secProtect.unusualDeviceCheckSig` | 需要本人用手机确认这次登录是本人 | **能**：`login()` 捕获后调用 `qrCodeLoginInternal(..., unusualSig)`，sig 进 TLV 0x11 |
| 其它拒绝 | `EasyLogin.Result.Failure(errorInfo)` | 版本、封禁、票据无效等 | 不能 |

关键点在第三种之外：**第二种原本有一条完整的应答路径，但只在 `login()` 里**。`renewSession()` 明确"不自动发起二维码验证"（`LoginOps.kt:131-135` 的注释），所以它抛异常就结束了。NeoLuna 调的是 `renewSession()`，于是在"要确认"和"会话结束"之间没有中间态。

v3 补的就是这个中间态。

### 1.1 源码对照：官方二进制与 SnowLuma 各证明了一半

复核工具：`scripts/scan-verification-symbols.py`（原始输出见 [v0.9.0 二进制对照](verification/v0.9.0/binary-unusual-device.txt)）。

| 证据 | 位置 | 对路线的意义 |
| --- | --- | --- |
| `unusualDeviceCheckSig` ×2、`SsoNTLoginEasyLoginUnusualDevice` ×2 | `wrapper.node` 3.2.35-54395（39038 为 ×1 / ×2） | 设备确认是**官方登录服务自己的字段与命令**，不是第三方实现编出来的异常；v3 走的正是官方路径 |
| `UnusualDeviceMgr 0x31 result: qr_sig qr_url expire query fail_tips` | 同上 | 官方二维码来自 `0x31`，与 Acidify `FetchQRCode(0x31)` + TLV 0x11 同一条命令；但 `expire` 是**服务端给出的窗口**，核心只解析 `sig/0xD1/0x17`，把它丢了 → 本地 180 秒只能是本地策略 |
| `UnusualDeviceMgr 0x12 confirmed a1_sig a1_key no_pic_sig tgt_qr one_click_succeed_sig` | 同上 | `0x12` 确认后返回的是**新票据**；Acidify `QueryQRCodeState(0x12)` 的成功分支也是 `uin/tgtgt/encryptedA1/noPicSig`。v3 的"同一会话继续、维护时钟按新票据重算"就是官方语义 |
| `SsoNTLoginPasswordLoginUnusualDevice`、`SsoNTLoginAuthNewDevice`、`verifyNewDeviceWithPwd` | 同上 | 官方完成设备确认不止一条路（密码校验、AuthNewDevice）；`verifyNewDeviceWithPwd not supported in external version` 说明外发版关掉了密码路。固定核心只实现二维码一条 → **手机不在身边时这条路走不完**，是依赖缺口而非策略选择 |
| `one_click_succeed_sig` | 同上 | 存在"手机侧直接批准、无需扫码"的结果；本地只能从 `CONFIRMED` 间接看到，无法主动触发 |
| `parseKickNT`：`title`=f4、`tips`=f3，注释明确"无时间戳" | SnowLuma `packages/protocol/src/kick-nt.ts` | 强制下线推送**只有两段人类可读文字，没有错误码**。NeoLuna 的文本分类不是偷懒，是这条通道上唯一的入站信号；文字为空是真的空（见下） |
| `online_devices_changed`（设备快照） | SnowLuma `packages/core/src/bridge/bridge.ts` | 注入路线能拿到在线设备快照；Acidify 不暴露对应事件 → NeoLuna 不能用"设备列表变化"替代踢线文字 |
| `SingleFlightCache`、并发上限、"每个入站消息一次 0xfe7_3 → 封号" | SnowLuma `packages/common/src/single-flight-cache.ts`、`concurrency.ts`、`contacts.ts` | v2 已吸收（读缓存 + 读预算）；本轮不变 |

两条由此产生的实现调整：

1. **`KICKED_NO_TEXT` 与 `KICKED_HEARTBEAT_REJECTED`**。前者表示服务端两段文字都没发（协议天花板，不是分类表漏词）；后者来自核心的心跳失败路径（`PacketContext.kt:83` 生成 `心跳包返回错误码 N`），之前会被归到"未分类"，现在保留 `server_code`。`last-offline.json` 同时保存拆开的 `push: {title, tips}`。
2. **"验证要求只有一处是可机器读的"**：入站的 `KickNT` 没有码，出站的 `140022011` 才有。这意味着**续期不只是维护手段，也是唯一的验证传感器**——关掉 `sessionRenewal` 等于把这条路线唯一的机器可读验证信号也关掉，只剩盲踢。

## 2. L1：验证挑战道

新增 `src/verification-lane.js`，在协议 Worker 内运行，只有两种输入：`begin()`（服务器要验证）与 `complete()/abandon()`（人和本地策略的结论）。它同时管三件事：

1. **状态**：`idle → awaiting_user → completed | unanswered | abandoned`。`awaiting_user` 期间 `blocking=true`，父进程与 Worker 两层都拒绝 RPC（`VERIFICATION_REQUIRED`），不会一边等人扫码一边发包。
2. **期限**：`deadlineMs`（默认 180 秒）从 `begin()` 起算。超时不是"再等等"，而是立刻结束会话——二维码窗口过期后继续挂着只会让服务端看到一个既不确认也不退出的会话。
3. **预算**：`maxPerDay`（默认 4）。24 小时内第 5 次要求验证时直接返回 `SESSION_VERIFICATION_BUDGET`，**不再开窗口**。一个账号一天被要求确认四次以上，说明这个设备在服务端眼里就是可疑的，继续重试只会把"要验证"升级成更重的处置。历史写入 `verification-history.json`，重启不清零。

Worker 里的连接方式（`src/backends/acidify-worker.js`）：

```text
SessionRenewal.onFailure
  ├─ challenge=false → recordTerminal → fatal          （和以前一样：拒绝就是结束）
  └─ challenge=true  → answerChallenge
        lane.begin()                                   （预算内才开）
        state(awaiting_user) + 二维码落盘 + IPC
        Promise.race([ bot.login(), lane.wait() ])     （登录走 unusualSig 二维码路径）
          ├─ 成功 → lane.complete() → state(online) → startRenewal()   （新票据，维护时钟归零）
          └─ 超时/失败 → lane.abandon() → recordTerminal → fatal
```

三条边界，写死在这里，不要"优化"掉：

- **`bot.login()` 只在 `challenging=true` 时允许产生二维码**。其它情况下登录完成后再次出现的二维码仍然直接终止（`SESSION_VERIFICATION_REQUIRED`）。验证道不能变成"任何风控提示都自动重登"的后门。
- **身份不变**：`uin`、GUID、设备名、数据目录都不动，`vault` 只写回新票据。这次确认在服务端是"同一设备的再次确认"，不是新设备登录，因此**不消耗登录预算**（`accountSafety.beginLogin` 不被调用）。
- **凭证年龄不重置**：`onlineSince` 保持首次上线时间，挑战成功的会话在 `offline-history.jsonl` 里仍按真实在线时长记账，不会把 3 小时的会话洗成 3 分钟。

## 3. 观测面

| 位置 | 字段 | 用途 |
| --- | --- | --- |
| `get_status.neoluna.verification` | `state` / `blocking` / `source` / `server_code` / `remaining_ms` / `attempts_24h` / `last` | 现在是不是在等人扫码、还剩多少秒、今天第几次 |
| `data/[DATA]/login-qr.png` | 二维码 PNG | 人工确认入口；`stop`、超时、成功都会删除 |
| `data/[DATA]/verification-history.json` | `[{at, source, server_code, outcome}]` | 24 小时预算的依据，跨重启保留 |
| `data/[DATA]/session-health.json` | `verification` 快照 | 被踢时的现场：当时是否在挑战、预算用了几次 |
| `data/[DATA]/offline-history.jsonl` | `category=SESSION_VERIFICATION_UNANSWERED / _BUDGET / _CANCELLED`；被踢时带 `push.title` / `push.tips`、心跳拒绝带 `server_code` | 把"验证没答完"和"被踢"分开统计，并保留服务端原文两段 |

`KickNT` 只有两段文字（见 §1.1），所以分类表只能做文本匹配。新增 `KICKED_NO_TEXT`（两段都为空）与 `KICKED_HEARTBEAT_REJECTED`（心跳被拒绝，保留错误码），把"服务端没说"和"我们没认出来"分开——`pnpm report` 会分别给出提示。

新增错误码：`SESSION_VERIFICATION_UNANSWERED`（超时）、`SESSION_VERIFICATION_CANCELLED`（二维码被取消）、`SESSION_VERIFICATION_BUDGET`（预算耗尽）、`SESSION_VERIFICATION_DISABLED`（策略关闭）、`SESSION_VERIFICATION_FAILED`（登录本身失败）。全部是本地码，服务端不下发。

## 4. 配置

```json
"acidify": {
  "sessionRenewal": { "enabled": true, "intervalMs": 7200000, "timeoutMs": 90000, "drainTimeoutMs": 30000 },
  "verification": { "enabled": true, "deadlineMs": 180000, "cooldownMs": 1800000, "maxPerDay": 4 }
}
```

- `enabled: false` 回到 v2 行为：一收到验证要求就退出。只有"宁可掉线也不让人扫码"的无人值守场景才该关。
- `deadlineMs` 越长，等人越从容，但会话在服务端眼里"卡住"的时间也越长。180 秒是本地选择，不是服务端给的宽限期——服务端宽限期本地观测不到。
- `maxPerDay` 是**路线判据**，不是限流参数：调到 20 不会让账号更安全，只会让"这条路不适合这个号"这个结论来得更晚。

## 5. 与 v1 / v2 的差异

| 议题 | v1 | v2 | v3 |
| --- | --- | --- | --- |
| 验证要求 | 未单独处理 | 判定为"没人接住"，只能等吊销 | 判定为**可应答挑战**，限时原地应答 |
| 续期失败 | 一律终止 | 一律终止 | 区分"拒绝"与"可应答挑战" |
| 失败分类 | 主要靠下线事件 | `KICKED_*` 六类 | 增加 `SESSION_VERIFICATION_*` 五类，验证道自己记账 |
| 登录频次 | 2 次/小时 | 同左 | 同左；挑战不计入登录预算 |
| 结论 | 更慢被发现 | 更慢被发现 + 更好恢复 | 更慢被发现 + **验证不再等于掉线** + 预算耗尽即路线失效 |

## 6. 验收判据

离线（已覆盖）：

- `pnpm test` 全量通过（275 条）；`test/verification-lane.test.js` 覆盖状态机、期限、预算、跨重启历史、关闭策略。
- Worker 级六个用例：挑战可答（`completed` + 仍在线 + 两次二维码 + `session_renewal.phase=scheduled` + 无 `last-offline.json` + `logins_last_hour` 不变）；挑战窗口内 `friends()`/`send()` 均返回 `VERIFICATION_REQUIRED`；无人确认 → `SESSION_VERIFICATION_UNANSWERED`；二维码被取消 → `SESSION_VERIFICATION_CANCELLED`；重复要求 + `maxPerDay:1` → `SESSION_VERIFICATION_BUDGET`；`enabled:false` → `SESSION_VERIFICATION_DISABLED`（回到 v2 行为）。

实号（待验收，不宣称已完成）：

| 判据 | 通过标准 | 现在能说什么 |
| --- | --- | --- |
| 挑战可答 | 出现 `verification.state=awaiting_user` 时扫码，60 秒内回到 `online`，`attempts_24h` +1 | 机制在离线可证；实号取决于服务端是否真的下发 `140022011` |
| 会话不断 | 挑战成功后同一 GUID 继续，`credentials_issued_at` 前移、`online_since` 不变 | 依赖核心的 `SessionStoreUpdatedEvent`，已由 4h20m 续期实测间接支持 |
| 预算生效 | 一天第 5 次要求 → `SESSION_VERIFICATION_BUDGET`，不再开二维码 | 单元测试已覆盖 |
| 不误伤 | 普通踢线（`KICKED_*`）不会被误判成挑战 | 只有带 `unusualSig` 的 `SessionRenewalException` 才进挑战道 |

## 7. 仍然做不到的

1. **无预兆的 `KickNT` 不在挑战道里。** 服务端直接吊销票据时没有 `unusualSig` 可答，Worker 仍然终止并进入退避。v3 只覆盖"登录服务愿意给你一次确认机会"的那一类。而且这条推送只有两段文字、没有错误码（§1.1），所以它连归因都可能是空的。
2. **官方有两套完成路径，固定核心只有一套。** 二进制里有 `SsoNTLoginPasswordLoginUnusualDevice`、`SsoNTLoginAuthNewDevice`、`verifyNewDeviceWithPwd`，外发版把密码路径标为 `not supported in external version`，而固定核心只实现二维码。手机不在身边时，官方客户端还能用密码确认，这条路线不能。
3. **服务端的二维码有效期拿不到。** `0x31` 的响应里有 `expire`，核心不解析；`deadlineMs` 是本地策略，不是服务端宽限期。
4. **签名上下文与客户端身份改不动。** 第 5、6 层仍在固定依赖内部，v3 没有、也不能改善它们。
5. **挑战成功不等于信任恢复。** 它只保证"这一次要求被接住了"，不改变服务端对这个会话的整体评分。
6. **预算耗尽是终点，不是失败。** 一天四次以上要求确认，说明这条路对这个账号已经不成立，该转官方机器人（R2）或人工使用。
7. **没有实号验证本轮改动。** 本轮只做了离线与进程内测试；真实触发点（服务端会不会在续期时下发 `140022011`）需要在实号上观测。

## 8. 操作手册（给现场的人）

1. 手机放身边，QQ 通知打开。挑战窗口默认 180 秒，实际可用时间取决于服务端，通常更短。
2. 出现 `awaiting_user` 时，`data/[DATA]/login-qr.png` 会被写入并立即存在；用手机 QQ 扫码并点确认。控制台/`get_status` 会显示剩余秒数。
3. 确认后：`verification.state=completed`，会话恢复，维护计时从新票据重算。**不需要重启进程。**
4. 超时或取消：进程按 `SESSION_VERIFICATION_UNANSWERED / _CANCELLED` 退出，计入 24 小时预算，并按既有退避（30min→1h→2h→4h→6h）冷却。此时**不要立刻重新扫码登录**——那会同时消耗登录预算与验证预算。
5. 一天内第三次被要求验证时，停止调参，改看 `verification-history.json`：如果 `source` 全是 `renewal`，说明续期链路是触发点，考虑缩短 `intervalMs`（让票据更早换新）或把协议进程搬到 AppInfo 声明的 Linux 同机环境；如果混有登录期的要求，先解决设备/环境一致性。

## 9. 相关文件

- `src/verification-lane.js`：挑战状态机（本轮新增）
- `src/backends/acidify-worker.js`：`answerChallenge` / `startRenewal` / 二维码守卫
- `src/backends/login-errors.js`：`renewalFailure` 区分"可应答挑战"（`challenge: true`）；`offlineReason` 新增 `KICKED_NO_TEXT` / `KICKED_HEARTBEAT_REJECTED` 与 `push {title, tips}` 拆分
- `scripts/scan-verification-symbols.py`：从官方 `wrapper.node` 复核登录/设备确认符号（本轮新增）
- `src/backends/acidify.js`：`neoluna.verification` 与 `VERIFICATION_REQUIRED` 阻断
- `src/config.js`：`acidify.verification` 校验
- `test/verification-lane.test.js`、`test/worker-runtime.test.js`：状态机与 Worker 级验收
- [v2 路线](risk-control-route-v2.md)、[v1 路线](risk-control-route.md)、[二进制能力核对](verification/v0.8.0/risk-control-capability.md)、[设备确认符号对照](verification/v0.9.0/binary-unusual-device.txt)
