# v0.9.0 验证记录：验证挑战道

日期：2026-12-04。一轮只做一件事：**服务端下发的"设备确认"要求不再直接结束会话**。机制、边界与判据见 [技术路线 v3](../../risk-control-route-v3.md)。同日二轮（v4）修正了一轮实现里写了却没接上的四处，见下文"二轮"。**0.9.0 没有发布**：同日稍后仓库移除了 `mock` 与 `upstream` 两个后端，版本号升到 0.10.0，本目录记录的内容随 [v0.10.0](../v0.10.0/README.md) 一起发布。

## 改了什么

| 文件 | 变化 |
| --- | --- |
| `src/verification-lane.js` | 新增挑战状态机：`awaiting_user` 期间阻断 RPC、期限到点即结束、24 小时预算（默认 4 次）、历史跨重启保留 |
| `src/backends/acidify-worker.js` | 续期遇到带 `unusualSig` 的 `140022011` 时进入 `answerChallenge()`：原地 `bot.login()` 走 TLV 0x11 二维码，人工确认后同一会话继续并重启维护；二维码守卫只在该状态放行 |
| `src/backends/login-errors.js` | `renewalFailure` 区分"可应答挑战"（`challenge: true`）与"拒绝"，并保留 `server_code` 穿过 ApiError 包装层 |
| `src/backends/acidify.js` | `neoluna.verification` 状态面；挑战期间 RPC 直接返回 `VERIFICATION_REQUIRED` |
| `src/preflight.js` | `--check` 输出 `verification` 策略，并声明本地期限不是服务端宽限期 |
| `src/config.js` | 新增 `acidify.verification` 校验 |
| `src/backends/login-errors.js`（二轮） | 按 `KickNTResponse` 的字段事实新增 `KICKED_NO_TEXT`、`KICKED_HEARTBEAT_REJECTED`（保留 `server_code`），`last-offline.json` 与 `offline-history.jsonl` 拆存 `push: {title, tips}` |
| `scripts/scan-verification-symbols.py` | 新增：从官方 `wrapper.node` 复核登录/设备确认符号 |
| `config.acidify.example.json`、两个本地配置 | 显式写入默认策略 |

## 官方二进制与 SnowLuma 对照

复核输出：[`binary-unusual-device.txt`](binary-unusual-device.txt)（`python scripts/scan-verification-symbols.py --module <wrapper.node>`，两个构建各跑一次）。

| 发现 | 值（3.2.35-54395 / 3.2.19-39038） | 结论 |
| --- | --- | --- |
| `unusualDeviceCheckSig` | ×2 / ×1 | 设备确认的签名是官方登录服务自己的字段 |
| `SsoNTLoginEasyLoginUnusualDevice` | ×2 / ×2 | v3 走的二维码确认就是官方的 `EasyLogin` 异常设备分支 |
| `SsoNTLoginPasswordLoginUnusualDevice`、`SsoNTLoginAuthNewDevice`、`verifyNewDeviceWithPwd` | ×2 / ×2、×2 / ×2、×8 / — | 官方还有密码与 AuthNewDevice 两条完成路径；固定核心只实现二维码一条 |
| `verifyNewDeviceWithPwd not supported in external version` | 存在 | 外发版关闭密码路径，说明"手机不在身边"在官方侧也不是可编程路径 |
| `UnusualDeviceMgr 0x31 ... qr_sig qr_url expire query fail_tips` | 存在 | 官方二维码同命令；`expire` 是服务端窗口，Acidify 的 `FetchQRCode(0x31)` 只解析 `sig/0xD1/0x17`，把 `expire` 丢弃 → 本地 `deadlineMs` 只能是本地策略 |
| `UnusualDeviceMgr 0x12 confirmed a1_sig a1_key no_pic_sig tgt_qr one_click_succeed_sig` | 存在 | 确认后服务端返回新票据；对应 Acidify `QueryQRCodeState(0x12)` 成功分支的 `uin/tgtgt/encryptedA1/noPicSig`，所以"同一会话继续"是官方语义 |
| `one_click_succeed_sig` | ×4 | 存在"手机侧直接批准"的结果；本地只能从 `CONFIRMED` 间接观察 |
| SnowLuma `parseKickNT` | `title`=f4、`tips`=f3，无时间戳、无错误码 | 强制下线推送只有两段文字 → NeoLuna 的文本分类是唯一入站信号；空文案是协议事实，不是分类表漏词 |
| SnowLuma `online_devices_changed` | 设备快照事件 | 注入路线能拿到设备快照，Acidify 不暴露 → NeoLuna 无法用它替代踢线文字 |

**由此产生的一条路线判断**：入站 `KickNT` 没有机器可读原因，出站 `140022011` 才是唯一的机器可读验证信号。所以 `sessionRenewal` 不只是维护手段，也是这条路线唯一的**验证传感器**——关掉它就只剩盲踢。示例配置因此改为 `sessionRenewal.enabled: true`（此前为 `false`）。一轮时代码里的 `renewalPolicy()` 默认值未变；二轮（v4）起默认值也改为开启。直接构造后端的离线工具仍不联网。

## 命令与输出

| 文件 | 内容 |
| --- | --- |
| `tests.tap` | `node --test --test-concurrency=1 --test-reporter=tap test/*.test.js`，**307 通过 / 0 失败**（v0.8.0 为 263；一轮 277：状态机 7 条、Worker 级净增 6 条、下线分类 1 条；二轮 v4 净增 14；其余 16 条是同期的扫码提醒单元用例 8 条、Worker 级 1 条，以及当时并行进行的上游后端用例 7 条）。该记录对应 10:44 的工作树，最终工作树的记录在 v0.10.0 |
| `preflight-verification.json` | `src/cli.js --config <54395 示例配置> --check`，离线；token 用占位值，仅证明存在性。`checks` 新增 `verification_policy`；二轮起 `session_renewal.policy` 含 `jitterMs: 600000`、`verification.policy` 含 `queryIntervalMs: 5000`；`verification.server_grace_period = not_observable`，`session_renewal.enabled = true` |
| `binary-unusual-device.txt` | `python scripts/scan-verification-symbols.py --module <wrapper.node>` 对 3.2.35-54395 与 3.2.19-39038 各跑一次：登录符号计数与 `UnusualDeviceMgr` 字符串 |

## Worker 级验收（离线，真实子进程 + 固定核心桩）

| 用例 | 断言 |
| --- | --- |
| `renewal-verify`（挑战可答） | 进入 `awaiting_user` 后不退出；二维码出现两次（登录 + 挑战）；`verification.state=completed`、`last.outcome=completed`、`server_code=140022011`；仍在线；`session_renewal.phase=scheduled`；没有生成 `last-offline.json`；`logins_last_hour=1`（挑战不消耗登录预算） |
| `renewal-verify-stuck`（挑战窗口内） | 挑战期间 `online=false`，`friends()` 与 `send()` 均返回 `VERIFICATION_REQUIRED`（不是含糊的 `OFFLINE`） |
| `renewal-verify-stuck`（无人确认） | `verification.state=unanswered`；终止码 `SESSION_VERIFICATION_UNANSWERED`；`verification-history.json` 末条 `outcome=unanswered`；`offline-history.jsonl` 末行分类一致；二维码文件已删除 |
| `renewal-verify-always` + `maxPerDay:1` | 第二次要求直接命中预算：终止码 `SESSION_VERIFICATION_BUDGET`，不再开二维码窗口，`attempts_24h=1` |
| `renewal-verify-cancel`（二维码被取消） | 终止码 `SESSION_VERIFICATION_CANCELLED`；`verification.state=abandoned`；`verification-history.json` 与 `offline-history.jsonl` 都留下记录 |
| `renewal-verify` + `enabled:false` | 回到 v2 行为：只出现登录二维码，终止码 `SESSION_VERIFICATION_DISABLED`，`session_renewal.phase=failed` |
| `offline-no-text`（空推送） | `last-offline.json` 分类为 `KICKED_NO_TEXT`、`reason` 为空、`push` 不存在；`offline-history.jsonl` 一致 |

## 二轮（v4）：把一轮写了却没接上的四处接上

同日第二轮，依据 [技术路线 v4](../../risk-control-route-v4.md)。一轮的路线判断不变，改的是实现与它自己的文档不一致的地方：

| # | 一轮的实际行为 | v4 | 文件 |
| --- | --- | --- | --- |
| A | `renewalPolicy()` 默认 `enabled: false`，默认运行下挑战道收不到任何输入 | 默认 `true` | `src/session-renewal.js` |
| B | `nextAt = issued + intervalMs`：零抖动、不看历史 | `jitterMs`（只提前，至多基准的一半）+ `ttlHint`（服务端结束过的最短票据年龄的 80%） | `src/session-renewal.js`、`src/offline-history.js`、`src/backends/acidify-worker.js` |
| C | `cooldownMs` 定义了、校验了、写进文档了，`begin()` 从未读它 | 只对 `unanswered` / `abandoned` 冷却；新增 `SESSION_VERIFICATION_COOLDOWN` | `src/verification-lane.js`、`src/backends/acidify-worker.js`、`scripts/session-report.js` |
| D | 应答期 QR 轮询写死 3 秒 | `queryIntervalMs` 默认 5000 | `src/verification-lane.js`、`src/backends/acidify-worker.js` |
| — | 历史环 16 条，小于 `maxPerDay` 的上限 64 | 环与上限对齐到 64 | `src/verification-lane.js` |
| — | 挑战只记 `source` / `server_code` | 加 `context`：票据年龄、续期次数、在线时长、近一小时发送数、缓存命中 | `src/backends/acidify-worker.js` |

**接手复核时修正的一处（v4 初稿的缺陷）**：`ttlHint` 初稿对 `offline-history.jsonl` 的**所有**记录取最小票据年龄。正常停一次网关会留下 `PLANNED_STOP`，续期成功后票据年龄又从零算起，所以两次普通重启、或长跑会话里的任意两条记录，都能把续期间隔拖到十几分钟一次——正是这条路线最贵的流量。现只统计服务端结束、且用的是登录时那张票的会话（规则表见 v4 §2）。把选择规则临时改回初稿写法时，对应用例失败；改回后通过。

Worker 级新增用例（离线，真实子进程 + 固定核心桩）：

| 用例 | 断言 |
| --- | --- |
| 预置一条 `unanswered` 的挑战历史后启动 `renewal-verify` | 终止码 `SESSION_VERIFICATION_COOLDOWN`；只出现登录二维码（要求没有到达核心）；`verification.cooldown_remaining_ms > 0`；`offline-history.jsonl` 末行分类一致；不生成 `last-offline.json` |
| `renewal-verify`（挑战可答）后的 `verification-history.json` | 末条 `context` 含五个字段；票据年龄约 7201 秒（桩用两小时旧的票登录）；`renewals = 0` |
| `renewal-verify` + `queryIntervalMs: 7000` | 核心收到的两次 `login()` 轮询间隔依次为 `3000`、`7000`：首次登录不变，只有应答窗口放慢 |
| 预置下线历史后启动 `renewal-success` | 带 60 分钟边界与三条干扰记录（普通重启、另一台设备、续期后被踢）的目录：`next_at − credential_issued_at = 48 分钟`；只有普通重启记录的目录：仍为 2 小时 |

本机账号按现行规则的取值：两条边界样本（票据年龄 106m31s 与 151 分钟时被踢）→ `ttlHint = 106m31s`，下次启动后续期点落在票据签发后 75–85 分钟。同一份历史的在线时长离散度为 0.898（36 / 110 / 3 分钟），`pnpm report` 的读数是"更像评分判定"，所以这是留余量，不是已证实的修复。

## 没能验证的

1. **服务端是否真的在续期时下发 `140022011`。** 本轮全部是进程内桩：`SessionRenewalException` 由 fixture 构造，`login()` 的 `unusualSig` 分支由核心实现保证，但没有实号触发样本。
2. **确认后的票据是否被服务端接受。** 离线只证明"同一 `sessionStore` 继续、维护时钟重置"，不能证明服务端认可这次确认。
3. **本地 180 秒期限与服务端宽限期的关系。** 服务端宽限期本地观测不到，`deadlineMs` 是 NeoLuna 自己的选择。
4. **挑战成功对信任评分的影响。** 未知；不能说"扫一次码就恢复信任"。
5. **v4 四处改动的实号效果**（二轮）。冷却、应答期降噪、`ttlHint` 都只有离线与进程内证据；`ttlHint` 的前提——"被踢时的票据年龄约等于票据寿命边界"——在本机账号上与"评分判定"的读数并存，本地无法区分。

## 实机（2026-12-04）

09:14:24 登录成功，`verification.state=idle`、`attempts_24h=0`，维护排期 11:14:24。实机立刻暴露两个离线测试没覆盖的问题：`KickNT` 两段空文字被拼成 `": "` 导致空推送误判（已修，三次历史下线里两次命中）；`get_status.neoluna.verification` 在空闲时为 null（已补首次上报，下次启动生效）。细节与时间线见 [实机验证记录](live-2026-12-04.md)，事件流见 `live-events-2026-12-04.jsonl`。

尚未观测：续期是否触发 `140022011`、`#nl` 自聊应答、被踢时的分类落盘。

**二轮后的实机状态（09:55 核对，只读本地文件）**：网关仍是 09:12 启动的进程，内存里是一轮的代码——续期排期仍是固定相位的 11:14:24，状态里没有 `jitter_ms`。v4 的改动在下次启动时生效；两个本地配置显式写的是一轮的策略字段，`jitterMs` 与 `queryIntervalMs` 走默认值，不需要改配置。没有为了换代码重启它：重启消耗一次登录预算，也会打断对 11:14 这次续期的观测。`live-events-2026-12-04.jsonl` 在采集结束（12:16）后已转成 UTF-8，`self_id` 按惯例替换为 `[ACCOUNT]`。

**结果（会话结束后补记）**：两次续期（11:14:24、13:14:24）都成功，都没有验证要求。会话在线 327 分钟后于 14:41:20 被踢，分类 `KICKED_SESSION_EXPIRED`，`push` 的 `title`/`tips` 各自落盘。续期越过了票据的 2.5 小时边界，没有越过从登录算起的约 5.5–6 小时上限。原先列为未观测的三项里，"续期是否触发 `140022011`"（这次没有）与"被踢时的分类落盘"（成立）已有答案，`#nl` 自聊应答仍未观测。细节见实机验证记录的"结果"一节。

三轮（v5，扫码提醒）与本目录同期完成，记录在 [v0.10.0](../v0.10.0/README.md)。

## 结论

验证要求从"必然导致掉线"变成"限时人工确认，答完同一会话继续"，并且答不上时的代价可归因、可预算。它不改变 v1/v2 的另一个结论：无预兆的 `KickNT`、签名上下文与客户端身份仍在本地能力之外。
