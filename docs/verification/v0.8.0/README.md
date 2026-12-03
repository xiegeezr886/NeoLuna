# v0.8.0 验证记录

日期：2026-12-03。三件事：

1. 新增 `upstream` 后端（会话归属对照实现，**不在当前路线**）。
2. 把协议身份从 `3.2.19-39038` 升级到官方 `3.2.35-54395`，并从同一 RPM 重新提取签名模块。
3. 新增读缓存：把重复身份查询的扇出收敛在本地（**Acidify 路线本轮唯一的实质优化**）。
4. 新增观测：`traffic.json` 记录实际发包量与缓存吸收率，`offline-history.jsonl` 记录每次会话结束的时长与票据年龄。

## 命令与输出

| 文件 | 内容 |
| --- | --- |
| `tests.tap` | `node --test --test-concurrency=1 test/*.test.js` 全量回归（含 `upstream.test.js`、`upstream-cli.test.js`、`read-cache.test.js`） |
| `preflight-upstream.json` | `src/cli.js --config <upstream 配置> --check`，离线，不联网 |
| `preflight-54395.json` | `src/cli.js --config <3.2.35-54395 配置> --check`，离线，不联网 |
| `signer-contract-54395.json` | `scripts/check-local-signer.js --sample --version 3.2.35-54395`，真实 HTTP 打到本地签名服务 |
| `signature-comparison.txt` | 两个构建在同一输入下的原生签名字节与长度 |

## 实号登录（2026-12-03 04:42Z）

`3.2.35-54395` 身份 + 新签名模块的第一次真实登录已通过，账号 [ACCOUNT]：

```
{"type":"qr_state","state":"WAITING_FOR_CONFIRMATION"}
{"type":"qr_state","state":"CONFIRMED"}
{"type":"backend_state","state":"online"}
{"type":"status","online":true,"good":true,...}
{"type":"account_verified","account":"[ACCOUNT]","message_delivery_tested":false,...}
```

`session-health.json`：`credential_issued_at = 1796272948000`、`online_since = 1796272949282`、`transport.retries = 0`、`heartbeat_failures = 0`。完整记录见 [`live-login-3.2.35.txt`](live-login-3.2.35.txt)。

**由此转为已验证的两件事：**

1. 新模块入口 `0x6856284` 正确——原生函数返回合法的 48 字节签名，服务端接受。
2. `SubAppId = 537391511`（取自官方包 `package.json` 的 `appid.linux`）正确。此前这是整条链路上唯一的推断值，现在不再是推断。

**设备身份的现场观察：** 新数据目录生成的是全新档案（`deviceName` `Lagrange-85a1df` → `Lagrange-b7b062`，GUID 亦不同），但手机侧没有任何新设备确认，登录设备列表仍显示原来那台老设备。结论：设备列表按机型归并、看不出服务端判定；而**登录环节没有为"新设备"付出任何额外代价**，H3 在登录门上不成立，H2（安全验证没人接）权重上升。详见 [`live-login-3.2.35.txt`](live-login-3.2.35.txt)。

**仍未验证：** 长期在线（2.5h/6h 边界未到达）、全部命令的签名、消息收发。

## 第一次被踢：票据边界实测（2026-12-03 07:13Z）

会话在运行 109.7 分钟后被服务端终止。把时间点摊开看，边界跟的是**凭据年龄**而不是进程时长：

| 事件 | 时刻（UTC / +08） |
| --- | --- |
| 凭据（A1）签发 | 04:42:28Z / 12:42:28 |
| 本次进程登录（复用同一 A1，未扫码） | 05:23:17Z / 13:23:17 |
| 被踢 | 07:13:02Z / 15:13:02 |
| 进程在线时长 | **109.7 分钟** |
| 凭据年龄 | **150.6 分钟（2h30m34s）** |

中间重启过三次（13:12、13:18、13:23），每次都靠保存的 A1 自动上线。**A1 的时钟没有随重启重置**，这正是"重启救不了"的机制解释。

被踢时的会话证据：

```json
{"category":"KICKED_REASON_UNCLASSIFIED","reason":": ","online_ms":6584135,
 "credential_age_ms":9034016,
 "transport":{"retries":0,"heartbeat_failures":0,"last_event":null},
 "risk":{"counts":{"read":1,"message":2,"management":0,"sensitive":0},"blocked":0}}
```

- 传输层全程干净（0 重试、0 心跳失败、无异常事件），排除本地网络问题。
- 踢下线推送的 `title`/`tips` 都是空串，因此分类为 `KICKED_REASON_UNCLASSIFIED`，而不是之前那句"登录已失效"。
- 在线期间共发出 3 个请求：2 次 `#nl` 回复 + 1 次 `loginInfo`，不存在高频扇出。

**结论：约 2.5 小时是一次票据边界，起点是凭据签发时间。** 这与用户早期观察的"2.5 小时"完全吻合，也解释了为什么换进程、换数据目录之外的任何重启都无效。

### 修正：第二次下线只有 3 分钟

上面那条结论在同一天被推翻。15:48 扫码登录拿到全新凭据后，会话在 **3 分 7 秒**后再次被终止：

| | 第一次 | 第二次 |
| --- | --- | --- |
| 凭据签发 | 12:42:28 | **15:48:34**（全新） |
| 被踢 | 15:13:02 | **15:51:42** |
| 凭据年龄 | 150.6 分钟 | **3.1 分钟** |
| 分类 | `KICKED_REASON_UNCLASSIFIED`（文案为空） | `KICKED_SESSION_EXPIRED`（"登录已失效"） |
| 期间请求 | 3 个（2 次 `#nl` + 1 次登录信息） | 2 个（1 次登录信息 + 1 次 `#nl` 回复） |

两次的签名完全不同，所以**"2.5 小时票据边界"不是一个稳定规律**。第一次的 150 分钟要么是当时的信任状态允许，要么只是巧合。

中间发生了什么：3 小时内登录 5 次（12:42、13:12、13:18、13:23、15:48），其中 2 次扫码（15:43 出码过期、15:48 成功）。这与仓库原有文档里"反复被踢时快速重登会放大暴露面"的判断一致——**登录频率本身可能就是第二次 3 分钟下线的原因**。

账号保护把冷却从 30 分钟翻倍到 **60 分钟**（16:51:42 解除），这是设计好的退避。

**因此现在的结论是：** 边界不是纯时间函数，而是"账号当前信任状态 × 行为"的结果。要区分这两种情况，缺的仍然是手机侧是否出现验证提示这一条现场证据。

## 说清楚哪些是实测、哪些不是

**实测：**

- 上游后端：动作透传、事件转换、只读动作的别名重试、写动作不重放、断线语义，以及真实 CLI 起停一次完整往返（`upstream.test.js`、`upstream-cli.test.js`）。
- 读缓存：TTL 命中与过期、并发合并成一次加载（含 `force`）、失败不缓存、有界淘汰、禁用直通，以及适配器层“重复查询只打一次核心、`no_cache` 穿透”（`read-cache.test.js`）。
- 观测：按动作族计数、滚动一小时窗口、每分钟峰值、`insufficient_data`/`moderate`/`fan_out_risk` 判定、报告脚本退出码（`traffic.test.js`）；worker 落盘 `traffic.json` 与 `offline-history.jsonl`（`worker-runtime.test.js`）；历史解析（含硬杀造成的半行）、时长离散度判读、验证提示计数（`offline-history.test.js`）。
- 诊断脚本：`session-report.js` 在缺少历史文件时不报错、`traffic-report.js` 在缺少快照时说明原因而不是编数字。
- 离线预检：新 AppInfo 能被固定依赖解析，`linux-54395-basic` profile 绑定通过，签名策略仍是 Linux 94 条需签名命令。
- 签名服务：VM 内加载 `3.2.35-54395` 模块，`neoluna_init` 返回 0，`wtlogin.trans_emp` 探针返回 48 字节签名，就绪检查通过。
- 构建绑定：同一输入在两套模块上分别得到 32 字节与 48 字节签名。

**没有验证：**

- 长期在线：会话在 2026-12-03 04:42Z 建立后仍在运行，2.5h/6h 边界尚未到达。
- 没有发送消息，`message_delivery_tested` 仍为 `false`；`signature_validity` 从 `NOT_VERIFIED_WITH_QQ` 收紧为"登录与初始化命令已被接受，其余命令未逐条验证"。
- `upstream` 路由只是"会话不由 NeoLuna 产生"，账号仍被第三方自动化使用，平台侧处置风险不为零。

## 新增的入口

```powershell
# 用新构建重新提取模块（RPM 走 libarchive 的 tar）
python scripts/extract-signer-module.py --package QQ_3.2.35_261103_x86_64_01.rpm --version 3.2.35-54395
# 打包含新模块的服务
python scripts/package-signer.py --version 3.2.35-54395
# 校验服务身份与签名形态
node scripts/check-local-signer.js --sample --version 3.2.35-54395
# 上游后端（保留，不在当前路线）
node src/cli.js --config config.upstream.local.json --check
# 观测：发包量与缓存吸收
pnpm traffic --data data/live-[ACCOUNT]-54395
# 观测：下线归因
pnpm report --data data/live-[ACCOUNT]-54395
```
