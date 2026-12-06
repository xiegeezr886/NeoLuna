# 风控相关问题修复记录（2026-12-06）

对象是 `docs/risk-control-trigger-analysis.md` §10.3 的 7 条问题清单。每一条都注明「改了什么 / 为什么 / 怎么回滚 / 怎么验证」；改不动的写在 §3，不假装修过。

## 1. 已修

### 1.1 看门狗重启—索码循环（清单第 1 条）

**问题**：凭据被吊销后，看门狗每 5 分钟重启一次网关，每次启动都向登录服务要一张新二维码。12-06 实测 26 次启动、7 次二维码、5 次过期。

**修复**（`scripts/gateway-keepalive.sh`、`scripts/neoluna-gateway-keepalive.service`）：

- `keepalive.state` 从 1 行扩展为 3 行：`last_start` / `fail_streak` / `evaluated_start`（旧文件可读，缺行按 0 处理）。
- 一次启动在 `SHORT_LIVED_SECONDS`（默认 180 秒）内退出，计为一次失败，`fail_streak++`；`evaluated_start` 保证同一次启动只计一次。
- 两次尝试之间的间隔改为 `MIN_GAP × 2^min(fail_streak,4)`，上限 `MAX_GAP_SECONDS`（默认 3600）：**5 → 10 → 20 → 40 → 60 分钟**。
- 会话一旦到达 `online`，`fail_streak` 清零。
- `awaiting_user`（二维码在屏幕上）仍然不动；`login_not_before` 仍然优先。

`neoluna-gateway-keepalive.service` 增加 `NEOLUNA_MAX_GAP_SECONDS=3600`、`NEOLUNA_SHORT_LIVED_SECONDS=180`。服务执行的是 `/mnt/c/.../scripts/gateway-keepalive.sh`，改仓库文件即生效；`systemctl restart` 需要重新安装 unit 才会读到新环境变量（§4）。

**回滚**：`git checkout -- scripts/gateway-keepalive.sh scripts/neoluna-gateway-keepalive.service`，并 `rm -f data/live-wsl/keepalive.state` 让状态回到默认。

**验证**：`keepalive.log` 里连续失败应出现 `previous start lived Ns; consecutive short starts: k` 与 `waiting …s before trying again (short-start streak k, gap Gs)`；成功上线后出现 `session reached online; short-start streak cleared`。

### 1.2 登录节奏参数（清单第 2、3 条）

`config.wsl.local.json` 的 `acidify.safety`：

| 项 | 旧 | 新 | 理由 |
| --- | --- | --- | --- |
| `loginsPerHour` | 4 | **2** | 一次扫码 + 一次重试够用；4 次在二维码流程下会触发一整小时的 `LOGIN_BUDGET` |
| `loginMinIntervalMs` | 60000 | **120000** | 被踢后不秒重连 |
| `offlineCooldownMs` | 120000 | **300000** | 与看门狗 5 分钟起步对齐 |
| `maxOfflineCooldownMs` | 1200000 | **3600000** | 连续下线时退避到 1 小时 |

`sessionRenewal.minIntervalMs: 5400000`、`intervalMs: 7200000` 保持不动（续期下限已在两棵树生效）。

**回滚**：`cp config.wsl.local.json.bak-before-fixes config.wsl.local.json`（本次修改前已备份）。

**验证**：网关重启后 `session-health.json` 的 `account_safety.policy` 应显示新值；`diagnostics` 表里 `LOGIN_BUDGET` 的日计数应下降。

### 1.3 空 push 的诊断口径（清单第 7 条）

**问题**：14:44:38 的 `KickNTResponse` 两段文字都为空，`offline-history.jsonl` 只记 `KICKED_NO_TEXT`，无法区分"服务端发了空包"与"解析没找到分隔符"。

**修复**（`src/backends/login-errors.js`、`src/backends/acidify-worker.js`，两棵树同步）：

- `offlineReason()` 新增 `push_state`：`TEXT`（有标题/正文）/ `EMPTY`（服务端两段都空）/ `NO_SEPARATOR`（原文里没有 `": "`）。
- `offline-history.jsonl` 每行新增 `push_state` 字段（与 `push`、`server_code` 并列）。

**回滚**：`git checkout -- src/backends/login-errors.js src/backends/acidify-worker.js test/login-errors.test.js`（Windows 树）；WSL 树对应文件由同步脚本就地覆盖，回滚时从 Windows 树的旧版复制。

**验证**：下一次下线后 `offline-history.jsonl` 最后一行应带 `push_state`；`session-report.js` 不需要改（它只读 `category`/`reason`）。`test/login-errors.test.js` 的期望值已同步更新（6/6 通过）。

## 2. 未修：改不动或不能安全改

| 清单项 | 为什么不修 | 缓解 |
| --- | --- | --- |
| token/extra 恒空（第 4 条） | 需要让签名器调用 `0x3523110` 而不是直调 `0x6856284`；该函数的 arg1 是含 4 个宿主 `std::string` 的对象（偏移 +0x10/+0x40/+0x58/+0x70，libc++ 布局），语义未知，构造错误会让签名器进程崩溃。且即使初始化，token/extra 非空还需要 o3 握手（`SsoEstablishShareKey`），Acidify 不发 | 保持现状（`token=0, extra=0`，sign 正常）；在签名口径实验里单独评估，不与节奏修复同轮 |
| 心跳 10 s/270 s（第 5 条） | 在 `@acidify/core` 的 `PacketContext.postOnline` 内，改它等于改依赖 | 无本地开关；只能接受 |
| 登记包 4 字段、`DeviceInfo` 5 字段、`osVer` 常量（第 6 条） | 在 core 的 `BotOnline` / `generateDeviceInfo` 内 | 无本地开关；`deviceName` 是唯一可配字段 |
| CFF 巨型函数（0x68110f8–0x6ebe0e0）的完整语义 | 3.4 MB 状态机，CFF 下无法在合理成本内还原；且已确认 sign/token/extra 写入路径不引用自检 flag | 记录为"未证明、不宣称" |

## 3. 生效顺序

1. 看门狗脚本：**下次 `systemctl restart neoluna-gateway-keepalive` 时生效**（unit 重新安装后连环境变量一起生效）。
2. `config.wsl.local.json`：**下一次网关启动时生效**（`pnpm start` 读配置）。
3. `login-errors.js` / `acidify-worker.js`：**下一次网关启动时生效**。

当前（15:0x）网关处于 `LOGIN_COOLDOWN`，没有活跃会话；此时重启看门狗不会打断会话。

## 4. 重新安装 unit（已执行）

```bash
sudo cp /mnt/c/Users/OMEN/Documents/NeoLuna/scripts/neoluna-gateway-keepalive.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl restart neoluna-gateway-keepalive
systemctl cat neoluna-gateway-keepalive | grep -E 'MAX_GAP|SHORT_LIVED'
```

2026-12-06 15:12 已执行。重启后第一条日志即验证了新逻辑：

```text
15:12:58 previous start lived 97s; consecutive short starts: 1
15:12:58 gateway down; waiting 503s before trying again (short-start streak 1, gap 600s)
```

`keepalive.state` 已写入三行（`last_start` / `fail_streak` / `evaluated_start`）。

## 5. 回归

```bash
cd /home/Neoluna/NeoLuna && node --test --test-concurrency=1 test/*.test.js
node src/cli.js --config config.wsl.local.json --check
```

`--check` 只读，不登录；应显示 `blockers: []`、`sign_scope`、`unsigned_profile` 与新 `safety` 参数。

> **20:17 修正**：`--check` 也要两个 token 在环境里（网关启动脚本正是先 `cat data/*.token` 再导出）。缺了它只会打印 `STARTUP_FAILED: Token must be set and contain only visible ASCII characters without spaces`，看起来像配置坏了，其实是环境缺变量。用 `export NEOLUNA_SIGNER_TOKEN=$(cat data/signer.token)`、`export NEOLUNA_ONEBOT_TOKEN=$(cat data/onebot.token)` 之后再跑，或直接用 `_zcode/check-config.sh`；20:17 用后者实测 `configuration_valid: true`、`blockers` 为空。

2026-12-06 15:1x 实测：

| 项 | 结果 |
| --- | --- |
| WSL 全量测试 | **307 项：304 通过、0 失败、3 跳过**（31.8 s） |
| `test/login-errors.test.js` | 6/6 通过（期望值已随 `push_state` 更新） |
| `node --check` | `acidify-worker.js`、`login-errors.js`（两棵树）通过 |
| `bash -n scripts/gateway-keepalive.sh` | 通过 |
| `node src/cli.js --check` | `configuration_valid: true`，`safety` 与 `sessionRenewal` 显示新值 |

## 6. 修订：两条已知问题都关掉了，外加一条环境事实

### 6.1 重启看门狗会停掉网关 → 网关改在自己的 scope 里（19:50）

15:11:21 的教训（15:12:58 `systemctl restart` 把已经出二维码的网关一并停掉）在 19:50 关掉：`start_gateway` 现在先试 `systemd-run --user --scope`，网关因此落在自己的瞬时 unit（`neoluna-gateway-<epoch>.scope`）里；`KillMode=process` 只保护 `stop` 路径，而现在连 `restart` 也只会结束看门狗自己。

- **前提**：用户级 manager 要能活过最后一次登录，所以执行过一次 `sudo loginctl enable-linger Neoluna`（`Linger=yes`）。没有它，scope 会在最后一个会话结束时被停掉——那时 `systemd-run` 起不来，脚本退回原来的 `setsid nohup` 子进程，并在日志里写明 `a plain child of this unit (no user manager answered)`。
- **关掉这条路**：`Environment=NEOLUNA_GATEWAY_SCOPE=0`，或运行时 `NEOLUNA_GATEWAY_SCOPE=0`。
- **回滚**：`git checkout -- scripts/gateway-keepalive.sh scripts/neoluna-gateway-keepalive.service`，再 `sudo loginctl disable-linger Neoluna`。
- **验证（19:53 实测）**：`keepalive.log` 写下 `19:53:35 started gateway in its own scope (pid 12035)`，systemd 侧同时出现 `Started neoluna-gateway-1796558015.scope - [systemd-run] /usr/local/bin/node src/cli.js --config config.wsl.local.json --live`。用户 session 里一个同构的 scope（`systemd-run --user --scope sleep 120`）的 cgroup 是 `…/user@1000.service/app.slice/nl-probe-….scope`，`sudo systemctl restart neoluna-gateway-keepalive` 之后仍在——**restart 再也碰不到它**。
- **同一次实测里的两件事，都记下来**：
  1. 那个 scoped 网关 **0.575 秒后就退出了**：`STARTUP_FAILED: Protocol worker exited before ready (LOGIN_COOLDOWN)`。看门狗手里的 `login_not_before` 是 17:34 的旧值（19:44 那次下线由另一个进程实例结束，它没刷新这份快照），所以看门狗以为可以登录。代价是一次短启动，§1.1 的退避把它记成 `short-start streak 1`、下一次等 600 秒——顺带证明了退避逻辑本身在正常工作。
  2. `pid_of_gateway` 原先的 `pgrep -f "node src/cli.js --config …"` 会匹配到 `systemd-run … node src/cli.js …` 这个**启动器**，让失败的启动看起来像成功。现在正则锚定在命令行开头（`^node src/cli\.js --config …`，路径里的 `.` 已转义）。用真实形状验证过：`node src/cli.js --config config.wsl.local.json --live` 命中，启动器那种命令行不命中。

### 6.2 WSL 发行版会在最后一个客户端退出时 poweroff（19:53–19:55）

这条不是 NeoLuna 的代码问题，但它解释了"为什么网关老是被重启"的一大部分。

19:53:48 的 journal：

```text
systemd-logind[186]: The system will power off now!
systemd[1]: Stopped target multi-user.target - Multi-User System.
systemd[1]: Stopping neoluna-gateway-keepalive.service …
systemd[1]: Stopping neoluna-mirror.service …
systemd[1]: Stopping neoluna-signer.service …
```

`uptime -s` 仍是 17:29:34、`systemctl is-system-running` 仍是 `running`：**关机被新客户端中止了，但单位已经被停过一轮**。`journalctl --since <boot>` 里 `will power off` 出现 4 次。也就是说：从 Windows 跑一条一次性 `wsl -d Ubuntu -- …`，命令结束时 WSL 会请求关掉整个发行版；下一次 `wsl` 再把发行版叫起来，`Restart=always` 把服务拉回来。每一次这样的往返都等于"停网关 + 重启网关"，而 §1.1 统计的"26 次启动"里有多少属于这一类，目前分不清。

- **对策（19:59 已做）**：留一个常驻客户端把发行版钉住。`scripts/windows/hold-wsl-alive.ps1` 就是这么一件事：挂一个 `wsl -d Ubuntu -- bash -lc 'exec sleep 86400'`，客户端退出（`wsl --shutdown`、WSL 更新、重启）后 10 秒再挂上，日志写 `_zcode/wsl-hold.log`；入口是 `scripts/windows/start-wsl-hold.cmd`（无窗口）。实测：脚本起来后发行版里有 2 个 `sleep 86400` 客户端（其中一个是本轮的会话客户端），19:56 之后 `will power off` 计数为 0。
- **不要**用一次性 `wsl … -- cmd` 去驱动线上会话：那条命令结束时可能就是一次关机请求。
- **还差一步**：把 `start-wsl-hold.cmd` 挂到登录时的计划任务，否则重启后仍会重现。

### 6.3 Windows 树的自动测试 → 已跑（19:4x）

本机 `node` 不在 `PATH`，但 DSH 运行时里有一份 24.21.0，用它跑同一份 `test/`：见 §12 的回归表。

## 7. 桌面控制台：从"离线 / 数据库不可读"到在线可读（同日 17:30–19:30）

这条不在原问题清单里，是修完之后暴露出来的显示问题。

**四个叠在一起的根因：**

1. 桌面 console 读的是 `config.2217743445.local.json` 的 `dataDir = data/live-2217743445`（12-02 的旧目录），而网关在 WSL 的 `data/live-wsl`——**它看错了目录**。
2. 把 `dataDir` 指到 `\\wsl.localhost\...` 后，Windows 的 SQLite 直接报 `ERR_SQLITE_ERROR: unable to open database file`——**SQLite 打不开 UNC 路径**。
3. `config.console-ui.local.json` 指向不存在的 `data/console-ui/dist`，`realpathSync` 抛错，**连 `--ui-optional` 都救不回来**，console 起不来。
4. PowerShell 的 `Set-Content -Encoding utf8` 写出的 JSON 带 BOM，`JSON.parse` 报 `Unexpected token '﻿'`。

**修复：**

| 项 | 做法 |
| --- | --- |
| 数据目录 | `config.2217743445.local.json`、`config.desktop-wsl.json` 的 `dataDir` → `data/live-wsl-mirror` |
| 跨文件系统读库 | 新增 `scripts/mirror-live-wsl.sh`：用 SQLite 自己的 `VACUUM INTO` 导出 `messages.sqlite`（WAL 折叠进单文件），再复制 `traffic.json` / `last-offline.json` / `session-health.json` / `login-qr.png` |
| 定时 | `neoluna-mirror.service`（`while true; do …; sleep 15; done`，`Restart=always`） |
| 前端偏好 | `config.console-ui.local.json` 改名为 `*.bak-missing-dist` |
| BOM | 三份配置用 `UTF8Encoding($false)` 重写，已验证 `BOM=False` |

**结果**（19:28 实测）：

```
GET /api/overview
observation: {"state":"online","at":1796549999518}
storage: ready
totals: {"received":152,"pending":16,"requests":0,"actions":1}
events: 100
```

**代价**：统计与事件最多滞后 15 秒；每 15 秒做一次 `VACUUM INTO`（约 320 KB）。

## 8. 计划内重启：110 分钟 → 240 分钟

19:28 的会话已经在线 116 分钟且健康（跨过 17:40:55、19:00:55 两次续期，`retries=0`、`heartbeat_failures=0`、无 `KICKED_*`）。110 分钟的计划内重启会在一个健康会话上制造一次不必要的登录，因此：

```ini
Environment=NEOLUNA_PLANNED_SECONDS=14400
```

unit 已重新安装并启动（19:28:51 日志：`planned restart at 14400s`），没有打断当前会话。

## 9. 观察：会话寿命（1 个样本）

| 项 | 值 |
| --- | --- |
| 上线 | 17:32:21（免扫码，复用凭据） |
| 19:29 状态 | 仍在线，**116 分钟** |
| 续期 | 17:40:55、19:00:55 两次成功，下次 20:30:55 |
| 传输 | `retries=0`、`heartbeat_failures=0` |
| 被踢 | 无（`offline-history.jsonl` 最后一条仍是 14:44:38 的 `KICKED_NO_TEXT`） |

对比修复前：扫码后 2.1 分钟、续期后 7.9 / 14.8 / 21.9 分钟被踢。本轮的变量是 **90 分钟续期下限 + 停看门狗（二维码 7 次/天 → 0）+ 安全参数收紧**。一个样本不能定论，但方向与"登录密度是放大器"的假设一致。

> **19:44:47 已结案**：那次会话 132.4 分钟后被 `KICKED_SESSION_EXPIRED` 结束，是台账 14 条里最长的两次之一。台账与"84 分钟"猜想的否定见 §13。

## 10. outbox 上限：队列不是档案（同日 19:30）

19:29 的 `/api/overview` 显示 `pending: 75`，而且还在涨——OneBot 应用没连时，每条群消息都会在 `outbox` 里留下一条 `sent=0` 的事件。`store.js` 原来只插入、从不删除，`sent=1` 的行也永久保留。

**修复**（`src/store.js`）：

- 新增 `touch()`：每 64 次写入调用一次 `pruneOutbox()`。
- `pruneOutbox({ sentLimit = 2000, pendingLimit = 5000 })`：`sent=1` 保留最新的 2000 条，`sent=0` 保留最新的 5000 条，更旧的删除（按 id，最新优先）。
- `receive()` 与 `enqueueEvent()` 末尾调用 `touch()`。

**测试**（`test/store.test.js` 新增用例）：插入 6000 条未发送 + 2500 条已发送，`pruneOutbox` 删除 1000 + 500，保留 5000 + 2000，最新一条仍在；再跑一次是 no-op。7/7 通过。

**生效**：下一次网关重启。当前会话（17:32:21 起）不为此重启。

## 11. 看门狗自己被算术错误打死（19:47:52）

这条是本轮最严重的：**看门狗在看守期间死掉了，而且每次死法一样**。

**现场**：19:44:47 会话被 `KICKED_SESSION_EXPIRED` 结束，网关进程（pid 659）活着但 `Backend state: offline`。看门狗 19:44:52 进入"离线但无会话"分支，按设计应当等 180 秒后重启网关。19:47:52 它没有重启网关，而是自己退出：

```text
bash[8138]: /mnt/c/.../gateway-keepalive.sh: line 181: 1796549376
bash[8138]: 0
bash[8138]: 1796549376: arithmetic syntax error in expression (error token is "0
bash[8138]: 1796549376")
systemd[1]: neoluna-gateway-keepalive.service: Main process exited, code=exited, status=1/FAILURE
systemd[1]: neoluna-gateway-keepalive.service: Failed with result 'exit-code'
```

**根因**：§1.1 把 `keepalive.state` 从 1 行扩成 3 行，但循环开头仍是 `last_start=$(cat "$STATE")`——整份三行文件被当成一个数。`offline_since` 分支不调用 `read_state`，于是 `[ $((now - last_start)) -ge "$MIN_GAP_SECONDS" ]` 拿到带换行的值；bash 对算术展开的语法错误会**结束整个脚本**，不是跳过这一行。

**后果**：`Restart=always` 每 10 秒把它拉起来，它 180 秒后再死一次（19:48:03 → 19:51:03 → …），网关永远不会被重启。被踢之后"等 3 分钟自动重连"这条路径从 15:12 起就一直是断的，只是 17:32 那次是人工起的网关，把问题遮住了。

**修复**（`scripts/gateway-keepalive.sh`）：

- 新增 `as_int()`：进入 `$(( ))` 的每个值（`last_start`、`fail_streak`、`evaluated_start`、offline 分支的 `since`、两处 `not_before`）都先归一化，非数字一律按 0。
- `read_state` 改用 `sed -n 'Np'` + `as_int`，并在循环开头无条件调用；删掉 `last_start=$(cat "$STATE")`。
- `start_gateway` 用 `wait_for_pid`（5 秒）确认真的起了进程，再写日志里的 pid（原来是 `$!`，那是 `setsid` 的 pid，不是网关的）。

**测试**（新增 `test/keepalive.test.js`，仅 Linux 运行，Windows 跳过）：临时 HOME + 一份三行 `keepalive.state` + 一个只忠于命令行的假网关，断言脚本在"网关活着但没有会话"这条路径上**继续运行**并写下 `offline, but the last start was Ns ago; waiting`，且 stderr 没有 `arithmetic syntax error`。把 `cat "$STATE"` 临时放回去，这条测试立刻失败（`exitCode 1 !== null`）——回归是真的。

**验证**：见 §12。

## 12. 生效与回归（19:52–20:0x）

| 项 | 结果 |
| --- | --- |
| `bash -n scripts/gateway-keepalive.sh` | 通过（两棵树） |
| `test/keepalive.test.js`（WSL） | 1/1 通过；把 `cat "$STATE"` 放回去则失败（`exitCode 1 !== null`） |
| 同一测试（Windows） | 跳过 1 项（bash + pgrep 的组合只在 Linux 上有意义） |
| `sudo loginctl enable-linger Neoluna` | `Linger=yes` |
| `sudo systemctl restart neoluna-gateway-keepalive` | 19:50:32 起不再出现算术错误；19:53:33 正常做出重启决定 |
| 网关进入自己的 scope | 19:53:35 `neoluna-gateway-1796558015.scope`（journal 有 `Started …scope`） |
| scope 抗 restart | 探针 scope 在 `systemctl restart neoluna-gateway-keepalive` 后存活（19:56） |
| **Windows 全量测试** | **331 项：330 通过、0 失败、1 跳过**（90.2 s，`node --test --test-concurrency=1 test/*.test.js`） |
| `cargo check --all-targets`（`desktop/src-tauri`） | 通过（`Finished dev profile`，含托盘/`integrity.rs`/`selftest.rs` 的未提交改动） |
| `pnpm report --sessions`（真实台账 14 条） | 14 行全部打出，`verdict variable`，中位被踢会话 56 分钟 |

Windows 全量那次先跑出过一次 `worker-runtime.test.js:139` 失败，单文件重跑 41/41 通过、全量重跑也通过——它是一条对时序敏感的用例，不是本轮改动引起的。

## 13. 最后一个样本：132 分钟，`KICKED_SESSION_EXPIRED`（19:44:47）

17:32:21 上线的那次会话在 **132.4 分钟**后被服务端结束，是台账里最长的两次之一（12-06 01:38 那次 130.7 分钟）。它同时是 `push_state` 第一次在实号上落地：`push_state: "TEXT"`，`push` 是"下线通知 / 你的账号当前登录已失效，请重新登录。"——与 v6 记录的"登录已失效"同类。

**一个样本推翻了"84 分钟"的猜想**：v6 那次是上线 84 分钟后被踢，本次是**续期后 83.9 分钟**（18:20:55 续期 → 19:44:47 被踢），看上去像同一把尺子。但把 14 条台账并排看，`since_issue`（距票据签发）从 2.2 到 117.2 分钟都有，中位数 23.7 分钟——**不是"票据活 84 分钟"**，两次 84 只是巧合。`pnpm report` 的 `variable` 判读（离散度大 → 评分判定）与这条一致。

台账（`data/live-wsl/offline-history.jsonl`，14 条，`pnpm report --sessions` 现在能直接打出来）：

| # | 被踢时间 | 在线 | 票据年龄 | 分类 |
| --- | --- | --- | --- | --- |
| 1–2 | 12-05 13:03 | 0.6 / 0.4 min | 25.5 / 26.0 min | `PLANNED_STOP` |
| 3 | 12-05 14:38 | 84.5 min | 7.9 min | `KICKED_SESSION_EXPIRED` |
| 4–5 | 12-05 23:27–23:28 | 5.9 / 0.7 min | 5.9 / 6.6 min | `PLANNED_STOP` |
| 6 | 12-06 01:38 | **130.7 min** | 21.9 min | `KICKED_SESSION_EXPIRED` |
| 7–8 | 12-06 09:19–09:48 | 31.8 / 29.2 min | 31.8 / 61.1 min | `PLANNED_STOP` |
| 9 | 12-06 10:45 | 56.0 min | 117.2 min | `KICKED_SESSION_EXPIRED` |
| 10 | 12-06 11:07 | 7.3 min | 7.3 min | `PLANNED_STOP` |
| 11 | 12-06 11:40 | 20.8 min | 40.2 min | `KICKED_SESSION_EXPIRED` |
| 12 | 12-06 13:29 | 31.7 min | 14.8 min | `KICKED_SESSION_EXPIRED` |
| 13 | 12-06 14:44 | 2.1 min | 2.2 min | `KICKED_NO_TEXT`（空 push） |
| 14 | 12-06 19:44 | **132.4 min** | 43.9 min | `KICKED_SESSION_EXPIRED`（`push_state: TEXT`） |

**新增读法**（`pnpm report --sessions`）：把每次会话结束打一行（时间 / 在线 / 票据年龄 / 分类 / `push_state`）。聚合结论（中位数、离散度、`verdict`）本来就是对这 14 行的读数，能看到行才谈得上复核。`--json` 时同一份数组在 `ledger` 字段里；不带 `--sessions` 时不输出，报告仍然是摘要。

对着真实台账跑一次（20:0x）：

```text
History             14 session(s), 7 kicked, 7 planned stop(s), median kicked session 56m, spread 0.738, verdict variable
Ticket boundary     shortest server-ended session at 40m ticket age; renewal is scheduled inside it
Sessions            14 end(s), oldest first: online / ticket age / category / push_state
  12-06 01:38:49  online 130m 44s  ticket 21m 57s  KICKED_SESSION_EXPIRED
  12-06 10:45:02  online 56m 2s   ticket 117m 13s  KICKED_SESSION_EXPIRED
  12-06 14:44:38  online 2m 8s    ticket 2m 9s     KICKED_NO_TEXT
  12-06 19:44:47  online 132m 26s ticket 43m 53s  KICKED_SESSION_EXPIRED  TEXT
```

（中间行省略；完整 14 行由命令直接输出。）

## 14. 20:03 / 20:23 的两次空启动：看门狗看不见账号冷却（本轮修复，20:10–20:20）

### 14.1 现场

19:44:47 那次会话被 `KICKED_SESSION_EXPIRED` 结束，`recordOffline` 把 `offlineNotBefore` 推到 **20:44:47**（24 小时内第 6 次下线：300 s × 2⁵ 撞 `maxOfflineCooldownMs = 3600 s`）。看门狗并不知道这件事：

```text
20:03:51 started gateway in its own scope (pid 1887)
20:04:21 previous start lived 30s; consecutive short starts: 2
20:04:21 gateway down; waiting 1170s before trying again (short-start streak 2, gap 1200s)
```

那个网关 0.575 s 就退出了（`STARTUP_FAILED: Protocol worker exited before ready (LOGIN_COOLDOWN)`）。它没有登录、没有要二维码、没有碰网络，但被记成一次失败启动，streak 从 1 涨到 2，下一次尝试被推到 20:23:51——**又一次注定撞墙的启动**。

**根因**：看门狗的 `login_not_before()` 只读 `session-health.json` 里的 `account_safety` 快照，而那份文件停在 19:00。真正的状态在 `~/.neoluna/accounts/<sha256(account)>/safety.sqlite` 的 `body` JSON 里，由记录下线的那次写入。写它的进程和看门狗读的快照不是同一个实例，快照就永远差一拍。

### 14.2 改了什么

| 改动 | 位置 | 为什么 |
| --- | --- | --- |
| `login_policy()`：用 `python3` + `sqlite3` 只读打开每个账号目录的 `safety.sqlite`，取 `max(loginNotBefore, offlineNotBefore)`，与快照取较大者，并打印来源 | `scripts/gateway-keepalive.sh` | 冷却的事实来源是账号状态，不是某个进程顺手写的快照 |
| `keepalive.state` 第 4 行 = 启动前 `gateway.log` 的字节偏移；`start_refused_by_policy()` 只读这次启动写下的内容 | 同上 | 只有能区分「这次启动被策略拒绝」与「这次启动死了」，才能决定该不该记一次失败 |
| 被策略拒绝的启动**不计数**（streak 不变），日志写 `not a failed attempt` | 同上 | 退避是为了避开网关自己的问题；冷却不是网关的问题，而且它由下面的分支单独等 |
| 冷却日志节流：值不变时每 5 分钟一行 | 同上 | 原来 30 秒一行，一小时 120 行同样的时间戳 |
| `Diagnostic:` 行带上 message | `src/cli.js` | `LOGIN_COOLDOWN` 本身不说「还要等多久」，message 里有毫秒数 |
| 安装仓库中的 unit（旧版缺 `PLANNED_SECONDS=14400`、`MAX_GAP_SECONDS`、`SHORT_LIVED_SECONDS`、`GATEWAY_SCOPE`） | `/etc/systemd/system/neoluna-gateway-keepalive.service` | §8 写过 19:28 装过，但文件已经漂回旧版；不重装，§1.1 的退避上限和 §8 的 240 分钟计划重启都不生效 |

### 14.3 测试

`test/keepalive.test.js` 从 1 条变 3 条：

1. 原有用例（网关活着但没有会话）——现在把 `HOME` 指到临时目录；
2. **冷却被等而不是被撞**：`safety.sqlite` 里 `offlineNotBefore = now + 1 h`，断言日志出现 `the safety policy holds the next login until … (from safety:held)`，且**一次 `started gateway` 都没有**；
3. **被拒启动不计失败**：`gateway.log` 只有一条 `STARTUP_FAILED … (LOGIN_COOLDOWN)`，断言 `not a failed attempt (short-start streak 0)` 与随后的 `waiting … (short-start streak 0, gap 3600s)`，且没有 `previous start lived`。

第 1 条第一版超时失败，因为它继承了运行者的 `HOME`，于是读到了**这台机器上真实的冷却**（20:44:47）而拒绝启动。这恰好证明新逻辑在工作，也说明测试必须自带 `HOME`——现在三条都这样做。

### 14.4 实测（20:15:12 重启看门狗之后）

```text
20:15:12 keepalive watching /home/Neoluna/NeoLuna (config.wsl.local.json), planned restart at 14400s, offline grace 180s, gap 300s
20:15:12 gateway down; the safety policy holds the next login until 2026-12-06 20:44:47 (from safety:d1d65a8d), 1775s from now
```

`pgrep -af '^node src/cli\.js'` 为空：冷却期间不再起进程。`systemctl cat` 里的 8 个 `Environment=` 与仓库一致。

**还没验证的一条**：20:44:47 冷却到期后看门狗应自己起网关、复用凭据上线（`fail_streak` 会在 `online` 时清零）。这要等时间，不在本轮断言里。

### 14.5 回归（20:2x–20:5x，两棵树都跑）

| 项 | 结果 |
| --- | --- |
| Windows 全量 | **334 项：330 通过、0 失败、4 跳过**（4 条 keepalive 用例只在 Linux 有意义） |
| WSL 全量（对齐后） | **334 项：327 通过、0 失败、7 跳过**（4 条 desktop 用例 + 3 条 Windows-only） |
| `test/worker-runtime.test.js` | 41/41（挑战通道顺序修复之后） |
| `test/keepalive.test.js`（WSL） | 4/4（冷却等待、被拒启动、启动器诱饵、原有用例） |
| `node src/cli.js --check`（同步后的 WSL 树，带 token） | `configuration_valid: true`，无 blockers |
| `node scripts/session-report.js --data data/live-wsl --sessions` | 14 行全部打出，`median kicked session 56m`，与 §13 表一致 |
| `bash -n` / `node --check` | 通过（两棵树） |

跳过的 7 项都是「这台机器上没有这个前提」，不是被压掉的失败：desktop 的 4 条需要 `desktop/` 这份 checkout，keepalive 的 3 条需要 bash + pgrep。

**`test/desktop.test.js` 加了一个 `skip`**：它读的是 checkout 里的 `desktop/`（Axolotl vendored 源码、`tauri.conf.json`、页面 TS）。WSL 那棵树是运行部署（`src scripts test`），旧的 `desktop/` 副本会让「NOTICE 里 15 个文件」变成 13 个这种**因为副本旧而不是因为仓库错**的失败。判据是 `desktop/src-tauri/tauri.conf.json` 在不在；Windows 树上照旧 4/4 通过。

### 14.6 20:44:59：真的上线了，但看门狗认不出它（`^node` 与 `/usr/local/bin/node`）

冷却到期后看门狗第一次动手，结果一半对一半错：

```text
20:44:59 systemd-run --user --scope produced no gateway; starting it as a plain child instead
20:44:59 started gateway in a plain child of this unit (no user manager answered) (pid 12704)
20:45:29 previous start lived 30s; consecutive short starts: 3
20:45:29 gateway down; the safety policy holds the next login until 2026-12-06 20:46:54 …
```

`gateway.log` 里同时有：

```text
Backend state: starting
EXPERIMENTAL QQ adapter started; live compatibility is unverified.
… awaiting_user / Independent QQ login QR …
INSTANCE_IN_USE: Another gateway process is using this data directory
Backend state: online
```

**发生了什么**：`systemd-run --user --scope` 在 5 秒内没有让 `wait_for_pid` 看到进程，脚本于是又起了一个「普通子进程」。真实情况是 scope 里的网关（pid 12582）只是起得慢：它拿到了锁、显示了二维码、随后**复用凭据上线**（20:45:56，`renewal.successes = 0` 说明没有重新登录）；被脚本当成「网关」的那个普通子进程撞上 `INSTANCE_IN_USE` 立刻退出，于是被记成「lived 30s」的失败启动。

**为什么 `wait_for_pid` 看不见 12582**：`pgrep` 的锚定模式是 `^node src/cli\.js …`，而 `systemd-run` 在 execve 之前会把 `node` 解析成 `/usr/local/bin/node`——`/proc/<pid>/cmdline` 以绝对路径开头。§6.1 为了不把启动器当成网关而加的 `^` 锚，把「绝对路径的网关」一起挡在外面了。

**修复**（`scripts/gateway-keepalive.sh`）：

- `GATEWAY_MATCH="^(\S*/)?node src/cli\.js --config …"`：允许程序名前有一个目录前缀，仍然拒绝 `systemd-run …` 与 `setsid nohup …` 这类启动器（它们以启动器的名字开头）。
- `wait_for_pid` 从 20 × 0.25 s 拉到 40 × 0.25 s：瞬时 scope 要等用户 manager，5 秒不够。

**验证**：

- 模式对四种命令行逐一判定：`node …` ✓、`/usr/local/bin/node …` ✓、`systemd-run … /usr/local/bin/node …` ✗、`setsid nohup node …` ✗（`_zcode/deploy-pattern.sh` 的输出就是这张表）。
- 20:47:11 重启看门狗后：`session reached online; short-start streak cleared`——它终于看见那个已上线的网关（`pgrep` 命中 12582），并把 streak 从 3 清零；`keepalive.state` 变成四行（`log_offset = 182112`）。
- 新增测试「a launcher that only mentions the gateway is not mistaken for one」：用 `exec -a "systemd-run --user --scope node src/cli.js …"` 造一个启动器形状的诱饵，断言脚本仍然自己起网关、且日志里的 pid 不是诱饵的 pid。**绝对路径那一半只有实号现场能证明**（测试里 `NEOLUNA_NODE` 本来就是绝对路径，两种模式都能命中），这一点不宣称。

### 14.7 冷却到期后的实测结论

| 项 | 值 |
| --- | --- |
| 冷却结束 | 20:44:47（看门狗 20:44:59 动手，12 秒后） |
| 真实网关 | pid 12582，`systemd-run --user --scope` 起的，20:45:56 上线 |
| 登录方式 | 复用凭据（`renewal.successes = 0`，没有新登录、没有扫码——二维码出现过又被清掉） |
| 下一次续期 | 21:35:55（`intervalMs 7200000` + jitter） |
| 计划重启 | 00:45:56（`NEOLUNA_PLANNED_SECONDS=14400`） |
| 看门狗 | 20:47:11 认出了它，`short-start streak cleared` |

## 15. 一条「flaky」其实是顺序 bug（`worker-runtime:139`）

12-06 12:0x 的全量里 `test/worker-runtime.test.js:134` 失败过一次，当时记为「对时序敏感，单文件重跑通过」。本轮两次全量都在同一行失败——那不是 flaky，是窗口。

**根因**：`VerificationLane.begin()` 先改自己的 `state` 并触发 `onChange`，父进程因此先收到 `verification` 快照（`blocking: true`），之后 worker 才 `state('awaiting_user')`。于是存在一个窗口：`verification.state === 'awaiting_user'` 而 `status().online === true`。这条路径下所有请求都会被 `VERIFICATION_REQUIRED` 拒掉，所以「blocking 且 online」是自相矛盾的一种视图。

**修复**（`src/backends/acidify-worker.js`）：`onChange` 在 `status.blocking` 时先 `state('awaiting_user')`，再发 `verification` 快照（同一个 IPC 通道，顺序即因果）；`answerChallenge` 里 `begin` 之后那句现在重复的 `state` 去掉，注释指向这里。

**验证**：`node --test test/worker-runtime.test.js` **41/41**；Windows 全量 **333 项：330 通过、0 失败、3 跳过**（3 条 keepalive 用例只在 Linux 有意义）。

## 16. 两棵树差了一整天（20:19 对齐）

`test/offline-history.test.js` 在 WSL 里 `SyntaxError: … does not provide an export named 'sessionLedger'`，在 Windows 里通过。原因不是测试，是 `/home/Neoluna/NeoLuna`（网关真正运行的那棵树）停在 12-06 早上：

| 文件 | WSL 树 | 仓库树 |
| --- | --- | --- |
| `src/offline-history.js` | 无 `sessionLedger` | 有（`pnpm report --sessions` 读它） |
| `src/config.js` | 无 `signScope` | 有（默认 `ALL_COMMANDS`，与旧行为等价） |
| `src/backends/signer.js` / `signing-policy.js` | 无 `signatureRequired` | 有 |
| `src/qr-alert.js` | 无 `handed` | 有 |
| `scripts/session-report.js` | 无 `--sessions` | 有 |
| `src/signing-scope.js`、`src/backends/official-sign-list.json` | **不存在** | 存在（`offline-history.js` 现在 import 前者） |

也就是说：文档 §1.2 写的「续期下限已在两棵树生效」只对了一半——`src/session-renewal.js` 的差异确实只是一段注释，但同一批里别的文件根本没过去。**之前的「全量在 WSL 通过」跑的是旧代码**。

- **做法**：`_zcode/sync-tree.sh` —— 先把 `src scripts test` 打包成 `/home/Neoluna/neoluna-tree-backup-20261206-201948.tgz`（260 KB），再用 Windows 树整体替换，只保留 WSL 独有的 `*.bak*` 本地文件；同步后 `diff -rq` 只剩 `src/session-renewal.js.bak-before-min-interval`。
- **风险与判据**：这批里唯一会改变「上线时服务器看到什么」的是签名口径。`config.wsl.local.json` 没有 `signScope`，默认 `ALL_COMMANDS`，与旧行为一致；`--check` 在同步后的树上仍是 `configuration_valid: true`、无 blockers。
- **回滚**：`cd /home/Neoluna && tar xzf neoluna-tree-backup-20261206-201948.tgz -C NeoLuna`。
- **从此以后**：改仓库文件后要么跑 `_zcode/sync-round.sh`（只同步本轮改的），要么跑 `_zcode/sync-tree.sh`（整体对齐）；不再是「手工复制两个文件」。

## 17. WSL 常驻：登录计划任务（20:18，补上 §6.2 的最后一步）

`hold-wsl-alive.ps1` 19:56 起就在跑，但它是一次性手起的进程：重启、注销、`wsl --shutdown` 之后没人再拉起它，发行版又会在最后一个客户端退出时 poweroff。

已注册计划任务 `NeoLuna WSL hold`（`\NeoLuna WSL hold`，触发器 `AtLogOn`，动作 `cmd /c scripts\windows\start-wsl-hold.cmd`，`ExecutionTimeLimit=0`、`MultipleInstances=IgnoreNew`、失败重试 3 次 / 1 分钟）：

```powershell
Register-ScheduledTask -TaskName 'NeoLuna WSL hold' -Action $action -Trigger $trigger -Settings $settings
# 立即验证（20:18:55 实测 LastTaskResult 0，_zcode/wsl-hold.log 新增 20:19:00 attaching to Ubuntu）
Start-ScheduledTask -TaskName 'NeoLuna WSL hold'
# 取消：Unregister-ScheduledTask -TaskName 'NeoLuna WSL hold' -Confirm:$false
```

现在发行版里有两个常驻客户端（19:59 手起的那个 + 任务起的那个），`pgrep -c -f 'sleep 86400'` 为 3（含当次命令自身）。多一个常驻客户端不消耗 CPU，作为冗余保留。

## 18. 一个差点发出去的坑：PowerShell 往返读写源码

换文件时用 `Get-Content -Raw` + `Set-Content`/`[IO.File]::WriteAllText` 在 Windows 侧改 `src/*.js`，会把文件里的 `—`、`我的电脑` 这类字符写成 `鈥?`、`鎴戠殑鐢佃剳`：PowerShell 5.1 默认按 ANSI/GBK 解码 UTF-8，再按 UTF-8 写回。20:26 的一次「临时改一行做反向验证」就把 `acidify-worker.js` 写成这样，`git diff` 里能看见整行中文变乱码。

- **已恢复**：从 WSL 树（改动前的干净副本）`cp` 回来，`git diff` 现在只剩预期的四处改动，中文与破折号正常。
- **做法**：改这些文件用编辑器/`edit` 这类按 UTF-8 读写的工具；做「放回去看测试是否失败」的反向验证时，改完立刻用 `git diff` 确认没有非预期改动，或者干脆在 WSL 侧用 `sed`/`cp` 做。
- **判据**：`git diff` 里出现的不是自己写的内容 ⇒ 停下来，先从干净副本恢复，别继续往下跑测试（那次「反向验证」因为文件其实没改成功，测试照样通过，差点把「这条断言无效」当成「断言有效」）。

## 19. 第 15 条台账与续期下限 40 分钟（21:5x）

20:44:47 冷却结束后，看门狗在 **20:45:56** 免扫码上线；这一段在 **21:36:16** 被 `KICKED_SESSION_EXPIRED` 结束：

| 项 | 值 |
| --- | --- |
| 在线 | **50.3 分钟**（20:45:56 → 21:36:16） |
| 票龄 | **50.4 分钟**（凭据 20:45:55 签发，期间**没有续期**） |
| 续期 | `next_at` 22:15:55（90 分钟下限），票在 50 分钟就失效了 |
| 传输 | `retries=1`（一次 `CORE_TRANSPORT_RETRY`，1 s）、`heartbeat_failures=0` |
| 推送 | `push_state: TEXT`，"下线通知 / 你的账号当前登录已失效，请重新登录。" |

台账变成 15 条：`KICKED_*` 9 条、`PLANNED_STOP` 7 条（含 1 条 `KICKED_NO_TEXT`）。这一段的价值是它把"续期参数是否赶得上票寿命"变成了可读的问题：**90 分钟下限 > 50 分钟的票寿命，续期永远落在失效之后**，会话在票自然耗尽时被结束，而不是被续期救回来。

对照 §13 的结论（票据年龄从 2.2 到 117.2 分钟都有，`variable`）：票寿命不是一个固定 TTL，但这一段说明"什么都不做"并不等于"活得久"——它只是把结束点交给票的自然边界。

**调整**（实验，`config.wsl.local.json`，备份 `config.wsl.local.json.bak-before-renewal-40m`）：

```json
"sessionRenewal": { "minIntervalMs": 2400000, "jitterMs": 300000, ... }
```

- 40 分钟 < 50 分钟票寿命，续期落在失效前约 10 分钟；
- 抖动 5 分钟，只提前、不推后；
- 代价：每 40 分钟一次续期，即一次服务端登录。是否比"50 分钟被踢 + 1 小时冷却"更好，不能靠推理，要看下一段的在线时长与 `credential_age_ms`。

22:36:16 冷却结束后生效（网关启动时读配置）。

## 20. 启用 OFFICIAL_ENGINE_LIST（22:10，唯一没试过的签名变量）

问题清单第 1 条：官方引擎名单外的 50 条指令在 `ALL_COMMANDS` 下仍然附签。这条一直没在实号上试过，22:10 起单独跑一轮。

**操作**：

```json
"signer": { "protocolVersion": "3.2.35-54395", "unsignedProfile": "linux-54395-basic",
            "signScope": "OFFICIAL_ENGINE_LIST" }
```

备份 `config.wsl.local.json.bak-before-official-list`。WSL 那棵树的签名模块已经完整（`signing-policy.js` / `signer.js` / `official-sign-list.json` 都在，不需要迁移）。

**离线校验**（`node src/cli.js --check`）：

```
configuration_valid  True
sign_scope           OFFICIAL_ENGINE_LIST
unknown_command_behavior  UNSIGNED_UNLESS_IN_OFFICIAL_ENGINE_LIST
official_engine_list applies_to_protocol True, signed_commands 167, live_verified false
checks               … official_engine_list_scope
blockers             None
```

**生效确认**：22:10:33 上线（免扫码），`session-health.json` 的 `signing.scope` 为 `OFFICIAL_ENGINE_LIST`，续期排在 22:40:10（40 分钟）。

**判据**：下一次 `KICKED_*` 的在线时长与 `credential_age_ms`，对比历史（50.3 分钟 / 票龄 50.4；132.4 分钟 / 票龄 43.9）；`offline-history.jsonl` 每行带 `signing.scope`，可分组。如果这一轮没有变化，说明签名分布不是判定因素，本地能试的变量到此为止，剩下的只有换接入方式。

## 21. 相关文件

- 风控修复：`scripts/gateway-keepalive.sh`、`scripts/neoluna-gateway-keepalive.service`、`config.wsl.local.json`（WSL）、`src/backends/login-errors.js`、`src/backends/acidify-worker.js`、`test/login-errors.test.js`
- 看门狗：`scripts/gateway-keepalive.sh`（`as_int`、`read_state`、`wait_for_pid`、`login_policy`、`start_refused_by_policy`、`systemd-run --user --scope`）、`test/keepalive.test.js`
- 挑战通道：`src/verification-lane.js`、`src/backends/acidify-worker.js`（`onChange` 先行置 `awaiting_user`）、`test/worker-runtime.test.js`
- 桌面检查：`test/desktop.test.js`（缺 `desktop/` 时跳过，不是失败）
- 台账：`src/offline-history.js`（`sessionLedger`）、`scripts/session-report.js`（`--sessions`）、`test/offline-history.test.js`、`test/session-report.test.js`
- WSL 发行版常驻：`scripts/windows/hold-wsl-alive.ps1`、`scripts/windows/start-wsl-hold.cmd`（日志在 `_zcode/wsl-hold.log`，该目录不进仓库）
- outbox 上限：`src/store.js`、`test/store.test.js`
- 控制台与镜像：`scripts/mirror-live-wsl.sh`、`/etc/systemd/system/neoluna-mirror.service`、`config.2217743445.local.json`、`config.desktop.local.json`、`config.desktop-wsl.json`
- 本轮的调试脚本（`_zcode/`，不进仓库）：`peek-safety.js`（列账号冷却）、`sync-round.sh`（只同步本轮改的文件 + 语法检查）、`sync-tree.sh`（整棵树对齐，先打包备份）、`tree-diff.sh` / `diff-detail.sh`（两棵树差异与方向）、`install-keepalive.sh`（装 unit 并重启）、`check-config.sh`（带 token 跑 `--check`）、`live-probe.sh`（日志增长速度 + 配置校验）、`report.sh`（真实台账 report）、`await-login.sh`（等冷却到期后网关自己上线）
- 备份：`config.wsl.local.json.bak-before-fixes`（WSL）、`config.2217743445.local.json.bak-before-wsl`、`config.desktop.local.json.bak-before-wsl`、`config.console-ui.local.json.bak-missing-dist`
- 分析：`docs/risk-control-trigger-analysis.md` §10.3（问题清单）
