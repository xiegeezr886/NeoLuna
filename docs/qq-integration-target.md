> 历史记录（v0.9.0）。v0.10.0 起已移除上游代理；下列配置、命令和待办不再适用于当前版本。

# QQ / OneBot 接入：验收与接续

## 2026-12-04 · 上游账号核验与重连隔离

**范围：**只改 `upstream` 后端及其网关状态，不改 Acidify 登录方式。测试使用本机回环 WebSocket、模拟账号和临时 SQLite，不需要真实 QQ 会话。

| 场景 | 网关行为 / 排查 |
| --- | --- |
| 首次 TCP/WS 已连，但账号未核验 | 状态为 `verifying`；只发 `get_login_info`。等待 `requestTimeoutMs`，不缓存或补发这段时间收到的事件。首次核验通过后才连接下游应用。 |
| 核验失败 | `UPSTREAM_ACCOUNT_MISMATCH`：核对上游实际登录账号及配置 `account`。`UPSTREAM_IDENTITY_UNVERIFIED`：检查上游是否支持并及时应答 `get_login_info`，是否原样返回 `echo`、`status: "ok"`、`retcode: 0` 和 `data.user_id`。首次启动失败后修正配置再启动。 |
| 已核验，事件缺少 `self_id` | 不投递、不入库，不能根据消息的 `user_id` 猜账号。检查上游事件格式及 `get_status.neoluna.dropped_unverified_events`。 |
| 在线期间出现异号，或连接断开 | 旧连接立即失效。在途写操作返回 `OUTCOME_UNKNOWN`，不得自动重发；未核验期间业务动作返回 `UPSTREAM_OFFLINE`。已有下游连接可以继续查询本地状态。每次重连都重新核验；成功之后才恢复收发。 |

`get_status` 中的 `neoluna.websocket_connected` 只说明传输已连接；`neoluna.account_verified` 才说明这条连接已报告配置的账号。`online` 不是腾讯服务端在线证明。只连接受信任、绑定单一账号的上游；若上游不通知便切换账号并持续谎报原身份，本地网关不能独立验证。

**验收记录（2026-12-04）：**上游专项 9/9 通过，全量回归 306/306 通过，0 跳过；未登录或操作真实 QQ 账号。

### 复验

在项目根目录使用 Node.js 24 或以上版本：

```sh
node --test test/upstream-identity.test.js test/upstream.test.js test/upstream-cli.test.js
node --test --test-concurrency=1 test/*.test.js
```

关键判据：第一次连错账号不启动；失败或超时的探针不放行业务；异号事件和未核验事件不进入 SQLite；旧回执不完成新连接的请求；恢复正确账号后，之前的发送不被重放。此前已补齐的群发送者快照、引用 ID 映射，以及本地读取和撤回仍由回归测试覆盖。

### 下一个可独立验收的目标（未实现）

- 区分“上游账号已核验”和“上游自报 QQ 离线”：用模拟心跳覆盖断网、状态过期和恢复，验证状态查询与写操作门控，不将 WebSocket 存活当成 QQ 在线。
- 验证不同上游的私聊撤回通知携带哪些会话字段；缺少可靠目标时只保留未映射通知。

**已完成：私聊回显归属。** 上游 `message_sent` 使用接收方作为会话，只保存为本账号发出的消息，不向插件重复投递；缺失目标且无法区分自聊时拒绝猜测。离线端到端测试覆盖同一消息 ID 在不同联系人会话中的引用隔离。
