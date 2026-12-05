# 技术路线 v4：把"验证"从"要答的事"改成"尽量不来、来了必答、答不上不崩"

> **结论已被 [技术路线 v5](risk-control-route-v5.md) 推进。** 2026-12-04 的实号下线不是验证要求，而是服务端直接定性"设备存在外挂或其他软件影响 QQ 正常使用"（`verification.attempts_24h=0`）。本文四项改动仍然有效，但它们只覆盖"服务端愿意给一次确认机会"的那类事件；设备级判定要看 v5。

日期：2026-12-04。本文不推翻 [v3](risk-control-route-v3.md) 的三层结构（L0 预防 / L1 接住 / L2 恢复），也不改它的事实与源码核对结论。**改的是 v3 的实现与它自己的文档不一致的那几处**——v3 把路线写对了，但代码里有四个地方没有按它执行，L1 因此有一半是空转。

本文所有关于腾讯内部判定的描述仍是**推断**，本机没有服务端诊断证据。

> **同日修订**：§2 的历史样本规则初稿对 `offline-history.jsonl` 的**所有**记录取最小值。正常停一次网关也会留下一条记录，两次普通重启就足以把续期间隔拖到十几分钟一次；续期成功后的记录有同样的效果。现改为只统计服务端亲手结束、且用的是登录时那张票的会话，规则与反例见 §2。

> **后续（[技术路线 v5](risk-control-route-v5.md)）**：v5 补上了这条链路缺的最后一环——二维码出现时让人知道；并更正本文两处说法：§10 列为待办的"协议进程搬到声明的 Linux"在本机不成立（v5 §4），§3 的冷却在默认配置下被账号保护的离线冷却覆盖（v5 §5）。

> **2026-12-05 补记**：§3 的冷却、每日预算 `maxPerDay`、登录预算与离线退避现在默认全部关闭（均为 `0`）。§8 的配置示例、§12 手册第 4、6 条与 §13 判据表描述的是显式开启后的行为。见[个人号接入路线与稳定性调整](personal-account-stability.md)。

## 结论

**v3 之后剩下的优化空间不在"再加一层"，而在"把已经写下的那层真的接上"。**

| # | v3 写了什么 | v3 代码实际做了什么 | v4 改成什么 |
| --- | --- | --- | --- |
| A | 文档配置示例 `sessionRenewal.enabled: true`，"续期是唯一的验证传感器" | `renewalPolicy` 默认 `enabled: false`（v2 遗留）→ 默认运行下**挑战道永远收不到输入** | 默认 `true`；不启用续期就等于放弃 L1，只剩盲踢 |
| B | "按票据签发时间在边界前续期，不要固定周期盲续"（v2 §4.3） | `nextAt = issued + intervalMs`，**零抖动、永不自适应** | 抖动只能提前 + 按服务端结束过的最短票据年龄收紧 |
| C | `cooldownMs: 1800000`，文档写"第二次要求不要立刻开窗" | policy 里定义了、校验了、写进文档了，**`begin()` 从未读它** | 只对"没答完"的尝试冷却；答成功的不冷却 |
| D | `deadlineMs` 是本地策略，服务端宽限期拿不到 | 应答期固定按 3 秒轮询 QR 状态（0x12），180 秒 = **60 次登录服务请求** | `queryIntervalMs` 可配，默认 5000 → 36 次 |

四条都是同一个性质：**不是新能力，是让已有能力生效。** 这也是本轮唯一诚实的表述——v3 之后没有新的"绕过"通道被找到，找到的是四个漏接。

## 1. 为什么续期必须默认开启（A）

v3 §1.1 自己写了这条推理：入站的 `KickNT` 没有错误码（只有两段人类可读文字），出站的 `140022011 + unusualSig` 才有。**这意味着验证要求只在这条出口上可机器读。** 而 `renewSession()` 是唯一走这条出口的调用。

v3 的 L1 触发链只有一条：

```text
sessionRenewal → bot.renewSession() → SessionRenewalException(140022011, unusualSig)
    → onFailure(challenge: true) → answerChallenge()
```

`sessionRenewal.enabled: false` 时这条链不存在。结果是：服务端要确认 → 没人接 → 宽限期到 → 盲踢 → `KICKED_*`，而 `KICKED_*` 只有文字，连归因都可能是空的（v3 记录的两次样本里就有一次 `KICKED_NO_TEXT`）。

**所以"关掉续期更安全"是个反向结论**：它减少的是一次 EasyLogin，增加的是"看不见的踢线 + 无法归因"。

代价要说清：默认开启后，进程每约 1h50m–2h 会做一次 EasyLogin；历史里已有更短边界时会更勤（§2）。若某个号实测证明"续期本身就是触发点"，用 `"sessionRenewal": { "enabled": false }` 关掉，并接受回到 v2 行为（挑战道不参与，只有盲踢）。**判断依据是 `offline-history.jsonl` 里 `SESSION_VERIFICATION_*` 与 `KICKED_*` 的比例，不是体感。**

## 2. 续期去机械化（B）

固定 `issued + 7200000` 有两个问题，第二个比第一个重：

1. **相位固定**：每次续期都落在票据时间戳后整 2 小时。第 1 层（行为画像）是本地唯一能完全控制的层，而这里留了一个不随机的量。
2. **不看历史**：v2 实测过一次 150.6 分钟的票据年龄边界。如果某个号的实际寿命更短（换环境、被降权、活动期），2 小时的续期点会**落在票据已经失效之后**——那次续期注定失败，而失败的续期正是最容易转成验证要求的一条路。

`SessionRenewal` 现在有两个输入：

| 输入 | 来源 | 语义 |
| --- | --- | --- |
| `jitterMs`（默认 600000） | 配置 | **只减不加**：`nextAt = issued + delay - random(0, jitterMs)`。晚于票据失效是这套定时器唯一要防的事，所以抖动只能往前。抖动窗口最多取基准的一半，否则比基准还宽的 `jitterMs` 会把每次续期都压到 1 分钟的地板上。 |
| `ttlHint()` | worker 从 `offline-history.jsonl` 读 | **服务端亲手结束过的会话**里最短的那次票据年龄，至少两条样本。`delay = min(intervalMs, 0.8 × ttlHint)`。 |

哪些记录算"服务端结束"（`src/offline-history.js` 的 `ticketLifetimeHint()`）：

| 记录 | 算边界 | 原因 |
| --- | --- | --- |
| 被踢（`KICKED_*`）、续期被拒（`SESSION_RENEWAL_REJECTED`）、验证要求（`SESSION_VERIFICATION_*`） | 算，除非命中下面任一行 | 这张票据没有活过这个年龄 |
| 票据不是会话登录时那一张（票据年龄明显短于在线时长） | 不算 | 续期换到的票据年龄从零算起；续期成功后被踢，记录的只是"距上次续期过了多久" |
| `KICKED_OTHER_DEVICE`、`KICKED_SELF_INITIATED` | 不算 | 是另一台设备顶替或本人退出的决定，不是寿命 |
| `PLANNED_STOP` 与本地故障（续期超时、崩溃等） | 不算 | 只证明票据当时**还有效** |
| 在线不足 10 分钟的会话 | 不算 | 与账号保护同一条线：没跑起来的会话是被拒，不是过期 |
| 票据不足 5 分钟 | 不算 | 距签发太近，说明不了边界 |

```js
export function ticketLifetimeHint(records, { minOnlineMs = 600000 } = {}) {
  const ages = records.filter(record => lifetimeBoundary(record, minOnlineMs)).map(record => record.credential_age_ms);
  return ages.length >= 2 ? Math.min(...ages) : null;
}
```

**"只看服务端结束、且用的是登录时那张票的会话"是正确性要求，不是保守选项。** 初稿对所有记录取最小值，有两种记录会让它塌缩。一种是正常停网关留下的 `PLANNED_STOP`：它的票据年龄只是"距上次签发过了多久"，两次普通重启就够把最短样本拉到十几分钟。另一种更隐蔽：v4 默认每 2 小时续期一次，续期成功后票据年龄从零算起，长跑会话里之后的任何一条记录（包括被踢）年龄都只是"距上次续期过了多久"，间隔会随样本逐级缩小。按上表过滤后，这两种记录都不改变续期节奏。Worker 级用例同时断言了这两面：带 60 分钟边界与三条干扰记录（普通重启、另一台设备、续期后被踢）的目录把续期排到 48 分钟，只有普通重启记录的目录仍是 2 小时。

两条样本的要求是故意的：一次被踢是事故，不是边界；单条短会话会把之后每一次续期都拖进这个账号自己的退避里。样本不足两条时 `ttlHint` 返回 `null`，续期按 `intervalMs`（减抖动）执行。

**这是"用自己的失败记录反推服务端边界"，不是猜参数。** 本机账号当前有两条有效样本（票据年龄 106 与 151 分钟时被踢），`ttlHint = 106m31s`，下次启动后续期点落在票据签发后 75–85 分钟。`pnpm report` 的 `Ticket boundary` 一行直接显示这个值。要注意同一份历史的在线时长离散度很大（36 / 110 / 3 分钟），`pnpm report` 自己的读数是"更像评分判定"——所以收紧续期是留余量，不是已证实的修复。

## 3. 冷却真正生效（C）

`cooldownMs` 在 v3 的 policy、文档、校验里都有，`begin()` 里却没有一行读它。于是"30 分钟内不要第二次开窗"这条 L2 从未执行——预算（`maxPerDay`）是唯一的闸门，而预算是按天算的。

现在的语义（`src/verification-lane.js`）：

```text
begin()
  ├─ enabled=false            → VERIFICATION_DISABLED
  ├─ 24h 内次数 ≥ maxPerDay    → VERIFICATION_BUDGET
  ├─ 上一次是 unanswered/abandoned 且未过 cooldown → VERIFICATION_COOLDOWN   ← 本轮新增
  └─ 否则开窗，history 追加 {at, source, server_code, outcome: pending, context}
```

**只冷却"没答完"的那一类**，`completed` 不冷却。理由：上一次答成功了，说明手机就在人手上，这时候再挡一次能答的挑战，等于把它变成踢线——那是 v3 专门要消除的失败模式。反过来说，`unanswered`/`abandoned` 之后连着再来一次，就是"这个号现在没人管"的最强证据，再开窗只是把"要验证"升级成更重的处置。

新增错误码 `SESSION_VERIFICATION_COOLDOWN`（worker 侧），与 `_BUDGET` / `_DISABLED` 并列，都落进 `offline-history.jsonl` 与 `pnpm report` 的统计；`pnpm report` 对它有单独的处置提示（等冷却、手机放在手边、只启动一次）。

**默认配置下它不单独起作用。** 未答之后，账号保护已经禁止登录至少 30 分钟并逐次翻倍；等下一个挑战可能到来时，这里的 30 分钟早已过去。只有把 `verification.cooldownMs` 调得比离线冷却更长、或把 `safety.offlineCooldownMs` 调低时，才由它把关。见 [技术路线 v5](risk-control-route-v5.md) §5。

## 4. 应答期降噪（D）

`bot.login(queryInterval)` 的 `queryInterval` 是 **QR 状态轮询间隔（0x12）**。v3 写死 `3000n`：180 秒窗口 = **60 次 0x12**。

0x12 是登录服务命令，不是 IM 命令。它不产生消息、不影响会话，但它确实每一次都是一个包，而且全在"服务端刚刚怀疑这个设备"的那个时间窗里。**降噪的收益不是"更像人"，而是把同一个窗口内的登录服务交互次数减半。**

```json
"verification": { "queryIntervalMs": 5000 }
```

180 秒 → 36 次。确认延迟的上限变成 5 秒，对人拿手机扫码没有影响。`deadlineMs` 仍然是本地策略（见 §6.2，服务端的 `expire` 核心不暴露），两者独立。

## 5. 一次挑战的完整路径（v4 之后）

```text
SessionRenewal.onFailure(error)
  ├─ renewalFailure(error).challenge=false → recordTerminal → fatal        （拒绝就是结束，同 v3）
  └─ challenge=true → answerChallenge(failure)
        lane.begin({ source:'renewal', serverCode, context: {credential_age_ms, renewals,
                    online_ms, sends_last_hour, read_cache} })
          ├─ BUDGET / COOLDOWN / DISABLED → recordTerminal → fatal
          └─ 开窗：state=awaiting_user，blocking=true，二维码落盘并 IPC
        Promise.race([ bot.login(BigInt(queryIntervalMs), false), lane.wait() ])
          ├─ 成功 → lane.complete() → state=online → startRenewal()        （新票据，计时归零）
          └─ 超时/取消/失败 → lane.abandon(code) → recordTerminal → fatal
```

v3 写死的三条边界一条不动：只有 `challenging=true` 时登录后的二维码才被接受；`uin`/GUID/设备名/数据目录不变；`onlineSince` 不重置。

## 6. 本轮明确否掉的四条路（否定结论也是结论）

### 6.1 复用同一个 `unusualSig` 直接开 QR —— 做不到

看起来很划算：`renewSession()` 已经把 sig 交到我们手上了（`SessionRenewalException.unusualSig` 是公开 getter），为什么还要再走一次 `login()` 重新申请一个？

因为核心没给入口。核对 `node_modules/@acidify/core/dist/acidify-acidify-core.d.ts`：

```ts
export declare class Bot {
    login(queryInterval?: bigint, preloadContacts?: boolean): Promise<void>;
    qrCodeLogin(queryInterval?: bigint, preloadContacts?: boolean): Promise<void>;
    renewSession(): Promise<void>;
}
```

带 sig 的那个是模块内部函数 `qrCodeLoginInternal(_this, queryInterval, preloadContacts, unusualSig, $completion)`（编译产物第 90878 行），**不在模块导出里**。`login()` 内部的流程恰好是我们要的：

```js
// acidify-acidify-core.mjs:91520-91543
renewSessionInternal(this.k97_1, this.m_97_1, this)      // 先用 A1 试一次
  → catch (SessionRenewalException) → qrCodeLoginInternal(..., this.r97_1.unusualSig, this)
```

也就是 **`login()` 本身就是"再试一次续期，拿到新 sig 就转 QR"**。要用旧 sig 跳过这次 EasyLogin，只能改核心（fork 一个补丁版本），那意味着签名上下文、版本、命令集全部自己维护——比多一次 EasyLogin 贵得多。

所以 v3 的 `bot.login()` 是**当前依赖下唯一可用的应答路径**，代价是多一次 EasyLogin。这个代价要如实记进账，不能像 v3 那样只写"不消耗登录预算"（那是本地记账，服务端看到的是另一次 EasyLogin）。

### 6.2 拿服务端的二维码有效期 —— 拿不到

`QRCodeGeneratedEvent` 只有两个字段：

```ts
export declare class QRCodeGeneratedEvent implements AcidifyEvent {
    get url(): string;
    get png(): Int8Array;
}
```

`0x31` 响应里的 `expire` 核心不解析（v3 §1.1 已核对）。所以 `deadlineMs` 只能是本地策略，`180000` 不代表服务端宽限期。

### 6.3 被踢后改走 `qrCodeLogin()` 省一次 A1 试探 —— 设计阶段否掉

直觉上：上次被踢了，旧 A1 可疑，直接 `qrCodeLogin()` 重新扫码，少一次 EasyLogin。

实际后果相反。踢的是**会话**，不是票据：旧 A1 通常还有效，`login()` 的第一步 `renewSessionInternal` 大概率直接续上，**零扫码**。改成 `qrCodeLogin()` 就把"可能零扫码"的路径换成"必定扫码"，并且把一个设备确认（TLV 0x11）升级成一次完整登录。扫码次数与登录次数都是这条路上最贵的东西。**不改。**

### 6.4 密码确认 / `AuthNewDevice` —— 依赖不支持

官方二进制里有 `SsoNTLoginPasswordLoginUnusualDevice`、`SsoNTLoginAuthNewDevice`、`verifyNewDeviceWithPwd`，但外发版标了 `not supported in external version`（v3 §1.1）。固定核心只实现二维码一条，手机不在身边时这条路走不完——是依赖缺口，不是策略选择。

## 7. 观测：让下一次复盘不用猜

### 7.1 新增 `context`

每次 `begin()` 把开窗前的现场写进 `verification-history.json`：

| 字段 | 用途 |
| --- | --- |
| `credential_age_ms` | 挑战到来时票据多老。集中落在某个值附近 → 触发点是续期链路；分散 → 是评分判定 |
| `renewals` | 本次会话已成功续期几次。结合上一条能分出"第 N 次续期才要验证"和"第一次就要" |
| `online_ms` | 会话活了多久 |
| `sends_last_hour` | 开窗前发包量 |
| `read_cache` | 开窗前的缓存命中数（发包是否已被压过） |

### 7.2 history 从 16 条扩到 64 条

`maxPerDay` 的上限是 64，而历史环只留 16 条。大于 16 时预算判定会被自己的截断绕过——写成"预算生效"，实际不生效。现在两处都对齐到 64（`begin()` 与构造函数）。

### 7.3 `cooldown_remaining_ms` 与 `query_interval_ms` 进 `get_status`

`get_status.neoluna.verification` 现在能直接回答"现在是不是在等人、还剩多少秒、冷却还有多久、轮询间隔是多少"。

## 8. 配置

```json
"acidify": {
  "sessionRenewal": { "enabled": true, "intervalMs": 7200000, "jitterMs": 600000,
                      "timeoutMs": 90000, "drainTimeoutMs": 30000 },
  "verification": { "enabled": true, "deadlineMs": 180000, "cooldownMs": 1800000,
                    "maxPerDay": 4, "queryIntervalMs": 5000 }
}
```

- `jitterMs` 只能让续期提前，`0` 关闭抖动并回到 v3 的固定相位；窗口最多取基准的一半。
- `queryIntervalMs` 越小确认越快、0x12 越多；5000 是"人对手机没感觉、登录服务请求少四成"的折中。
- `cooldownMs` 只对 `unanswered`/`abandoned` 生效，`0` 关闭。
- `maxPerDay` 仍然是**路线判据**，不是限流参数：调到 20 不会更安全，只会让"这条路不适合这个号"这个结论来得更晚。

## 9. 与 v1 / v2 / v3 的差异

| 议题 | v1 | v2 | v3 | v4 |
| --- | --- | --- | --- | --- |
| 验证要求 | 未单独处理 | "没人接住"，只能等吊销 | 判定为可应答挑战，限时原地应答 | 同 v3，但应答期轮询降噪 |
| 续期默认 | 关闭 | 关闭 | 文档写开、代码默认关 | **默认开启** |
| 续期时刻 | — | 固定 `issued + 2h` | 同 v2 | 抖动只提前 + 按服务端结束过的最短票据年龄收紧 |
| 冷却 | — | — | 写了、没生效 | **真正生效**（仅对未答的尝试） |
| history 容量 | — | — | 16（与 `maxPerDay` 上限 64 不符） | 64 |
| 挑战现场 | — | — | 只记 `source`/`server_code` | 加 `context`（票据年龄/续期次数/流量） |
| 结论 | 更慢被发现 | 更慢被发现 + 更好恢复 | + 验证不再等于掉线 | + **减少验证被触发的概率**，并把未答的代价从"下一个挑战"移到"冷却" |

## 10. 验收判据

离线（本轮已覆盖；`pnpm test` 291 条全量通过，v3 一轮为 277 条，本轮净增 14）：

- `test/verification-lane.test.js`：冷却单独拒开窗（`maxPerDay: 0`）、`completed` 不触发冷却、`context` 随尝试记录、`queryIntervalMs` 越界拒绝、预算一路数得到自己的上限 64。
- `test/session-renewal.test.js`：抖动只提前（`random=0.5` 提前一半、`0.999999` 仍在基准内）、抖动最多缩短基准的一半、`ttlHint` 把续期拉进边界的 80%、默认 `enabled: true`。
- `test/offline-history.test.js`：只有服务端结束、且用的是登录时那张票的会话构成边界；普通重启、另一台设备、本人退出、续期后被踢、短会话、本地超时都不算；单条样本不下结论。
- Worker 级（`test/worker-runtime.test.js`）：上次未答的挑战在重启后以 `SESSION_VERIFICATION_COOLDOWN` 拒开窗，且只出现登录二维码；`context` 落到 `verification-history.json`；应答期轮询间隔确实到达核心（首次登录 `3000`，挑战 `7000`）；带边界与干扰记录的目录把续期排到 48 分钟，只有普通重启记录的目录仍是 2 小时。
- `test/session-report.test.js`：`SESSION_VERIFICATION_COOLDOWN` 有对应的处置提示。

实号（待验收，不宣称已完成）：

| 判据 | 通过标准 | 现在能说什么 |
| --- | --- | --- |
| 续期默认生效 | `get_status.neoluna.session_renewal.phase=scheduled`；没有历史边界时 `next_at` 落在 `issued + (intervalMs - jitterMs, intervalMs]` | 调度逻辑离线可证；实号只需看 `next_at` 是否随票据年龄移动 |
| `ttlHint` 收敛 | 有 ≥2 条边界样本后 `next_at` 早于 2 小时，且普通重启后不变 | 本机账号已有两条边界样本，下次启动即可核对：`next_at − credential_issued_at` 应在 75–85 分钟内，`pnpm report` 显示 `Ticket boundary … 106m` |
| 冷却 | 一次 `unanswered` 后 30 分钟内不再开窗，`terminal_failure=SESSION_VERIFICATION_COOLDOWN` | 单元可证；实号需触发一次未答 |
| 降噪 | 一次挑战的 0x12 数量 ≈ `deadlineMs / queryIntervalMs` | 需要抓包或核心日志 |

## 11. 仍然做不到的（v3 §7 的延续，不删）

1. **无预兆的 `KickNT` 不进挑战道。** 服务端直接吊销票据时没有 `unusualSig` 可答；那条推送只有两段文字、可能为空。
2. **不能复用 sig，所以应答必多一次 EasyLogin。** §6.1，依赖边界。
3. **服务端二维码有效期拿不到。** §6.2。
4. **签名上下文与客户端身份（第 5、6 层）改不动。** 仍在固定依赖内部。
5. **挑战成功不等于信任恢复。** 它只保证"这一次要求被接住了"。
6. **预算/冷却耗尽是终点，不是失败。** 一天四次以上要求确认、或冷却反复命中，说明这条路对这个账号不成立，该转官方机器人（R2）或人工使用。
7. **没有实号验证本轮改动。** 本轮只做了离线与进程内测试；真实触发点仍需在实号上观测。

## 12. 操作手册（给现场的人）

1. 手机放身边，QQ 通知打开。挑战窗口默认 180 秒；实际可用时间取决于服务端，通常更短。
2. 出现 `awaiting_user` 时 `data/[DATA]/login-qr.png` 立即存在；扫码确认。`get_status` 显示 `remaining_ms`。
3. 确认后 `verification.state=completed`，会话恢复，维护计时从新票据重算，**不需要重启进程**。
4. 超时或取消：进程按 `SESSION_VERIFICATION_UNANSWERED / _CANCELLED` 退出并计入预算；**30 分钟内不会被再开一次窗**（`SESSION_VERIFICATION_COOLDOWN`）。此时不要立刻重新扫码登录——那会同时消耗登录预算与验证预算。
5. 一天内第三次被要求验证时，停止调参，先看 `verification-history.json` 里的 `context`：
   - `credential_age_ms` 集中在某一值 → 触发点是续期链路，缩短 `intervalMs` 或让 `ttlHint` 生效（先攒够两次被服务端结束的会话）；
   - `credential_age_ms` 分散、`sends_last_hour` 高 → 是行为层评分，收窄 `activeHours` / 发送预算；
   - 混有 `source=login` → 先解决设备/环境一致性，而不是改续期。

## 13. 相关文件

- `src/verification-lane.js`：`cooldownMs` 生效、`queryIntervalMs`、`context`、history 64
- `src/session-renewal.js`：默认开启、`jitterMs`（只提前、至多基准的一半）、`ttlHint`
- `src/offline-history.js`：`ticketLifetimeHint()`——哪些下线记录构成票据年龄边界
- `src/backends/acidify-worker.js`：`observedTtlHint()` / `challengeContext()` / 应答期 `queryInterval`
- `scripts/session-report.js`：`SESSION_VERIFICATION_COOLDOWN` 提示、`Ticket boundary` 一行
- `test/verification-lane.test.js`、`test/session-renewal.test.js`、`test/offline-history.test.js`、`test/worker-runtime.test.js`、`test/session-report.test.js`：本轮新增用例
- [v3 路线](risk-control-route-v3.md)、[v2 路线](risk-control-route-v2.md)、[v1 路线](risk-control-route.md)
- [设备确认符号对照](verification/v0.9.0/binary-unusual-device.txt)、[风控面复核](verification/v0.8.0/risk-control-capability.md)、[本轮验证记录](verification/v0.9.0/README.md)
