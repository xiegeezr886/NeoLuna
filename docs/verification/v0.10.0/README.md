# v0.10.0 验证记录

版本：`0.10.0`（`package.json` → `src/version.js` → `#nl` 状态输出）。技术路线：[v5](../../risk-control-route-v5.md)。

本轮从 [技术路线 v3](../../risk-control-route-v3.md) 往下走了两级，两级都是**被实号证据推动**的，不是猜。

## 1. 本轮改了什么

### v4：把 v3 写了但没接上的四处接上

| # | 问题 | 落点 |
| --- | --- | --- |
| A | `renewalPolicy` 默认 `enabled: false`，而 L1 只从 `renewSession()` 抛出 → 默认运行时挑战道收不到任何输入 | `src/session-renewal.js` 默认改 `true` |
| B | 续期固定在 `issued + intervalMs`，零抖动、不看历史 | `jitterMs`（只提前）+ `ttlHint`（按自有 `offline-history` 最短票据寿命的 80% 收紧） |
| C | `cooldownMs` 在 policy、校验、文档里都有，`begin()` 从未读它 | `VERIFICATION_COOLDOWN`；只对 `unanswered`/`abandoned` 生效，`completed` 不冷却 |
| D | 应答期 QR 轮询写死 3 秒 → 180 秒窗口 60 次 0x12 | `verification.queryIntervalMs`（默认 5000 → 36 次） |

v4 同时明确否掉了四条路（同一 `unusualSig` 复用、拿服务端 QR 有效期、被踢后改走 `qrCodeLogin`、密码确认路径），理由见 [v4 §6](../../risk-control-route-v4.md)。

### v5：判定落在设备身份，不在会话行为

2026-12-04 实号下线，手机端原文是**"设备存在外挂或其他软件影响 QQ 正常使用"**，而当时 `verification.attempts_24h = 0`——一次验证都没发生过。对账还发现：截图里的"最后登录 11:14:24"正是**第一次续期**的时刻，也就是**续期在服务端就是一次登录**。

| 改动 | 落点 |
| --- | --- |
| 声明平台 ≠ 宿主平台时 `--live` 拒绝启动（`PLATFORM_MISMATCH`），`--check` 仍退出 0 | `src/preflight.js`、`src/cli.js`、`acidify.allowForeignPlatform` |
| 平台不一致时设备名不再借宿主主机名 | `src/device-name.js` |
| 设备身份三元组落盘（`device_name` / `guid_prefix` / `appinfo_platform` + `worker_host` + `platform_consistent`） | `session-health.json` 的 `identity` |
| 承载路径与去 AstrBot 化 | `scripts/wsl/install-wsl2.ps1`、`scripts/wsl/bootstrap-neoluna.sh`、[v5 §4](../../risk-control-route-v5.md) |

## 2. 离线验证（已覆盖）

```text
tests.tap        # node --test --test-reporter=tap test/*.test.js
# tests 298
# pass 298
# fail 0
```

本轮新增/改写的用例：

| 文件 | 覆盖 |
| --- | --- |
| `test/verification-lane.test.js` | 冷却单独拦住第二次开窗（`maxPerDay: 0` 时仍拒）、`completed` 不清冷却、`context` 落盘、`queryIntervalMs` 越界、history 容量 64 |
| `test/session-renewal.test.js` | 抖动只提前（`random=0.5` 提前一半、`0.999999` 仍在基准内）、`ttlHint` 把续期拉进实测寿命的 80%、默认 `enabled: true` |
| `test/worker-runtime.test.js` | 挑战应答链路六个用例沿用；`renewal-*` fixture 固定 `jitterMs: 0` 以保持时序断言确定 |
| `test/preflight.test.js`、`test/device-name.test.js` | 平台 warning 文案保留、`PLATFORM_MISMATCH` 出现在 `blockers`、默认设备名规则 |

`preflight-verification.json` 是当前树在本机配置上的离线预检输出，注意这三块是本轮新加的：

```json
"identity": { "device_name": "Linux-PC", "appinfo_platform": "Linux", "appinfo_version": "3.2.35-54395",
              "declared_client_os": "linux", "worker_host": "win32", "platform_consistent": false },
"platform_consistency": { "declared": "linux", "worker_host": "win32", "consistent": false, "blocking": true },
"blockers": [{ "code": "PLATFORM_MISMATCH", ... }]
```

`portable-smoke.txt` 是 0.10.0 便携包的构建与 smoke 记录（五个平台产物 + SHA-256 + win-x64 启动检查）。

## 3. 未验证（不宣称已完成）

| 项 | 状态 | 需要什么 |
| --- | --- | --- |
| 实号验证 v4 的挑战应答 | 未验证 | 服务端要真的下发 `140022011`；本轮实号是直接踢，没给机会 |
| 实号验证 v5 的平台一致性 | 未验证 | 需要 WSL2（`wsl --install` 需管理员 + 重启），当前机器未安装 |
| `ttlHint` 收敛 | 未验证 | 需要 ≥2 条真实的 `offline-history.jsonl` 下线样本 |
| 冷却 `SESSION_VERIFICATION_COOLDOWN` 实号触发 | 未验证 | 需要一次 unanswered 挑战 |
| 续期 = 服务端登录 这条口径 | **已由 2026-12-04 的对账支持**（截图"最后登录"= 第一次续期时刻），但只有一个样本 | 再观察一到两次 |

## 4. 已知的踩坑

- `docs/verification/v0.10.0/tests.tap` 在 2026-12-05 被本轮的完整测试输出覆盖（原文件是 0.10.0 打包时的同版本测试结果）。内容等价，行数以本次为准。
- PowerShell 5.1 按 GBK 解析无 BOM 的 UTF-8 `.ps1`：`scripts/wsl/install-wsl2.ps1` 必须保存为 **UTF-8 with BOM**，`.gitattributes` 已用 `-text` 固定。
