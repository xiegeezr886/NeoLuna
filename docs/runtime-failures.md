# 协议运行终止与发送结果

适用于 NeoLuna 0.7.0、固定 `@acidify/core` 1.7.3。验证日期：2026-12-01（Asia/Shanghai）。下文描述本地实现及替代核心测试，不代表真实 QQ 验收。

## 在线状态的依据

`get_status.online` 在登录成功、账号身份核对通过后变为 `true`。明确的账号离线、子进程退出、IPC 故障或 RPC 超时会结束本次协议运行，并将其设为 `false`。

扩展状态字段：

| 字段 | 含义 |
| --- | --- |
| `neoluna.online_basis` | 固定为 `login_and_offline_events`，说明在线状态来自登录结果和离线事件 |
| `neoluna.protocol_connection_observed` | 固定为 `false`，没有读取底层 TCP 实时连接状态 |
| `neoluna.terminal_failure` | 终止本次协议运行的错误码；未发生终止故障时为 `null` |
| `neoluna.last_failure` | 最近的后端诊断，可能是未终止运行的内容转换等问题 |
| `neoluna.transport_connected` | OneBot WebSocket 是否已连接，由网关提供 |

固定核心在 `PacketContext.kt` 内维护独立的 TCP 重连循环，并可能恢复注册。它的公开接口没有给本适配层提供该连接状态。因此，暂时断网而没有收到离线事件时，`online` 可能仍为 `true`；不能据此判断当前请求一定可达。

## 明确的账号离线

核心 `BotOfflineEvent` 会由踢下线推送、心跳响应表明会话失效等路径产生。收到该事件后，工作进程清空登录消息缓冲、清理本轮二维码，并同步退出，错误码 `ACCOUNT_OFFLINE`，进程退出码 `75`。不暴露核心事件中的原始原因文本。

父进程收到终止信号后锁定终止状态，拒绝所有尚未完成的 RPC，禁止新的协议调用。后续迟到的 `online`、消息、二维码或结果 IPC 不会恢复运行。退出码仍能在 stderr 丢失时提供已知故障的分类；如果多个通道先后提供信息，具体终止码可补充最先看到的 IPC 断开诊断。

正常停止（不是被踢）时，工作进程会先调用核心 `offline()` 上报下线并关闭连接，最多等待 1.5 秒；该调用期间的离线事件按主动停止处理，不计入终端故障。失败时记录 `GRACEFUL_OFFLINE_FAILED` 后照常退出。

这个行为也适用于登录尚未完成时出现的离线事件：不再继续等待登录期限，不转发尚未确认身份的消息。其他终止路径包括签名错误、工作进程异常、启动或 RPC 超时。父进程正常停止期间，启动等待也会及时结束。

OneBot 连接可以继续接收本地状态查询和心跳；OneBot 重连不会重新启动账号登录。需要处理原因后，由用户重新运行程序。2026-12-02 增加同一系统用户下跨目录的账号进程锁、持久登录冷却与业务请求保护，具体参数及范围见 [个人号稳定性调整](personal-account-stability.md)。账号锁不覆盖其他系统用户、主机或旧进程。

## 本地风险策略拒绝

`acidify.risk` 在调用核心之前拒绝请求，属于“未发送”，不会进入未知结果路径，也不消耗 `acidify.safety` 的额度。**2026-12-05 起这些拒绝默认都不会出现**：`acidify.risk` 默认关闭，`acidify.safety` 的额度（`LOGIN_COOLDOWN`、`LOGIN_BUDGET`、`LOCAL_RATE_LIMIT`、`DUPLICATE_ACTION`、`MUTATION_COOLDOWN`）默认全为 `0`。下表只在相应策略被显式开启时适用。

| 错误码 | retcode | 含义 |
| --- | --- | --- |
| `SENSITIVE_ACTION_BLOCKED` | 1405 | 动作属于敏感面（空间、群文件、公告、精华），且 `allowSensitive` 为 `false` |
| `RISK_WARMUP` | 1429 | 登录预热期内尝试变更类动作 |
| `OUTSIDE_ACTIVE_HOURS` | 1429 | 不在配置的活跃时段 |
| `HOURLY_SEND_BUDGET`、`PEER_SEND_BUDGET` | 1429 | 小时或单会话发送预算用尽 |
| `SESSION_CYCLE_DUE` | 1503 | 已达到配置的单会话时长，只允许只读请求 |

这些是本地拒绝，条件满足后可以重试；它们不表示服务端收到了请求。策略见 [风控面复核与调整](risk-control-route.md)。

## 发送结果如何分类

| 发生位置 | OneBot 结果 | 动作日志 |
| --- | --- | --- |
| 入队后开始执行时已经离线 | `OFFLINE`，不调用核心 | 不创建发送记录 |
| 参数或内容在调用核心前检查失败 | 明确的输入错误 | 通常在创建动作记录前拒绝；适配层二次检查失败可记为 `failed` |
| 核心调用发生异常，或结果尚未返回时本次运行终止 | `OUTCOME_UNKNOWN` / `1504` | `unknown` |
| 核心返回后序列号缺失、数字精度丢失或时间转换失败 | `OUTCOME_UNKNOWN` / `1504`，不生成消息 ID | `unknown` |
| 后端成功返回但本地消息映射保存失败 | `OUTCOME_UNKNOWN` / `1504` | `unknown`，若数据库同时故障则无法保证写入 |
| 父进程先收到可用回执，随后账号离线 | 正常完成原请求的本地保存；保存成功则返回消息 ID | `succeeded`，随后离线不改写它 |

核心发送调用开始之后，适配层将所有异常（包括 `ApiError`）归为结果未知。当前没有解析并认证核心各类业务拒绝异常的语义，因此某些实际未发送的错误也可能保守地显示未知。回执只证明协议调用返回，不证明收件人收到或读取。

IPC 和 stderr 是不同通道，无法还原服务端事件的绝对先后顺序。如果父进程先观察到终止信号，再收到发送回执，待处理发送保持未知。只有已接受的回执会保留成功处理路径。

不会自动重发未知结果。动作日志不是服务端幂等机制；OneBot `echo` 仅用于关联响应。连接断开后的响应丢失，也不能通过盲目重复同一请求消除不确定性。

## 本地验证与源码依据

- `test/backend-lifecycle.test.js`：终止状态锁定、迟到状态和结果、多个待处理 RPC、启动期间停止、成功回执后离线、迟到 IPC 回调。
- `test/worker-runtime.test.js`：以测试专用 Bot 替身运行真实工作进程；覆盖登录中离线、查询及发送中离线、凭据目录锁释放、非法回执传过 IPC 后的持久记录，以及回环 OneBot WebSocket 的响应、心跳和重连。
- `test/adapter.test.js`：调用核心前验证、64 位序列号保留、异常及回执映射失败的保守分类。
- 保存的核心源码位于 `research/2026-12-01/phase2/LagrangeDev--acidify/`，提交 `20b7f21d5854cb7fd56c2a0bbc14a2cdd0219f61`。相关文件为 `acidify-core/src/commonMain/kotlin/org/ntqqrev/acidify/` 下的 `MessageOps.kt`、`internal/context/PacketContext.kt`、`event/internal/KickTransformer.kt`。

测试没有使用真实账号或签名服务，没有读取官方 QQ 会话，也没有向 QQ 发送消息。完整执行结果见 `docs/verification/v0.7.0/`。
